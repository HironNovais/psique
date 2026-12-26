import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { database, initialize, assertSchemaReady } from '../server/db.ts'
import { fixture, seedOffice, seedMember, seedSession } from './fixture.ts'
import { tokenHash } from '../server/auth.ts'
import {
  clinicalDocuments, clinicalValuesSchema, emptyClinicalValues, clinicalFinalErrors,
  type ClinicalDocument, type ClinicalValues, type ClinicalVisit, type ClinicalRecordData,
} from '../clinical-contract.ts'

const today = '2032-03-03'
const clock = () => new Date(today + 'T18:00:00Z')
const secret = () => randomBytes(24).toString('hex')
const marker = 'SINTETICO-CLINICO-EXCLUSIVO-4937'
const complete = (partial: Partial<ClinicalValues> = {}): ClinicalValues => ({
  ...emptyClinicalValues(), type: 'INITIAL', mode: 'IN_PERSON', length: 50,
  demand: 'Motivo de teste fictício', goal: 'Objetivo fictício', response: marker,
  continue: 'MAINTAIN', ...partial,
})
const saved = (values: ClinicalValues, revision = 0, request_id = randomUUID(), version="0".repeat(64)) => ({ revision, request_id, version, values })

type Method = 'GET'|'POST'|'PUT'|'PATCH'|'DELETE'
async function setup(t: TestContext, enforceVerification = false) {
  const { app, db, admin, outbox } = await fixture(t, false, clock, null, null, undefined, {enforceVerification})
  const a = await seedOffice(db, 'clinical-a@example.test', '12/14901', 'Profissional fictício A')
  const b = await seedOffice(db, 'clinical-b@example.test', '12/14902', 'Profissional fictício B')
  const org = a.psychologist_id
  const colleague = await seedMember(db,org,'professional','clinical-pro@example.test',secret())
  await db.query("UPDATE professional_profiles SET activity='psychology',crp='12/14903' WHERE organization_id=$1 AND account_id=$2",[org,colleague.id])
  const secretary = await seedMember(db,org,'secretary','clinical-secretary@example.test',secret())
  const manager = await seedMember(db,org,'manager','clinical-manager@example.test',secret())
  const otherActivity = await seedMember(db,org,'professional','clinical-other@example.test',secret())
  const rootId = (await db.query('SELECT id FROM accounts WHERE email=$1',[admin.email])).rows[0].id as string
  const sessions = {a:secret(),b:secret(),pro:secret(),secretary:secret(),manager:secret(),other:secret(),root:secret(),portal:secret()}
  for (const [id,k] of [[a.id,sessions.a],[b.id,sessions.b],[colleague.id,sessions.pro],[secretary.id,sessions.secretary],[manager.id,sessions.manager],[otherActivity.id,sessions.other],[rootId,sessions.root]]) await seedSession(db,k,id)
  const patient = async (org:string,pro:string,email:string) => (await db.query(
    "INSERT INTO patients(psychologist_id,professional_id,name,email,frequency,portal_password) VALUES($1,$2,'Paciente fictício',$3,'weekly','fixture') RETURNING id",
    [org,pro,email],
  )).rows[0].id as string
  const own = await patient(org,a.id,'clinical-p@example.test')
  const anotherOwn = await patient(org,a.id,'clinical-empty@example.test')
  const assigned = await patient(org,colleague.id,'clinical-p2@example.test')
  const foreign = await patient(b.psychologist_id,b.id,'clinical-p3@example.test')
  const notPsychology = await patient(org,otherActivity.id,'clinical-p4@example.test')
  await db.query('INSERT INTO patient_sessions VALUES($1,$2,$3,0,0,now()+interval \'1 hour\')',[tokenHash(sessions.portal),org,own])
  const appointment = async (org:string,pro:string,id:string,start:string,status='completed') => (await db.query(
    "INSERT INTO appointments(psychologist_id,professional_id,patient_id,starts_at,ends_at,mode,status) VALUES($1,$2,$3,$4::timestamptz,$4::timestamptz+interval '50 minutes','in_person',$5) RETURNING id",
    [org,pro,id,start,status],
  )).rows[0].id as string
  const first = await appointment(org,a.id,own,'2032-03-01T12:00Z')
  // Dois atendimentos com a mesma data civil não se tornam um só registro.
  const next = await appointment(org,a.id,own,'2032-03-03T12:00Z')
  const current = await appointment(org,a.id,own,'2032-03-03T14:00Z')
  const cancelled = await appointment(org,a.id,own,'2032-03-02T13:00Z','cancelled')
  const future = await appointment(org,a.id,own,'2032-03-10T12:00Z','scheduled')
  const unperformed = await appointment(org,a.id,own,'2032-03-02T16:00Z','scheduled')
  const other = await appointment(org,colleague.id,assigned,'2032-03-01T12:00Z')
  const third = await appointment(b.psychologist_id,b.id,foreign,'2032-03-01T12:00Z')
  const nonClinical = await appointment(org,otherActivity.id,notPsychology,'2032-03-01T12:00Z')
  const base = (id = own) => 'clinical-records/' + id
  const route = (id = current, p = own) => base(p) + '/' + id
  function call(path:string, token=sessions.a, payload?:object, method:Method=payload?'POST':'GET',portal=false) {
    return app.inject({url:'/api/'+path,method,payload,headers:{'x-psique':'1'},cookies:portal?{psique_patient:token}:{psique:token}})
  }
  async function ok<T = any>(pending: ReturnType<typeof call>, statuses=[200,201]):Promise<T> {
    const r=await pending; assert.ok(statuses.includes(r.statusCode),`esperado ${statuses}, obtido ${r.statusCode}: ${r.body}`)
    return r.json()
  }
  async function reject(pending:PromiseLike<Awaited<ReturnType<typeof call>>>,statuses=[400,409,422]){
    const r=await pending; assert.ok(statuses.includes(r.statusCode),`esperado recusa ${statuses}, obtido ${r.statusCode}: ${r.body}`)
    assert.doesNotMatch(r.body,new RegExp(marker),'erro não pode reproduzir narrativa da consulta')
    return r
  }
  const get = (id:string|null = current, token=sessions.a, p=own)=>ok<ClinicalRecordData>(call(base(p)+(id?'?appointment_id='+id:''),token),[200])
  const save = async (id:string, values:ClinicalValues, revision=0, requestId=randomUUID(), token=sessions.a, p=own) => ok<ClinicalVisit>(call(route(id,p),token,saved(values,revision,requestId,find(await get(id,token,p),id).version),'PUT'))
  const finalize = async (id:string, values:ClinicalValues, revision=0, requestId=randomUUID(), token=sessions.a,p=own) => ok<ClinicalVisit>(call(route(id,p)+'/finalize',token,saved(values,revision,requestId,find(await get(id,token,p),id).version)))
  const find = (d:ClinicalRecordData,id:string) => {const v=d.visits.find(v=>v.id===id);assert.ok(v,'Consulta ausente no histórico: '+id);return v}
  return {app,db,admin,outbox,a,b,org,colleague,otherActivity,rootId,sessions,own,anotherOwn,assigned,foreign,notPsychology,first,next,current,cancelled,future,unperformed,other,third,nonClinical,base,route,call,ok,reject,get,save,finalize,find}
}

