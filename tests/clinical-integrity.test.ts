// Psique • regressões da revisão 36ffeab. Arquivo independente para tests/.
// Use banco PostgreSQL local descartável. Executar na raiz do repositório com
// node --test tests/clinical-integrity.test.ts
// Os cenários descrevem a proteção proposta. Devem falhar na revisão auditada.
// Se mudar o contrato de versão, inclua a versão recebida no GET na gravação.
// Mantenha o valor original dessa versão no teste que usa uma ficha obsoleta.
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture, seedOffice, seedSession, seedMember } from './fixture.ts'
import {
  emptyClinicalValues, clinicalRecordOutput, clinicalVisitOutput, type ClinicalRecordData, type ClinicalValues,
} from '../clinical-contract.ts'

const record = (changes: Partial<ClinicalValues> = {}): ClinicalValues => ({
  ...emptyClinicalValues(), type:'INITIAL', mode:'IN_PERSON', length:50,
  demand:'Demanda de demonstração', goal:'Objetivo fictício',
  response:'Evolução de demonstração', continue:'MAINTAIN', ...changes,
})

async function practice(t:TestContext) {
  const address = new URL(process.env.DATABASE_URL ?? '')
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(address.hostname), 'Use banco local descartável.')
  let now=new Date('2032-03-03T18:00:00Z')
  const {app,db}=await fixture(t,false,()=>now)
  const office=await seedOffice(db,'audit@example.test','12/40913','Profissional de teste')
  const cookie=randomUUID()
  await seedSession(db,cookie,office.id)
  const patient=(await db.query(
    "INSERT INTO patients(psychologist_id,name,email,frequency,portal_password) VALUES($1,'Caso sintético','p@example.test','weekly','fixture') RETURNING id",
    [office.psychologist_id])).rows[0].id as string
  async function appointment(start:string,status:'completed'|'scheduled'='completed'):Promise<string> {
    return (await db.query(
      "INSERT INTO appointments(psychologist_id,professional_id,patient_id,starts_at,ends_at,mode,status) VALUES($1,$2,$3,$4::timestamptz,$4::timestamptz+interval '50 minutes','in_person',$5) RETURNING id",
      [office.psychologist_id,office.id,patient,start,status])).rows[0].id
  }
  const api=(method:'GET'|'PUT'|'POST'|'PATCH',path:string,payload?:object)=>
    app.inject({method,url:'/api/'+path,payload,cookies:{psique:cookie},headers:{'x-psique':'1'}})
  const base='clinical-records/'+patient
  async function read(id:string) {
    const result=await api('GET',base+'?appointment_id='+id)
    assert.equal(result.statusCode,200)
    const data=result.json() as ClinicalRecordData
    const visit=data.visits.find(v=>v.id===id)
    assert.ok(visit)
    return {data,visit}
  }
  const write=async(id:string,values:ClinicalValues,finalize=true,revision=0,version?:string)=>
    api(finalize?'POST':'PUT',base+'/'+id+(finalize?'/finalize':''),{values,revision,version:version??(await read(id)).visit.version,request_id:randomUUID()})
  return {api,app,db,read,write,appointment,office,patient,base,setNow:(value:string)=>{now=new Date(value)}}
}

for (const finalize of [false,true]) {
  test('Anamnese herdada mudou em outra consulta antes de '+(finalize?'finalizar':'salvar'),async t=>{
    const p=await practice(t)
    const first=await p.appointment('2032-03-01T12:00Z')
    const middle=await p.appointment('2032-03-03T12:00Z')
    const last=await p.appointment('2032-03-03T14:00Z')
    assert.equal((await p.write(first,record({allergy:'NONE_REPORTED'}))).statusCode,200)
    const stale=(await p.read(last)).visit
    assert.equal(stale.values.allergy,'NONE_REPORTED')
    assert.equal((await p.write(middle,record({allergy:'REPORTED',allergyText:'Látex'}))).statusCode,200)
    const fresh=(await p.read(last)).visit
    assert.equal(fresh.values.allergy,'REPORTED')
    const res=await p.write(last,record({...stale.values,type:'FOLLOW_UP',response:'Relato de teste',continue:'MAINTAIN'}),finalize,stale.revision,stale.version)
    const persisted=(await p.read(last)).visit
    assert.deepEqual([res.statusCode,persisted.values.allergy,persisted.values.allergyText],[409,'REPORTED','Látex'])
    assert.equal(res.json().code,'conflict')
    assert.equal((await p.db.query('SELECT count(*)::int n FROM clinical_evolutions WHERE id=$1',[last])).rows[0].n,0)
    assert.equal((await p.write(last,record({...fresh.values,response:'Relato revisado',type:'FOLLOW_UP',continue:'MAINTAIN'}),finalize, fresh.revision,fresh.version)).statusCode,200)
  })
}

