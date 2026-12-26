import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, seedOffice, seedMember, seedSession } from './fixture.ts'
import { fakeCalendar, automated } from './google-fake.ts'
import { runCalendarJob } from '../server/calendar.ts'
import { initialize } from '../server/db.ts'
import { reveal } from '../server/google.ts'

const secret = () => randomBytes(18).toString('hex')

test('Equipe adicional atende uma única ficha sem portal, com horários e cobranças por profissional', async t => {
  let now = new Date('2032-03-01T11:00Z')
  const reminders: string[][] = []
  const { db, app, mail } = await fixture(t, false, () => now, null, null, undefined, {
    minutes: 120,
    delivery: () => ({
      idempotent: true,
      publish: async (_id, letter) => {
        reminders.push([letter.type, letter.professional ?? '', letter.email])
      },
    }),
  })
  const owner = await seedOffice(db, 'staff@example.test', '11/1000', 'Titular')
  const org = owner.psychologist_id
  const foreign = await seedOffice(db, 'other@example.test', '11/2000')
  const pro = await seedMember(db, org, 'professional', 'colleague@example.test', secret())
  const manager = await seedMember(db, org, 'manager', 'manager@example.test', secret())
  const a = secret(), b = secret(), p = secret(), m = secret()
  for (const [account, token] of [[owner, a], [foreign, b], [pro, p], [manager, m]] as const)
    await seedSession(db, token, account.id)
  async function call(
    path: string,
    actor: string,
    code: number,
    payload?: object,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' = payload ? 'POST' : 'GET',
  ) {
    const result = await app.inject({
      url: '/api/' + path, method, payload, headers: { 'x-psique': '1' }, cookies: { psique: actor },
    })
    assert.equal(result.statusCode, code, path + ' ' + result.body)
    return result.json()
  }
  const self = '?professional_id=self'
  const schedule = { days: [1], starts_at: '08:00', ends_at: '16:00', duration: '50' }
  await call('availability', a, 200, { ...schedule, fee: '100' }, 'PUT')
  const policy = await call('availability?professional_id=' + pro.id, a, 200, { ...schedule, fee: '200' }, 'PUT')
  const patient = await call('patients', a, 201, {
    name: 'Paciente compartilhado', email: 'shared@example.test', frequency: 'weekly', fee: '120',
  })
  const route = 'care/patients/' + patient.id + '/team'
  const grant = { professional_id: pro.id, active: true, revision: 0 }
  const revoke = { ...grant, active: false, revision: 1 }
  const booking = { patient_id: patient.id, date: '2032-03-01', time: '09:00', mode: 'in_person' }
  const slots = { date: booking.date, expected_zone: 'America/Sao_Paulo', rules_version: policy.rules_version, duration: 50 }
  assert.deepEqual(await call('patients' + self, p, 200), [])
  await call('appointments' + self, p, 400, booking)
  await call('appointments/slots' + self, p, 400, { ...slots, patient_id: patient.id })
  await call(route, b, 404)
  await call(route, b, 404, grant, 'PUT')
  for (const actor of [p, m]) {
    await call(route, actor, 403)
    await call(route, actor, 403, grant, 'PUT')
  }
  await call(route, a, 404, { ...grant, professional_id: foreign.id }, 'PUT')
  await call(route, a, 404, { ...grant, professional_id: manager.id }, 'PUT')
  await call(route, a, 409, { ...revoke, professional_id: owner.id }, 'PUT')
  const initial = (await call(route, a, 200)).team
  assert.equal(initial[0].primary, true)
  assert.equal(initial[1].assigned, false)
  const team = (await call(route, a, 200, grant, 'PUT')).team
  assert.equal(team[1].assigned, true)
  assert.equal(team[1].revision, 1)
  await call(route, a, 409, grant, 'PUT')
  const shared = await call('patients' + self, p, 200)
  assert.equal(shared[0].id, patient.id)
  assert.equal(shared[0].additional_care, true)
  assert.equal('fee_cents' in shared[0], false)
  assert.equal((await call('patients?professional_id=' + pro.id, a, 200))[0].fee_cents, 20000)
  await call('patients/' + patient.id + self, p, 404)
  const first = await call('appointments', a, 201, booking)
  const plain = await call('appointments/slots' + self, p, 200, slots)
  const forPatient = await call('appointments/slots' + self, p, 200, { ...slots, patient_id: patient.id })
  const overlaps = (s: { time: string }) => s.time > '08:10' && s.time < '09:50'
  assert.equal(plain.some(overlaps), true)
  assert.equal(forPatient.some(overlaps), false)
  assert.ok(forPatient.length > 0)
  await call('appointments' + self, p, 409, booking)
  await assert.rejects(db.query(
    `INSERT INTO appointments(psychologist_id,professional_id,patient_id,starts_at,ends_at,mode)
     VALUES ($1,$2,$3,'2032-03-01T12:20Z','2032-03-01T13:10Z','in_person')`,
    [org, pro.id, patient.id],
  ), { code: '23P01', constraint: 'appointment_patient_no_overlap' })
  const second = await call('appointments' + self, p, 201, { ...booking, time: '10:00' })
  assert.equal((await call('appointments' + self, p, 200)).items[0].id, second.id)
  assert.equal((await call('appointments', a, 200)).items[0].id, first.id)
  await call(route, a, 409, revoke, 'PUT')
  assert.equal(await mail.reminders(), 0)
  assert.equal(await mail.run(), false)
  await call('charges', p, 403)
  const choices = (await call('charges', a, 200)).choices
  assert.deepEqual(choices.map((c: {professional_name: string, fee_cents: number}) =>
    [c.professional_name, c.fee_cents]), [['Equipe de teste', 20000], ['Titular', 12000]])
  await call('charges/manual', a, 201, {
    appointment_id: second.id, patient_id: patient.id, revision: 1, method: 'pix',
    amount: '200', state: 'open', due: '2032-03-02',
  })
  const charge = (await call('charges', a, 200)).items[0]
  assert.equal(charge.professional_name, 'Equipe de teste')
  assert.equal(charge.cents, 20000)
  assert.equal(charge.activated, false)
  assert.equal(reminders.length, 0)
  await db.query("UPDATE patients SET portal_password='fixture' WHERE id=$1", [patient.id])
  assert.equal(await mail.reminders(), 1)
  assert.equal(await mail.run(), true)
  assert.deepEqual(reminders, [['session_reminder', 'Equipe de teste', 'shared@example.test']])
  now = new Date('2032-03-01T15:00Z')
  const pending = await call(route, a, 409, revoke, 'PUT')
  assert.match(pending.message, /horários passados/)
  await call('appointments/' + second.id + self, p, 200, { status: 'completed', revision: 1 }, 'PATCH')
  await call(route, a, 200, revoke, 'PUT')
  assert.deepEqual(await call('patients' + self, p, 200), [])
  await call('appointments' + self, p, 400, { ...booking, time: '14:00' })
  await call('appointments/' + second.id + self, p, 404, { status: 'completed', revision: 2 }, 'PATCH')
  await call(route, a, 409, grant, 'PUT')
  assert.equal((await call('charges', a, 200)).items[0].id, charge.id)
  assert.equal((await db.query('SELECT id FROM patients WHERE psychologist_id=$1', [org])).rowCount, 1)
})