test('Equipe adicional mantém o prontuário de cada profissional isolado na mesma ficha', async t => {
  const f = await setup(t)
  const team = 'care/patients/' + f.own + '/team'
  const member = { professional_id: f.colleague.id, active: true, revision: 0 }
  await f.reject(f.call(f.base(), f.sessions.pro), [404])
  await f.ok(f.call(team, f.sessions.a, member, 'PUT'))
  const visit = (await f.db.query(
    `INSERT INTO appointments(psychologist_id,professional_id,patient_id,starts_at,ends_at,mode,status)
     VALUES ($1,$2,$3,'2032-03-02T12:00Z','2032-03-02T12:50Z','in_person','completed') RETURNING id`,
    [f.org, f.colleague.id, f.own],
  )).rows[0].id as string
  const colleagueNote = 'Relato exclusivo do segundo profissional'
  await f.save(f.current, complete())
  await f.save(visit, complete({response: colleagueNote}), 0, randomUUID(), f.sessions.pro)
  const primary = await f.get()
  const additional = await f.get(visit, f.sessions.pro)
  assert.equal(f.find(primary, f.current).values.response, marker)
  assert.equal(f.find(additional, visit).values.response, colleagueNote)
  assert.equal(primary.visits.some(v => v.id === visit), false)
  assert.deepEqual(additional.visits.map(v => v.id), [visit])
  assert.ok(!JSON.stringify(primary).includes(colleagueNote))
  assert.ok(!JSON.stringify(additional).includes(marker))
  await f.reject(f.call(f.base() + '?appointment_id=' + f.current, f.sessions.pro), [404])
  await f.reject(f.call(f.base() + '?appointment_id=' + visit, f.sessions.a), [404])
  await f.ok(f.call(team, f.sessions.a, {...member, active: false, revision: 1}, 'PUT'))
  await f.reject(f.call(f.base(), f.sessions.pro), [404])
  assert.equal((await f.db.query('SELECT id FROM clinical_evolutions WHERE patient_id=$1', [f.own])).rowCount, 2)
  assert.equal(f.find(await f.get(), f.current).values.response, marker)
})

// Exercita também o contrato puro; os mesmos códigos são trabalhados abaixo
// pelas rotas autenticadas sobre um esquema PostgreSQL descartável.
test('Contrato do prontuário distingue ausências, negativas, zero, sete subconjuntos e condicionais',()=>{
  const zero=complete({sleep:0,wake:0,stress:0,worry:0,rest:0,well:0,kg:null,cm:null})
  assert.deepEqual(clinicalValuesSchema.parse(zero),zero)
  assert.deepEqual(clinicalFinalErrors(zero,today),{})
  const types=clinicalDocuments.map(d=>d.code)
  const subsets: (ClinicalDocument[]|null)[] = [null,[]]
  for(let mask=1;mask<8;mask++) subsets.push(types.filter((_,i)=>mask&(1<<i)))
  for(const docs of subsets) assert.deepEqual(clinicalValuesSchema.parse({...zero,doc:docs?.slice().reverse()??null}).doc,docs)
  for(const bad of [
    {...zero,doc:['DECLARATION','DECLARATION']},{...zero,doc:['NONE']},{...zero,doc:['NONE','ATTESTATION']},
    {...zero,doc:['inventado']},{...zero,sleep:-1},{...zero,kg:0},{...zero,cm:301},{...zero,length:480.1},
    {...zero,wake:0.5},{...zero,stress:11},{...zero,stress:'0'},{...zero,kg:1.234},{...zero,nextdate:'2032-02-30'},
    {...zero,type:'Avaliação inicial'},{...zero,etapa:'IA'},{...zero,allergyText:'oculto'},
    {...zero,med:'NONE_REPORTED',medText:'oculto'},{...zero,continue:'MAINTAIN',outcome:'DISCHARGE'},
    {...zero,report:'a'.repeat(4001)},{...zero,report:'a\0b'},
  ]) assert.equal(clinicalValuesSchema.safeParse(bad).success,false)
  assert.ok(clinicalFinalErrors({...zero,allergy:'REPORTED',allergyText:'  '},today).allergyText)
  assert.ok(clinicalFinalErrors({...zero,med:'REPORTED',medText:null},today).medText)
  assert.ok(clinicalFinalErrors({...zero,type:'CLOSING'},today).continue)
  assert.ok(clinicalFinalErrors({...zero,continue:'END'},today).outcome)
  assert.ok(clinicalFinalErrors({...zero,continue:'END',outcome:'DISCHARGE',nextdate:'2032-03-04'},today).nextdate)
  assert.ok(clinicalFinalErrors({...zero,reviewdate:'2032-03-02'},today).reviewdate)
})

