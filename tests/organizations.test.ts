import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { hashPassword, tokenHash } from '../server/auth.ts'
import { initialize } from '../server/db.ts'
import { fixture, seedOffice, seedMember, seedSession } from './fixture.ts'

const password = () => randomBytes(18).toString('hex')
function client(app: FastifyInstance) {
  const call = (
    path: string,
    token = '',
    payload?: object,
    method: 'POST' | 'GET' | 'PATCH' | 'PUT' | 'DELETE' = payload ? 'POST' : 'GET',
  ) =>
    app.inject({
      url: '/api/' + path,
      method,
      payload,
      headers: { 'x-psique': '1' },
      cookies: path.startsWith('portal/') ? { psique_patient: token } : { psique: token },
    })
  async function login({ email, password }: { email: string; password: string }) {
    const result = await call('login', '', { email, password })
    assert.equal(result.statusCode, 200, result.body)
    return result.cookies[0].value
  }
  return { call, login }
}

test('Importação do consultório em uso preserva dados, sessões, convite, extrato e fila', async (t) => {
  const { app, db } = await fixture(t, false, undefined, null, null, undefined, {
    beforeOrganizations: true,
    simulation: 'true',
  })
  const { call, login } = client(app)
  const user = { email: 'legado@example.test', password: password() }
  const patientPass = password()
  const old = await db.query(
    `INSERT INTO accounts(role,email,name,password_hash,active,psychologist_id,crp,plan,session_version,portal_version,billing_blocked,billing_grace_until)
 VALUES('psychologist',$1,'Titular',$2,true,gen_random_uuid(),'11/101','Inicial',7,4,true,'2025-01-08'),
 ('psychologist','inativa@example.test','Outro',$2,false,gen_random_uuid(),'11/102','Outro',2,1,false,null)
 RETURNING id,psychologist_id`,
    [user.email, await hashPassword(user.password)],
  )
  const [a, b] = old.rows
  const tenant = a.psychologist_id
  const staff = password(),
    portal = password(),
    invitation = randomBytes(32).toString('hex')
  await db.query("INSERT INTO sessions VALUES($1,$2,7,now()+interval '1 hour')", [
    tokenHash(staff),
    a.id,
  ])
  await db.query(
    `INSERT INTO patients(psychologist_id,name,email,frequency,portal_version,portal_password)
  VALUES($1,'Paciente','cliente@example.test','Semanal',3,$3),($2,'Outro paciente','cliente@example.test','Avulsa',1,null)`,
    [tenant, b.psychologist_id,await hashPassword(patientPass)],
  )
  await db.query(
    "INSERT INTO patient_sessions SELECT $1,psychologist_id,id,3,4,now()+interval '1 hour' FROM patients WHERE psychologist_id=$2",
    [tokenHash(portal), tenant],
  )
  await db.query(
    `INSERT INTO patients(psychologist_id,name,email,frequency,link_hash,link_expires_at,link_clinic_version)
 VALUES($1,'Convite','convite@example.test','Avulsa',$2,now()+interval '1 day',4)`,
    [tenant, tokenHash(invitation)],
  )
  await db.query(`
 INSERT INTO leads(psychologist_id,name,email) SELECT psychologist_id,name,email FROM accounts WHERE role='psychologist';
 INSERT INTO lead_events(psychologist_id,lead_id,kind,name,email,received_at) SELECT psychologist_id,id,'created',name,email,created_at FROM leads;
 INSERT INTO availability SELECT psychologist_id,ARRAY[1]::smallint[],'08:00'::time,'18:00'::time,50,9500 FROM accounts WHERE role='psychologist';
 INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,request_status)
 SELECT psychologist_id,id,now()+interval '1 day',now()+interval '25 hours','Online','pending' FROM patients WHERE portal_password IS NOT NULL;
 INSERT INTO mail_outbox(kind,psychologist_id,patient_id) SELECT 'patient_invite',psychologist_id,id FROM patients WHERE link_hash IS NOT NULL;
 INSERT INTO mail_outbox(kind,psychologist_id,patient_id,appointment_id,session_start) SELECT 'session_reminder',psychologist_id,patient_id,id,starts_at FROM appointments;
 INSERT INTO google_oauth SELECT psychologist_id,'state',token_hash,'verifier',now()+interval '1 minute' FROM accounts JOIN sessions ON account_id=id;
 INSERT INTO google_connections SELECT psychologist_id,'fixture',null FROM appointments;
 INSERT INTO google_identities SELECT psychologist_id,'subject' FROM appointments;
 INSERT INTO calendar_events(psychologist_id,appointment_id,state,meet_url) SELECT psychologist_id,id,'ready','https://meet.google.com/abc-defg-hij' FROM appointments;
 INSERT INTO platform_subscriptions(psychologist_id,environment,customer_id,subscription_id,cents,first_due,phase,status)
 SELECT psychologist_id,'sandbox','cus_a','sub_a',9000,'2025-01-01','linked','ACTIVE' FROM appointments;
 INSERT INTO platform_invoices(psychologist_id,payment_id,subscription_id,cents,due,status,grace_days,seen_overdue)
 SELECT psychologist_id,'pay_a','sub_a',9000,'2025-01-01','OVERDUE',7,true FROM appointments;
 INSERT INTO platform_events(event_id,psychologist_id,subscription_id,kind) SELECT 'evt_a',psychologist_id,'sub_a','PAYMENT_OVERDUE' FROM appointments;
 INSERT INTO patient_charges(psychologist_id,patient_id,appointment_id,payment_id,method,cents,due,state)
 SELECT psychologist_id,patient_id,id,'sim_b_1','Pix',9500,'2025-01-01','paid' FROM appointments;
 INSERT INTO simulated_payments SELECT payment_id,reference,psychologist_id,patient_id,appointment_id,method,cents,due,state FROM patient_charges;
 INSERT INTO patient_charge_events(event_id,psychologist_id,patient_id,charge_id,kind)
 SELECT 'evt_b',psychologist_id,patient_id,id,'paid' FROM patient_charges;
 `)
  const tables = [
    'leads',
    'lead_events',
    'patients',
    'patient_sessions',
    'availability',
    'appointments',
    'google_oauth',
    'google_connections',
    'google_identities',
    'calendar_events',
    'mail_outbox',
    'platform_subscriptions',
    'platform_invoices',
    'platform_events',
    'patient_charges',
    'patient_charge_events',
    'simulated_payments',
  ]
  async function snapshot(names: string[]) {
    return Promise.all(
      names.map(async (name) => {
        const { rows } = await db.query(
          `SELECT to_jsonb(t)-'ticket'-'retired_at'-'billing_zone'-'reviewed_by'-'team_invite_id'-'professional_id'-'signup_id'-'weekly'-'exceptions'-'gap'-'rules_version'-'calendar_zone' AS record FROM ${name} t ORDER BY record`,
        )
        assert.ok(rows.length, name)
        return rows
      }),
    )
  }
  const before = await snapshot(tables)
  for (const name of ['patient_charges','simulated_payments'])
    for (const {record} of before[tables.indexOf(name)]) record.method='pix'
  for (const { record } of before[tables.indexOf('leads')]) record.revision = 1
  for (const { record } of before[tables.indexOf('patient_charges')]) record.source = 'simulation'
  for (const { record } of before[tables.indexOf('patients')])
    Object.assign(record, {
      contact_revision: 1,
      profile_revision: 2,
      frequency: record.frequency === "Semanal" ? "weekly" : "single",
      registration: {},
      registration_legacy: {},
      source_lead_id: null,
    })
  for (const { record } of before[tables.indexOf("appointments")]) record.mode = "online"
  // As novas colunas não podem atestar publicação ou conciliação retroativas.
  for (const { record } of before[tables.indexOf('mail_outbox')]) {
    Object.assign(record, {
      delivery_route: 'local',
      contact_revision: null,
      channel: null,
      payload_tag: null,
      reserved_at: null,
      provider_request: null,
      deduplicated: false,
    })
    record.notice_epoch = null
    record.published_at = null
  }
  for (const { record } of before[tables.indexOf('platform_invoices')]) {
    record.notice_verified = null
    record.settlement_method = null
    record.refunded_cents=0
    record.refund_pending=false
  }
  await initialize(db)
  const {rows:[person]}=await db.query('SELECT id,email,password_hash FROM portal_accounts')
  assert.equal(person.email,'cliente@example.test')
  for (const {record} of before[tables.indexOf('patients')]) {
    record.portal_account_id=null
    if (record.portal_password) {
      assert.equal(person.password_hash,record.portal_password)
      record.portal_account_id=person.id
      record.portal_password='linked'
      record.portal_version++
    }
  }
  for(const {record} of before[tables.indexOf('patient_sessions')])
    Object.assign(record,{portal_account_id:null,account_version:null,linked_at_login:false})
  assert.deepEqual(await snapshot(tables), before)
  for (const table of [
    'patients',
    'appointments',
    'availability',
    'google_connections',
    'google_oauth',
    'google_identities',
    'calendar_events',
  ]) {
    assert.equal(
      (
        await db.query(`SELECT FROM ${table} t JOIN memberships m ON m.organization_id=t.psychologist_id AND m.role='owner'
    WHERE t.professional_id IS DISTINCT FROM m.account_id`)
      ).rowCount,
      0,
    )
  }
  for (const row of (await db.query('SELECT weekly,exceptions,gap,rules_version FROM availability'))
    .rows)
    assert.deepEqual(row, {
      weekly: { 1: [{ start: '08:00', end: '18:00' }] },
      exceptions: [],
      gap: 0,
      rules_version: 1,
    })
  const after = [
    ...tables,
    'sessions',
    'accounts',
    'organizations',
    'memberships',
    'professional_profiles',
  ]
  const converted = await snapshot(after)
  await initialize(db)
  assert.deepEqual(await snapshot(after), converted)
  assert.deepEqual(
    (await db.query('SELECT id,active FROM organizations ORDER BY active DESC')).rows,
    [
      { id: tenant, active: true },
      { id: b.psychologist_id, active: false },
    ],
  )
  assert.equal((await db.query("SELECT * FROM memberships WHERE role='owner'")).rowCount, 2)
  const profile = (await call('me', staff)).json()
  assert.equal(profile.organization_id, tenant)
  assert.equal(profile.membership_role, 'owner')
  assert.equal(profile.activity, 'psychology')
  assert.equal(profile.crp, '11/101')
  assert.equal(profile.billing_blocked, true)
  assert.equal((await call('me', await login(user))).json().organization_id, tenant)
  assert.equal(
    (await call('login', '', { ...user, email: 'inativa@example.test' })).statusCode,
    401,
  )
  assert.equal((await call('subscription', staff)).json().accounts[0].invoices.length, 1)
  assert.equal((await call('portal/me',portal)).statusCode,401)
  const personal=await call('portal/login','',{email:person.email,password:patientPass})
  assert.equal(personal.statusCode,200,personal.body)
  const patient = await call('portal/me', personal.cookies[0].value)
  assert.equal(patient.statusCode, 200)
  assert.equal(patient.json().items.length, 1)
  assert.equal(patient.json().charges.length, 1)
  assert.doesNotMatch(patient.body, /meet\.google|Outro paciente/)
  assert.equal(
    (await call('portal/activate/check', '', { token: invitation })).json().email,
    'convite@example.test',
  )
  assert.equal((await call('leads', staff)).json().length, 1)
  assert.equal(
    (
      await db.query(
        `SELECT 1 FROM pg_constraint WHERE confrelid='accounts'::regclass AND confkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='accounts'::regclass AND attname='psychologist_id')]`,
      )
    ).rowCount,
    0,
  )
  await assert.rejects(
    db.query(
      "INSERT INTO platform_subscriptions(psychologist_id,environment,cents,first_due,phase) VALUES($1,'sandbox',1,current_date,'customer')",
      [tenant],
    ),
    { code: '23505' },
  )
  await assert.rejects(
    db.query('UPDATE google_oauth SET psychologist_id=$1', [b.psychologist_id]),
    { code: '23503' },
  )
})