test('Atendimento por profissional, coordenação, convite, portal, cobrança e Google pessoal sob revogação', async (t) => {
  let now = new Date('2032-03-01T11:00Z')
  const { config, control } = fakeCalendar()
  const { db, app, outbox } = await fixture(t, false, () => now, config, null, undefined, {
    simulation: 'true',
  })
  const owner = await seedOffice(db, 'owner@example.test', '01/1234')
  const org = owner.psychologist_id
  const other = await seedOffice(db, 'other@example.test', '01/5678')
  const member = await seedMember(db, org, 'professional', 'pro@example.test', secret())
  const manager = await seedMember(db, org, 'manager', 'manager@example.test', secret())
  const secretary = await seedMember(db, org, 'secretary', 'secretary@example.test', secret())
  const call = (
    path: string,
    token: string,
    payload?: object,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' = payload ? 'POST' : 'GET',
  ) =>
    app.inject({
      url: '/api/' + path,
      method,
      payload,
      headers: { 'x-psique': '1' },
      cookies: path.startsWith('portal/') ? { psique_patient: token } : { psique: token },
    })
  const a = secret(),
    b = secret(),
    s = secret(),
    m = secret()
  for (const [id, key] of [
    [owner.id, a],
    [other.id, b],
    [secretary.id, s],
    [manager.id, m],
  ])
    await seedSession(db, key, id)
  const p = (await call('login', '', { email: member.email, password: member.password })).cookies[0]
    .value
  const at = '?professional_id=',
    self = at + 'self',
    target = at + member.id
  const schedule = { days: [1], starts_at: '08:00', ends_at: '16:00', duration: '50' }
  const patient = {
    name: 'Paciente do titular',
    email: 'one@example.test',
    frequency: 'weekly',
    fee: '',
  }
  const assigned = { name: 'Paciente da equipe', email: 'two@example.test', frequency: 'biweekly' }
  const status = async (op: ReturnType<typeof call>, code: number) => {
    const r = await op
    assert.equal(r.statusCode, code, r.body)
    return r.json()
  }
  assert.deepEqual(
    (await call('care', p)).json().choices.map((x: { id: string }) => x.id),
    [member.id],
  )
  assert.equal((await call('care', a)).json().choices.length, 2)
  for (const [actor, denied] of [
    [p, owner.id],
    [s, other.id],
    [b, member.id],
    [a, secretary.id],
    [a, other.id],
  ]) {
    for (const path of ['summary', 'patients', 'appointments', 'google'])
      await status(call(path + at + denied, actor), 403)
    await status(call('availability' + at + denied, actor, schedule, 'PUT'), 403)
  }
  await status(call('availability', a, { ...schedule, fee: '10' }, 'PUT'), 200)
  await status(call('availability' + self, p, { ...schedule, fee: '99' }, 'PUT'), 400)
  await status(call('availability' + self, p, schedule, 'PUT'), 200)
  await status(call('availability' + target, a, { ...schedule, fee: '25' }, 'PUT'), 200)
  const hours = await status(
    call('availability' + self, p, { ...schedule, duration: '30' }, 'PUT'),
    200,
  )
  assert.equal('fee_cents' in hours, false)
  assert.equal((await status(call('summary' + target, a), 200)).availability.fee_cents, 2500)
  const x = await status(call('patients', a, patient), 201)
  const y = await status(call('patients' + target, a, { ...assigned, fee: '' }), 201)
  const z = await status(
    call('patients' + self, p, { ...assigned, email: 'three@example.test' }),
    201,
  )
  assert.deepEqual(Object.keys(z).sort(), ['email', 'frequency', 'has_mobile', 'id', 'name'])
  assert.equal(z.has_mobile, false)
  const chat = 'patients/' + y.id + '/whatsapp'
  await status(call(chat + self, p), 404)
  for (const actor of [s, m]) await status(call(chat + target, actor), 403)
  await status(call('patients/' + x.id + self, p), 404)
  await status(call('patients/' + y.id, a), 404)
  await status(call('patients/' + y.id + self, p, assigned, 'PUT'), 400)
  await status(
    call('patients/' + y.id + self, p, { name: assigned.name, frequency: 'weekly', profile_revision: (await status(call('patients/' + y.id + self, p), 200)).profile_revision }, 'PUT'),
    200,
  )
  await status(call('patients/' + y.id + self, p, {}, 'DELETE'), 403)
  const book = (patient_id: string, time = '09:00') => ({
    patient_id,
    date: '2032-03-01',
    time,
    mode: 'online',
  })
  await status(call('appointments' + target, a, book(x.id)), 400)
  await status(call('appointments' + self, p, book(x.id)), 400)
  await status(call('appointments', a, book(y.id)), 400)
  const second = await status(call('appointments' + target, s, book(y.id)), 201)
  assert.equal((await status(call('appointments/patients' + target, s), 200)).length, 2)
  await status(call('patients/' + y.id + '/invite', a, { expected_email: assigned.email }), 409)
  await status(call('patients/' + y.id + '/invite' + target, a, { expected_email: assigned.email }), 202)
  const letter = JSON.parse(await readFile(join(outbox, (await readdir(outbox))[0]), 'utf8'))
  assert.equal(letter.professional, 'Equipe de teste')
  const password = secret()
  await status(
    call('portal/activate', '', {
      token: letter.path.split('#')[1],
      password,
      confirmation: password,
    }),
    200,
  )
  await db.query("UPDATE patients SET portal_password='fixture' WHERE id IN ($1,$2)", [x.id, z.id])
  assert.equal((await status(call('appointments/patients' + target, s), 200)).length, 2)
  const connect = async (actor: string, subject: string, code = 200) => {
    control.subject = subject
    const route = (await status(call('google/start' + self, actor, {}), 200)).url
    const params = Object.fromEntries(new URL(route, 'https://example.test').searchParams)
    return status(call('google/callback' + self, actor, params), code)
  }
  await connect(a, 'first')
  await connect(p, 'first', 409)
  await status(call('google/start' + target, a, {}), 403)
  const first = await status(call('appointments', a, book(x.id)), 201)
  assert.deepEqual((await db.query('SELECT appointment_id FROM calendar_events')).rows, [
    { appointment_id: first.id },
  ])
  await connect(p, 'second')
  await initialize(db)
  assert.equal((await db.query('SELECT FROM google_connections')).rowCount, 2)
  const cipher = (
    await db.query('SELECT refresh_cipher FROM google_connections WHERE professional_id=$1', [
      member.id,
    ])
  ).rows[0].refresh_cipher
  assert.throws(() => reveal(config.key, 'refresh:' + org, cipher))
  assert.equal(reveal(config.key, 'refresh:' + org + ':' + member.id, cipher), 'fictitious-grant')
  const rooms = [automated, 'https://meet.google.com/uvw-abcd-xyz']
  let issued = 0
  control.create = async () => ({ state: 'ready', url: rooms[issued++] })
  for (let i = 0; i < 2; i++) assert.ok(await runCalendarJob(db, config, now))
  assert.deepEqual(
    (await db.query("SELECT meet_url FROM calendar_events WHERE state='ready' ORDER BY meet_url"))
      .rows.map((row) => row.meet_url),
    [...rooms].sort(),
  )
  const own = (await status(call('appointments' + self, p), 200)).items
  assert.equal(own.length, 1)
  assert.equal(own[0].duration, 30)
  assert.equal(own[0].conference, 'ready')
  assert.equal((await status(call('appointments', a), 200)).items[0].duration, 50)
  assert.equal((await status(call('appointments' + target, a), 200)).items[0].conference, 'none')
  const route = 'appointments/' + second.id
  await status(
    call('appointments/' + first.id + self, p, { status: 'cancelled', revision: 1 }, 'PATCH'),
    404,
  )
  await status(call(route + '/call' + target, a, { action: 'clear', revision: 1 }, 'PUT'), 403)
  const choices = (await status(call('charges', a), 200)).choices
  assert.deepEqual(choices.map((c: { fee_cents: number }) => c.fee_cents).sort(), [1000, 2500])
  for (const actor of [s, m, p]) {
    await status(call('charges', actor), 403)
    await status(call('charges/patients', actor), 403)
    await status(call('patients/' + y.id + '/invite' + target, actor, { expected_email: assigned.email }), 403)
  }
  const portal = (
    await call('portal/login', '', { email: assigned.email, password, psychologist_id: org })
  ).cookies[0].value
  const me = await status(call('portal/me', portal), 200)
  // Simular vínculo legado manual igual ao Calendar de outro profissional.
  assert.equal((await status(call('portal/summary', portal), 200)).next.call_access, 'early')
  await db.query(
    'UPDATE appointments SET manual_meet_url=(SELECT meet_url FROM calendar_events WHERE appointment_id=$1) WHERE id=$2',
    [first.id, second.id],
  )
  for (const [path, actor] of [['appointments', a], ['appointments' + self, p]]) {
    assert.equal((await status(call(path, actor), 200)).items[0].call_access, 'unavailable')
  }
  assert.equal((await status(call('portal/summary', portal), 200)).next.call_access, 'unavailable')
  await db.query('UPDATE appointments SET manual_meet_url=NULL WHERE id=$1', [second.id])
  assert.equal((await status(call('portal/summary', portal), 200)).next.call_access, 'early')
  const profile = 'portal/profile'
  const detail = 'patients/' + y.id
  const firstProfile = await status(call(profile, portal), 200)
  const personal = { name: assigned.name, profile_revision: firstProfile.profile_revision }
  for (const bad of [
    { fee: '8' },
    { frequency: 'single' },
    { email: 'outro@example.test' },
    { patient_id: x.id },
    { birth_date: '2032-03-02' },
    { birth_date: '2001-02-29' },
    { cpf: '1234567890' },
    { cpf: '123456789012' },
    { cpf: '1234567890a' },
    { cpf: '000.000.000-00' },
    { photo: 'data:image/jpeg;base64,AAAA' },
    { emergency_name: 'Sem telefone' },
    { mobile: '0000' },
  ])
    await status(call(profile, portal, { ...personal, ...bad }, 'PUT'), 400)
  await status(call(profile, secret()), 401)
  await status(call(profile + '?patient_id=' + x.id, portal), 400)
  const record = await status(
    call(
      profile,
      portal,
      {
        ...personal,
        cpf: '123.456.789-09',
        mobile: '(11) 98888-1234',
        birth_date: '2000-02-29',
        address: 'Rua de Teste, 23',
        emergency_name: 'Contato fictício',
        emergency_phone: '(11) 98765-4321',
      },
      'PUT',
    ),
    200,
  )
  assert.equal(record.registration.cpf, '12345678909')
  assert.equal((await call(chat + self, p)).headers.location, 'https://wa.me/5511988881234')
  assert.equal((await call(chat + target, a)).statusCode, 302)
  await status(call(chat, b), 404)
  await status(call(chat, a), 404)
  const patientsList = await call('patients' + self, p)
  assert.doesNotMatch(patientsList.body, /988881234/)
  assert.equal(patientsList.json().find((r: { id: string }) => r.id === y.id).has_mobile, true)
  assert.equal(record.registration.emergency_phone, '+5511987654321')
  assert.equal(record.profile_revision, personal.profile_revision + 1)
  await status(call(profile, portal, { ...personal, address: 'Outro endereço' }, 'PUT'), 409)
  await status(call(detail + target, a, { ...assigned, fee: '', ...personal }, 'PUT'), 409)
  await status(
    call(
      profile,
      portal,
      { ...personal, profile_revision: record.profile_revision, cpf: '' },
      'PUT',
    ),
    409,
  )
  await status(call(detail, b), 404)
  for (const actor of [s, m]) {
    assert.equal('registration' in (await status(call(detail + target, actor), 200)), false)
  }
  assert.equal('registration' in me, false)
  assert.ok(!(await call('patients' + target, a)).body.includes('Contato fictício'))
  assert.deepEqual((await status(call(detail + self, p), 200)).registration, record.registration)
  await status(
    call(
      detail + self,
      p,
      {
        name: assigned.name,
        frequency: 'weekly',
        profile_revision: record.profile_revision,
        occupation: 'Exemplo',
      },
      'PUT',
    ),
    200,
  )
  const edited = await status(call(profile, portal), 200)
  assert.equal(edited.registration.occupation, 'Exemplo')
  assert.equal(edited.registration.address, record.registration.address)
  const prior = (
    await call('portal/login', '', { email: assigned.email, password, psychologist_id: org })
  ).cookies[0].value
  const fresh = secret()
  const change = { current: password, password: fresh, confirmation: fresh }
  await status(call('portal/password', portal, { ...change, current: 'inválida' }, 'PUT'), 400)
  await status(call('portal/password', portal, { ...change, confirmation: 'outra' }, 'PUT'), 400)
  await status(call('portal/password', portal, change, 'PUT'), 200)
  await status(call(profile, prior), 401)
  await status(call(profile, portal), 200)
  await status(
    call('portal/login', '', { email: assigned.email, password, psychologist_id: org }),
    401,
  )
  await status(
    call('portal/login', '', { email: assigned.email, password: fresh, psychologist_id: org }),
    200,
  )
  assert.equal(me.professional_active, true)
  assert.equal(me.professional, 'Equipe de teste')
  for (const room of rooms) assert.ok(!JSON.stringify(me).includes(room))
  await status(
    call('portal/' + route + '/request', portal, {
      date: '2032-03-01',
      time: '12:00',
      note: 'Privado',
      revision: 1,
    }),
    200,
  )
  for (const actor of [m, s]) {
    await status(call('patients' + target, actor, patient), 403)
    assert.deepEqual(Object.keys((await status(call('patients' + target, actor), 200))[0]).sort(), [
      'email',
      'id',
      'name',
    ])
    assert.deepEqual(Object.keys(await status(call('summary' + target, actor), 200)), [
      'availability',
    ])
    await status(call('availability' + target, actor, schedule, 'PUT'), 403)
    await status(call('google' + target, actor), 403)
    const agenda = await status(call('appointments' + target, actor), 200)
    assert.equal('request_note' in agenda.items[0], false)
    await status(call(route + target, actor, { revision: 2, status: 'completed' }, 'PATCH'), 403)
  }
  const race = await Promise.all([
    call('appointments' + target, m, book(z.id, '10:00')),
    call('appointments' + self, p, book(y.id, '10:10')),
  ])
  assert.deepEqual(race.map((r) => r.statusCode).sort(), [201, 409])
  await status(call(route + target, m, { status: 'declined', revision: 2 }, 'PATCH'), 200)
  now = new Date('2032-03-01T11:56Z')
  await db.query(
    "UPDATE organizations SET billing_blocked=true,billing_grace_until='2032-02-01' WHERE id=$1",
    [org],
  )
  assert.equal((await call('portal/' + route + '/call', portal)).statusCode, 302)
  assert.equal((await call(route + '/call' + self, p)).statusCode, 302)
  await status(call(route + '/call' + target, s), 403)
  await status(call('appointments' + target, m, book(y.id, '14:00')), 403)
  await status(call('patients' + self, p, assigned), 403)
  await db.query(
    'UPDATE organizations SET billing_blocked=false,billing_grace_until=null WHERE id=$1',
    [org],
  )
  await status(call('google/disconnect', a, {}), 200)
  assert.equal((await status(call('google' + self, p), 200)).status, 'connected')
  assert.equal((await call('portal/' + route + '/call', portal)).statusCode, 302)
  const tx = await db.connect()
  try {
    await tx.query('BEGIN')
    await tx.query('SELECT id FROM organizations WHERE id=$1 FOR UPDATE', [org])
    const pending = Promise.all([
      call('appointments' + target, s, book(y.id, '14:00')),
      call('availability' + self, p, schedule, 'PUT'),
      call('patients' + target, a, { ...patient, email: 'new@example.test' }),
    ])
    let waiting = 0
    for (let i = 0; i < 150 && waiting < 3; i++) {
      waiting =
        (
          await tx.query(
            `WITH RECURSIVE blocked(pid) AS (SELECT pg_backend_pid() UNION SELECT p.pid FROM pg_locks p JOIN blocked b ON b.pid=ANY(pg_blocking_pids(p.pid)) WHERE NOT p.granted) SELECT FROM blocked WHERE pid<>pg_backend_pid()`,
          )
        ).rowCount ?? 0
      if (waiting < 3) await new Promise((r) => setTimeout(r, 10))
    }
    await tx.query('UPDATE memberships SET active=false WHERE account_id=$1', [member.id])
    await tx.query('COMMIT')
    assert.equal(waiting, 3)
    assert.deepEqual(
      (await pending).map((r) => r.statusCode),
      [403, 403, 403],
    )
  } finally {
    await tx.query('ROLLBACK')
    tx.release()
  }
  await status(call('me', p), 401)
  await status(call('appointments' + target, s), 403)
  await status(call('patients' + target, a, patient), 403)
  assert.equal((await status(call('patients' + target, a), 200)).length, 2)
  assert.equal((await status(call('appointments' + target, a), 200)).items.length, 2)
  assert.equal((await status(call('portal/me', portal), 200)).professional, 'Equipe de teste')
  assert.equal((await status(call('portal/me', portal), 200)).professional_active, false)
  await status(
    call('portal/' + route + '/request', portal, {
      date: '2032-03-01',
      time: '15:00',
      revision: 3,
    }),
    409,
  )
  await status(call('portal/' + route + '/call', portal), 404)
  assert.equal((await db.query('SELECT FROM google_connections')).rowCount, 0)
  assert.equal((await db.query('SELECT FROM google_identities')).rowCount, 2)
  assert.equal(await runCalendarJob(db, config, now), false)
  await assert.rejects(
    db.query('UPDATE patients SET professional_id=$1 WHERE id=$2', [owner.id, y.id]),
    { code: '23514' },
  )
})

