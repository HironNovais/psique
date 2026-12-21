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
    frequency: 'Semanal',
    fee: '',
  }
  const assigned = { name: 'Paciente da equipe', email: 'two@example.test', frequency: 'Quinzenal' }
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
  assert.deepEqual(Object.keys(z).sort(), ['email', 'frequency', 'id', 'name'])
  await status(call('patients/' + x.id + self, p), 404)
  await status(call('patients/' + y.id, a), 404)
  await status(call('patients/' + y.id + self, p, assigned, 'PUT'), 400)
  await status(
    call('patients/' + y.id + self, p, { name: assigned.name, frequency: 'Semanal' }, 'PUT'),
    200,
  )
  await status(call('patients/' + y.id + self, p, {}, 'DELETE'), 403)
  const book = (patient_id: string, time = '09:00') => ({
    patient_id,
    date: '2032-03-01',
    time,
    mode: 'Online',
  })
  await status(call('appointments' + target, a, book(x.id)), 400)
  await status(call('appointments' + self, p, book(x.id)), 400)
  await status(call('appointments', a, book(y.id)), 400)
  const connect = async (actor: string, subject: string, code = 200) => {
    control.subject = subject
    const route = (await status(call('google/start' + self, actor, {}), 200)).url
    const params = Object.fromEntries(new URL(route, 'https://example.test').searchParams)
    return status(call('google/callback' + self, actor, params), code)
  }
  await connect(a, 'first')
  await connect(p, 'first', 409)
  await status(call('google/start' + target, a, {}), 403)
  const [first, second] = await Promise.all([
    status(call('appointments', a, book(x.id)), 201),
    status(call('appointments' + target, s, book(y.id)), 201),
  ])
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
  control.create = async () => ({ state: 'ready', url: automated })
  for (let i = 0; i < 2; i++) assert.ok(await runCalendarJob(db, config, now))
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
    await status(call('patients/' + y.id + '/invite' + target, actor, {}), 403)
  }
  await status(call('patients/' + y.id + '/invite', a, {}), 409)
  await status(call('patients/' + y.id + '/invite' + target, a, {}), 202)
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
  const portal = (
    await call('portal/login', '', { email: assigned.email, password, psychologist_id: org })
  ).cookies[0].value
  const me = await status(call('portal/me', portal), 200)
  assert.equal(me.professional_active, true)
  assert.equal(me.professional, 'Equipe de teste')
  assert.ok(!JSON.stringify(me).includes(automated))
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