test('Prontuário persiste rascunho, relatos independentes, documentos e valores zero sem campos arbitrários', async t=>{
  const f=await setup(t)
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM clinical_evolutions')).rows[0].n,0)
  const initial=f.find(await f.get(),f.current)
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM clinical_evolutions')).rows[0].n,0,'abrir não cria evolução')
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM clinical_anamneses')).rows[0].n,0,'abrir não cria versão')
  assert.equal(initial.status,'UNRECORDED'); assert.equal(initial.revision,0)
  assert.equal(initial.values.kg,null); assert.equal(initial.values.sleep,null);assert.equal(initial.values.doc,null)
  assert.ok(initial.values.allergy===null&&initial.values.med===null)
  assert.equal((await f.get(null,f.sessions.a,f.anotherOwn)).visits.length,0)
  let v=initial
  // Ambos os positivos surgem isolados e simultaneamente; estado explícito não significa silêncio.
  for(const partial of [
    {allergy:'REPORTED',allergyText:'Alergia fictícia',med:null,medText:null},
    {allergy:null,allergyText:null,med:'REPORTED',medText:'Medicamento fictício'},
    {allergy:'REPORTED',allergyText:'Alergia fictícia',med:'REPORTED',medText:'Medicamento fictício'},
    {allergy:'NONE_REPORTED',allergyText:null,med:'NOT_ASSESSED',medText:null},
  ] as const){
    const values=complete(partial)
    v=await f.save(f.current,values,v.revision)
    assert.equal(v.status,'DRAFT');assert.deepEqual(v.values,values)
    assert.deepEqual(f.find(await f.get(),f.current).values,values)
  }
  const all=clinicalDocuments.map(d=>d.code)
  const subsets: (ClinicalDocument[]|null)[]=[null,[]]
  for(let mask=1;mask<8;mask++)subsets.push(all.filter((_,i)=>mask&(1<<i)))
  for(const doc of subsets){
    const values={...complete({job:'TECHNOLOGY',sleep:0,wake:0,stress:0,well:0,doc})}
    const reverse=doc===null?null:doc.slice().reverse()
    const prior=v.revision
    v=await f.save(f.current,{...values,doc:reverse},prior)
    assert.ok(v.revision>prior);assert.equal(v.values.sleep,0);assert.equal(v.values.kg,null)
    assert.deepEqual(v.values.doc,doc);assert.deepEqual(f.find(await f.get(),f.current).values,values)
  }
  const before=v
  for(const invalid of [
    {...v.values,doc:['NONE']},{...v.values,doc:['REPORT','REPORT']}, {...v.values,doc:['NONE','REPORT']},
    {...v.values,allergy:'NONE_REPORTED',allergyText:marker},{...v.values,med:null,medText:marker},
    {...v.values,continue:'MAINTAIN',outcome:'DISCHARGE'},{...v.values,length:481}, {...v.values,kg:0},
    {...v.values,sleep:24.01},{...v.values,wake:1.5},{...v.values,stress:11},{...v.values,worry:'0'},
    {...v.values,job:'NONEXISTENT_FICTIONAL_OCCUPATION'}, {...v.values,type:'Inventado'},
    {...v.values,nextdate:'2032-02-30'}, {...v.values,nextdate:'2032-03-02'},
    {...v.values,allergy:'REPORTED',allergyText:'a'.repeat(1001)},
    {...v.values,response:'a'.repeat(4001)}, {...v.values,arbitrary:'forbidden'},
  ]) await f.reject(f.call(f.route(),f.sessions.a,{revision:before.revision,version:before.version,request_id:randomUUID(),values:invalid},'PUT'))
  await f.reject(f.call(f.route(),f.sessions.a,{...saved(before.values,before.revision,randomUUID(),before.version),author:f.colleague.id},'PUT'))
  assert.deepEqual(f.find(await f.get(),f.current).values,before.values)
  assert.equal(f.find(await f.get(),f.current).revision,before.revision)
  // Uma gravação que falha e a sua repetição não destroem o rascunho anterior.
  for(const bad of [
    {...before.values,response:' '},{...before.values,goal:null}, {...before.values,type:'CLOSING'},
    {...before.values,continue:'END'}, {...before.values,continue:'END',outcome:'DISCHARGE',reviewdate:'2032-03-04'},
    {...before.values,allergy:'REPORTED',allergyText:'  '},{...before.values,med:'REPORTED',medText:null},
  ]) await f.reject(f.call(f.route()+'/finalize',f.sessions.a,saved(bad as ClinicalValues,before.revision,randomUUID(),before.version)))
  assert.deepEqual(f.find(await f.get(),f.current).values,before.values)
  assert.equal(f.find(await f.get(),f.current).revision,before.revision)
  const finish=await f.finalize(f.current,{...before.values,goalstate:'ACHIEVED',continue:'MAINTAIN'},before.revision)
  assert.equal(finish.status,'FINALIZED');assert.equal(finish.values.continue,'MAINTAIN')
  assert.equal(finish.values.goalstate,'ACHIEVED'); assert.ok(finish.finalized_at)
  assert.equal((await f.db.query('SELECT status FROM appointments WHERE id=$1',[f.current])).rows[0].status,'completed')
})