test('Saída de um vínculo retira somente o Google daquela organização. Desativação de identidade vale para todas', async (t) => {
  const { db } = await fixture(t)
  const first = (await seedOffice(db, 'a@example.test', '01/3001')).psychologist_id
  const second = (await seedOffice(db, 'b@example.test', '01/3002')).psychologist_id
  const { id } = await seedMember(db, first, 'professional', 'pro@example.test', secret())
  const tx = await db.connect()
  try {
    await tx.query('BEGIN')
    // Simular um vínculo futuro apenas no esquema descartável, sem alterar o contrato da aplicação.
    await tx.query('ALTER TABLE memberships DROP CONSTRAINT memberships_account_id_key')
    await tx.query(
      "INSERT INTO memberships(organization_id,account_id,role) VALUES($1,$2,'professional')",
      [second, id],
    )
    await tx.query("INSERT INTO professional_profiles VALUES($1,$2,'Teste','other',null)", [
      second,
      id,
    ])
    await tx.query(`
    INSERT INTO sessions SELECT organization_id::text,account_id,0,now()+interval '1 hour',organization_id FROM memberships WHERE role='professional';
    INSERT INTO google_oauth(psychologist_id,state_hash,session_hash,verifier,expires_at,professional_id) SELECT organization_id,token_hash,token_hash,'fixture',expires_at,account_id FROM sessions;
    INSERT INTO google_connections SELECT organization_id,'fixture',null,account_id FROM sessions;
    INSERT INTO patients(psychologist_id,professional_id,name,email,frequency)
    SELECT organization_id,account_id,'Paciente','p@example.test','weekly' FROM sessions;
    INSERT INTO appointments(psychologist_id,professional_id,patient_id,starts_at,ends_at,mode)
    SELECT psychologist_id,professional_id,id,now()+interval '1 day',now()+interval '25 hours','online' FROM patients;
    INSERT INTO calendar_events(psychologist_id,professional_id,appointment_id,state,meet_url)
    SELECT psychologist_id,professional_id,id,'ready','https://meet.google.com/abc-defg-hij' FROM appointments;`)
    async function remaining(orgs: string[]) {
      for (const source of [
        'google_oauth',
        'google_connections',
        "calendar_events WHERE state='ready' AND meet_url IS NOT NULL",
      ])
        assert.deepEqual(
          (
            await tx.query('SELECT psychologist_id FROM ' + source + ' ORDER BY psychologist_id')
          ).rows.map((r) => r.psychologist_id),
          orgs,
        )
      assert.equal(
        (await tx.query("SELECT FROM calendar_events WHERE state='remove' AND meet_url IS NULL"))
          .rowCount,
        2 - orgs.length,
      )
    }
    await remaining([first, second].sort())
    await tx.query(
      'UPDATE memberships SET active=false WHERE organization_id=$1 AND account_id=$2',
      [first, id],
    )
    await remaining([second])
    await tx.query('UPDATE accounts SET active=false WHERE id=$1', [id])
    await remaining([])
  } finally {
    await tx.query('ROLLBACK')
    tx.release()
  }
})

