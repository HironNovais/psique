import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, seedOffice, seedSession } from './fixture.ts'
import { patientDetails } from '../contracts.ts'
import { tokenHash } from '../server/auth.ts'

test('Registration canonical codes, NUL rejection, allowlisted v1 export and direct SQL writes', async (t) => {
  assert.equal(patientDetails.safeParse({ marital_status: 'married', education: 'higher_complete' }).success, true)
  assert.equal(patientDetails.safeParse({ marital_status: 'Casado(a)' }).success, false)
  assert.equal(patientDetails.safeParse({address: 'Rua\0Teste'}).success, false)
  assert.equal(patientDetails.safeParse({occupation: 'Teste\0'}).success, false)
  const { db } = await fixture(t)
  const owner = await seedOffice(db, 'domain@example.test', '10/100')
  const insert = (reg: object) => db.query(
    "INSERT INTO patients(psychologist_id,name,email,frequency,registration) VALUES($1,'Pessoa','p@example.test','weekly',$2) RETURNING id",
    [owner.psychologist_id, reg],
  )
  const bad = [
    {cpf:'11111111111'}, {cpf:12345678909}, {unknown:'forbidden'},
    {marital_status:'Casado(a)'}, {education:'arbitrary'}, {address: 'x'.repeat(351)},
    {occupation: {}}, {birth_date:'2025-02-29'}, {mobile:'99999'}, {emergency_name:'Only name'},
  ]
  for (const value of bad) await assert.rejects(insert(value), { code: '23514' })
  const {rows: [{id}]} = await insert({marital_status:'married', education:'higher_complete'})
  await assert.rejects(db.query("UPDATE patients SET registration=registration || '{\"cpf\":\"00000000000\"}' WHERE id=$1", [id]), {code:'23514'})
  await db.query("UPDATE patients SET registration=registration || '{\"cpf\":\"12345678909\"}' WHERE id=$1", [id])
  await assert.rejects(db.query("UPDATE patients SET registration=registration-'cpf' WHERE id=$1", [id]), {code:'23514'})
  const result = await db.query("SELECT registration_public($1,false) AS api, registration_export_v1($1) AS export", [{
    marital_status:'married', education:'higher_complete', cpf:'12345678909', photo:'data:image/webp;base64,aAAA', token:'secret',
  }])
  assert.equal('token' in result.rows[0].api, false)
  assert.deepEqual(result.rows[0].export, {marital_status:'Casado(a)',education:'Superior completo'})
})

test('Availability rejects malformed and overlapping direct SQL rules', async (t) => {
  const { db } = await fixture(t)
  const owner = await seedOffice(db, 'hours-domain@example.test','10/101')
  const insert = (weekly: object, exceptions: object[], ver=1) => db.query(
    "INSERT INTO availability(psychologist_id,professional_id,duration,fee_cents,weekly,exceptions,gap,rules_version) VALUES($1,$2,50,10000,$3,$4,10,$5)",
    [owner.psychologist_id,owner.id,weekly,JSON.stringify(exceptions),ver],
  )
  const good={1:[{start:'08:00',end:'12:00'},{start:'13:00',end:'17:00'}]}
  for (const value of [
    {8:[]}, {1:{}}, {1:[{start:'8:00',end:'12:00'}]}, {1:[{start:'12:00',end:'08:00'}]},
    {1:[{start:'08:00',end:'08:59'}]}, {1:[{start:'08:00',end:'12:00'},{start:'09:00',end:'13:00'}]},
    {1:[{start:'08:00',end:'12:00',extra:'invalid'}]}, {1:Array(13).fill({start:'08:00',end:'12:00'})},
  ]) await assert.rejects(insert(value,[]), {code:'23514'})
  await assert.rejects(insert(good,[],0), {code:'23514'})
  await assert.rejects(insert(good,[{from:'2025-02-29',to:'2025-03-01',windows:[]}]), {code:'23514'})
  await assert.rejects(insert(good,[{from:'2025-02-01',to:'2025-02-15',windows:[]},{from:'2025-02-15',to:'2025-03-01',windows:[]}]), {code:'23514'})
  await insert(good,[])
})


