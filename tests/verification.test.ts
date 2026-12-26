import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fixture, seedOffice, seedMember, seedSession } from './fixture.ts'
import { hashPassword } from '../server/auth.ts'
import { initialize } from '../server/db.ts'
const secret = () => randomBytes(16).toString('hex')
test('Revisão de registro e identidade por profissional preserva histórico, portal e coordenação', async (t) => {
  const clock = () => new Date('2032-03-01T11:00Z')
  const { db, app, admin } = await fixture(t, false, clock, null, null, undefined, {
    enforceVerification: true,
  })
  const a = await seedOffice(db, 'owner@example.test', '12/00123'),
    b = await seedOffice(db, 'other@example.test', '13/5678'),
    org = a.psychologist_id
  const s = await seedMember(db, org, 'secretary', 'team@example.test', secret()),
    member = await seedMember(db, org, 'professional', 'member@example.test', secret())
  await db.query(
    "UPDATE professional_profiles SET activity='psychology',crp='12/12345' WHERE account_id=$1",
    [member.id],
  )
  await db.query('UPDATE accounts SET email_verified_at=$1 WHERE id=ANY($2::uuid[])', [
    clock(),
    [a.id, b.id, member.id],
  ])
  const keys = [secret(), secret(), secret(), secret(), secret()],
    [owner, other, staff, pro, root] = keys
  const rootId = (await db.query('SELECT id FROM accounts WHERE email=$1', [admin.email])).rows[0]
    .id
  for (const [id, k] of [
    [a.id, owner],
    [b.id, other],
    [s.id, staff],
    [member.id, pro],
    [rootId, root],
  ])
    await seedSession(db, k, id)
  type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  const call = (path: string, key = '', body?: object, method: Method = body ? 'POST' : 'GET') =>
    app.inject({
      url: '/api/' + path,
      method,
      payload: body,
      headers: { 'x-psique': '1' },
      cookies: path.startsWith('portal/') ? { psique_patient: key } : { psique: key },
    })
  async function check(path: string, key: string, code: number, body?: object, method?: Method) {
    const r = await call(path, key, body, method)
    assert.equal(r.statusCode, code, r.body)
    return r.json()
  }
  const snap = (d: any) => ({
    version: d.version,
    identity_revision: d.identity_revision,
    membership_revision: d.membership_revision,
  })
  const get = (key: string) => check('profile/verification', key, 200)
  const review = (
    id: string,
    key: string,
    d: any,
    registry = 'active',
    identity = 'confirmed',
    source_state = 'available',
    code = 200,
  ) =>
    check('admin/professional-verifications/' + id + '/review', key, code, {
      ...snap(d),
      registry,
      identity,
      source_state,
      password: admin.password,
    })
  const request = async (key: string) => {
    const d = await get(key)
    await check('profile/verification', key, 200, snap(d))
    return get(key)
  }
  const contact = { name: 'Contato de teste', email: 'contact@example.test', psychologist_id: org },
    patient = {
      name: 'Paciente existente',
      email: 'old@example.test',
      frequency: 'weekly',
      fee: '12',
    }
  assert.deepEqual(await check('professionals', '', 200), [])
  assert.equal((await check('portal/professionals', '', 200)).length, 2)
  await check('leads', '', 409, contact)
  await check('patients', owner, 403, patient)
  await check('profile/verification', staff, 403)
  await check('admin/professional-verifications', owner, 403)
  let d = await request(owner)
  assert.equal(d.state, 'pending')
  await review(a.id, owner, d, 'active', 'confirmed', 'available', 403)
  await check('admin/professional-verifications/' + a.id + '/review', root, 403, {
    ...snap(d),
    registry: 'active',
    identity: 'confirmed',
    source_state: 'available',
    password: 'senha errada fictícia',
  })
  await review(a.id, root, d, 'active', 'pending')
  assert.equal((await get(owner)).can_admit, false)
  await review(a.id, root, d, 'active', 'confirmed', 'available', 409)
  d = await get(owner)
  await review(a.id, root, d)
  d = await get(owner)
  assert.equal(d.can_admit, true)
  assert.equal((await check('professionals', '', 200)).length, 1)
  await check('leads', '', 201, contact)
  await check('leads', '', 409, { ...contact, psychologist_id: b.psychologist_id })
  const saved = await check('patients', owner, 201, patient)
  await check(
    'availability',
    owner,
    200,
    { days: [1], starts_at: '08:00', ends_at: '16:00', duration: '50', fee: '12' },
    'PUT',
  )
  const pass = secret()
  await db.query('UPDATE patients SET portal_password=$2 WHERE id=$1', [
    saved.id,
    await hashPassword(pass),
  ])
  const imported = await call('portal/import','',{psychologist_id:org,email:patient.email,old_password:pass,password:pass})
  assert.equal(imported.statusCode,200,imported.body)
  const login = await call('portal/login', '', {
    email: patient.email,
    password: pass,
    psychologist_id: org,
  })
  assert.equal(login.statusCode, 200, login.body)
  const portal = login.cookies[0].value,
    book = { patient_id: saved.id, date: '2032-03-01', time: '09:00', mode: 'in_person' }
  const appointment = await check('appointments', owner, 201, book)
  await review(a.id, root, d, 'pending', 'pending', 'unavailable')
  assert.equal((await get(owner)).can_admit, true)
  await assert.rejects(seedOffice(db, 'alias@example.test', '12/123'), /CRP/)
  const mp = await request(pro)
  assert.equal(mp.can_admit, false)
  await check('patients?professional_id=' + member.id, owner, 403, {
    ...patient,
    email: 'memberpatient@example.test',
  })
  await check('appointments?professional_id=' + member.id, staff, 403, book)
  const choices = await check('care', staff, 200)
  assert.equal(choices.choices.find((x: any) => x.id === member.id).can_admit, false)
  await review(member.id, root, mp)
  assert.equal((await get(pro)).can_admit, true)
  await check('patients?professional_id=' + member.id, owner, 201, {
    ...patient,
    email: 'memberpatient@example.test',
  })
  const before = await get(owner)
  await db.query('UPDATE accounts SET identity_revision=identity_revision+1 WHERE id=$1', [a.id])
  assert.equal((await get(owner)).state, 'review_required')
  await review(a.id, root, before, 'active', 'confirmed', 'available', 409)
  await check('leads', '', 409, contact)
  await check('patients', owner, 403, { ...patient, email: 'new@example.test' })
  await check('appointments', staff, 403, book)
  await check('appointments?professional_id=' + a.id, staff, 403, book)
  await check(
    'appointments/' + appointment.id,
    owner,
    200,
    { date: book.date, time: '10:00', mode: 'in_person', revision: appointment.revision },
    'PUT',
  )
  assert.equal((await check('portal/me', portal, 200)).professional_active, true)
  await check('professional-reports', '', 202, {
    psychologist_id: org,
    category: 'identity',
    detail: 'Relato sintético',
  })
  await check('professional-reports', '', 202, {
    psychologist_id: org,
    category: 'identity',
    detail: 'Relato sintético',
  })
  await check('portal/professional-reports', portal, 400, {
    psychologist_id: b.psychologist_id,
    category: 'identity',
  })
  await check('portal/professional-reports', portal, 202, {
    category: 'registry',
    detail: 'Teste mínimo',
  })
  assert.equal((await db.query('SELECT count(*)::int AS n FROM professional_reports')).rows[0].n, 2)
  const reports = await check('admin/professional-reports', root, 200)
  assert.equal(reports.length, 2)
  assert.ok(!('patient_id' in reports[0]))
  await check('admin/professional-reports/' + reports[0].id + '/handle', root, 200, {})
  assert.equal((await check('portal/me', portal, 200)).professional_active, true)
  const hist = (await db.query('SELECT count(*)::int AS n FROM professional_review_events')).rows[0]
    .n
  await assert.rejects(
    db.query('UPDATE professional_review_events SET action=action'),
    /Histórico de revisão imutável/,
  )
  await initialize(db)
  assert.equal(
    (await db.query('SELECT count(*)::int AS n FROM professional_review_events')).rows[0].n,
    hist,
  )
  assert.equal((await check('portal/me', portal, 200)).items.length, 1)
})

