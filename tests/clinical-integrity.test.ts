// Psique • regressões da revisão 36ffeab. Arquivo independente para tests/.
// Use banco PostgreSQL local descartável. Executar na raiz do repositório com
// node --test tests/clinical-integrity.test.ts
// Os cenários descrevem a proteção proposta. Devem falhar na revisão auditada.
// Se mudar o contrato de versão, inclua a versão recebida no GET na gravação.
// Mantenha o valor original dessa versão no teste que usa uma ficha obsoleta.
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture, seedOffice, seedSession } from './fixture.ts'
import {
  emptyClinicalValues, type ClinicalRecordData, type ClinicalValues,
} from '../clinical-contract.ts'

const record = (changes: Partial<ClinicalValues> = {}): ClinicalValues => ({
  ...emptyClinicalValues(), type:'INITIAL', mode:'IN_PERSON', length:50,
  demand:'Demanda de demonstração', goal:'Objetivo fictício',
  response:'Evolução de demonstração', continue:'MAINTAIN', ...changes,
})

async function practice(t:TestContext) {
  const address = new URL(process.env.DATABASE_URL ?? '')
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(address.hostname), 'Use banco local descartável.')
  const {app,db}=await fixture(t,false,()=>new Date('2032-03-03T18:00:00Z'))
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
  const write=(id:string,values:ClinicalValues,finalize=true,revision=0)=>
    api(finalize?'POST':'PUT',base+'/'+id+(finalize?'/finalize':''),{values,revision,request_id:randomUUID()})
  return {api,db,read,write,appointment}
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
    const res=await p.write(last,record({...stale.values,type:'FOLLOW_UP',response:'Relato de teste',continue:'MAINTAIN'}),finalize,stale.revision)
    const persisted=(await p.read(last)).visit
    assert.deepEqual([res.statusCode,persisted.values.allergy,persisted.values.allergyText],[409,'REPORTED','Látex'])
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
