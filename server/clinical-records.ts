import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import {
  clinicalGroups, clinicalSaveSchema, clinicalAddendumSchema, clinicalFinalErrors,
  clinicalValuesSchema, clinicalConsistencyErrors, emptyClinicalValues, type ClinicalValues, type ClinicalVisit,
  type ClinicalRecordData,
} from '../clinical-contract.ts'
import { tokenHash } from './auth.ts'
import { lockOffice, transaction } from './owner-access.ts'

type Operation = 'READ' | 'SAVE' | 'FINALIZE' | 'ADDENDUM'
type Identity = { org: string | null; actor: string }
type ClinicalScope = { org: string; actor: string; name: string; crp: string; zone: string }
type Patient = { id: string; name: string; birth_date: string | null }
type Row = {
  id: string; starts_at: Date; ends_at: Date; mode: string; status: string
  e: Stored | null; c: Stored | null; g: Stored | null
}
type Stored = Record<string, unknown> & {
  organization_id: string; patient_id: string; professional_id: string; id: string
  appointment_id: string; session_at: string; zone: string; author_name: string;
  author_crp?: string; revision: number; state: 'DRAFT' | 'FINALIZED'; finalized_at: string | null;
}
type Plain = Record<string, string | number | string[] | null>
type Field = (typeof clinicalGroups)[number]['fields'][number]
const fields = clinicalGroups.flatMap(group => [...group.fields])
const allKeys = new Set<string>(fields.map(f=>f.key))
const context = clinicalGroups.filter(g => g.tab === 1).flatMap(g=>[...g.fields])
const goals = fields.filter(f=>f.key === 'goal' || f.key === 'goal2')
const session = fields.filter(f=>!context.some(c=>c.key===f.key) && !goals.some(g=>g.key===f.key))
const params = z.strictObject({patientId:z.uuid()})
const visitParams = params.extend({appointmentId:z.uuid()})
const selection = z.strictObject({appointment_id:z.uuid().optional()})
const emptyQuery = z.strictObject({})
const tableName = { session:'clinical_evolutions', context:'clinical_anamneses', goals:'clinical_goal_versions', addendum:'clinical_addenda' } as const
const limits = { bodyLimit: 300_000, config:{rateLimit:{max:120,timeWindow:'1 minute'}} }

const q = (v:string)=>'"'+v.replaceAll('"','""')+'"'
const names = (fs: readonly Field[])=>fs.map(f=>q(f.key))
const slots = (count:number,start=1)=>Array.from({length:count},(_,i)=>'$'+(i+start))
const scopeArgs = (scope:ClinicalScope,patient:string)=>[scope.org,patient,scope.actor]
const rowValues = (v:ClinicalValues): Plain=>v as unknown as Plain
const pick = (v:ClinicalValues, fs:readonly Field[]) => Object.fromEntries(fs.map(f=>[f.key,rowValues(v)[f.key]]))
const same = (a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)
const dateAt=(value:string|Date,zone:string)=>new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value))
const timeAt=(value:string|Date,zone:string)=>new Intl.DateTimeFormat('pt-BR',{timeZone:zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value))
const iso=(value:Date|string)=>new Date(value).toISOString()
const unavailable = ()=>({message:'Prontuário indisponível. Confira o vínculo profissional.'})
const conflict = ()=>({message:'O registro mudou. Revise a versão atual antes de salvar.',code:'conflict'})
type Failure={status:401|403|404|409|400,body:{message:string;code?:string;fields?:Record<string,string[]>}}
const failure=(status:Failure['status'],body:Failure['body']=unavailable()):Failure=>({status,body})
const isFailure=(v:unknown):v is Failure=>!!v&&typeof v==='object'&&'status' in v&&typeof (v as Failure).status==='number'&&'body' in v