test('Histórico por consulta, versões de anamnese/objetivos, adendo e preservação da autoria', async t=>{
  const f=await setup(t)
  const first=complete({job:'ANALYST_PROJECTS',goal:'Objetivo 1 fictício',goal2:'Complemento inicial',allergy:'REPORTED',allergyText:'Primeiro relato fictício',med:'NONE_REPORTED',kg:73.1,cm:168,sleep:7,wake:1,stress:4,well:7,doc:['DECLARATION','REPORT'],nextdate:'2032-03-03'})
  const initial=await f.get(f.first);assert.equal(initial.selected_id,f.first)
  const draft=await f.save(f.first,first)
  const historical=await f.finalize(f.first,first,draft.revision)
  const count=(await f.db.query('SELECT count(*)::int AS n FROM clinical_evolutions')).rows[0].n
  const data=await f.get(f.next)
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM clinical_evolutions')).rows[0].n,count)
  assert.equal(data.selected_id,f.next);assert.equal(data.patient.id,f.own);assert.equal(data.professional.id,f.a.id)
  const next=f.find(data,f.next)
  assert.equal(next.date,f.find(await f.get(f.current),f.current).date);assert.notEqual(next.time,f.find(await f.get(f.current),f.current).time);assert.notEqual(next.number,f.find(await f.get(f.current),f.current).number)
  for(const key of ['job','demand','goal','goal2','allergy','allergyText','med'] as const) assert.equal(next.values[key],first[key],key)
  for(const key of ['kg','cm','sleep','wake','stress','well','doc','report','response','nextdate','continue'] as const) assert.equal(next.values[key],null,key)
  assert.equal(next.context_date,historical.date);assert.equal(next.goal_date,historical.date)
  const changed={...next.values,type:'FOLLOW_UP',mode:'IN_PERSON',length:50,response:'Relato da segunda consulta fictícia',goal:'Objetivo 2 fictício',med:'REPORTED',medText:'Segundo relato fictício',continue:'MAINTAIN',kg:72.4,wake:0,sleep:0,stress:0,well:0,doc:[] } satisfies ClinicalValues
  const second=await f.save(f.next,changed,next.revision)
  const completed=await f.finalize(f.next,changed,second.revision)
  const after=await f.get(f.current)
  const now=f.find(after,f.current)
  assert.equal(now.values.goal,changed.goal);assert.equal(now.values.medText,changed.medText)
  assert.equal(now.values.kg,null);assert.equal(now.values.sleep,null);assert.equal(now.values.doc,null)
  assert.deepEqual(f.find(await f.get(f.first),f.first).values,historical.values)
  assert.deepEqual(f.find(await f.get(f.next),f.next).values,completed.values)
  const versions=(await f.db.query('SELECT id,context_id,goal_id FROM clinical_evolutions WHERE id=ANY($1::uuid[])',[ [f.first,f.next] ])).rows
  assert.equal(versions.length,2);assert.notEqual(versions[0].context_id,versions[1].context_id);assert.notEqual(versions[0].goal_id,versions[1].goal_id)
  await f.reject(f.call(f.route(f.first),f.sessions.a,saved({...first,kg:99},historical.revision,randomUUID(),historical.version),'PUT'),[400,403,409,422])
  await f.reject(f.call(f.route(f.first)+'/finalize',f.sessions.a,saved({...first,kg:99},historical.revision,randomUUID(),historical.version)),[400,403,409,422])
  const body={request_id:randomUUID(),reason:'Errata fictícia',text:'Complemento sintético sem alterar o original'}
  const added=await f.ok<ClinicalVisit>(f.call(f.route(f.first)+'/addenda',f.sessions.a,body))
  assert.deepEqual(added.values,historical.values);assert.equal(added.status,'FINALIZED');assert.equal(added.addenda.length,1)
  assert.equal(added.addenda[0].reason,body.reason);assert.equal(added.addenda[0].text,body.text);assert.ok(added.addenda[0].created_at);assert.equal(added.addenda[0].author,historical.author)
  const replay=await f.ok<ClinicalVisit>(f.call(f.route(f.first)+'/addenda',f.sessions.a,body))
  assert.deepEqual(replay.addenda,added.addenda)
  await f.reject(f.call(f.route(f.first)+'/addenda',f.sessions.a,{...body,text:'outra operação'}),[400,409,422])
  await f.reject(f.call(f.route(f.current)+'/addenda',f.sessions.a,{...body,request_id:randomUUID()}),[400,404,409,422])
  await f.reject(f.call(f.route(f.first)+'/addenda',f.sessions.a,{...body,request_id:randomUUID(),reason:'  '}),[400,422])
  const persisted=f.find(await f.get(f.first),f.first)
  assert.equal(persisted.addenda.length,1); assert.deepEqual(persisted.values,historical.values)
  // Defesa em profundidade: nem SQL direto pode reescrever o original, as
  // versões e o adendo. A fixture é titular do esquema descartável, não da produção.
  const snapshot=await f.db.query('SELECT response,context_id,goal_id FROM clinical_evolutions WHERE id=$1',[f.first])
  assert.ok(Buffer.isBuffer(snapshot.rows[0].response))
  assert.doesNotMatch(snapshot.rows[0].response.toString('utf8'),new RegExp(marker))
  const {context_id,goal_id}=snapshot.rows[0]
  const immutable={code:'23514'}
  for(const [query,args] of [
    ['UPDATE clinical_evolutions SET revision=revision+1 WHERE id=$1',[f.first]],
    ['DELETE FROM clinical_evolutions WHERE id=$1',[f.first]],
    ['UPDATE clinical_anamneses SET job=NULL WHERE id=$1',[context_id]],
    ['DELETE FROM clinical_anamneses WHERE id=$1',[context_id]],
    ['UPDATE clinical_goal_versions SET goal=NULL WHERE id=$1',[goal_id]],
    ['DELETE FROM clinical_goal_versions WHERE id=$1',[goal_id]],
    ['UPDATE clinical_addenda SET text=reason WHERE appointment_id=$1',[f.first]],
    ['DELETE FROM clinical_addenda WHERE appointment_id=$1',[f.first]],
    ['UPDATE clinical_audit SET result=result WHERE appointment_ref=$1',[f.first]],
    ['DELETE FROM clinical_audit WHERE appointment_ref=$1',[f.first]],
  ] as const) await assert.rejects(f.db.query(query,[...args]),immutable)
  await assert.rejects(f.db.query('TRUNCATE clinical_audit'),immutable)
  await assert.rejects(f.db.query('TRUNCATE clinical_evolutions,clinical_anamneses,clinical_goal_versions,clinical_addenda,clinical_requests'),immutable)
  const protectedRows=await f.db.query('SELECT response FROM clinical_evolutions WHERE id=$1',[f.first])
  assert.deepEqual(protectedRows.rows[0].response,snapshot.rows[0].response)
  for(const table of ['clinical_evolutions','clinical_anamneses','clinical_goal_versions','clinical_addenda','clinical_audit','clinical_requests']){
    const rows=await f.db.query('SELECT to_jsonb(x) AS row FROM '+table+' x')
    assert.doesNotMatch(JSON.stringify(rows.rows),new RegExp(marker))
  }
  const log=(await f.db.query('SELECT operation,result,actor_id,organization_id FROM clinical_audit WHERE appointment_ref=$1',[f.first])).rows
  for(const op of ['READ','SAVE','FINALIZE','ADDENDUM'])assert.ok(log.some(r=>r.operation===op&&r.result==='OK'&&r.actor_id===f.a.id&&r.organization_id===f.org),'auditoria ausente '+op)
  await f.db.query("UPDATE professional_profiles SET display_name='Nome profissional alterado' WHERE account_id=$1",[f.a.id])
  assert.equal(f.find(await f.get(f.first),f.first).author,historical.author,'não reler nome cadastral para autoria antiga')
  // Finalizar/registrar não cria, paga, ou encerra atendimento, e não apaga histórico.
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM appointments WHERE patient_id=$1',[f.own])).rows[0].n,6)
  await assert.rejects(f.db.query('DELETE FROM appointments WHERE id=$1',[f.first]))
  await assert.rejects(f.db.query('UPDATE patients SET professional_id=$1 WHERE id=$2',[f.colleague.id,f.own]),{code:'23514'})
  assert.deepEqual(f.find(await f.get(f.first),f.first).values,historical.values)
})

