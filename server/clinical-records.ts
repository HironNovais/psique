import {randomUUID} from 'node:crypto'
import {clinicalCrypto,type Crypto} from './clinical-crypto.ts'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import {
  clinicalGroups, clinicalSaveSchema, clinicalAddendumSchema, clinicalFinalErrors,
  clinicalValuesSchema, clinicalConsistencyErrors, emptyClinicalValues, type ClinicalValues, type ClinicalVisit,
  type ClinicalRecordData, type ClinicalKey, type ClinicalSummary, clinicalVisitOutput, clinicalRecordOutput, clinicalStatusOutput,
} from '../clinical-contract.ts'
import {pageCursor,readCursor} from './paging.ts'
import { tokenHash } from './auth.ts'
import { lockOffice, holdActiveOffice, transaction } from './owner-access.ts'

type Operation = 'READ' | 'SAVE' | 'FINALIZE' | 'ADDENDUM'
type Identity = { org: string | null; actor: string }
type ClinicalScope = { org: string; actor: string; name: string; crp: string; zone: string }
type Patient = { id: string; name: string; birth_date: string | null }
type Row = {
  id: string; starts_at: Date; ends_at: Date; starts_exact:string; ends_exact:string; mode: string; status: string; revision:number
  e: Stored | null; c: Stored | null; g: Stored | null; bc: Stored | null; bg: Stored | null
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
const selection = z.strictObject({appointment_id:z.uuid().optional(),cursor:z.string().max(1024).optional()})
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
const failure=(status:Failure['status'],body:Failure['body']=unavailable()):Failure=>({status,body:{code:({401:'unauthenticated',403:'forbidden',404:'not_found',409:'conflict',400:'validation'})[status],...body}})
const isFailure=(v:unknown):v is Failure=>!!v&&typeof v==='object'&&'status' in v&&typeof (v as Failure).status==='number'&&'body' in v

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
async function resolveScope(tx:PoolClient,who:Identity,req:FastifyRequest,zone:string,synthetic:boolean,read:boolean):Promise<ClinicalScope|null>{
  if(!who.org||!await (read?holdActiveOffice(tx,who.org):lockOffice(tx,who.org)))return null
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
    const scope=await resolveScope(tx,who,req,zone,synthetic,operation==='READ')
    if(!scope){await audit(tx,who,req,operation,null,null,'DENIED',clock);return failure(403)}
    // Lock the local chart before the assignment, as in careTeamRoutes.
    const {rows:[p]}=await tx.query<Patient>(`SELECT id,name,nullif(registration_public(registration,false)->>'birth_date','') AS birth_date
      FROM patients WHERE psychologist_id=$1 AND id=$2
      FOR ${operation==='READ'?'SHARE':'NO KEY UPDATE'}`,[scope.org,patientId])
    if(!p||!(await tx.query(`SELECT FROM patient_professionals
      WHERE organization_id=$1 AND patient_id=$2 AND professional_id=$3 AND active FOR SHARE`,
      scopeArgs(scope,patientId))).rowCount){await audit(tx,who,req,operation,null,null,'DENIED',clock);return failure(404)}
    if(appointmentId&&!(await tx.query('SELECT id FROM appointments WHERE psychologist_id=$1 AND patient_id=$2 AND professional_id=$3 AND id=$4 FOR SHARE',[...scopeArgs(scope,p.id),appointmentId])).rowCount){await audit(tx,who,req,operation,p.id,null,'DENIED',clock);return failure(404)}
    const response=await work(tx,scope,p)
    await audit(tx,who,req,operation,p.id,isFailure(response)&&response.status===404?null:appointmentId,
      isFailure(response)?response.status===409?'CONFLICT':response.status===400?'INVALID':'DENIED':'OK',clock)
    return response
  })
  if(isFailure(result))return reply.code(result.status).send(result.body)
  return result
}