// Separation from other uses of the installation key. Encrypt textual clinical
// details with per-cell authenticated scope; swapping ciphertext across columns,
// appointments or subjects invalidates their authentication tags. Numeric and
// constrained categorical data still require encrypted database/backup volumes.
export function clinicalCrypto(master:Buffer) {
  if(master.length!==32) throw new Error('Chave de instalação inválida.')
  const key=createHmac('sha256',master).update('psique:clinical:narratives:v1').digest()
  const mac=createHmac('sha256',master).update('psique:clinical:requests:v1').digest()
  return {
    seal(text:string|null,aad:string){
      if(text===null) return null
      const nonce=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,nonce)
      cipher.setAAD(Buffer.from(aad))
      return Buffer.concat([Buffer.from([1]),nonce,cipher.update(text,'utf8'),cipher.final(),cipher.getAuthTag()])
    },
    open(raw:unknown,aad:string){
      if(raw==null)return null
      const data=Buffer.isBuffer(raw)?raw:typeof raw==='string'&&raw.startsWith('\\x')?Buffer.from(raw.slice(2),'hex'):Buffer.alloc(0)
      if(data.length<29||data[0]!==1)throw new Error('Registro protegido indisponível.')
      const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(1,13))
      decipher.setAAD(Buffer.from(aad))
      decipher.setAuthTag(data.subarray(data.length-16))
      return Buffer.concat([decipher.update(data.subarray(13,data.length-16)),decipher.final()]).toString('utf8')
    },
    hash(value:unknown){return createHmac('sha256',mac).update(JSON.stringify(value)).digest('hex')},
  }
}
type Crypto=ReturnType<typeof clinicalCrypto>
function aad(table:string,scope:ClinicalScope,patient:string,id:string,field:string){
  return [table,scope.org,patient,scope.actor,id,field].join(':')
}
function serialize(v:ClinicalValues,fs:readonly Field[],crypto:Crypto,table:string,scope:ClinicalScope,patient:string,id:string){
  return fs.map(f=>{
    const value=rowValues(v)[f.key]
    return f.kind==='text'?crypto.seal(value as string|null,aad(table,scope,patient,id,f.key)):value
  })
}
function decode(record:Stored|null,fs:readonly Field[],crypto:Crypto,table:string,scope:ClinicalScope,patient:string):Plain {
  if(!record)return Object.fromEntries(fs.map(f=>[f.key,null]))
  // Scope checks before any decryption. Database composite FKs back this invariant.
  if(record.organization_id!==scope.org||record.patient_id!==patient||record.professional_id!==scope.actor)
    throw new Error('Registro protegido indisponível.')
  return Object.fromEntries(fs.map(f=>{
    const value=record[f.key]
    return [f.key, value==null?null:f.kind==='text'
      ?crypto.open(value,aad(table,scope,patient,record.id,f.key))
      :f.kind==='number'||f.kind==='scale'?Number(value):value]
  })) as Plain
}