test('CPF legado inválido fica protegido e não impede edição independente pelo paciente', async (t) => {
  const { app, db } = await fixture(t)
  const owner = await seedOffice(db, 'legacy-cpf@example.test', '10/102')
  await seedSession(db,'staff-cpf',owner.id)
  for (const [n, legacy] of ['11111111111', null, {malformed: 'old'}].entries()) {
    // Model pre-migration state, with only new validation trigger disabled.
    // The old CPF guard remains operative throughout.
    await db.query('ALTER TABLE patients DISABLE TRIGGER registration_domain')
    const {rows: [{id}]}=await db.query(
      "INSERT INTO patients(psychologist_id,name,email,frequency,registration,portal_password) VALUES($1,'Pessoa',$2,'weekly',$3,'x') RETURNING id",
      [owner.psychologist_id, 'legacy'+n+'@example.test', {cpf:legacy}],
    )
    await db.query('ALTER TABLE patients ENABLE TRIGGER registration_domain')
    const token='legacy-patient-'+n
    await db.query("INSERT INTO patient_sessions VALUES($1,$2,$3,0,0,now()+interval '1 hour')", [tokenHash(token),owner.psychologist_id,id])
    const clinic=await app.inject({url:'/api/patients/'+id,headers:{'x-psique':'1'},cookies:{psique:'staff-cpf'}})
    assert.equal(clinic.statusCode,200,clinic.body)
    assert.equal(clinic.json().cpf_locked,true)
    const portal=await app.inject({url:'/api/portal/profile',headers:{'x-psique':'1'},cookies:{psique_patient:token}})
    assert.equal(portal.statusCode,200,portal.body)
    assert.equal(portal.json().cpf_locked,true)
    const updated=await app.inject({
      url:'/api/portal/profile',method:'PUT',headers:{'x-psique':'1'},cookies:{psique_patient:token},
      payload:{name:'Pessoa Alterada',occupation:'Exemplo',profile_revision:portal.json().profile_revision}
    })
    assert.equal(updated.statusCode,200,updated.body)
    assert.equal(updated.json().cpf_locked,true)
    const {rows:[stored]}=await db.query('SELECT registration FROM patients WHERE id=$1',[id])
    assert.deepEqual(stored.registration,{cpf:legacy,occupation:'Exemplo'})
    await assert.rejects(db.query("UPDATE patients SET registration=registration || '{\"cpf\":\"12345678909\"}' WHERE id=$1",[id]),{code:'23514'})
  }
})

test('Métodos B: códigos fechados na API e persistência, rótulo V1 preservado',async t=>{
 const { db }=await fixture(t)
 const office=await seedOffice(db,'methods@example.test','10/122')
 const {rows:[p]}=await db.query("INSERT INTO patients(psychologist_id,name,email,frequency) VALUES($1,'Fictício','p@example.test','single') RETURNING id",[office.psychologist_id])
 const {rows:[a]}=await db.query("INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode) VALUES($1,$2,'2032-01-01 10:00Z','2032-01-01 11:00Z','online') RETURNING id",[office.psychologist_id,p.id])
 const insert=(method:string)=>db.query("INSERT INTO patient_charges(psychologist_id,patient_id,appointment_id,method,cents,due,state,source,reference) VALUES($1,$2,$3,$4,10000,'2032-01-01','open','manual','manual-b-'||gen_random_uuid()) RETURNING id",[office.psychologist_id,p.id,a.id,method])
 for(const method of ['Dinheiro','Cartão','arbitrary','PIX']) await assert.rejects(insert(method),{code:'23514'})
 const {rows:[c]}=await insert('cash')
 await assert.rejects(db.query("UPDATE patient_charges SET method='bank_transfer' WHERE id=$1",[c.id]))
 assert.equal((await db.query('SELECT method,payment_label_v1(method) AS label FROM patient_charges WHERE id=$1',[c.id])).rows[0].label,'Dinheiro')
})

test('Guarda de histórico mantém autorização e destinatário na organização de origem',async t=>{
 const {db}=await fixture(t)
 const a=await seedOffice(db,'audit-a@example.test','11/7891')
 const b=await seedOffice(db,'audit-b@example.test','11/7892')
 const add=async(org:string,email:string)=>(await db.query("INSERT INTO patients(psychologist_id,name,email,frequency) VALUES($1,'Fictício',$2,'single') RETURNING id",[org,email])).rows[0].id
 const p=await add(a.psychologist_id,'pa@example.test'),q=await add(b.psychologist_id,'pb@example.test')
 const exportAudit=(org:string,actor:string,patient:string)=>db.query("INSERT INTO export_audit(organization_id,actor_id,actor_role,scope,patient_id) VALUES($1,$2,'owner','patient',$3)",[org,actor,patient])
 await exportAudit(a.psychologist_id,a.id,p)
 await assert.rejects(exportAudit(a.psychologist_id,b.id,p),{code:'23514'})
 await assert.rejects(exportAudit(a.psychologist_id,a.id,q),{code:'23514'})
 assert.equal((await db.query('SELECT FROM export_audit')).rowCount,1)
 // Não armazenar dados pessoais no diagnóstico nem apagar auditoria anterior.
 await db.query("INSERT INTO account_security_events(account_id,action) VALUES($1,'profile')",[a.id])
 await assert.rejects(db.query("UPDATE account_security_events SET action='password' WHERE account_id=$1",[a.id]))
 await assert.rejects(db.query("DELETE FROM account_security_events WHERE account_id=$1",[a.id]))
 assert.equal((await db.query("SELECT action FROM account_security_events WHERE account_id=$1",[a.id])).rows[0].action,'profile')
})