test('Agenda não deve mover um rascunho junto com o horário',async t=>{
  const p=await practice(t)
  assert.equal((await p.api('PUT','availability',{days:[1,2,3,4,5],starts_at:'08:00',ends_at:'18:00',duration:'50',fee:'25'})).statusCode,200)
  const id=await p.appointment('2032-03-03T17:30Z','scheduled')
  assert.equal((await p.write(id,record({report:'Relato de 03/03'}),false)).statusCode,200)
  const res=await p.api('PUT','appointments/'+id,{date:'2032-03-04',time:'08:00',mode:'online',revision:1})
  const after=(await p.read(id)).visit
  assert.deepEqual([res.statusCode,after.date,after.status,after.values.report],[409,'2032-03-03','DRAFT','Relato de 03/03'])
})

test('Cancelar não pode contradizer uma evolução já finalizada',async t=>{
  const p=await practice(t)
  const id=await p.appointment('2032-03-03T17:30Z','scheduled')
  assert.equal((await p.write(id,record())).statusCode,200)
  const res=await p.api('PATCH','appointments/'+id,{status:'cancelled',revision:1})
  const state=(await p.db.query('SELECT status FROM appointments WHERE id=$1',[id])).rows[0].status
  assert.ok(res.statusCode===409 && state!=='cancelled','Cancelar após finalizar devolveu '+res.statusCode+' e deixou a agenda em '+state)
})

test('Inativar uma ocupação preserva o significado da ficha histórica',async t=>{
  const p=await practice(t)
  const id=await p.appointment('2032-03-01T12:00Z')
  assert.equal((await p.write(id,record({job:'ANALYST_PROJECTS'}))).statusCode,200)
  await p.db.query("UPDATE clinical_occupations SET active=false WHERE id='ANALYST_PROJECTS'")
  const {visit,data}=await p.read(id)
  assert.equal(visit.values.job,'ANALYST_PROJECTS')
  // Se a correção usar um dicionário histórico separado ou snapshot,
  // consultar esse rótulo aqui em vez da lista de opções para novos registros.
  assert.equal(data.occupations.find(o=>o.id===visit.values.job)?.label,'Analista de projetos')
})

test('Rascunho herdado: alterações retroativas independentes preservam medicamento e sono, conflito de objetivo exige revisão',async t=>{
 const p=await practice(t)
 const first=await p.appointment('2032-03-01T12:00Z')
 const middle=await p.appointment('2032-03-02T12:00Z')
 const last=await p.appointment('2032-03-03T14:00Z')
 assert.equal((await p.write(first,record({allergy:'NONE_REPORTED',med:'NONE_REPORTED',goal:'Objetivo inicial'}))).statusCode,200)
 const inherited=(await p.read(last)).visit
 assert.equal((await p.write(last,record({...inherited.values,type:'FOLLOW_UP',response:'Relato',continue:'MAINTAIN',sleep:0,med:'REPORTED',medText:'Sintético',goal:'Objetivo local'}),false,0,inherited.version)).statusCode,200)
 const stale=(await p.read(last)).visit
 assert.equal((await p.write(middle,record({allergy:'REPORTED',allergyText:'Látex',med:'NONE_REPORTED',goal:'Objetivo posterior'}))).statusCode,200)
 const fresh=(await p.read(last)).visit
 assert.equal(fresh.values.allergy,'REPORTED')
 assert.equal(fresh.values.allergyText,'Látex')
 assert.equal(fresh.values.medText,'Sintético')
 assert.equal(fresh.values.sleep,0)
 assert.ok(fresh.conflict_fields.includes('goal'))
 assert.equal(fresh.origin_values?.goal,'Objetivo posterior')
 assert.equal((await p.write(last,stale.values,false,stale.revision,stale.version)).statusCode,409)
 assert.equal((await p.write(last,fresh.values,false,fresh.revision,fresh.version)).statusCode,409,'não basta uma nova leitura sem revisão explícita')
 const save=await p.api('PUT',p.base+'/'+last,{values:{...fresh.values,goal:fresh.origin_values!.goal},revision:fresh.revision,version:fresh.version,reviewed:true,request_id:randomUUID()})
 assert.equal(save.statusCode,200,save.body)
 const after=(await p.read(last)).visit
 assert.equal(after.values.goal,'Objetivo posterior');assert.equal(after.values.medText,'Sintético');assert.equal(after.values.allergyText,'Látex');assert.equal(after.values.sleep,0)
 assert.equal(after.conflict_fields.length,0)
 assert.equal((await p.read(middle)).visit.values.med,'NONE_REPORTED')
})