test('Ficha básica exige revisão; convite somente para destinatário confirmado, sem efeito em erro', async (t) => {
  const { app, db, outbox } = await fixture(t)
  const owner = await seedOffice(db, 'edicao@example.test', '01/4545')
  const a = secret(), b = secret()
  await seedSession(db, a, owner.id)
  await seedSession(db, b, owner.id)
  const call = (path: string, token: string, method: 'GET'|'PUT'|'POST' = 'GET', payload?: object) =>
    app.inject({ url: '/api/' + path, method, payload, headers: { 'x-psique': '1' }, cookies: { psique: token } })
  const original = { name: 'Paciente antigo', email: 'antigo@example.test', frequency: 'weekly', fee: '' }
  const created = await call('patients', a, 'POST', original)
  assert.equal(created.statusCode, 201)
  const id = created.json().id
  const path = 'patients/' + id
  const initial = (await call(path, a)).json()
  const next = { ...original, name: 'Paciente atual', email: 'atual@example.test', profile_revision: initial.profile_revision }
  assert.equal((await call(path, b, 'PUT', next)).statusCode, 200)
  const current = await call(path, a)
  assert.equal(current.json().profile_revision, initial.profile_revision + 1)
  for (const [payload, code] of [[original, 400], [{ ...original, profile_revision: initial.profile_revision }, 409]] as const) {
    assert.equal((await call(path, a, 'PUT', payload)).statusCode, code)
    assert.deepEqual((await call(path, a)).json(), current.json())
  }
  const before = (await db.query('SELECT email,name,portal_version,link_hash,link_expires_at,profile_revision FROM patients WHERE id=$1',[id])).rows[0]
  assert.equal((await call(path + '/invite', a, 'POST', {})).statusCode, 400)
  assert.equal((await call(path + '/invite', a, 'POST', { expected_email: original.email })).statusCode, 409)
  assert.deepEqual((await db.query('SELECT email,name,portal_version,link_hash,link_expires_at,profile_revision FROM patients WHERE id=$1',[id])).rows[0], before)
  assert.equal((await db.query("SELECT FROM mail_outbox WHERE patient_id=$1 AND kind='patient_invite'",[id])).rowCount,0)
  assert.deepEqual(await readdir(outbox), [])
  assert.equal((await call(path + '/invite', b, 'POST', { expected_email: next.email })).statusCode, 202)
  const jobs=await readdir(outbox)
  assert.equal(jobs.length,1)
  assert.equal(JSON.parse(await readFile(join(outbox,jobs[0]),'utf8')).email,next.email)
  assert.equal((await db.query('SELECT FROM patients WHERE id=$1 AND email=$2 AND link_hash IS NOT NULL',[id,next.email])).rowCount,1)
})

