import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { readFile } from 'node:fs/promises'
import type { Pool, PoolClient } from 'pg'
import { fixture, seedOffice, seedMember, seedSession } from './fixture.ts'
import { assertSchemaReady } from '../server/db.ts'

const violation = { code: '23P01', constraint: 'appointment_no_overlap' }

test('Agenda: PostgreSQL proíbe sobreposição ativa, preserva histórico e isola consultórios/profissionais', async t => {
  const { db } = await fixture(t)
  const a = await seedOffice(db,'overlap-a@example.test','10/100')
  const b = await seedOffice(db,'overlap-b@example.test','10/101')
  const other = await seedMember(db,a.psychologist_id,'professional','overlap-other@example.test','password example')
  async function patient(org: string, pro: string, email: string) {
    return (await db.query("INSERT INTO patients(psychologist_id,professional_id,name,email,frequency) VALUES($1,$2,'Teste',$3,'weekly') RETURNING id",[org,pro,email])).rows[0].id as string
  }
  const pa=await patient(a.psychologist_id,a.id,'pa@example.test')
  const po=await patient(a.psychologist_id,other.id,'po@example.test')
  const pb=await patient(b.psychologist_id,b.id,'pb@example.test')
  function insert(tx: Pool|PoolClient, org: string, pro: string, p: string, start: string, end: string, status='scheduled') {
    return tx.query("INSERT INTO appointments(psychologist_id,professional_id,patient_id,starts_at,ends_at,mode,status) VALUES($1,$2,$3,$4,$5,'online',$6) RETURNING id", [org,pro,p,'2032-03-01T'+start+'Z','2032-03-01T'+end+'Z',status])
  }
  const at=(tx:Pool|PoolClient,start:string,end:string,status='scheduled')=>insert(tx,a.psychologist_id,a.id,pa,start,end,status)
  const original=(await at(db,'09:00','10:00')).rows[0].id
  const next=(await at(db,'10:00','11:00')).rows[0].id
  for(const [start,end] of [['08:59','09:01'],['09:15','09:40'],['09:00','10:00'],['08:00','11:00']])
    await assert.rejects(at(db,start,end),violation)
  await insert(db,a.psychologist_id,other.id,po,'09:00','10:00')
  await insert(db,b.psychologist_id,b.id,pb,'09:00','10:00')
  await at(db,'09:00','10:00','completed')
  await at(db,'09:00','10:00','cancelled')
  await assert.rejects(db.query("UPDATE appointments SET starts_at='2032-03-01T09:55Z' WHERE id=$1",[next]),violation)
  await db.query("UPDATE appointments SET status='cancelled' WHERE id=$1",[original])
  await at(db,'09:00','10:00')
  assert.equal((await db.query("SELECT status FROM appointments WHERE id=$1",[original])).rows[0].status,'cancelled')

  const c1=await db.connect(), c2=await db.connect()
  async function blocked(pid:number, blocker:number) {
    const started=Date.now()
    while(Date.now()-started<3000) {
      if((await db.query("SELECT $2::int=ANY(pg_blocking_pids($1)) AS blocked",[pid,blocker])).rows[0].blocked) return
      await delay(15)
    }
    assert.fail('segunda conexão não aguardou o conflito pendente')
  }
  const pid1=(await c1.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
  const pid2=(await c2.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
  try{
    await c1.query('BEGIN')
    await at(c1,'12:00','13:00')
    const competing=at(c2,'12:30','13:30').then(()=>null,error=>error)
    await blocked(pid2,pid1)
    await c1.query('COMMIT')
    assert.equal((await competing)?.code,'23P01')

    await c1.query('BEGIN')
    await at(c1,'14:00','15:00')
    const released=at(c2,'14:30','15:30')
    await blocked(pid2,pid1)
    await c1.query('ROLLBACK')
    assert.equal((await released).rowCount,1)

    await c1.query('BEGIN')
    await at(c1,'16:00','17:00')
    await assert.rejects(at(c1,'16:30','17:30'),violation)
    await c1.query('ROLLBACK')
    assert.equal((await db.query("SELECT count(*)::int AS n FROM appointments WHERE starts_at>='2032-03-01T16:00Z'")).rows[0].n,0)
  }finally{
    await c1.query('ROLLBACK').catch(()=>{})
    await c2.query('ROLLBACK').catch(()=>{})
    c1.release(); c2.release()
  }
  await assertSchemaReady(db)
  await db.query('ALTER TABLE appointments DROP CONSTRAINT appointment_no_overlap')
  await assert.rejects(assertSchemaReady(db))
})


test('Migração recusa agenda legada sobreposta sem cancelar ou alterar dados',async t=>{
  const {db}=await fixture(t)
  const a=await seedOffice(db,'legacy-overlap@example.test','10/103')
  const {rows:[{id:patient}]}=await db.query("INSERT INTO patients(psychologist_id,name,email,frequency) VALUES($1,'Teste','legacy@example.test','weekly') RETURNING id",[a.psychologist_id])
  await db.query('ALTER TABLE appointments DROP CONSTRAINT appointment_no_overlap, DROP CONSTRAINT appointment_patient_no_overlap')
  await db.query("INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode) VALUES($1,$2,'2032-03-01T09:00Z','2032-03-01T10:00Z','online'),($1,$2,'2032-03-01T09:30Z','2032-03-01T10:30Z','online')",[a.psychologist_id,patient])
  const before=(await db.query('SELECT to_jsonb(a) AS row FROM appointments a ORDER BY id')).rows
  const migration=await readFile(new URL('../server/migrations/0011_appointment_overlap.sql',import.meta.url),'utf8')
  await assert.rejects(db.query(migration),/consultas agendadas sobrepostas/)
  assert.deepEqual((await db.query('SELECT to_jsonb(a) AS row FROM appointments a ORDER BY id')).rows,before)
})


test('Conflito concorrente de escritor SQL ganha 409 na rota de agendamento',async t=>{
  const {app,db}=await fixture(t,false,()=>new Date('2032-02-27T11:00Z'))
  const a=await seedOffice(db,'api-overlap@example.test','10/104')
  await seedSession(db,'overlap-token',a.id)
  const {rows:[{id:patient}]}=await db.query("INSERT INTO patients(psychologist_id,name,email,frequency,portal_password) VALUES($1,'Teste','api-p@example.test','weekly','x') RETURNING id",[a.psychologist_id])
  const api=(url:string,method:'POST'|'PUT',payload:object)=>app.inject({url:'/api/'+url,method,payload,headers:{'x-psique':'1'},cookies:{psique:'overlap-token'}})
  const saved=await api('availability','PUT',{
    weekly:{1:[{start:'08:00',end:'12:00'}]},exceptions:[],gap:0,duration:50,fee:'100',zone:'America/Sao_Paulo',expected_zone:'America/Sao_Paulo',rules_version:0
  })
  assert.equal(saved.statusCode,200,saved.body)
  const raw=await db.connect()
  let response: ReturnType<typeof api>|undefined
  try{
    await raw.query('BEGIN')
    const pid=(await raw.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    await raw.query("INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode) VALUES($1,$2,'2032-03-01T12:00Z','2032-03-01T12:50Z','online')",[a.psychologist_id,patient])
    response=api('appointments','POST',{patient_id:patient,date:'2032-03-01',time:'09:00',mode:'online'})
    const start=Date.now()
    let blocked=false
    while(Date.now()-start<3000) {
      blocked=(await db.query("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE query LIKE 'INSERT INTO appointments%' AND $1::int=ANY(pg_blocking_pids(pid))) AS blocked",[pid])).rows[0].blocked
      if(blocked)break
      await delay(15)
    }
    assert.equal(blocked,true,'rota verificou disponibilidade e aguardou exclusão PostgreSQL')
    await raw.query('COMMIT')
    const result=await response
    assert.equal(result.statusCode,409,result.body)
    assert.equal(result.json().code,'slot_conflict')
    assert.deepEqual(result.json().fields,{time:['O horário coincide com outra consulta.']})
    assert.equal((await db.query('SELECT count(*)::int AS n FROM appointments')).rows[0].n,1)
  }finally{
    await raw.query('ROLLBACK').catch(()=>{})
    raw.release()
    await response?.catch(()=>{})
  }
})