test('Classificação fechada e CRP válido: banco e admissão preservam legado sem inferência', async t => {
  const { db } = await fixture(t,false,undefined,null,null,undefined,{beforeOrganizations:true})
  await db.query(await readFile(new URL('../server/schema.sql',import.meta.url),'utf8'))
  const a = await seedOffice(db, 'classification@example.test', '24/001')
  const member = await seedMember(db, a.psychologist_id, 'professional', 'class-member@example.test', secret())
  const legacy = await seedMember(db, a.psychologist_id, 'professional', 'class-legacy@example.test', secret())
  // Registro real do esquema anterior, antes da ledger e dos guardas.
  await db.query("UPDATE professional_profiles SET activity='legacy' WHERE account_id=$1",[legacy.id])
  await initialize(db); await initialize(db)
  for (const [activity, crp] of [['unknown', null], ['psychology', '00/1'], ['psychology', '25/1'], ['psychology','12/000']]) {
    await assert.rejects(db.query('UPDATE professional_profiles SET activity=$2,crp=$3 WHERE account_id=$1', [member.id, activity, crp]), {code:'23514'})
  }
  assert.equal((await db.query('SELECT professional_can_admit($1,$2) AS allowed',[a.psychologist_id,member.id])).rows[0].allowed,true)
  assert.equal((await db.query('SELECT activity FROM professional_profiles WHERE account_id=$1',[legacy.id])).rows[0].activity,'legacy')
  assert.equal((await db.query('SELECT professional_can_admit($1,$2) AS allowed',[a.psychologist_id,legacy.id])).rows[0].allowed,false)
  await db.query("UPDATE professional_profiles SET display_name='Nome preservado' WHERE account_id=$1",[legacy.id])
})