test('Duas abas concorrentes: conflito de versão, mesma chave idempotente e finalização única', async t=>{
  const f=await setup(t)
  const initial=complete({kg:72.4}),same=saved(initial,0,randomUUID(),f.find(await f.get(),f.current).version)
  const duplicate=await Promise.all([
    f.call(f.route(),f.sessions.a,same,'PUT'),f.call(f.route(),f.sessions.a,same,'PUT'),
  ])
  for(const r of duplicate) assert.ok([200,201].includes(r.statusCode),r.body)
  const v=duplicate[0].json() as ClinicalVisit
  assert.equal(duplicate[1].json().revision,v.revision)
  assert.deepEqual(f.find(await f.get(),f.current).values,initial)
  await f.reject(f.call(f.route(),f.sessions.a,{...same,values:{...initial,kg:88}},'PUT'),[400,409,422])
  const a=saved({...initial,kg:72.0},v.revision,randomUUID(),v.version),b=saved({...initial,kg:73.0},v.revision,randomUUID(),v.version)
  const race=await Promise.all([f.call(f.route(),f.sessions.a,a,'PUT'),f.call(f.route(),f.sessions.a,b,'PUT')])
  assert.equal(race.filter(r=>[200,201].includes(r.statusCode)).length,1,JSON.stringify(race.map(r=>r.statusCode)))
  assert.equal(race.filter(r=>r.statusCode===409).length,1)
  const accepted=race.find(r=>[200,201].includes(r.statusCode))!.json() as ClinicalVisit
  assert.deepEqual(f.find(await f.get(),f.current).values,accepted.values)
  const sameAgain=race[0].statusCode===409?b:a
  const replay=await f.ok<ClinicalVisit>(f.call(f.route(),f.sessions.a,sameAgain,'PUT'))
  assert.equal(replay.revision,accepted.revision)
  const finalRequest=saved(accepted.values,accepted.revision,randomUUID(),accepted.version)
  const finalRace=await Promise.all([f.call(f.route()+'/finalize',f.sessions.a,finalRequest),f.call(f.route()+'/finalize',f.sessions.a,finalRequest)])
  for(const r of finalRace) assert.ok([200,201].includes(r.statusCode),r.body)
  assert.equal(finalRace[0].json().revision,finalRace[1].json().revision)
  assert.equal(finalRace[0].json().finalized_at,finalRace[1].json().finalized_at)
  const terminal=f.find(await f.get(),f.current)
  assert.equal(terminal.status,'FINALIZED');assert.deepEqual(terminal.values,accepted.values)
  await f.reject(f.call(f.route()+'/finalize',f.sessions.a,saved(terminal.values,terminal.revision,randomUUID(),terminal.version)),[400,403,409,422])
  await f.reject(f.call(f.route(),f.sessions.a,saved({...terminal.values,kg:99},terminal.revision,randomUUID(),terminal.version),'PUT'),[400,403,409,422])
  assert.equal(f.find(await f.get(),f.current).revision,terminal.revision)
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM clinical_evolutions WHERE id=$1',[f.current])).rows[0].n,1)
  assert.equal((await f.db.query("SELECT count(*)::int AS n FROM clinical_requests WHERE appointment_id=$1 AND operation='FINALIZE'",[f.current])).rows[0].n,1)
})