test('Equipe com escopo mínimo, duas organizações, tentativas de troca de contexto, suspensão e carência', async (t) => {
  const { app, db, admin } = await fixture(t, false, undefined, null, null, undefined, {
    simulation: 'true',
  })
  const { call, login } = client(app)
  const root = await login(admin)
  const a = await seedOffice(db, 'owner@example.test', '11/123')
  const b = await seedOffice(db, 'outra@example.test', '11/456')
  const org = a.psychologist_id,
    other = b.psychologist_id
  const owner = password()
  await seedSession(db, owner, a.id)
  const secretary = await seedMember(db, org, 'secretary', 'secretaria@example.test', password())
  const manager = await seedMember(db, org, 'manager', 'gestao@example.test', password())
  const professional = await seedMember(db, org, 'professional', 'agenda@example.test', password())
  const s = await login(secretary),
    m = await login(manager),
    p = await login(professional)
  const email = 'contato@example.test',
    phone = '+5511999990001'
  const lead = (psychologist_id: string, name: string, data: object) =>
    call('leads', '', { psychologist_id, name, ...data })
  for (const id of [org, other]) {
    const name = id === org ? 'Primeiro' : 'Segundo'
    for (const data of [{ email }, { phone }, { email, phone }])
      assert.equal((await lead(id, name, data)).statusCode, 201)
  }
  const review = (await call('leads/reviews', owner)).json()[0].id
  const foreign = (
    await db.query("SELECT id FROM lead_events WHERE kind='conflict' AND psychologist_id=$1", [
      other,
    ])
  ).rows[0].id
  assert.equal((await call('me', p)).json().activity, 'other')
  assert.equal((await call('me', p)).json().crp, null)
  await assert.rejects(
    db.query("UPDATE professional_profiles SET crp='11/789' WHERE account_id=$1", [
      professional.id,
    ]),
    { code: '23514' },
  )
  await assert.rejects(
    db.query('UPDATE professional_profiles SET crp=null WHERE account_id=$1', [a.id]),
    { code: '23514' },
  )
  await assert.rejects(
    db.query(
      "INSERT INTO memberships SELECT $1,id,'member','manager',true FROM accounts WHERE role='admin'",
      [org],
    ),
    { code: '23503' },
  )
  await assert.rejects(
    db.query("UPDATE memberships SET role='owner' WHERE account_id=$1", [manager.id]),
    { code: '23505' },
  )
  await assert.rejects(
    db.query('UPDATE sessions SET organization_id=$1 WHERE token_hash=$2', [other, tokenHash(s)]),
    { code: '23503' },
  )
  assert.equal(
    (
      await call('login', '', {
        email: secretary.email,
        password: secretary.password,
        organization_id: other,
      })
    ).statusCode,
    400,
  )
  for (const token of [s, m, p]) {
    const profile = (await call('me', token)).json()
    assert.equal(profile.role, 'staff')
    assert.equal(profile.organization_id, org)
    assert.equal(profile.plan, null)
    assert.equal(profile.simulation, false)
    const inbox = await call('leads', token)
    assert.equal(inbox.json().length, 2)
    assert.deepEqual((await call('leads?count=1', token)).json(), { contacts: 2 })
    assert.equal((await call('leads?count=1&organization_id=' + other, token)).statusCode, 400)
    assert.doesNotMatch(inbox.body, /Segundo/)
    assert.equal((await call('leads?organization_id=' + other, token)).statusCode, 400)
    for (const path of [
      'admin/psychologists',
      'summary',
      'patients',
      'patients/' + randomUUID(),
      'appointments',
      'appointments/week',
      'google',
      'charges',
      'subscription',
      'subscription/invoices/' + randomUUID(),
    ]) {
      assert.equal((await call(path, token)).statusCode, 403, path)
    }
    for (const path of [
      'admin/psychologists',
      'admin/subscriptions/' + org,
      'patients',
      'patients/' + randomUUID() + '/invite',
      'appointments',
      'google/start',
      'google/disconnect',
      'charges',
      'charges/' + randomUUID() + '/resend',
    ]) {
      assert.equal((await call(path, token, {})).statusCode, 403, path)
    }
    assert.equal((await call('availability', token, {}, 'PUT')).statusCode, 403)
    assert.equal(
      (await call('admin/psychologists/' + other, token, { active: false }, 'PATCH')).statusCode,
      403,
    )
    assert.equal((await call('portal/me', token)).statusCode, 401)
  }
  assert.equal((await call('leads/reviews', p)).statusCode, 403)
  assert.equal((await call('leads/reviews/' + review, p, {})).statusCode, 403)
  assert.equal((await call('leads/reviews/' + foreign, m, {})).statusCode, 404)
  assert.equal(
    (await call('leads/reviews/' + review, s, { organization_id: other })).statusCode,
    400,
  )
  await db.query('UPDATE organizations SET billing_blocked=true WHERE id=$1', [org])
  assert.equal((await lead(org, 'Novo', { email })).statusCode, 409)
  assert.equal((await lead(other, 'Segundo', { email })).statusCode, 201)
  assert.equal((await call('leads/reviews/' + review, s, {})).statusCode, 200)
  assert.deepEqual((await call('leads/reviews', m)).json(), [])
  assert.equal(
    (await db.query('SELECT reviewed_by FROM lead_events WHERE id=$1', [review])).rows[0]
      .reviewed_by,
    secretary.id,
  )
  await assert.rejects(
    db.query('UPDATE lead_events SET reviewed_by=$1 WHERE id=$2', [b.id, review]),
    { code: '23503' },
  )
  assert.equal((await call('me', owner)).json().billing_blocked, true)
  assert.equal((await call('me', s)).json().billing_blocked, false)
  assert.equal((await call('patients', s)).statusCode, 403)
  assert.equal((await call('patients', owner)).statusCode, 200)
  await db.query('UPDATE memberships SET active=false WHERE account_id=$1', [secretary.id])
  assert.equal((await call('me', s)).statusCode, 401)
  assert.equal(
    (await call('login', '', { email: secretary.email, password: secretary.password })).statusCode,
    401,
  )
  await call('password/request', '', { email: secretary.email })
  assert.equal(
    (await db.query('SELECT reset_hash FROM accounts WHERE id=$1', [secretary.id])).rows[0]
      .reset_hash,
    null,
  )
  await initialize(db)
  assert.equal((await call('me', s)).statusCode, 401)
  await db.query('UPDATE memberships SET active=true WHERE account_id=$1', [secretary.id])
  assert.equal((await call('me', s)).statusCode, 401)
  await db.query("UPDATE memberships SET role='manager' WHERE account_id=$1", [secretary.id])
  const renewed = await login(secretary)
  assert.equal((await call('me', renewed)).json().membership_role, 'manager')
  await db.query("UPDATE memberships SET role='secretary' WHERE account_id=$1", [manager.id])
  assert.equal((await call('me', m)).statusCode, 401)
  await db.query('UPDATE accounts SET active=false WHERE id=$1', [professional.id])
  await db.query('UPDATE accounts SET active=true WHERE id=$1', [professional.id])
  assert.equal((await call('me', p)).statusCode, 401)
  assert.equal((await call('me', renewed)).statusCode, 200)
  const status = (active: boolean) => call('admin/psychologists/' + org, root, { active }, 'PATCH')
  assert.equal((await status(false)).statusCode, 200)
  for (const token of [owner, renewed, m, p])
    assert.equal((await call('me', token)).statusCode, 401)
  assert.equal((await status(true)).statusCode, 200)
  assert.equal((await call('me', renewed)).statusCode, 401)
  assert.equal((await call('me', await login(manager))).json().organization_id, org)
  assert.equal((await call('admin/psychologists', root)).json().items.length, 2)
})