async function identity(tx:PoolClient,req:FastifyRequest):Promise<Identity|null>{
  if(!req.cookies.psique) return null
  const {rows:[result]}=await tx.query<Identity>(`
    SELECT s.organization_id AS org,s.account_id AS actor FROM sessions s
    JOIN accounts a ON a.id=s.account_id AND a.session_version=s.version
    WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND a.active AND NOT a.activation_pending
  `,[tokenHash(req.cookies.psique)])
  return result??null
}
async function resolveScope(tx:PoolClient,who:Identity,req:FastifyRequest,zone:string,synthetic:boolean):Promise<ClinicalScope|null>{
  if(!who.org||!await lockOffice(tx,who.org))return null
  const {rows:[row]}=await tx.query<ClinicalScope>(`
    SELECT s.organization_id AS org,s.account_id AS actor,p.display_name AS name,p.crp,coalesce(o.calendar_zone,$3) AS zone
    FROM sessions s JOIN accounts a ON a.id=s.account_id AND a.session_version=s.version
    JOIN memberships m ON m.organization_id=s.organization_id AND m.account_id=s.account_id
    JOIN professional_profiles p ON p.organization_id=m.organization_id AND p.account_id=m.account_id
    JOIN organizations o ON o.id=s.organization_id
    WHERE s.token_hash=$1 AND s.organization_id=$2 AND s.account_id=$5 AND s.expires_at>clock_timestamp()
      AND a.active AND NOT a.activation_pending AND o.active AND m.active AND m.role IN ('owner','professional')
      AND p.activity='psychology' AND p.crp IS NOT NULL AND ($4::boolean OR professional_can_admit(o.id,a.id))
    FOR SHARE OF s,a,m,p
  `,[tokenHash(req.cookies.psique!),who.org,zone,synthetic,who.actor])
  return row??null
}
async function audit(tx:PoolClient,who:Identity|null,req:FastifyRequest,operation:Operation,patient:string|null,appointment:string|null,result:string,clock:()=>Date){
  // IDs are never clinical content and no arbitrary path/body values are recorded.
  await tx.query(`INSERT INTO clinical_audit(organization_id,actor_id,operation,patient_ref,appointment_ref,result,request_ref,occurred_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[who?.org??null,who?.actor??null,operation,patient,appointment,result,req.id,clock()])
}
async function scoped<T>(db:Pool,req:FastifyRequest,reply:FastifyReply,operation:Operation,patientId:string,appointmentId:string|null,zone:string,clock:()=>Date,synthetic:boolean,work:(tx:PoolClient,scope:ClinicalScope,p:Patient)=>Promise<T|Failure>){
  const result=await transaction(db,async tx=>{
    const who=await identity(tx,req)
    if(!who){await audit(tx,null,req,operation,null,null,'DENIED',clock);return failure(401,{message:'Entre novamente.'})}
    const scope=await resolveScope(tx,who,req,zone,synthetic)
    if(!scope){await audit(tx,who,req,operation,null,null,'DENIED',clock);return failure(403)}
    const {rows:[p]}=await tx.query<Patient>(`SELECT id,name,nullif(registration_public(registration,false)->>'birth_date','') AS birth_date
      FROM patients WHERE psychologist_id=$1 AND id=$2 AND professional_id=$3 FOR SHARE`,scopeArgs(scope,patientId))
    if(!p){await audit(tx,who,req,operation,null,null,'DENIED',clock);return failure(404)}
    if(appointmentId&&!(await tx.query('SELECT id FROM appointments WHERE psychologist_id=$1 AND patient_id=$2 AND professional_id=$3 AND id=$4 FOR SHARE',[...scopeArgs(scope,p.id),appointmentId])).rowCount){await audit(tx,who,req,operation,p.id,null,'DENIED',clock);return failure(404)}
    const response=await work(tx,scope,p)
    await audit(tx,who,req,operation,p.id,isFailure(response)&&response.status===404?null:appointmentId,
      isFailure(response)?response.status===409?'CONFLICT':response.status===400?'INVALID':'DENIED':'OK',clock)
    return response
  })
  if(isFailure(result))return reply.code(result.status).send(result.body)
  return result
}

async function appointments(tx:PoolClient,scope:ClinicalScope,patient:string):Promise<Row[]>{
  const {rows}=await tx.query<Row>(`
    SELECT a.id,a.starts_at,a.ends_at,a.mode,a.status,to_jsonb(e) AS e,to_jsonb(c) AS c,to_jsonb(g) AS g
    FROM appointments a LEFT JOIN clinical_evolutions e ON e.organization_id=a.psychologist_id AND e.patient_id=a.patient_id AND e.professional_id=a.professional_id AND e.id=a.id
    LEFT JOIN clinical_anamneses c ON c.organization_id=e.organization_id AND c.patient_id=e.patient_id AND c.professional_id=e.professional_id AND c.id=e.context_id
    LEFT JOIN clinical_goal_versions g ON g.organization_id=e.organization_id AND g.patient_id=e.patient_id AND g.professional_id=e.professional_id AND g.id=e.goal_id
    WHERE a.psychologist_id=$1 AND a.patient_id=$2 AND a.professional_id=$3
    ORDER BY coalesce(e.session_at,a.starts_at),a.id
  `,scopeArgs(scope,patient))
  return rows
}
function eligible(a:Row,now:Date){
  return a.starts_at<=now && (a.status==='completed' || a.status==='scheduled' && a.ends_at>=now)
}
function initial(a:Row,prior:Row|undefined,scope:ClinicalScope,patient:string,crypto:Crypto):ClinicalValues{
  const proposed=emptyClinicalValues()
  const values=rowValues(proposed)
  const minutes=(a.ends_at.getTime()-a.starts_at.getTime())/60_000
  values.mode=a.mode==='online'?'ONLINE':a.mode==='in_person'?'IN_PERSON':null
  values.length=Number.isInteger(minutes)&&minutes>=1&&minutes<=480?minutes:null
  Object.assign(values,decode(prior?.c??null,context,crypto,tableName.context,scope,patient),
    decode(prior?.g??null,goals,crypto,tableName.goals,scope,patient))
  return proposed
}
function valuesOf(a:Row,prior:Row|undefined,scope:ClinicalScope,patient:string,crypto:Crypto,now:Date):ClinicalValues{
  if(!a.e)return eligible(a,now)?initial(a,prior,scope,patient,crypto):emptyClinicalValues()
  return {...decode(a.e,session,crypto,tableName.session,scope,patient),
    ...decode(a.c,context,crypto,tableName.context,scope,patient),
    ...decode(a.g,goals,crypto,tableName.goals,scope,patient)} as ClinicalValues
}
function actualDate(a:Row,scope:ClinicalScope){return dateAt(a.e?.session_at??a.starts_at,a.e?.zone??scope.zone)}
function sourceDate(r:Stored|null|undefined){return r?dateAt(r.session_at,r.zone):null}
function priorFor(rows:Row[],target:Row){
  const idx=rows.findIndex(r=>r.id===target.id)
  return rows.slice(0,idx).reverse().find(r=>r.e?.state==='FINALIZED')
}
type AddendumRow={ id:string; appointment_id:string; author_name:string; created_at:Date; reason:Buffer; text:Buffer }
async function addenda(tx:PoolClient,scope:ClinicalScope,patient:string,crypto:Crypto){
  const {rows}=await tx.query<AddendumRow>(`SELECT id,appointment_id,author_name,created_at,reason,text
    FROM clinical_addenda WHERE organization_id=$1 AND patient_id=$2 AND professional_id=$3 ORDER BY created_at,id`,scopeArgs(scope,patient))
  const map=new Map<string,ClinicalVisit['addenda']>()
  for(const r of rows){
    const value={id:r.id,author:r.author_name,created_at:iso(r.created_at),
      reason:crypto.open(r.reason,aad(tableName.addendum,scope,patient,r.id,'reason'))!,
      text:crypto.open(r.text,aad(tableName.addendum,scope,patient,r.id,'text'))!}
    const records=map.get(r.appointment_id)??[];records.push(value);map.set(r.appointment_id,records)
  }
  return map
}
function project(a:Row,index:number,prior:Row|undefined,scope:ClinicalScope,patient:string,crypto:Crypto,now:Date,notes:ClinicalVisit['addenda']):ClinicalVisit{
  const canWrite=eligible(a,now), state=a.e?.state==='FINALIZED'?'FINALIZED':!canWrite?'INELIGIBLE':a.e?'DRAFT':'UNRECORDED'
  return {
    id:a.id,date:actualDate(a,scope),time:timeAt(a.e?.session_at??a.starts_at,a.e?.zone??scope.zone),number:index+1,status:state,
    revision:a.e?.revision??0,author:a.e?.author_name??scope.name,professional_label:'Psicologia · CRP '+(a.e?.author_crp??scope.crp),
    values:valuesOf(a,prior,scope,patient,crypto,now),
    context_date:sourceDate(a.e?a.c:canWrite?prior?.c:null),
    goal_date:sourceDate(a.e?a.g:canWrite?prior?.g:null),
    finalized_at:a.e?.finalized_at?iso(a.e.finalized_at):null,
    addenda:notes,
  }
}
async function resultVisit(tx:PoolClient,scope:ClinicalScope,patient:string,appointment:string,crypto:Crypto,now:Date):Promise<ClinicalVisit|Failure>{
  const rows=await appointments(tx,scope,patient),index=rows.findIndex(a=>a.id===appointment)
  if(index<0)return failure(404)
  const notes=await addenda(tx,scope,patient,crypto)
  return project(rows[index],index,priorFor(rows,rows[index]),scope,patient,crypto,now,notes.get(appointment)??[])
}
async function snapshot(tx:PoolClient,scope:ClinicalScope,patient:string,a:Row,previous:Stored|null|undefined,values:ClinicalValues,fs:readonly Field[],kind:'context'|'goals',crypto:Crypto,now:Date){
  const table=tableName[kind]
  if(previous&&same(decode(previous,fs,crypto,table,scope,patient),pick(values,fs)))return previous.id
  const id=randomUUID()
  const keys=['id','organization_id','patient_id','professional_id','appointment_id','session_at','zone','author_name','author_crp','recorded_at',...names(fs)]
  const args=[id,...scopeArgs(scope,patient),a.id,a.starts_at,scope.zone,scope.name,scope.crp,now,...serialize(values,fs,crypto,table,scope,patient,id)]
  await tx.query(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${slots(args.length).join(',')})`,args)
  return id
}