test('Ausência de origem inicial é versionada; nova origem invalida a ficha aberta',async t=>{
 const p=await practice(t),first=await p.appointment('2032-03-01T12:00Z'),last=await p.appointment('2032-03-03T12:00Z')
 const stale=(await p.read(last)).visit
 assert.equal(stale.values.med,null)
 assert.equal((await p.write(first,record({med:'REPORTED',medText:'Medicamento fictício'}))).statusCode,200)
 const denied=await p.write(last,record({sleep:0}),false,0,stale.version)
 assert.equal(denied.statusCode,409);assert.equal(denied.json().code,'conflict')
 assert.equal((await p.read(last)).visit.values.medText,'Medicamento fictício')
})

test('Horário encerrado preserva rascunho, versão e tentativa idempotente até confirmação explícita',async t=>{
 const p=await practice(t),id=await p.appointment('2032-03-03T17:30Z','scheduled')
 const open=(await p.read(id)).visit,body={values:record({sleep:0,report:'Conteúdo fictício'}),revision:0,version:open.version,request_id:randomUUID()}
 const saved=await p.api('PUT',p.base+'/'+id,body);assert.equal(saved.statusCode,200)
 p.setNow('2032-03-03T18:21:00Z')
 const expired=(await p.read(id)).visit
 assert.equal(expired.status,'DRAFT');assert.equal(expired.confirmation_pending,true);assert.equal(expired.can_write,false)
 assert.equal(expired.values.report,'Conteúdo fictício')
 const replay=await p.api('PUT',p.base+'/'+id,body);assert.equal(replay.statusCode,200);assert.equal(replay.json().revision,1)
 const denied=await p.write(id,{...expired.values,sleep:6},false,expired.revision,expired.version)
 assert.equal(denied.statusCode,409);assert.equal(denied.json().code,'confirmation_pending')
 assert.equal((await p.api('PATCH','appointments/'+id,{status:'completed',revision:expired.appointment_revision})).statusCode,200)
 const resumed=(await p.read(id)).visit
 assert.equal(resumed.id,id);assert.equal(resumed.can_write,true);assert.equal(resumed.revision,expired.revision)
 assert.equal((await p.write(id,{...resumed.values,sleep:6},false,resumed.revision,resumed.version)).statusCode,200)
 assert.equal((await p.read(id)).visit.values.sleep,6)
})

test('Ocupação renomeada/inativa conserva rótulo histórico e pode ser substituída, sem aceitar nova escolha inativa',async t=>{
 const p=await practice(t),first=await p.appointment('2032-03-01T12:00Z'),next=await p.appointment('2032-03-03T12:00Z')
 assert.equal((await p.write(first,record({job:'ANALYST_PROJECTS'}))).statusCode,200)
 await p.db.query("UPDATE clinical_occupations SET active=false,label='Novo rótulo sintético' WHERE id='ANALYST_PROJECTS'")
 const inherited=(await p.read(next)).visit
 assert.equal(inherited.job_label,'Analista de projetos')
 assert.equal((await p.write(next,record({...inherited.values,type:'FOLLOW_UP',response:'Relato',continue:'MAINTAIN',sleep:0}),false,0,inherited.version)).statusCode,200)
 assert.equal((await p.read(next)).visit.job_label,'Analista de projetos')
 const draft=(await p.read(next)).visit
 assert.equal((await p.write(next,{...draft.values,job:'STUDENT'},false,draft.revision,draft.version)).statusCode,200)
 const newer=(await p.read(next)).visit
 assert.equal(newer.job_label,'Estudante')
 // Reintroducing an inactive value after an explicit active replacement is a new choice.
 assert.equal((await p.write(next,{...newer.values,job:'ANALYST_PROJECTS'},false,newer.revision,newer.version)).statusCode,400)
 assert.equal((await p.read(first)).visit.job_label,'Analista de projetos')
})