test('Leitura clínica revalida sessão/vínculo após espera; titular conserva histórico inativo e outro tenant não recebe dados', async (t) => {
  const { app, db } = await fixture(t)
  const owner = await seedOffice(db,'consultorio-read@example.test','01/4546')
  const other = await seedOffice(db,'consultorio-separado@example.test','01/4547')
  const pro = await seedMember(db, owner.psychologist_id, 'professional', 'pro-read@example.test', secret())
  const staff=secret(), a=secret(), b=secret()
  await seedSession(db, staff, pro.id)
  await seedSession(db, a, owner.id)
  await seedSession(db, b, other.id)
  const { rows:[patient] } = await db.query(
    "INSERT INTO patients(psychologist_id,professional_id,name,email,frequency,registration) VALUES($1,$2,'Paciente restrito','p@example.test','weekly',$3) RETURNING id",
    [owner.psychologist_id,pro.id,{occupation:'DADO PRIVADO FICTICIO'}],
  )
  const path='patients/' + patient.id
  const get=(token:string,target:string)=>app.inject({url:'/api/'+path+'?professional_id='+target,cookies:{psique:token}})
  assert.equal((await get(staff,'self')).statusCode,200)
  assert.equal((await get(b,pro.id)).statusCode,403)
  const tx=await db.connect()
  try {
    await tx.query('BEGIN')
    await tx.query('LOCK TABLE patients IN ACCESS EXCLUSIVE MODE')
    const pending=get(staff,'self')
    let waiting=0
    for(let i=0;i<150&&waiting<1;i++){
      waiting=(await tx.query("SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))")).rowCount ?? 0
      if(!waiting)await new Promise(r=>setTimeout(r,10))
    }
    assert.equal(waiting,1,'Leitura aguardava acesso à tabela depois da autorização inicial')
    await tx.query('UPDATE memberships SET active=false WHERE organization_id=$1 AND account_id=$2',[owner.psychologist_id,pro.id])
    await tx.query('COMMIT')
    const denied=await pending
    assert.equal(denied.statusCode,403,denied.body)
    assert.doesNotMatch(denied.body,/DADO PRIVADO FICTICIO|Paciente restrito|p@example.test/)
  } finally {
    await tx.query('ROLLBACK')
    tx.release()
  }
  assert.equal((await get(staff,'self')).statusCode,401)
  const history=await get(a,pro.id)
  assert.equal(history.statusCode,200,history.body)
  assert.equal(history.json().registration.occupation,'DADO PRIVADO FICTICIO')
  assert.equal((await get(b,pro.id)).statusCode,403)
  assert.equal((await db.query('SELECT FROM patients WHERE id=$1 AND professional_id=$2',[patient.id,pro.id])).rowCount,1)
})