test('Revogação confirmada enquanto a revisão espera o vínculo impede o arquivamento', async (t) => {
  const { db, app } = await fixture(t)
  const { call, login } = client(app)
  const { psychologist_id: org } = await seedOffice(db, 'owner@example.test', '11/123')
  const member = await seedMember(db, org, 'manager', 'equipe@example.test', password())
  const token = await login(member)
  const email = 'nome@example.test',
    phone = '+5511999990001'
  for (const data of [{ email }, { phone }, { email, phone }])
    await call('leads', '', { psychologist_id: org, name: 'Contato', ...data })
  const review = (await call('leads/reviews', token)).json()[0].id
  const tx = await db.connect()
  try {
    await tx.query('BEGIN')
    await tx.query('UPDATE memberships SET active=false WHERE account_id=$1', [member.id])
    const pending = call('leads/reviews/' + review, token, {}).then((r) => r.statusCode)
    let waiting = false
    for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
      waiting = !!(
        await tx.query(
          'SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))',
        )
      ).rowCount
      if (!waiting) await new Promise((done) => setTimeout(done, 10))
    }
    await tx.query('COMMIT')
    assert.ok(waiting)
    assert.equal(await pending, 404)
    assert.equal(
      (await db.query('SELECT reviewed_at FROM lead_events WHERE id=$1', [review])).rows[0]
        .reviewed_at,
      null,
    )
  } finally {
    await tx.query('ROLLBACK')
    tx.release()
  }
})