function parsed<T>(schema:z.ZodType<T>,value:unknown):T|Failure{
  const r=schema.safeParse(value)
  if(r.success)return r.data
  const errors:Record<string,string[]>={}
  for(const issue of r.error.issues){
    const field=issue.path[0]==='values'&&typeof issue.path[1]==='string'&&allKeys.has(issue.path[1])
      ?issue.path[1]:typeof issue.path[0]==='string'&&['reason','text','request_id','revision'].includes(issue.path[0])?issue.path[0]:'registro'
    errors[field]=['Confira o valor informado.']
  }
  return failure(400,{message:'Revise os campos.',fields:errors})
}
async function replay(tx:PoolClient,scope:ClinicalScope,patient:string,appointment:string,request:string,operation:Operation,hash:string){
  const {rows:[old]}=await tx.query(`SELECT patient_id,appointment_id,operation,fingerprint,result_revision
    FROM clinical_requests WHERE organization_id=$1 AND professional_id=$2 AND request_id=$3`,[scope.org,scope.actor,request])
  if(!old)return null
  return old.patient_id===patient&&old.appointment_id===appointment&&old.operation===operation&&old.fingerprint===hash
    ?{revision:old.result_revision}:failure(409,conflict())
}
async function remember(tx:PoolClient,scope:ClinicalScope,patient:string,appointment:string,request:string,operation:Operation,hash:string,revision:number,now:Date){
  await tx.query(`INSERT INTO clinical_requests(organization_id,patient_id,professional_id,appointment_id,request_id,operation,fingerprint,result_revision,recorded_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[...scopeArgs(scope,patient),appointment,request,operation,hash,revision,now])
}
async function mutation(tx:PoolClient,scope:ClinicalScope,patient:string,appointment:string,input:unknown,operation:'SAVE'|'FINALIZE',crypto:Crypto,now:Date):Promise<ClinicalVisit|Failure>{
  const data=parsed(clinicalSaveSchema,input)
  if(isFailure(data))return data
  const rows=await appointments(tx,scope,patient), index=rows.findIndex(a=>a.id===appointment)
  if(index<0)return failure(404)
  const a=rows[index]
  await tx.query('SELECT id FROM appointments WHERE psychologist_id=$1 AND patient_id=$2 AND professional_id=$3 AND id=$4 FOR SHARE',[...scopeArgs(scope,patient),appointment])
  const hash=crypto.hash([operation,data.revision,data.values])
  const old=await replay(tx,scope,patient,appointment,data.request_id,operation,hash)
  if(isFailure(old))return old
  if(old)return a.e?.revision===old.revision?resultVisit(tx,scope,patient,appointment,crypto,now):failure(409,conflict())
  if(!eligible(a,now)||a.e?.state==='FINALIZED'||(a.e?.revision??0)!==data.revision)return failure(409,conflict())
  const date=dateAt(a.starts_at,scope.zone)
  const values=clinicalValuesSchema.parse(data.values)
  const errors=operation==='FINALIZE'?clinicalFinalErrors(values,date):clinicalConsistencyErrors(values,date)
  if(values.job&&!(await tx.query('SELECT id FROM clinical_occupations WHERE id=$1 AND active',[values.job])).rowCount)errors.job='Escolha uma ocupação disponível.'
  if(Object.keys(errors).length)return failure(400,{message:'Revise os campos.',fields:Object.fromEntries(Object.entries(errors).map(([k,v])=>[k,[v]]))})
  const prior=priorFor(rows,a)
  const contextId=await snapshot(tx,scope,patient,a,a.e?a.c:prior?.c,values,context,'context',crypto,now)
  const goalId=await snapshot(tx,scope,patient,a,a.e?a.g:prior?.g,values,goals,'goals',crypto,now)
  const revision=data.revision+1,state=operation==='FINALIZE'?'FINALIZED':'DRAFT'
  const keys=['id','organization_id','patient_id','professional_id','session_at','zone','author_name','author_crp','state','revision','created_at','updated_at','finalized_at','context_id','goal_id',...names(session)]
  const args=[appointment,...scopeArgs(scope,patient),a.starts_at,scope.zone,scope.name,scope.crp,state,revision,now,now,state==='FINALIZED'?now:null,contextId,goalId,...serialize(values,session,crypto,tableName.session,scope,patient,appointment)]
  // INSERT and UPDATE are separate: PostgreSQL executes BEFORE INSERT guards
  // even on an ON CONFLICT update, which would reject noninitial revisions.
  const editable=keys.slice(4).map((key,i)=>({key,value:args[i+4]})).filter(k=>k.key!=='created_at')
  const result=a.e
    ?await tx.query(`UPDATE clinical_evolutions SET ${editable.map((k,i)=>k.key+'=$'+(i+6)).join(',')}
      WHERE id=$1 AND organization_id=$2 AND patient_id=$3 AND professional_id=$4 AND revision=$5 AND state='DRAFT'`,
      [...args.slice(0,4),data.revision,...editable.map(k=>k.value)])
    :await tx.query(`INSERT INTO clinical_evolutions(${keys.join(',')}) VALUES(${slots(args.length).join(',')})`,args)
  if(!result.rowCount)throw new Error('Concorrência clínica inesperada.') // rollback snapshots too
  await remember(tx,scope,patient,appointment,data.request_id,operation,hash,revision,now)
  return resultVisit(tx,scope,patient,appointment,crypto,now)
}

export function clinicalRoutes(app:FastifyInstance,db:Pool,clock:()=>Date,zone:string,master:Buffer,syntheticAdmission=false){
  const crypto=clinicalCrypto(master)
  app.get('/api/clinical-records/:patientId',limits,async(req,reply)=>{
    const {patientId}=params.parse(req.params),{appointment_id}=selection.parse(req.query)
    return scoped(db,req,reply,'READ',patientId,appointment_id??null,zone,clock,syntheticAdmission,async(tx,scope,p)=>{
      const rows=await appointments(tx,scope,p.id),now=clock(),notes=await addenda(tx,scope,p.id,crypto)
      if(appointment_id&&!rows.some(a=>a.id===appointment_id))return failure(404)
      const ongoing=rows.filter(a=>a.status==='scheduled'&&eligible(a,now))
      const last=[...rows].reverse().find(a=>a.e?.state==='FINALIZED'||eligible(a,now))
      const selected=appointment_id??(ongoing.length===1?ongoing[0].id:ongoing.length>1?null:last?.id??null)
      const visits:ClinicalVisit[]=[]
      let prior:Row|undefined
      for(let i=0;i<rows.length;i++){
        const a=rows[i]
        visits.push(project(a,i,prior,scope,p.id,crypto,now,notes.get(a.id)??[]))
        if(a.e?.state==='FINALIZED')prior=a
      }
      const {rows:occupations}=await tx.query<{id:string,label:string}>('SELECT id,label FROM clinical_occupations WHERE active ORDER BY label,id')
      // A deterministic display identifier as fallback preserves read-only opening.
      const data:ClinicalRecordData={patient:{...p,number:p.id.slice(0,8).toUpperCase()},professional:{id:scope.actor,name:scope.name},
        zone:scope.zone,today:dateAt(now,scope.zone),selected_id:selected,visits:visits.reverse(),occupations}
      return data
    })
  })
  app.put('/api/clinical-records/:patientId/:appointmentId',limits,async(req,reply)=>{
    const {patientId,appointmentId}=visitParams.parse(req.params);emptyQuery.parse(req.query)
    return scoped(db,req,reply,'SAVE',patientId,appointmentId,zone,clock,syntheticAdmission,(tx,scope,p)=>mutation(tx,scope,p.id,appointmentId,req.body,'SAVE',crypto,clock()))
  })
  app.post('/api/clinical-records/:patientId/:appointmentId/finalize',limits,async(req,reply)=>{
    const {patientId,appointmentId}=visitParams.parse(req.params);emptyQuery.parse(req.query)
    return scoped(db,req,reply,'FINALIZE',patientId,appointmentId,zone,clock,syntheticAdmission,(tx,scope,p)=>mutation(tx,scope,p.id,appointmentId,req.body,'FINALIZE',crypto,clock()))
  })
  app.post('/api/clinical-records/:patientId/:appointmentId/addenda',limits,async(req,reply)=>{
    const {patientId,appointmentId}=visitParams.parse(req.params);emptyQuery.parse(req.query)
    return scoped(db,req,reply,'ADDENDUM',patientId,appointmentId,zone,clock,syntheticAdmission,async(tx,scope,p)=>{
      const data=parsed(clinicalAddendumSchema,req.body)
      if(isFailure(data))return data
      const {rows:[a]}=await tx.query<{revision:number,state:string}>(`SELECT revision,state FROM clinical_evolutions WHERE organization_id=$1 AND patient_id=$2 AND professional_id=$3 AND id=$4 FOR SHARE`,[...scopeArgs(scope,p.id),appointmentId])
      if(!a)return failure(404)
      if(a.state!=='FINALIZED')return failure(409,conflict())
      const hash=crypto.hash(['ADDENDUM',data.reason,data.text])
      const old=await replay(tx,scope,p.id,appointmentId,data.request_id,'ADDENDUM',hash)
      if(isFailure(old))return old
      if(old)return resultVisit(tx,scope,p.id,appointmentId,crypto,clock())
      const id=randomUUID(),now=clock()
      await tx.query(`INSERT INTO clinical_addenda(id,organization_id,patient_id,professional_id,appointment_id,author_name,author_crp,created_at,reason,text)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [id,...scopeArgs(scope,p.id),appointmentId,scope.name,scope.crp,now,crypto.seal(data.reason,aad(tableName.addendum,scope,p.id,id,'reason')),crypto.seal(data.text,aad(tableName.addendum,scope,p.id,id,'text'))])
      await remember(tx,scope,p.id,appointmentId,data.request_id,'ADDENDUM',hash,a.revision,now)
      return resultVisit(tx,scope,p.id,appointmentId,crypto,now)
    })
  })
}