for(const writeFirst of [true,false]){
 test('Concorrência agenda/prontuário: '+(writeFirst?'gravação primeiro':'remarcação primeiro'),async t=>{
  const p=await practice(t)
  assert.equal((await p.api('PUT','availability',{days:[1,2,3,4,5],starts_at:'08:00',ends_at:'18:00',duration:'50',fee:'25'})).statusCode,200)
  const id=await p.appointment('2032-03-03T17:30Z','scheduled'),view=(await p.read(id)).visit
  const before=(await p.db.query('SELECT starts_at,ends_at,mode,status,revision FROM appointments WHERE id=$1',[id])).rows[0]
  const write=()=>p.write(id,record({report:'Relato sintético'}),false,0,view.version)
  const move=()=>p.api('PUT','appointments/'+id,{date:'2032-03-04',time:'08:00',mode:'online',revision:1})
  const tx=await p.db.connect()
  let a:Promise<any>|undefined,b:Promise<any>|undefined
  try{
   await tx.query('BEGIN');const pid=(await tx.query('SELECT pg_backend_pid() pid')).rows[0].pid
   await tx.query('SELECT id FROM organizations WHERE id=$1 FOR NO KEY UPDATE',[p.office.psychologist_id])
   a=Promise.resolve(writeFirst?write():move())
   let waiting=false;for(let i=0;i<100;i++){waiting=(await tx.query('SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1::int=ANY(pg_blocking_pids(pid))) waiting',[pid])).rows[0].waiting;if(waiting)break;await new Promise(r=>setTimeout(r,10))}
   assert.equal(waiting,true)
   b=Promise.resolve(writeFirst?move():write())
   await tx.query('COMMIT')
   const [won,blocked]=await Promise.all([a,b])
   assert.equal(won.statusCode,200,won.body);assert.equal(blocked.statusCode,409,blocked.body)
   const after=(await p.db.query('SELECT starts_at,ends_at,mode,status,revision FROM appointments WHERE id=$1',[id])).rows[0]
   const count=(await p.db.query('SELECT count(*)::int n FROM clinical_evolutions WHERE id=$1',[id])).rows[0].n
   if(writeFirst){assert.deepEqual(after,before);assert.equal(count,1);await assert.rejects(p.db.query("UPDATE appointments SET status='cancelled' WHERE id=$1",[id]),{code:'23514'})}
   else{assert.notEqual(after.starts_at.toISOString(),before.starts_at.toISOString());assert.equal(count,0)}
  }finally{await tx.query('ROLLBACK').catch(()=>{});tx.release();await a?.catch(()=>{});await b?.catch(()=>{})}
 })
}