test('Migração mantém rótulo comercial e áreas livres legadas, mas proíbe nova classificação arbitrária',async t=>{
 const {db}=await fixture(t,false,undefined,null,null,undefined,{beforeOrganizations:true})
 await db.query(await readFile(new URL('../server/schema.sql',import.meta.url),'utf8'))
 const a=await seedOffice(db,'classify-legacy@example.test','24/123')
 // Montagem do banco anterior às migrações 0003/0004, sem tocar na ledger.
 await db.query("UPDATE organizations SET plan='Rótulo anterior' WHERE id=$1",[a.psychologist_id])
 await db.query("UPDATE professional_profiles SET specialties='Declaração anterior' WHERE account_id=$1",[a.id])
 await initialize(db); await initialize(db)
 assert.deepEqual((await db.query('SELECT plan,plan_code FROM organizations WHERE id=$1',[a.psychologist_id])).rows,[{plan:'Rótulo anterior',plan_code:'monthly'}])
 assert.deepEqual((await db.query('SELECT specialties FROM professional_profiles WHERE account_id=$1',[a.id])).rows,[{specialties:'Declaração anterior'}])
 assert.equal((await db.query('SELECT count(*)::int AS n FROM professional_specialties')).rows[0].n,0)
 await assert.rejects(db.query("UPDATE organizations SET plan='Arbitrário' WHERE id=$1",[a.psychologist_id]),{code:'23514'})
 await assert.rejects(db.query("UPDATE organizations SET plan_code='Arbitrário' WHERE id=$1",[a.psychologist_id]),{code:'23514'})
 await assert.rejects(db.query("UPDATE professional_profiles SET specialties='Novo texto' WHERE account_id=$1",[a.id]),{code:'23514'})
 await assert.rejects(db.query("INSERT INTO professional_specialties(organization_id,account_id,code) VALUES($1,$2,'unknown')",[a.psychologist_id,a.id]),{code:'23514'})
})