test('Prontuário nega por padrão: outros papéis, outro profissional, tenant, paciente, consulta trocada e vínculo revogado', async t=>{
  const f=await setup(t)
  const values=complete({kg:70,doc:['REPORT']})
  const v=await f.save(f.current,values)
  const own=await f.finalize(f.current,values,v.revision)
  const colleague=await f.save(f.other,values,0,randomUUID(),f.sessions.pro,f.assigned)
  await f.finalize(f.other,values,colleague.revision,randomUUID(),f.sessions.pro,f.assigned)
  const denied=[401,403,404]
  const routes=[f.base(),f.base()+'?appointment_id='+f.current,f.base()+'/status',f.base()+'/visits/'+f.current]
  for(const actor of [f.sessions.b,f.sessions.pro,f.sessions.manager,f.sessions.secretary,f.sessions.root,f.sessions.other,'',secret()]){
    for(const path of routes) await f.reject(f.call(path,actor),denied)
    await f.reject(f.call(f.route(),actor,saved(values,own.revision,randomUUID(),own.version),'PUT'),denied)
    await f.reject(f.call(f.route()+'/finalize',actor,saved(values,own.revision,randomUUID(),own.version)),denied)
    await f.reject(f.call(f.route()+'/addenda',actor,{request_id:randomUUID(),reason:'fictício',text:marker}),denied)
  }
  await f.reject(f.call(f.base(f.assigned),f.sessions.a),denied)
  await f.reject(f.call(f.base(f.foreign),f.sessions.a),denied)
  await f.reject(f.call(f.base(f.notPsychology),f.sessions.other),denied)
  await f.reject(f.call(f.route(f.nonClinical,f.notPsychology),f.sessions.other,saved(values),'PUT'),denied)
  await f.reject(f.call(f.base()+'?appointment_id='+f.other,f.sessions.a),denied)
  for(const id of [f.other,f.third]){
    await f.reject(f.call(f.route(id),f.sessions.a,saved(values),'PUT'),denied)
    await f.reject(f.call(f.route(id)+'/finalize',f.sessions.a,saved(values)),denied)
  }
  for(const id of [f.cancelled,f.future,f.unperformed]){
    const version=f.find(await f.get(id),id).version
    await f.reject(f.call(f.route(id),f.sessions.a,saved(values,0,randomUUID(),version),'PUT'),[400,403,404,409,422])
    await f.reject(f.call(f.route(id)+'/finalize',f.sessions.a,saved(values,0,randomUUID(),version)),[400,403,404,409,422])
  }
  // Não há credencial profissional no portal operacional.
  await f.reject(f.call(f.base(),f.sessions.portal,undefined,'GET',true),denied)
  await f.reject(f.call(f.route(),f.sessions.portal,saved(values),'PUT',true),denied)
  // As respostas operacionais (inclusive para a organização titular) não carregam conteúdo clínico.
  const generic=[
    f.call('patients',f.sessions.a),f.call('patients/'+f.own,f.sessions.a),f.call('appointments',f.sessions.a),f.call('summary',f.sessions.a),
    f.call('patients/'+f.assigned+'?professional_id='+f.colleague.id,f.sessions.a),f.call('appointments?professional_id='+f.colleague.id,f.sessions.a),
    f.call('portal/summary',f.sessions.portal,undefined,'GET',true),f.call('portal/profile',f.sessions.portal,undefined,'GET',true),
  ]
  for(const r of await Promise.all(generic)){
    assert.equal(r.statusCode,200,r.body)
    assert.doesNotMatch(r.body,new RegExp(marker));
    assert.doesNotMatch(r.body,/"(?:allergyText|medText|goalstate|addenda|finalized_at)"\s*:/)
  }
  const privateResponse=await f.call(f.base(),f.sessions.a)
  assert.equal(privateResponse.statusCode,200,privateResponse.body)
  assert.match(String(privateResponse.headers['cache-control']),/no-store/)
  await f.db.query('UPDATE memberships SET active=false WHERE organization_id=$1 AND account_id=$2',[f.org,f.colleague.id])
  await f.reject(f.call(f.base(f.assigned),f.sessions.pro),denied)
  await f.db.query('UPDATE memberships SET active=true WHERE organization_id=$1 AND account_id=$2',[f.org,f.colleague.id])
  await f.reject(f.call(f.base(f.assigned),f.sessions.pro),denied)
  const fresh=secret();await seedSession(f.db,fresh,f.colleague.id)
  const authorized=f.find(await f.get(f.other,fresh,f.assigned),f.other)
  assert.equal(authorized.status,'FINALIZED');assert.deepEqual(authorized.values,values)
  await f.reject(f.call(f.base(f.assigned),f.sessions.a),denied)
  const audit=(await f.db.query("SELECT organization_id,actor_id,patient_ref,appointment_ref,result FROM clinical_audit WHERE result='DENIED'")).rows
  assert.ok(audit.length>0)
  assert.ok(audit.some(r=>r.actor_id===f.b.id&&r.organization_id===f.b.psychologist_id&&r.patient_ref===null),'auditoria não referencia paciente de outro tenant')
})

test('Habilitação clínica conferida em modo real: revisão pendente, aprovação e perda de verificação', async t=>{
  const f=await setup(t,true)
  await f.reject(f.call(f.base(),f.sessions.a),[403])
  await f.reject(f.call(f.route(),f.sessions.a,saved(complete()),'PUT'),[403])
  await f.db.query('UPDATE accounts SET email_verified_at=$1 WHERE id=$2',[clock(),f.a.id])
  const snap=(v:any)=>({version:v.version,identity_revision:v.identity_revision,membership_revision:v.membership_revision})
  const initial=await f.ok(f.call('profile/verification',f.sessions.a))
  await f.ok(f.call('profile/verification',f.sessions.a,snap(initial)))
  const pending=await f.ok(f.call('profile/verification',f.sessions.a))
  assert.equal(pending.state,'pending')
  await f.reject(f.call(f.base(),f.sessions.a),[403])
  // Aprovação legítima pelo administrador, diferente de possuir papel de titular.
  await f.ok(f.call('admin/professional-verifications/'+f.a.id+'/review',f.sessions.root,{
    ...snap(pending),registry:'active',identity:'confirmed',source_state:'available',password:f.admin.password,
  }))
  const approved=await f.ok(f.call('profile/verification',f.sessions.a))
  assert.equal(approved.can_admit,true)
  const before=await f.save(f.current,complete())
  // Alterar identidade profissional invalida revisões anteriores.
  await f.db.query('UPDATE accounts SET identity_revision=identity_revision+1 WHERE id=$1',[f.a.id])
  const after=await f.ok(f.call('profile/verification',f.sessions.a))
  assert.equal(after.can_admit,false)
  await f.reject(f.call(f.base(),f.sessions.a),[401,403])
  await f.reject(f.call(f.route(),f.sessions.a,saved(complete({kg:80}),before.revision),'PUT'),[401,403])
  const persisted=(await f.db.query('SELECT state,revision FROM clinical_evolutions WHERE id=$1',[f.current])).rows[0]
  assert.deepEqual(persisted,{state:'DRAFT',revision:before.revision})
})