test('Histórico paginado mantém numeração clínica, projeções estritas e medidas zero',async t=>{
 const p=await practice(t)
 const first=await p.appointment('2031-03-03T12:00Z')
 const second=await p.appointment('2032-03-01T12:00Z')
 const missed=await p.appointment('2032-03-01T14:00Z','scheduled')
 const third=await p.appointment('2032-03-03T12:00Z')
 assert.equal((await p.write(first,record({sleep:0,demand:'Narrativa sintética exclusiva'}))).statusCode,200)
 assert.equal((await p.write(second,record({sleep:7}))).statusCode,200)
 assert.equal((await p.write(third,record({sleep:0}))).statusCode,200)
 await p.db.query(`INSERT INTO appointments(psychologist_id,professional_id,patient_id,starts_at,ends_at,mode,status)
 SELECT $1,$2,$3,'2032-04-01T12:00Z'::timestamptz+i*interval '1 day','2032-04-01T12:50Z'::timestamptz+i*interval '1 day','in_person','scheduled' FROM generate_series(1,57) i`,[p.office.psychologist_id,p.office.id,p.patient])
 const page=(await p.read(third)).data
 assert.equal(page.visits.length,1);assert.equal(page.history.length,50);assert.equal(page.history_total,61)
 assert.ok(page.history_next);assert.equal(page.indicators.length,3)
 assert.deepEqual(page.indicators.map(v=>v.number),[3,2,1])
 assert.equal(page.indicators.find(v=>v.id===first)?.measures.sleep,0)
 assert.equal(JSON.stringify(page.history).includes('Narrativa sintética exclusiva'),false)
 assert.equal(JSON.stringify(page.indicators).includes('Narrativa sintética exclusiva'),false)
 const more=await p.api('GET',p.base+'?appointment_id='+third+'&cursor='+encodeURIComponent(page.history_next!))
 assert.equal(more.statusCode,200)
 const next=more.json() as ClinicalRecordData
 assert.equal(next.history.length,11);assert.equal(next.history_next,null)
 assert.equal(new Set([...page.history,...next.history].map(v=>v.id)).size,61)
 assert.equal(next.history.find(v=>v.id===missed)?.number,null)
 assert.equal(next.history.find(v=>v.id===first)?.date,'2031-03-03')
 assert.equal((await p.api('GET',p.base+'/visits/'+first)).json().values.demand,'Narrativa sintética exclusiva')
 assert.equal(clinicalRecordOutput.safeParse({...page,unexpected:true}).success,false)
 assert.equal(clinicalVisitOutput.safeParse({...page.visits[0],unexpected:true}).success,false)
 const status=await p.api('GET',p.base+'/status');assert.equal(status.statusCode,200);assert.deepEqual(Object.keys(status.json()),['stamp'])
 assert.equal(status.json().stamp,page.stamp)
})

test('Leitura clínica não espera bloqueio amplo de uma operação independente do consultório',async t=>{
 const p=await practice(t),id=await p.appointment('2032-03-03T12:00Z')
 const tx=await p.db.connect()
 try{
  await tx.query('BEGIN');await tx.query('SELECT id FROM organizations WHERE id=$1 FOR NO KEY UPDATE',[p.office.psychologist_id])
  const read=await Promise.race([p.read(id),new Promise<null>(r=>setTimeout(()=>r(null),1000))])
  assert.ok(read,'leitura deveria concluir antes da liberação do lock da agenda')
 }finally{await tx.query('ROLLBACK');tx.release()}
})

test('Secretaria não desloca nem cancela ocorrência protegida nem dispara efeito financeiro ou notificação',async t=>{
 const p=await practice(t)
 assert.equal((await p.api('PUT','availability',{days:[1,2,3,4,5],starts_at:'08:00',ends_at:'18:00',duration:'50',fee:'25'})).statusCode,200)
 const id=await p.appointment('2032-03-03T17:30Z','scheduled')
 assert.equal((await p.write(id,record({report:'Relato confidencial sintético'}),false)).statusCode,200)
 const secretary=await seedMember(p.db,p.office.psychologist_id,'secretary','secretary-audit@example.test','Synthetic-Only-password')
 const cookie=randomUUID();await seedSession(p.db,cookie,secretary.id)
 const snapshot=async()=>Promise.all(['appointments','calendar_events','patient_charges','mail_outbox'].map(async table=>
   (await p.db.query('SELECT to_jsonb(t) v FROM '+table+' t WHERE '+(table==='appointments'?'id':'appointment_id')+'=$1 ORDER BY to_jsonb(t)::text',[id])).rows))
 const before=await snapshot()
 const route='/api/appointments/'+id+'?professional_id='+p.office.id
 for(const [method,payload] of [['PUT',{date:'2032-03-04',time:'08:00',mode:'online',revision:1}],['PATCH',{status:'cancelled',revision:1}]] as const){
  const r=await p.app.inject({method,url:route,payload,cookies:{psique:cookie},headers:{'x-psique':'1'}})
  assert.equal(r.statusCode,409,r.body);assert.doesNotMatch(r.body,/confidencial|clínic|prontuário/i)
 }
 assert.deepEqual(await snapshot(),before)
 assert.equal((await p.read(id)).visit.values.report,'Relato confidencial sintético')
})