async function appointments(tx:PoolClient,scope:ClinicalScope,patient:string,appointment:string):Promise<Row[]>{
  const {rows}=await tx.query<Row>(`
    SELECT a.id,a.starts_at,a.ends_at,a.mode,a.status,a.revision,
    to_char(a.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') starts_exact,
    to_char(a.ends_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') ends_exact,to_jsonb(e) AS e,to_jsonb(c) AS c,to_jsonb(g) AS g,to_jsonb(bc) AS bc,to_jsonb(bg) AS bg
    FROM appointments a LEFT JOIN clinical_evolutions e ON e.organization_id=a.psychologist_id AND e.patient_id=a.patient_id AND e.professional_id=a.professional_id AND e.id=a.id
    LEFT JOIN clinical_anamneses c ON c.organization_id=e.organization_id AND c.patient_id=e.patient_id AND c.professional_id=e.professional_id AND c.id=e.context_id
    LEFT JOIN clinical_goal_versions g ON g.organization_id=e.organization_id AND g.patient_id=e.patient_id AND g.professional_id=e.professional_id AND g.id=e.goal_id
    LEFT JOIN clinical_anamneses bc ON bc.organization_id=e.organization_id AND bc.patient_id=e.patient_id AND bc.professional_id=e.professional_id AND bc.id=e.origin_context_id
    LEFT JOIN clinical_goal_versions bg ON bg.organization_id=e.organization_id AND bg.patient_id=e.patient_id AND bg.professional_id=e.professional_id AND bg.id=e.origin_goal_id
    WHERE a.psychologist_id=$1 AND a.patient_id=$2 AND a.professional_id=$3
      AND (a.id=$4 OR a.id=(SELECT previous.id FROM clinical_evolutions previous
        JOIN appointments target ON target.id=$4 AND target.psychologist_id=$1 AND target.patient_id=$2 AND target.professional_id=$3
        LEFT JOIN clinical_evolutions te ON te.id=target.id
        WHERE previous.organization_id=$1 AND previous.patient_id=$2 AND previous.professional_id=$3
          AND previous.state='FINALIZED' AND (previous.session_at,previous.id)<(coalesce(te.session_at,target.starts_at),target.id)
        ORDER BY previous.session_at DESC,previous.id DESC LIMIT 1))
    ORDER BY coalesce(e.session_at,a.starts_at),a.id
  `,[...scopeArgs(scope,patient),appointment])
  return rows
}
function eligible(a:Row,now:Date){
  return (!a.e||iso(a.e.session_at)===iso(a.starts_at))&&a.starts_at<=now && (a.status==='completed' || a.status==='scheduled' && a.ends_at>=now)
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
function occurrenceVersion(a:Row,scope:ClinicalScope,crypto:Crypto){
  return crypto.hash([a.id,a.starts_exact,a.ends_exact,a.mode,a.e?.zone??scope.zone])
}
function versionOf(a:Row,prior:Row|undefined,scope:ClinicalScope,crypto:Crypto){
  // Opaque compare-and-swap includes absence of either inherited origin.
  return crypto.hash([occurrenceVersion(a,scope,crypto),a.e?.revision??0,prior?.c?.id??null,prior?.g?.id??null])
}
function confirmationPending(a:Row,now:Date) {
  return a.status==='scheduled' && a.starts_at<=now && a.ends_at<now && a.e?.state==='DRAFT' && iso(a.e.session_at)===iso(a.starts_at)
}
function inherited(a:Row,prior:Row|undefined,scope:ClinicalScope,patient:string,crypto:Crypto,now:Date) {
  const remote={...emptyClinicalValues(),...decode(prior?.c??null,context,crypto,tableName.context,scope,patient),
    ...decode(prior?.g??null,goals,crypto,tableName.goals,scope,patient)} as ClinicalValues
  if(!a.e) return {values:eligible(a,now)?initial(a,prior,scope,patient,crypto):emptyClinicalValues(),conflicts:[] as ClinicalKey[],remote:null,jobLabel:prior?.c?.job_label as string|null??null}
  const values={...decode(a.e,session,crypto,tableName.session,scope,patient),
    ...decode(a.c,context,crypto,tableName.context,scope,patient),
    ...decode(a.g,goals,crypto,tableName.goals,scope,patient)} as ClinicalValues
  const conflicts:ClinicalKey[]=[]
  let jobLabel=a.c?.job_label as string|null??null
  if(a.e.state==='FINALIZED')return {values,conflicts,remote:null,jobLabel}
  const baseline={...emptyClinicalValues(),...decode(a.bc,context,crypto,tableName.context,scope,patient),
    ...decode(a.bg,goals,crypto,tableName.goals,scope,patient)} as ClinicalValues
  const groups:ClinicalKey[][]=[['allergy','allergyText'],['med','medText'],['goal','goalstate'],
    ...[...context,...goals].map(f=>f.key).filter(k=>!['allergy','allergyText','med','medText','goal'].includes(k)).map(k=>[k])]
  for(const group of groups){
    const goalGroup=group.includes('goal')||group.includes('goal2')
    const source=goalGroup?prior?.g:prior?.c, previous=goalGroup?a.bg:a.bc
    if(a.e.origin_known && (source?.id??null)===(previous?.id??null))continue
    if(!a.e.origin_known && !source)continue
    if(group.every(k=>same(values[k],remote[k])))continue
    const changed=group.some(k=>k==='goalstate'?values[k]!==null:!same(values[k],baseline[k]))
    const incoming=group.some(k=>k!=='goalstate'&&!same(remote[k],baseline[k]))
    if(!a.e.origin_known||changed&&incoming){conflicts.push(...group);continue}
    if(!changed && incoming){
      for(const k of group)(rowValues(values))[k]=rowValues(remote)[k]
      if(group.includes('job'))jobLabel=source?.job_label as string|null??null
    }
  }
  return {values,conflicts,remote:conflicts.length?remote:null,jobLabel}
}
function actualDate(a:Row,scope:ClinicalScope){return dateAt(a.e?.session_at??a.starts_at,a.e?.zone??scope.zone)}
function sourceDate(r:Stored|null|undefined){return r?dateAt(r.session_at,r.zone):null}
function priorFor(rows:Row[],target:Row){
  const idx=rows.findIndex(r=>r.id===target.id)
  return rows.slice(0,idx).reverse().find(r=>r.e?.state==='FINALIZED')
}
type AddendumRow={ id:string; appointment_id:string; author_name:string; created_at:Date; reason:Buffer; text:Buffer }
async function addenda(tx:PoolClient,scope:ClinicalScope,patient:string,crypto:Crypto,appointment:string){
  const {rows}=await tx.query<AddendumRow>(`SELECT id,appointment_id,author_name,created_at,reason,text
    FROM clinical_addenda WHERE organization_id=$1 AND patient_id=$2 AND professional_id=$3 AND appointment_id=$4 ORDER BY created_at,id`,[...scopeArgs(scope,patient),appointment])
  const map=new Map<string,ClinicalVisit['addenda']>()
  for(const r of rows){
    const value={id:r.id,author:r.author_name,created_at:iso(r.created_at),
      reason:crypto.open(r.reason,aad(tableName.addendum,scope,patient,r.id,'reason'))!,
      text:crypto.open(r.text,aad(tableName.addendum,scope,patient,r.id,'text'))!}
    const records=map.get(r.appointment_id)??[];records.push(value);map.set(r.appointment_id,records)
  }
  return map
}
function project(a:Row,number:number|null,prior:Row|undefined,scope:ClinicalScope,patient:string,crypto:Crypto,now:Date,notes:ClinicalVisit['addenda']):ClinicalVisit{
  const canWrite=eligible(a,now)&&a.e?.state!=='FINALIZED', pending=!!confirmationPending(a,now)
  const state=a.e?.state??(canWrite?'UNRECORDED':'INELIGIBLE')
  const inheritedValues=inherited(a,prior,scope,patient,crypto,now)
  return {
    id:a.id,instant:iso(a.e?.session_at??a.starts_at),date:actualDate(a,scope),time:timeAt(a.e?.session_at??a.starts_at,a.e?.zone??scope.zone),number,status:state,
    version:versionOf(a,prior,scope,crypto),occurrence_version:occurrenceVersion(a,scope,crypto),appointment_revision:a.revision,can_write:canWrite,confirmation_pending:pending,
    conflict_fields:inheritedValues.conflicts,origin_values:inheritedValues.remote,job_label:inheritedValues.jobLabel,
    revision:a.e?.revision??0,author:a.e?.author_name??scope.name,professional_label:'Psicologia · CRP '+(a.e?.author_crp??scope.crp),
    values:inheritedValues.values,
    context_initial_date:null,
    context_date:sourceDate(a.e?.state==='FINALIZED'?a.c:a.e?(a.e.origin_context_id===prior?.c?.id?a.c:prior?.c??a.c):canWrite?prior?.c:null),
    goal_date:sourceDate(a.e?.state==='FINALIZED'?a.g:a.e?(a.e.origin_goal_id===prior?.g?.id?a.g:prior?.g??a.g):canWrite?prior?.g:null),
    finalized_at:a.e?.finalized_at?iso(a.e.finalized_at):null,
    addenda:notes,
  }
}
type SummaryRow = {id:string; instant:Date; starts_at:Date; ends_at:Date; zone:string|null; status:string;
  state:ClinicalVisit['status']|null; number:string|null; cursor_instant:string; type:ClinicalValues['type']; kg:string|null; cm:string|null;
  sleep:string|null;wake:number|null;stress:number|null;well:number|null}
const historySQL=`WITH history AS (
 SELECT a.id,a.starts_at,a.ends_at,a.status,coalesce(e.session_at,a.starts_at) instant,to_char(coalesce(e.session_at,a.starts_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') cursor_instant,e.zone,e.state,e.type,
 e.kg,e.cm,e.sleep,e.wake,e.stress,e.well,
 CASE WHEN a.status='completed' OR e.state='FINALIZED' THEN
   count(*) FILTER(WHERE a.status='completed' OR e.state='FINALIZED') OVER(
     ORDER BY coalesce(e.session_at,a.starts_at),a.id ROWS UNBOUNDED PRECEDING) END AS number
 FROM appointments a LEFT JOIN clinical_evolutions e ON e.id=a.id
 WHERE a.psychologist_id=$1 AND a.patient_id=$2 AND a.professional_id=$3
)`
function summary(r:SummaryRow,scope:ClinicalScope,now:Date):ClinicalSummary {
  return {id:r.id,instant:iso(r.instant),date:dateAt(r.instant,r.zone??scope.zone),time:timeAt(r.instant,r.zone??scope.zone),
    number:r.number===null?null:Number(r.number),
    status:r.state??(r.starts_at<=now&&(r.status==='completed'||r.status==='scheduled'&&r.ends_at>=now)?'UNRECORDED':'INELIGIBLE'),
    type:r.type,measures:{kg:r.kg===null?null:Number(r.kg),cm:r.cm===null?null:Number(r.cm),sleep:r.sleep===null?null:Number(r.sleep),wake:r.wake,stress:r.stress,well:r.well}}
}
async function stamp(tx:PoolClient,scope:ClinicalScope,p:Patient,crypto:Crypto,now:Date){
  // Only metadata is transferred/decrypted neither here nor by periodic revalidation.
  const {rows:[r]}=await tx.query(`SELECT
   md5(coalesce(string_agg(concat_ws('|',a.id,a.starts_at,a.ends_at,a.status,a.revision,e.revision,e.context_id,e.goal_id,
       (a.starts_at<=$4 AND a.ends_at>=$4)::text),',' ORDER BY a.id),'')) AS records,
   (SELECT md5(coalesce(string_agg(id::text,',' ORDER BY id),'')) FROM clinical_addenda WHERE organization_id=$1 AND patient_id=$2 AND professional_id=$3) AS notes,
   (SELECT md5(string_agg(concat_ws('|',id,label,active),',' ORDER BY id)) FROM clinical_occupations) AS catalog
   FROM appointments a LEFT JOIN clinical_evolutions e ON e.id=a.id
   WHERE a.psychologist_id=$1 AND a.patient_id=$2 AND a.professional_id=$3`,[...scopeArgs(scope,p.id),now])
  return crypto.hash([r,p,scope.zone,scope.name,scope.crp,dateAt(now,scope.zone)])
}
async function resultVisit(tx:PoolClient,scope:ClinicalScope,patient:string,appointment:string,crypto:Crypto,now:Date):Promise<ClinicalVisit|Failure>{
  const rows=await appointments(tx,scope,patient,appointment),index=rows.findIndex(a=>a.id===appointment)
  if(index<0)return failure(404)
  const notes=await addenda(tx,scope,patient,crypto,appointment)
  const {rows:[rank]}=await tx.query<{number:string|null}>(historySQL+'SELECT number FROM history WHERE id=$4',[...scopeArgs(scope,patient),appointment])
  const result=project(rows[index],rank.number===null?null:Number(rank.number),priorFor(rows,rows[index]),scope,patient,crypto,now,notes.get(appointment)??[])
  if(result.context_date){
    const {rows:[first]}=await tx.query<{date:string|null}>(`SELECT (c.session_at AT TIME ZONE c.zone)::date::text date
      FROM clinical_evolutions e JOIN clinical_anamneses c ON c.organization_id=e.organization_id AND c.patient_id=e.patient_id AND c.professional_id=e.professional_id AND c.id=e.context_id
      WHERE e.organization_id=$1 AND e.patient_id=$2 AND e.professional_id=$3 AND e.session_at<=$4
      ORDER BY c.session_at,c.id LIMIT 1`,[...scopeArgs(scope,patient),result.instant])
    result.context_initial_date=first?.date??result.context_date
  }
  const checked=clinicalVisitOutput.safeParse(result)
  if(!checked.success)throw new Error('Projeção clínica inválida.')
  return checked.data as ClinicalVisit
}
async function snapshot(tx:PoolClient,scope:ClinicalScope,patient:string,a:Row,previous:Stored|null|undefined,values:ClinicalValues,fs:readonly Field[],kind:'context'|'goals',crypto:Crypto,now:Date,jobLabel:string|null=null){
  const table=tableName[kind]
  if(previous&&same(decode(previous,fs,crypto,table,scope,patient),pick(values,fs))&&(kind!=='context'||previous.job_label===jobLabel))return previous.id
  const id=randomUUID()
  const keys=['id','organization_id','patient_id','professional_id','appointment_id','session_at','zone','author_name','author_crp','recorded_at',...names(fs)]
  const args=[id,...scopeArgs(scope,patient),a.id,a.e?.session_at??a.starts_exact,a.e?.zone??scope.zone,a.e?.author_name??scope.name,a.e?.author_crp??scope.crp,now,...serialize(values,fs,crypto,table,scope,patient,id)]
  if(kind==='context'){keys.push('job_label');args.push(jobLabel)}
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
  const rows=await appointments(tx,scope,patient,appointment), index=rows.findIndex(a=>a.id===appointment)
  if(index<0)return failure(404)
  const a=rows[index]
  await tx.query('SELECT id FROM appointments WHERE psychologist_id=$1 AND patient_id=$2 AND professional_id=$3 AND id=$4 FOR SHARE',[...scopeArgs(scope,patient),appointment])
  const hash=crypto.hash([operation,data.revision,data.version,data.reviewed??false,data.values])
  const old=await replay(tx,scope,patient,appointment,data.request_id,operation,hash)
  if(isFailure(old))return old
  if(old)return a.e?.revision===old.revision?resultVisit(tx,scope,patient,appointment,crypto,now):failure(409,conflict())
  const prior=priorFor(rows,a)
  if(confirmationPending(a,now))return failure(409,{message:'Confirme a realização antes de continuar.',code:'confirmation_pending'})
  if(!eligible(a,now)||a.e?.state==='FINALIZED'||(a.e?.revision??0)!==data.revision||versionOf(a,prior,scope,crypto)!==data.version)return failure(409,conflict())
  const inheritedValues=inherited(a,prior,scope,patient,crypto,now)
  if(inheritedValues.conflicts.length&&!data.reviewed)return failure(409,conflict())
  const date=dateAt(a.e?.session_at??a.starts_at,a.e?.zone??scope.zone)
  const values=clinicalValuesSchema.parse(data.values)
  const errors=operation==='FINALIZE'?clinicalFinalErrors(values,date):clinicalConsistencyErrors(values,date)
  let jobLabel:string|null=null
  if(values.job){
    if(values.job===inheritedValues.values.job&&inheritedValues.jobLabel)jobLabel=inheritedValues.jobLabel
    else if(inheritedValues.conflicts.includes('job')&&values.job===prior?.c?.job&&prior?.c?.job_label)jobLabel=String(prior.c.job_label)
    else {
      const {rows:[job]}=await tx.query<{label:string}>('SELECT label FROM clinical_occupations WHERE id=$1 AND active FOR SHARE',[values.job])
      if(!job)errors.job='Escolha uma ocupação disponível.'
      else jobLabel=job.label
    }
  }
  if(Object.keys(errors).length)return failure(400,{message:'Revise os campos.',fields:Object.fromEntries(Object.entries(errors).map(([k,v])=>[k,[v]]))})
  const contextId=await snapshot(tx,scope,patient,a,a.e?a.c:prior?.c,values,context,'context',crypto,now,jobLabel)
  const goalId=await snapshot(tx,scope,patient,a,a.e?a.g:prior?.g,values,goals,'goals',crypto,now)
  const revision=data.revision+1,state=operation==='FINALIZE'?'FINALIZED':'DRAFT'
  const keys=['id','organization_id','patient_id','professional_id','session_at','zone','author_name','author_crp','state','revision','created_at','updated_at','finalized_at','context_id','goal_id','origin_known','origin_context_id','origin_goal_id',...names(session)]
  const args=[appointment,...scopeArgs(scope,patient),a.e?.session_at??a.starts_exact,a.e?.zone??scope.zone,a.e?.author_name??scope.name,a.e?.author_crp??scope.crp,state,revision,now,now,state==='FINALIZED'?now:null,contextId,goalId,true,prior?.c?.id??null,prior?.g?.id??null,...serialize(values,session,crypto,tableName.session,scope,patient,appointment)]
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
    const {patientId}=params.parse(req.params),{appointment_id,cursor}=selection.parse(req.query)
    return scoped(db,req,reply,'READ',patientId,appointment_id??null,zone,clock,syntheticAdmission,async(tx,scope,p)=>{
      const now=clock(),readStamp=await stamp(tx,scope,p,crypto,now),args=scopeArgs(scope,p.id),context={scope:scope.org,actor:scope.actor,patient:p.id,kind:'clinical-history'}
      const key=readCursor(req.cookies.psique!,context,cursor)
      const {rows:[meta]}=await tx.query(`SELECT count(*)::int total,
        (array_agg(a.id ORDER BY coalesce(e.session_at,a.starts_at) DESC,a.id DESC)
          FILTER(WHERE e.state='DRAFT' OR e.state='FINALIZED' OR a.starts_at<=$4 AND (a.status='completed' OR a.status='scheduled' AND a.ends_at>=$4)))[1] last,
        count(*) FILTER(WHERE a.status='scheduled' AND a.starts_at<=$4 AND a.ends_at>=$4)::int ongoing,
        (array_agg(a.id ORDER BY a.starts_at DESC,a.id DESC)
          FILTER(WHERE a.status='scheduled' AND a.starts_at<=$4 AND a.ends_at>=$4))[1] current
        FROM appointments a LEFT JOIN clinical_evolutions e ON e.id=a.id
        WHERE a.psychologist_id=$1 AND a.patient_id=$2 AND a.professional_id=$3`,[...args,now])
      const current=meta.ongoing===1?meta.current:meta.ongoing>1?null:meta.last
      const selected=appointment_id??current??null
      const {rows:page}=await tx.query<SummaryRow>(historySQL+`SELECT * FROM history
        WHERE ($4::timestamptz IS NULL OR (instant,id)<($4::timestamptz,$5::uuid))
        ORDER BY instant DESC,id DESC LIMIT 51`,[...args,key?.order??null,key?.id??null])
      const history=page.slice(0,50).map(r=>summary(r,scope,now))
      const last=page[49],next=page.length>50?pageCursor(req.cookies.psique!,context,{id:last.id,order:last.cursor_instant}):null
      const {rows:indicators}=await tx.query<SummaryRow>(historySQL+'SELECT * FROM history WHERE state IS NOT NULL ORDER BY instant DESC,id DESC',args)
      const visits:ClinicalVisit[]=[]
      if(selected){const detail=await resultVisit(tx,scope,p.id,selected,crypto,now);if(isFailure(detail))return detail;visits.push(detail)}
      const {rows:occupations}=await tx.query<{id:string,label:string,active:boolean}>('SELECT id,label,active FROM clinical_occupations ORDER BY label,id')
      const data:ClinicalRecordData={patient:{...p,number:p.id.slice(0,8).toUpperCase()},professional:{id:scope.actor,name:scope.name},
        zone:scope.zone,today:dateAt(now,scope.zone),selected_id:selected,current_id:current??null,visits,occupations,
        history,history_total:meta.total,history_next:next,indicators:indicators.map(r=>summary(r,scope,now)),stamp:readStamp}
      const checked=clinicalRecordOutput.safeParse(data)
      if(!checked.success)throw new Error('Projeção clínica inválida.')
      return checked.data
    })
  })
  app.get('/api/clinical-records/:patientId/status',limits,async(req,reply)=>{
    const {patientId}=params.parse(req.params);emptyQuery.parse(req.query)
    return scoped(db,req,reply,'READ',patientId,null,zone,clock,syntheticAdmission,async(tx,scope,p)=>
      clinicalStatusOutput.parse({stamp:await stamp(tx,scope,p,crypto,clock())}))
  })
  app.get('/api/clinical-records/:patientId/visits/:appointmentId',limits,async(req,reply)=>{
    const {patientId,appointmentId}=visitParams.parse(req.params);emptyQuery.parse(req.query)
    return scoped(db,req,reply,'READ',patientId,appointmentId,zone,clock,syntheticAdmission,(tx,scope,p)=>
      resultVisit(tx,scope,p.id,appointmentId,crypto,clock()))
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