test('Revogação enquanto a gravação aguarda lock: releitura do vínculo e nenhuma evolução parcial', async t=>{
  const f=await setup(t)
  const version=f.find(await f.get(f.other,f.sessions.pro,f.assigned),f.other).version
  const tx=await f.db.connect()
  let response:Promise<Awaited<ReturnType<typeof f.call>>>|undefined
  try{
    await tx.query('BEGIN')
    const pid=(await tx.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    await tx.query('SELECT id FROM organizations WHERE id=$1 FOR UPDATE',[f.org])
    response=Promise.resolve(f.call(f.route(f.other,f.assigned),f.sessions.pro,saved(complete(),0,randomUUID(),version),'PUT'))
    const start=Date.now()
    let waiting=false
    while(Date.now()-start<5000){
      waiting=(await tx.query('SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1::int=ANY(pg_blocking_pids(pid))) AS waiting',[pid])).rows[0].waiting
      if(waiting)break
      await new Promise(r=>setTimeout(r,15))
    }
    assert.equal(waiting,true,'a requisição concorrente deve aguardar o vínculo protegido')
    await tx.query('UPDATE memberships SET active=false WHERE organization_id=$1 AND account_id=$2',[f.org,f.colleague.id])
    await tx.query('COMMIT')
    await f.reject(response,[401,403])
    for(const [table,key] of [['clinical_evolutions','id'],['clinical_anamneses','appointment_id'],['clinical_goal_versions','appointment_id'],['clinical_requests','appointment_id']]){
      assert.equal((await f.db.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${key}=$1`,[f.other])).rows[0].n,0)
    }
  }finally{
    await tx.query('ROLLBACK').catch(()=>{});tx.release();await response?.catch(()=>{})
  }
})


test('Migração 12 para prontuário preserva pacientes, agenda, autoria preexistente e ledger',async t=>{
  const schema='clinical_migration_'+randomBytes(8).toString('hex')
  const db=database('-c search_path='+schema)
  await db.query('CREATE SCHEMA '+schema)
  t.after(async()=>{try{await db.query('DROP SCHEMA '+schema+' CASCADE')}finally{await db.end()}})
  // Reconstruir o formato exato da versão publicada anterior. O ledger nasce
  // aqui, sem truncar ou desproteger um ledger de instalação existente.
  const migrations=(await readdir(new URL('../server/migrations/',import.meta.url)))
    .filter(f=>/^00(?:0[2-9]|1[0-2])_.*\.sql$/.test(f)).sort()
  assert.equal(migrations.length,11)
  const priorSql=await Promise.all([readFile(new URL('../server/schema.sql',import.meta.url),'utf8'),...migrations.map(f=>readFile(new URL('../server/migrations/'+f,import.meta.url),'utf8'))])
  const tx=await db.connect()
  try{
    await tx.query('BEGIN')
    await tx.query(`CREATE TABLE psique_schema_migrations (version integer PRIMARY KEY CHECK(version>0),sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),applied_at timestamptz NOT NULL DEFAULT clock_timestamp())`)
    await tx.query(`CREATE FUNCTION psique_protect_schema_migrations() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Histórico de migração imutável' USING ERRCODE='23514'; END $$`)
    await tx.query(`CREATE TRIGGER psique_protect_schema_migrations BEFORE UPDATE OR DELETE OR TRUNCATE ON psique_schema_migrations FOR EACH STATEMENT EXECUTE FUNCTION psique_protect_schema_migrations()`)
    for(let i=0;i<priorSql.length;i++){
      const sql=priorSql[i].replace(/\r\n/g,'\n')
      await tx.query(sql)
      await tx.query('INSERT INTO psique_schema_migrations(version,sha256) VALUES($1,$2)',[i+1,createHash('sha256').update(sql,'utf8').digest('hex')])
    }
    await tx.query('COMMIT')
  }finally{await tx.query('ROLLBACK').catch(()=>{});tx.release()}
  const owner=await seedOffice(db,'clinical-migrate-a@example.test','12/14909')
  const member=await seedMember(db,owner.psychologist_id,'professional','clinical-migrate-b@example.test',secret())
  const p=(await db.query("INSERT INTO patients(psychologist_id,professional_id,name,email,frequency) VALUES($1,$2,'Paciente migrado fictício','clinical-migrate-p@example.test','weekly') RETURNING id",[owner.psychologist_id,member.id])).rows[0].id
  await db.query("INSERT INTO appointments(psychologist_id,professional_id,patient_id,starts_at,ends_at,mode,status) VALUES($1,$2,$3,'2032-03-01T12:00Z','2032-03-01T12:50Z','online','completed')",[owner.psychologist_id,member.id,p])
  const snapshot=async()=>Promise.all(['patients','appointments','memberships','professional_profiles'].map(async tab=>(await db.query("SELECT to_jsonb(x) - 'portal_account_id' AS row FROM "+tab+" x ORDER BY to_jsonb(x)::text")).rows))
  const before=await snapshot()
  const ledger=(await db.query('SELECT * FROM psique_schema_migrations ORDER BY version')).rows
  assert.equal(ledger.length,12);await assert.rejects(assertSchemaReady(db))
  await initialize(db);await assertSchemaReady(db)
  assert.deepEqual(await snapshot(),before)
  const after=(await db.query('SELECT * FROM psique_schema_migrations ORDER BY version')).rows
  assert.deepEqual(after.slice(0,12),ledger)
  assert.deepEqual(after.slice(12).map(row=>row.version),[13,14,15,16,17,18])
  assert.equal((await db.query('SELECT portal_account_id FROM patients WHERE id=$1',[p])).rows[0].portal_account_id,null)
  assert.deepEqual((await db.query(
    'SELECT organization_id,professional_id,active FROM patient_professionals WHERE patient_id=$1',[p],
  )).rows,[{organization_id:owner.psychologist_id,professional_id:member.id,active:true}])
  for(const table of ['clinical_evolutions','clinical_anamneses','clinical_goal_versions','clinical_addenda','clinical_audit','clinical_requests'])assert.equal((await db.query('SELECT count(*)::int AS n FROM '+table)).rows[0].n,0)
  await initialize(db);assert.deepEqual((await db.query('SELECT * FROM psique_schema_migrations ORDER BY version')).rows,after)
  assert.deepEqual(await snapshot(),before)
})

test('Migração 13→14 conserva registros, rótulo legado, autoria e bytes protegidos, sem reescrever evolução',async t=>{
  const schema='clinical_legacy_'+randomBytes(8).toString('hex')
  const db=database('-c search_path='+schema)
  await db.query('CREATE SCHEMA '+schema)
  t.after(async()=>{try{await db.query('DROP SCHEMA '+schema+' CASCADE')}finally{await db.end()}})
  const migrations=(await readdir(new URL('../server/migrations/',import.meta.url))).filter(f=>/^00(?:0[2-9]|1[0-3])_.*\.sql$/.test(f)).sort()
  const sqls=await Promise.all([readFile(new URL('../server/schema.sql',import.meta.url),'utf8'),...migrations.map(f=>readFile(new URL('../server/migrations/'+f,import.meta.url),'utf8'))])
  const tx=await db.connect()
  try{
    await tx.query('BEGIN')
    await tx.query(`CREATE TABLE psique_schema_migrations(version integer PRIMARY KEY CHECK(version>0),sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),applied_at timestamptz NOT NULL DEFAULT clock_timestamp())`)
    await tx.query(`CREATE FUNCTION psique_protect_schema_migrations() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Histórico de migração imutável' USING ERRCODE='23514'; END $$`)
    await tx.query(`CREATE TRIGGER psique_protect_schema_migrations BEFORE UPDATE OR DELETE OR TRUNCATE ON psique_schema_migrations FOR EACH STATEMENT EXECUTE FUNCTION psique_protect_schema_migrations()`)
    for(let i=0;i<sqls.length;i++){
      const sql=sqls[i].replace(/\r\n/g,'\n')
      await tx.query(sql);await tx.query('INSERT INTO psique_schema_migrations(version,sha256) VALUES($1,$2)',[i+1,createHash('sha256').update(sql,'utf8').digest('hex')])
    }
    await tx.query('COMMIT')
  }finally{await tx.query('ROLLBACK').catch(()=>{});tx.release()}
  const owner=await seedOffice(db,'legacy-clinical@example.test','12/13909')
  const patient=(await db.query("INSERT INTO patients(psychologist_id,name,email,frequency) VALUES($1,'Teste legado','legacy-p@example.test','weekly') RETURNING id",[owner.psychologist_id])).rows[0].id
  const appointment=(await db.query("INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,status) VALUES($1,$2,'2032-03-01T12:00Z','2032-03-01T12:50Z','in_person','completed') RETURNING id",[owner.psychologist_id,patient])).rows[0].id
  const c=randomUUID(),g=randomUUID(),contextArgs=[owner.psychologist_id,patient,owner.id,appointment]
  const {clinicalCrypto}=await import('../server/clinical-crypto.ts')
  const crypto=clinicalCrypto(randomBytes(32))
  const text=crypto.seal('Narrativa clínica fictícia',['clinical_evolutions',...contextArgs.slice(0,3),appointment,'response'].join(':'))!
  await db.query("INSERT INTO clinical_anamneses(id,organization_id,patient_id,professional_id,appointment_id,session_at,zone,author_name,author_crp,recorded_at,job) VALUES($1,$2,$3,$4,$5,'2032-03-01T12:00Z','America/Sao_Paulo','Autor original','12/13909','2032-03-01T13:00Z','ANALYST_PROJECTS')",[c,...contextArgs])
  await db.query("INSERT INTO clinical_goal_versions(id,organization_id,patient_id,professional_id,appointment_id,session_at,zone,author_name,author_crp,recorded_at) VALUES($1,$2,$3,$4,$5,'2032-03-01T12:00Z','America/Sao_Paulo','Autor original','12/13909','2032-03-01T13:00Z')",[g,...contextArgs])
  await db.query("INSERT INTO clinical_evolutions(id,organization_id,patient_id,professional_id,session_at,zone,author_name,author_crp,state,revision,created_at,updated_at,context_id,goal_id,response) VALUES($1,$2,$3,$4,'2032-03-01T12:00Z','America/Sao_Paulo','Autor original','12/13909','DRAFT',1,'2032-03-01T13:00Z','2032-03-01T13:00Z',$5,$6,$7)",[appointment,...contextArgs.slice(0,3),c,g,text])
  const before=(await db.query("SELECT to_jsonb(e) row FROM clinical_evolutions e")).rows[0].row
  const oldContext=(await db.query("SELECT to_jsonb(c) row FROM clinical_anamneses c")).rows[0].row
  const ledger=(await db.query('SELECT * FROM psique_schema_migrations ORDER BY version')).rows
  assert.equal(ledger.length,13)
  await initialize(db);await assertSchemaReady(db);await initialize(db)
  const after=(await db.query("SELECT to_jsonb(e)-'origin_known'-'origin_context_id'-'origin_goal_id' row FROM clinical_evolutions e")).rows[0].row
  assert.deepEqual(after,before)
  assert.deepEqual((await db.query("SELECT to_jsonb(c)-'job_label' row FROM clinical_anamneses c")).rows[0].row,oldContext)
  assert.equal((await db.query('SELECT job_label FROM clinical_anamneses WHERE id=$1',[c])).rows[0].job_label,'Analista de projetos')
  assert.deepEqual((await db.query('SELECT response FROM clinical_evolutions WHERE id=$1',[appointment])).rows[0].response,text)
  assert.deepEqual((await db.query('SELECT * FROM psique_schema_migrations ORDER BY version')).rows.slice(0,13),ledger)
  await assert.rejects(db.query('UPDATE clinical_evolutions SET revision=revision+1,zone=$2 WHERE id=$1',[appointment,'UTC']),{code:'23514'})
})