test('Revogação antes da leitura projetada impede a entrega, inclusive status e detalhe',async t=>{
 const p=await practice(t)
 const member=await seedMember(p.db,p.office.psychologist_id,'professional','read-revoked@example.test','Synthetic-Only-password')
 await p.db.query("UPDATE professional_profiles SET activity='psychology',crp='12/40918' WHERE organization_id=$1 AND account_id=$2",[p.office.psychologist_id,member.id])
 const patient=(await p.db.query("INSERT INTO patients(psychologist_id,professional_id,name,email,frequency) VALUES($1,$2,'Paciente fictício','read-revoked-p@example.test','weekly') RETURNING id",[p.office.psychologist_id,member.id])).rows[0].id
 const id=(await p.db.query("INSERT INTO appointments(psychologist_id,professional_id,patient_id,starts_at,ends_at,mode,status) VALUES($1,$2,$3,'2032-03-03T12:00Z','2032-03-03T12:50Z','in_person','completed') RETURNING id",[p.office.psychologist_id,member.id,patient])).rows[0].id
 const cookie=randomUUID();await seedSession(p.db,cookie,member.id)
 const base='/api/clinical-records/'+patient
 const api=(method:'GET'|'POST',url:string,payload?:object)=>p.app.inject({method,url,payload,cookies:{psique:cookie},headers:{'x-psique':'1'}})
 const open=await api('GET',base+'?appointment_id='+id);assert.equal(open.statusCode,200)
 assert.equal((await api('POST',base+'/'+id+'/finalize',{revision:0,version:open.json().visits[0].version,values:record(),request_id:randomUUID()})).statusCode,200)
 const tx=await p.db.connect()
 let pending:Promise<any>|undefined
 try{
  await tx.query('BEGIN')
  const pid=(await tx.query('SELECT pg_backend_pid() pid')).rows[0].pid
  await tx.query('SELECT id FROM organizations WHERE id=$1 FOR UPDATE',[p.office.psychologist_id])
  pending=Promise.resolve(api('GET',base+'/visits/'+id))
  let waiting=false;for(let i=0;i<100;i++){waiting=(await tx.query('SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1::int=ANY(pg_blocking_pids(pid))) waiting',[pid])).rows[0].waiting;if(waiting)break;await new Promise(r=>setTimeout(r,10))}
  assert.equal(waiting,true)
  await tx.query('UPDATE memberships SET active=false WHERE organization_id=$1 AND account_id=$2',[p.office.psychologist_id,member.id])
  await tx.query('COMMIT')
  const r=await pending;assert.ok([401,403].includes(r.statusCode),r.body);assert.doesNotMatch(r.body,/Demanda de demonstração/)
  const status=await api('GET',base+'/status');assert.ok([401,403].includes(status.statusCode));assert.equal('stamp' in status.json(),false)
 }finally{await tx.query('ROLLBACK').catch(()=>{});tx.release();await pending?.catch(()=>{})}
})

test('Instante original conserva precisão PostgreSQL de microssegundos na evolução e nas origens',async t=>{
 const p=await practice(t),id=await p.appointment('2032-03-03T12:00:00.123456Z')
 assert.equal((await p.write(id,record(),false)).statusCode,200)
 const precise=(await p.db.query(`SELECT e.session_at=a.starts_at AS exact,c.session_at=a.starts_at AS context_exact,g.session_at=a.starts_at AS goal_exact
 FROM clinical_evolutions e JOIN appointments a ON a.id=e.id JOIN clinical_anamneses c ON c.id=e.context_id JOIN clinical_goal_versions g ON g.id=e.goal_id WHERE e.id=$1`,[id])).rows[0]
 assert.deepEqual(precise,{exact:true,context_exact:true,goal_exact:true})
 const v=(await p.read(id)).visit
 assert.equal((await p.write(id,v.values,true,v.revision,v.version)).statusCode,200)
 assert.equal((await p.db.query('SELECT e.session_at=a.starts_at exact FROM clinical_evolutions e JOIN appointments a ON a.id=e.id WHERE e.id=$1',[id])).rows[0].exact,true)
})