test('Listagem paginada de pacientes mantém contagem exata, filtros, edição, convite e isolamento por vínculo',async(t)=>{
  const {db,app}=await fixture(t)
  const owner=await seedOffice(db,'crud-pages@example.test','12/50041')
  const other=await seedOffice(db,'crud-other@example.test','12/50042')
  const pro=await seedMember(db,owner.psychologist_id,'professional','crud-pro@example.test',secret())
  const secretary=await seedMember(db,owner.psychologist_id,'secretary','crud-secretary@example.test',secret())
  const a=secret(),b=secret(),c=secret(),d=secret()
  for(const [token,id] of [[a,owner.id],[b,other.id],[c,pro.id],[d,secretary.id]])await seedSession(db,token,id)
  const org=owner.psychologist_id
  await db.query(
    `INSERT INTO patients(psychologist_id,name,email,frequency,portal_password,link_hash,link_expires_at,link_clinic_version)
    SELECT $1,'Álvaro Homônimo','pac-'||n||'@example.test','weekly',CASE WHEN n%3=0 THEN 'x' END,
     CASE WHEN n%3=1 THEN gen_random_uuid()::text END,CASE WHEN n%3=1 THEN now()+interval '1 day' END,CASE WHEN n%3=1 THEN 0 END FROM generate_series(1,130)n`,[org],
  )
  await db.query("INSERT INTO patients(psychologist_id,professional_id,name,email,frequency) VALUES($1,$2,'Só do profissional','pro@example.test','single')",[org,pro.id])
  await db.query("INSERT INTO patients(psychologist_id,name,email,frequency) VALUES($1,'Outro consultório','outro@example.test','single')",[other.psychologist_id])
  const call=(path:string,token:string,payload?:object,method:'GET'|'POST'|'PUT'|'DELETE'=payload?'POST':'GET')=>app.inject({url:'/api/'+path,method,payload,headers:{'x-psique':'1'},cookies:{psique:token}})
  let cursor:string|undefined, ids:string[]=[]
  for(let i=0;i<20;i++){
    const r=await call('patients/page',a,{search:'alvaro',limit:17,cursor})
    assert.equal(r.statusCode,200,r.body)
    const data=r.json()
    assert.equal(data.total,130);assert.equal(data.matching,130);assert.ok(data.items.length<=17)
    ids.push(...data.items.map((p:any)=>p.id)); cursor=data.next_cursor
    if(!cursor)break
  }
  assert.equal(ids.length,130);assert.equal(new Set(ids).size,130)
  assert.equal((await call('patients',a)).statusCode,409)
  const active=(await call('patients/page',a,{filter:'active',limit:100})).json()
  assert.equal(active.total,130);assert.equal(active.matching,43);assert.ok(active.items.every((p:any)=>p.access==='active'))
  const pending=(await call('patients/page',a,{filter:'pending',limit:100})).json()
  await db.query("UPDATE patients SET link_expires_at=now()-interval '1 minute' WHERE psychologist_id=$1 AND email='pac-1@example.test'",[org])
  await db.query("UPDATE patients SET link_clinic_version=-1 WHERE psychologist_id=$1 AND email='pac-4@example.test'",[org])
  assert.equal((await call('summary',a)).json().pending_invites,42)
  assert.equal((await call('summary',b)).json().pending_invites,0)
  assert.equal('pending_invites' in (await call('summary?professional_id=self',c)).json(),false)
  assert.equal('pending_invites' in (await call('summary?professional_id='+owner.id,d)).json(),false)
  assert.equal(pending.matching,44);assert.ok(pending.items.every((p:any)=>['invited','expired','revoked'].includes(p.access)))
  const foreign=await call('patients/page?professional_id='+pro.id,b,{})
  assert.equal(foreign.statusCode,403)
  const own=(await call('patients/page?professional_id=self',c,{})).json()
  assert.equal(own.total,1);assert.equal(own.items[0].email,'pro@example.test');assert.equal('fee_cents' in own.items[0],false)
  const coordinated=(await call('patients/page?professional_id='+owner.id,d,{limit:1})).json()
  assert.deepEqual(Object.keys(coordinated.items[0]).sort(),['email','id','name'])
  assert.equal((await call('patients/page?professional_id='+owner.id,d,{filter:'active'})).statusCode,403)
  const first=(await call('patients/page',a,{limit:1})).json()
  assert.equal((await call('patients/page',a,{limit:1,filter:'active',cursor:first.next_cursor})).statusCode,400)
  assert.equal((await call('patients/page',b,{limit:1,cursor:first.next_cursor})).statusCode,400)
  const target=(await call('patients/page',a,{search:'pac-2@example.test'})).json().items[0]
  assert.equal(target.access,'inactive')
  const detail=(await call('patients/'+target.id,a)).json()
  const edited=await call('patients/'+target.id,a,{name:'Alterado paginado',email:target.email,frequency:'single',fee:'',profile_revision:detail.profile_revision},'PUT')
  assert.equal(edited.statusCode,200,edited.body)
  assert.equal((await call('patients/page',a,{search:'alterado paginado'})).json().matching,1)
  assert.equal((await call('patients/'+target.id+'/invite',a,{expected_email:target.email})).statusCode,202)
  assert.equal((await call('patients/page',a,{filter:'pending',limit:1})).json().matching,45)
  const removable=(await call('patients/page',a,{search:'pac-5@example.test'})).json().items[0]
  assert.equal((await call('patients/'+removable.id,a,{},'DELETE')).statusCode,200)
  const after=(await call('patients/page',a,{limit:1})).json()
  assert.equal(after.total,129)
  assert.equal((await db.query('SELECT FROM patients WHERE id=$1',[removable.id])).rowCount,0)
})
