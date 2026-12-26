import { createConnection } from 'node:net'
import { once } from 'node:events'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { checkEnvironment } from '../server/installation.ts'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { bootstrap } from '../server/db.ts'
import { tokenHash } from '../server/auth.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { fixture, activateAdminOffice, adminActivationLetter } from './fixture.ts'
import type { Account } from '../contracts.ts'

test('Captação isolada, acesso por perfil e suspensão', async (t) => {
  const { db, app, admin, outbox } = await fixture(t)
  const password = randomBytes(20).toString('hex')
  const alice = {
    name: 'Alice Teste',
    email: 'alice@example.test',
    password,
    crp: '01/10001',
    plan: 'monthly',
    active: 'active',
  }
  const bia = { ...alice, name: 'Bia Teste', email: 'bia@example.test', crp: '01/10002' }
  const officeInput = ({ password: _, ...input }: typeof alice) => input
  const path = '/api/admin/psychologists'
  const request = (
    url: string,
    token = '',
    payload?: object,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' = payload ? 'POST' : 'GET',
  ) =>
    app.inject({ url, method, payload, headers: { 'x-psique': '1' }, cookies: { psique: token } })
  const login = async (user: typeof admin, code = 200) => {
    const response = await request('/api/login', '', { email: user.email, password: user.password })
    assert.equal(response.statusCode, code, response.body)
    if (code !== 200) return ''
    const cookie = response.cookies[0]
    assert.ok(cookie.httpOnly && cookie.sameSite === 'Strict')
    return cookie.value
  }
  assert.equal((await request(path)).statusCode, 401)
  assert.equal((await request('/api/leads')).statusCode, 401)
  assert.equal(
    (await app.inject({ method: 'POST', url: '/api/login', payload: admin })).statusCode,
    403,
  )
  await login({ ...admin, password }, 401)
  const root = await login(admin)
  assert.equal((await request('/api/leads', root)).statusCode, 403)
  assert.equal(
    (await request(path, root, { ...officeInput(alice), crp: 'invalido' })).statusCode,
    400,
  )
  assert.equal((await request(path, root, { ...officeInput(alice), plan: 'inventado' })).statusCode,400)
  const create = async (data: typeof alice) => {
    const response = await request(path, root, officeInput(data))
    assert.equal(response.statusCode, 201, response.body)
    assert.ok(!response.body.includes('password'))
    await activateAdminOffice(app, db, outbox, data)
    return response.json<Account>().psychologist_id
  }
  const a = await create(alice)
  const b = await create(bia)
  assert.equal(
    (await request(path, root, { ...officeInput(alice), email: 'outro@example.test' })).statusCode,
    409,
  )
  assert.equal(
    (await request(path, root, { ...officeInput(bia), crp: '01/00000' })).statusCode,
    400,
  )
  const directory = (await request('/api/professionals')).json()
  assert.equal(directory.length, 2)
  assert.deepEqual(Object.keys(directory[0]).sort(), ['crp', 'name', 'psychologist_id'])
  const contact = { name: 'Contato A', email: 'contato-a@example.test', psychologist_id: a }
  assert.equal((await request('/api/leads', '', { ...contact, email: 'erro' })).statusCode, 400)
  assert.equal((await request('/api/leads', '', { ...contact, password })).statusCode, 400)
  assert.equal((await request('/api/leads', '', contact)).statusCode, 201)
  assert.equal(
    (
      await request('/api/leads', '', {
        ...contact,
        name: 'Contato B',
        email: 'contato-b@example.test',
        psychologist_id: b,
      })
    ).statusCode,
    201,
  )
  assert.equal((await db.query('SELECT id FROM accounts')).rowCount, 3)
  await login({ ...contact, password }, 401)
  const sessionA = await login(alice)
  const sessionB = await login(bia)
  for (const [token, name] of [
    [sessionA, 'Contato A'],
    [sessionB, 'Contato B'],
  ]) {
    const leads = (await request('/api/leads', token)).json()
    assert.deepEqual(
      leads.map((row: { name: string }) => row.name),
      [name],
    )
    assert.equal((await request(path, token)).statusCode, 403)
    assert.equal((await request(path, token, alice)).statusCode, 403)
    assert.equal((await request(path + '/' + a, token, { active: false }, 'PATCH')).statusCode, 403)
  }
  assert.equal((await request('/api/leads?psychologist_id=' + b, sessionA)).statusCode, 400)
  await t.test('Pacientes e disponibilidade pertencem ao consultório autenticado', async () => {
    const patients = '/api/patients'
    const sample = {
      name: 'Paciente A',
      email: 'pessoa@example.test',
      frequency: 'weekly',
      fee: '123,45',
    }
    assert.equal((await request(patients, '', sample)).statusCode, 401)
    assert.equal((await request(patients, root)).statusCode, 403)
    assert.equal((await request('/api/summary', root)).statusCode, 403)
    assert.equal(
      (await request(patients, sessionA, { ...sample, psychologist_id: b })).statusCode,
      400,
    )
    assert.equal((await request(patients + '?psychologist_id=' + b, sessionA)).statusCode, 400)
    const context = (await request('/api/me', sessionA)).headers['x-psique-context']
    assert.ok(context && context !== sessionA)
    const stale = await app.inject({
      url: patients,
      method: 'POST',
      payload: sample,
      cookies: { psique: sessionB },
      headers: { 'x-psique': '1', 'x-psique-context': context },
    })
    assert.equal(stale.statusCode, 409)
    assert.equal(stale.headers['x-psique-refresh'], '1')
    const created = await request(patients, sessionA, sample)
    assert.equal(created.statusCode, 201, created.body)
    const item = patients + '/' + created.json().id
    const detail = (await request(item, sessionA)).json()
    assert.equal(detail.fee_cents, 12345)
    assert.equal((await request(patients, sessionA, sample)).statusCode, 409)
    assert.deepEqual((await request(patients, sessionB)).json(), [])
    assert.equal((await request(item, sessionB)).statusCode, 404)
    assert.equal((await request(item, sessionB, { ...sample, profile_revision: detail.profile_revision }, 'PUT')).statusCode, 404)
    assert.equal((await request(item, sessionB, {}, 'DELETE')).statusCode, 404)
    assert.equal(
      (await request(patients, sessionB, { ...sample, name: 'Paciente B' })).statusCode,
      201,
    )
    assert.equal(
      (await request(item, sessionA, { ...sample, name: 'Nome atualizado', profile_revision: detail.profile_revision }, 'PUT')).json().name,
      'Nome atualizado',
    )
    const hours = { days: [1, 3], starts_at: '09:00', ends_at: '12:00', duration: '50', fee: '145' }
    const save = (data: object) => request('/api/availability', sessionA, data, 'PUT')
    for (const invalid of [
      { days: [] },
      { days: [1, 1] },
      { duration: '0' },
      { ends_at: '09:20' },
      { starts_at: '24:00' },
      { fee: '-5' },
      { psychologist_id: b },
    ]) {
      assert.equal((await save({ ...hours, ...invalid })).statusCode, 400)
    }
    assert.equal((await save(hours)).statusCode, 200)
    assert.equal((await save({ ...hours, fee: '160,12' })).json().fee_cents, 16012)
    const summary = async (token: string) => (await request('/api/summary', token)).json()
    assert.equal((await summary(sessionA)).availability.fee_cents, 16012)
    assert.equal((await summary(sessionB)).availability, null)
    assert.equal((await request(item, sessionA, {}, 'DELETE')).statusCode, 200)
    assert.equal((await summary(sessionA)).patients, 0)
    assert.equal((await summary(sessionB)).patients, 1)
    assert.equal((await request(patients, sessionB)).json()[0].name, 'Paciente B')
    assert.equal((await db.query('SELECT id FROM accounts')).rowCount, 3)
  })
  const setStatus = (active: boolean) => request(path + '/' + a, root, { active }, 'PATCH')
  const resetRequest = () => request('/api/password/request', '', { email: alice.email })
  const previouslySent = await readdir(outbox)
  const accepted = await resetRequest()
  const [receiptFile] = (await readdir(outbox)).filter((f) => !previouslySent.includes(f))
  const beforeSuspension = JSON.parse(await readFile(join(outbox, receiptFile), 'utf8')).path.split(
    '#',
  )[1]
  assert.equal((await setStatus(false)).json().active, false)
  const suspended = await resetRequest()
  assert.equal(suspended.statusCode, 202)
  assert.equal(suspended.body, accepted.body)
  assert.deepEqual((await readdir(outbox)).sort(), [...previouslySent, receiptFile].sort())
  assert.equal((await request('/api/leads', sessionA)).statusCode, 401)
  assert.equal((await request('/api/leads', '', contact)).statusCode, 409)
  assert.equal((await request('/api/professionals')).json().length, 1)
  await login(alice, 401)
  assert.equal((await setStatus(true)).json().active, true)
  assert.equal(
    (await request('/api/password/reset', '', { token: beforeSuspension, password })).statusCode,
    400,
  )
  assert.equal((await request('/api/leads', sessionA)).statusCode, 401)
  assert.equal((await request('/api/leads', await login(alice))).json()[0].name, 'Contato A')
  assert.equal((await request('/api/logout', sessionB, {})).statusCode, 200)
  assert.equal((await request('/api/me', sessionB)).statusCode, 401)
  await db.query("UPDATE sessions SET expires_at=now()-interval '1 minute'")
  assert.equal((await request(path, root)).statusCode, 401)
  for (let i = 0; i < 4; i++) await request('/api/login', '', {})
  assert.equal((await request('/api/login', '', admin)).statusCode, 429)
})

test('Recuperação privada, expiração, concorrência e revogação', async (t) => {
  const { app, db, admin, outbox } = await fixture(t)
  const post = (url: string, payload: object) =>
    app.inject({ url: '/api/' + url, method: 'POST', payload, headers: { 'x-psique': '1' } })
  const sessions = await Promise.all([post('login', admin), post('login', admin)])
  const request = (email: string) => post('password/request', { email })
  const password = randomBytes(20).toString('hex')
  const reset = (token: string) => post('password/reset', { token, password })
  const absent = await request('fora@example.test')
  assert.equal(absent.statusCode, 202)
  assert.deepEqual(await readdir(outbox), [])
  async function issue() {
    const before = await readdir(outbox)
    const response = await request(admin.email)
    assert.equal(response.statusCode, 202)
    assert.equal(response.body, absent.body)
    const file = join(
      outbox,
      (await readdir(outbox)).find((item) => !before.includes(item))!,
    )
    assert.equal((await stat(file)).mode & 0o077, 0)
    const receipt = JSON.parse(await readFile(file, 'utf8'))
    const token = receipt.path.split('#')[1]
    assert.equal(token.length, 64)
    assert.equal(
      (await db.query('SELECT reset_hash FROM accounts')).rows[0].reset_hash,
      tokenHash(token),
    )
    assert.ok(
      Math.abs(
        Date.parse(receipt.expires_at) -
          Date.parse(receipt.created_at) -
          Number(process.env.RESET_MINUTES ?? 30) * 60000,
      ) < 3000,
    )
    return token
  }
  const expired = await issue()
  await db.query("UPDATE accounts SET reset_expires_at=now()-interval '1 second'")
  assert.equal((await reset(expired)).statusCode, 400)
  const old = await issue()
  const token = await issue()
  assert.equal((await reset(old)).statusCode, 400)
  const pair = await Promise.all([reset(token), reset(token)])
  assert.deepEqual(pair.map((r) => r.statusCode).sort(), [200, 400])
  assert.equal((await reset(token)).statusCode, 400)
  assert.equal((await reset(token)).statusCode, 429)
  assert.equal((await post('login', admin)).statusCode, 401)
  assert.equal((await post('login', { ...admin, password })).statusCode, 200)
  for (const s of sessions) {
    assert.equal(
      (await app.inject({ url: '/api/me', cookies: { psique: s.cookies[0].value } })).statusCode,
      401,
    )
  }
  await request(admin.email)
  assert.equal((await request(admin.email)).statusCode, 429)
})

test('Apenas um Super Admin em inicializações concorrentes', async (t) => {
  const { db, admin } = await fixture(t)
  await db.query("DELETE FROM accounts WHERE role='admin'")
  const attempts = await Promise.allSettled([
    bootstrap(db, admin.email, admin.password),
    bootstrap(db, 'admin2@example.test', admin.password),
  ])
  assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 1)
  assert.equal((await db.query("SELECT id FROM accounts WHERE role='admin'")).rowCount, 1)
})

test('Agenda por consultório, simultaneidade, duração e histórico', async (t) => {
  let now = new Date('2032-03-01T02:30:00Z')
  const { app, db, admin, outbox } = await fixture(t, false, () => now)
  const url = '/api/appointments'
  const request = (
    path: string,
    token: string,
    payload?: object,
    method: 'POST' | 'GET' | 'PUT' | 'PATCH' | 'DELETE' = payload ? 'POST' : 'GET',
  ) =>
    app.inject({
      url: path,
      method,
      payload,
      headers: { 'x-psique': '1' },
      cookies: { psique: token },
    })
  async function login(user: typeof admin) {
    const response = await request('/api/login', '', user)
    assert.equal(response.statusCode, 200)
    return response.cookies[0].value
  }
  const root = await login(admin)
  async function clinic(n: number) {
    const user = { email: 'prof' + n + '@example.test', password: randomBytes(16).toString('hex') }
    const account = await request('/api/admin/psychologists', root, {
      email: user.email,
      name: 'Teste ' + n,
      crp: '01/2345' + n,
      plan: 'monthly',
      active: 'active',
    })
    assert.equal(account.statusCode, 201, account.body)
    await activateAdminOffice(app, db, outbox, user)
    const token = await login(user)
    const patient = await request('/api/patients', token, {
      name: 'Pessoa ' + n,
      email: 'p' + n + '@example.test',
      frequency: 'single',
      fee: '',
    })
    return { token, id: account.json().psychologist_id, patient: patient.json().id }
  }
  const a = await clinic(1),
    b = await clinic(2)
  const read = async (token: string) => (await request(url, token)).json()
  const settings = {
    days: [1, 3],
    starts_at: '09:00',
    ends_at: '12:00',
    duration: '50',
    fee: '180',
  }
  const input = { patient_id: a.patient, date: '2032-03-01', time: '09:00', mode: 'online' }
  const create = (changes: object = {}) => request(url, a.token, { ...input, ...changes })
  assert.equal((await request(url, '')).statusCode, 401)
  assert.equal((await request(url, root)).statusCode, 403)
  assert.equal((await read(a.token)).today, '2032-02-29')
  now = new Date('2032-03-01T11:00:00Z')
  assert.equal((await create()).statusCode, 409)
  await db.query("UPDATE patients SET portal_password='fixture' WHERE id IN ($1,$2)", [
    a.patient,
    b.patient,
  ])
  assert.equal((await create()).statusCode, 409)
  for (const actor of [a, b])
    assert.equal((await request('/api/availability', actor.token, settings, 'PUT')).statusCode, 200)
  for (const invalid of [
    { date: '2032-02-30' },
    { date: '2032-02-23' },
    { date: '2032-03-02' },
    { time: '24:00' },
    { time: '08:59' },
    { time: '11:11' },
    { patient_id: b.patient },
    { psychologist_id: b.id },
  ]) {
    assert.equal((await create(invalid)).statusCode, 400, JSON.stringify(invalid))
  }
  const results = await Promise.all([create(), create()])
  assert.deepEqual(
    results.map((r) => r.statusCode).sort(),
    [201, 409],
    results.map((r) => r.body).join(','),
  )
  const first = results.find((r) => r.statusCode === 201)!.json()
  const item = url + '/' + first.id
  const change = (status: string, revision = 1, token = a.token) =>
    request(item, token, { status, revision }, 'PATCH')
  const move = (time: string, revision = 1, token = a.token) =>
    request(item, token, { date: input.date, time, mode: 'in_person', revision }, 'PUT')
  assert.equal((await create({ time: '09:49' })).statusCode, 409)
  assert.equal((await create({ time: '09:50' })).statusCode, 201)
  assert.equal((await change('completed')).statusCode, 409)
  assert.equal((await move('10:00')).statusCode, 409)
  assert.equal((await move('11:10', 1, b.token)).statusCode, 404)
  assert.equal((await change('cancelled', 1, b.token)).statusCode, 404)
  assert.equal((await request(url + '?psychologist_id=' + a.id, b.token)).statusCode, 400)
  assert.deepEqual((await read(b.token)).items, [])
  assert.equal((await request(url, b.token, { ...input, patient_id: b.patient })).statusCode, 201)
  assert.equal((await read(b.token)).items[0].patient, 'Pessoa 2')
  await assert.rejects(
    db.query(
      "INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode) VALUES($1,$2,now(),now()+interval '1 hour','online')",
      [a.id, b.patient],
    ),
    { code: '23503' },
  )
  assert.equal((await move('11:10')).statusCode, 200)
  assert.equal((await move('11:00')).statusCode, 409)
  assert.equal((await change('cancelled', 2)).statusCode, 200)
  assert.equal((await change('completed', 3)).statusCode, 409)
  assert.equal((await move('11:00', 3)).statusCode, 409)
  assert.equal((await create({ time: '11:10' })).statusCode, 201)
  assert.equal((await create({ date: '2032-03-08' })).statusCode, 201)
  assert.equal(
    (await request('/api/availability', a.token, { ...settings, duration: '60' }, 'PUT'))
      .statusCode,
    200,
  )
  assert.equal((await create({ date: '2032-03-08', time: '11:10' })).statusCode, 400)
  const week = (await request(url + '/week', a.token)).json()
  assert.equal(week.items.length, 3)
  assert.equal(week.items[0].duration, 50)
  assert.equal(week.items[0].time, '09:50')
  assert.ok(week.items.some((r: { status: string }) => r.status === 'cancelled'))
  assert.equal((await request('/api/patients/' + a.patient, a.token, {}, 'DELETE')).statusCode, 409)
  now = new Date('2032-03-01T13:40:00Z')
  const ended = url + '/' + week.items[0].id
  assert.equal(
    (await request(ended, a.token, { status: 'completed', revision: 1 }, 'PATCH')).statusCode,
    200,
  )
  assert.equal(
    (await request(ended, a.token, { status: 'cancelled', revision: 2 }, 'PATCH')).statusCode,
    409,
  )
  assert.equal(
    (
      await request(
        ended,
        a.token,
        { date: input.date, time: '11:00', mode: 'online', revision: 2 },
        'PUT',
      )
    ).statusCode,
    409,
  )
  assert.equal((await read(a.token)).items[0].status, 'completed')
  const other = (await read(b.token)).items[0]
  assert.equal(
    (
      await request(
        url + '/' + other.id,
        b.token,
        { status: 'cancelled', revision: other.revision },
        'PATCH',
      )
    ).statusCode,
    200,
  )
  assert.equal((await request('/api/patients/' + b.patient, b.token, {}, 'DELETE')).statusCode, 409)
})

test('Portal isolado, convites concorrentes, recuperação e decisão clínica', async (t) => {
  const { app, db, admin, outbox } = await fixture(t, false, () => new Date('2032-03-01T11:00Z'))
  const call = (
    url: string,
    token = '',
    payload?: object,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' = payload ? 'POST' : 'GET',
  ) =>
    app.inject({
      url: '/api/' + url,
      method,
      headers: { 'x-psique': '1' },
      cookies: url.startsWith('portal/') ? { psique_patient: token } : { psique: token },
      payload,
    })
  const password = () => randomBytes(18).toString('hex')
  async function login(data: typeof admin) {
    const res = await call('login', '', data)
    assert.equal(res.statusCode, 200)
    return res.cookies[0].value
  }
  const root = await login(admin)
  async function office(n: number) {
    const creds = { email: 'clinic' + n + '@example.test', password: password() }
    const created = await call('admin/psychologists', root, {
      email: creds.email,
      name: 'Profissional ' + n,
      crp: '01/3344' + n,
      plan: 'monthly',
      active: 'active',
    })
    assert.equal(created.statusCode, 201, created.body)
    await activateAdminOffice(app, db, outbox, creds)
    const staff = await login(creds)
    const id = created.json().psychologist_id
    await call(
      'availability',
      staff,
      { days: [1, 3], starts_at: '09:00', ends_at: '18:00', duration: '50', fee: '100' },
      'PUT',
    )
    return { id, staff, creds }
  }
  const a = await office(1),
    b = await office(2)
  async function enroll(clinic: typeof a, n: number, time: string) {
    const data = {
      name: 'Pessoa ' + n,
      email: 'person' + n + '@example.test',
      frequency: 'weekly',
      fee: '',
    }
    const id = (await call('patients', clinic.staff, data)).json().id
    const creds = { email: data.email, psychologist_id: clinic.id, password: password() }
    const schedule = () =>
      call('appointments', clinic.staff, {
        patient_id: id,
        date: '2032-03-01',
        time,
        mode: 'online',
      })
    return { id, data, creds, clinic, schedule, appointment: '' }
  }
  const x = await enroll(a, 1, '09:00'),
    y = await enroll(a, 2, '10:00'),
    z = await enroll(b, 1, '09:00')
  const invite = (user: typeof x, actor = user.clinic.staff) =>
    call('patients/' + user.id + '/invite', actor, { expected_email: user.data.email })
  const seen = new Set<string>(await readdir(outbox))
  async function receipt(kind = 'patient_invite') {
    const files = (await readdir(outbox)).filter((f) => !seen.has(f))
    assert.equal(files.length, 1)
    seen.add(files[0])
    const path = join(outbox, files[0])
    assert.equal((await stat(path)).mode & 0o777, 0o600)
    const data = JSON.parse(await readFile(path, 'utf8'))
    assert.equal(data.type, kind)
    return data.path.split('#')[1] as string
  }
  const consume = (token: string, pass: string, action = 'activate') =>
    call('portal/' + action, '', { token, password: pass, confirmation: pass })
  const getLink = async (user: typeof x) => {
    const res = await invite(user)
    assert.equal(res.statusCode, 202, res.body)
    assert.deepEqual(res.json(), { local: true })
    return receipt()
  }
  assert.equal((await invite(x, b.staff)).statusCode, 409)
  assert.equal((await invite(x, root)).statusCode, 403)
  const firstBooking = await x.schedule()
  assert.equal(firstBooking.statusCode, 201, firstBooking.body)
  x.appointment = firstBooking.json().id
  assert.equal((await call('appointments/patients', a.staff)).json().length, 2)
  await db.query('UPDATE clinics SET billing_blocked=true WHERE psychologist_id=$1', [a.id])
  const first = await getLink(x)
  const validity = await db.query(
    'SELECT extract(epoch FROM link_expires_at-clock_timestamp())::int AS seconds FROM patients WHERE id=$1',
    [x.id],
  )
  assert.ok(Math.abs(validity.rows[0].seconds - Number(process.env.INVITE_HOURS ?? 24) * 3600) < 5)
  const link = (await db.query('SELECT link_hash FROM patients WHERE id=$1', [x.id])).rows[0]
  assert.equal(link.link_hash, tokenHash(first))
  await db.query("UPDATE patients SET link_expires_at=now()-interval '1 minute' WHERE id=$1", [
    x.id,
  ])
  assert.equal((await consume(first, x.creds.password)).statusCode, 400)
  assert.equal((await call('patients/' + x.id, a.staff)).json().access, 'expired')
  const old = await getLink(x),
    token = await getLink(x)
  assert.equal((await consume(old, x.creds.password)).statusCode, 400)
  assert.equal((await consume(token, x.creds.password, 'password/reset')).statusCode, 400)
  const pair = await Promise.all([
    consume(token, x.creds.password),
    consume(token, x.creds.password),
  ])
  assert.deepEqual(
    pair.map((r) => r.statusCode).sort(),
    [200, 400],
    pair.map((r) => r.body).join(','),
  )
  assert.equal((await consume(token, x.creds.password)).statusCode, 400)
  assert.equal((await invite(x)).statusCode, 409)
  assert.equal((await consume(await getLink(y), y.creds.password)).statusCode, 200)
  const secondInvite = await getLink(z)
  assert.equal((await consume(secondInvite, z.creds.password)).statusCode, 400)
  z.creds.password = x.creds.password
  assert.equal((await consume(secondInvite, z.creds.password)).statusCode, 200)
  await db.query('UPDATE clinics SET billing_blocked=false WHERE psychologist_id=$1', [a.id])
  for (const u of [y, z]) {
    const booking = await u.schedule()
    assert.equal(booking.statusCode, 201, booking.body)
    u.appointment = booking.json().id
  }
  await db.query('UPDATE clinics SET billing_blocked=true WHERE psychologist_id=$1', [a.id])
  const signIn = async (creds: typeof x.creds) => {
    const res = await call('portal/login', '', creds)
    assert.equal(res.statusCode, 200, res.body)
    assert.ok(res.cookies[0].httpOnly)
    assert.equal(res.cookies[0].path, '/api/portal')
    return res.cookies[0].value
  }
  const sx = await signIn(x.creds),
    sy = await signIn(y.creds),
    sz = await signIn(z.creds)
  // Clientes antigos com escolha explícita ficam restritos à ficha solicitada.
  await db.query("UPDATE organizations SET name='Consultório Ipê' WHERE id=$1", [b.id])
  const summaryA = (await call('portal/summary', sx)).json()
  const summaryB = (await call('portal/summary', sz)).json()
  assert.equal(summaryA.office_name, 'Profissional 1')
  assert.equal(summaryB.office_name, 'Consultório Ipê')
  assert.equal(summaryB.professional, 'Profissional 2')
  assert.equal(summaryA.email, summaryB.email)
  assert.equal(
    (await call('portal/login', '', { ...x.creds, psychologist_id: b.id, password: password() })).statusCode,
    401,
  )
  const me = (s: string) => call('portal/me', s)
  const context = (await me(sx)).headers['x-psique-context']
  assert.ok(context && context !== sx)
  for (const token of [sy, sz]) {
    const stale: Awaited<ReturnType<typeof me>> = await app.inject({
      url: '/api/portal/me',
      cookies: { psique_patient: token },
      headers: { 'x-psique-context': context },
    })
    assert.equal(stale.statusCode, 409)
    assert.equal(stale.json().items, undefined)
  }
  for (const [s, id] of [
    [sx, x.appointment],
    [sy, y.appointment],
    [sz, z.appointment],
  ]) {
    const response = await me(s)
    assert.equal(response.statusCode, 200, response.body)
    assert.deepEqual(
      response.json().items.map((i: { id: string }) => i.id),
      [id],
    )
    assert.doesNotMatch(
      response.body,
      /meet|password|token|patient_id|psychologist_id|request_note/i,
    )
  }
  assert.equal((await me(a.staff)).statusCode, 401)
  assert.equal((await call('appointments', sx)).statusCode, 401)
  assert.equal((await call('portal/me?patient_id=' + y.id, sx)).statusCode, 400)
  const suggest = (s: string, revision = 1, extra: object = {}) =>
    call('portal/appointments/' + x.appointment + '/request', s, {
      date: '2032-03-03',
      time: '11:00',
      note: 'Preferência de horário',
      revision,
      ...extra,
    })
  assert.equal((await suggest(sy)).statusCode, 409)
  assert.equal((await suggest(sz)).statusCode, 409)
  assert.equal((await suggest(sx, 1, { psychologist_id: b.id })).statusCode, 400)
  assert.equal((await suggest(sx, 1, { date: '2032-02-29' })).statusCode, 400)
  const requests = await Promise.all([suggest(sx), suggest(sx)])
  assert.deepEqual(requests.map((r) => r.statusCode).sort(), [200, 409])
  const agenda = async () =>
    (await call('appointments', a.staff))
      .json()
      .items.find((i: { id: string }) => i.id === x.appointment)
  assert.equal((await agenda()).time, '09:00')
  assert.equal((await agenda()).request_note, 'Preferência de horário')
  const path = 'appointments/' + x.appointment
  assert.equal(
    (await call(path, b.staff, { status: 'declined', revision: 2 }, 'PATCH')).statusCode,
    404,
  )
  assert.equal(
    (await call(path, a.staff, { status: 'declined', revision: 2 }, 'PATCH')).statusCode,
    200,
  )
  assert.equal((await me(sx)).json().items[0].request_status, 'declined')
  assert.equal((await suggest(sx, 3)).statusCode, 200)
  const move = (time: string, date: string) =>
    call(path, a.staff, { date, time, mode: 'online', revision: 4 }, 'PUT')
  assert.equal((await move('09:00', '2032-03-01')).statusCode, 409)
  assert.equal((await move('10:00', '2032-03-01')).statusCode, 409)
  assert.equal((await agenda()).request_status, 'pending')
  assert.equal((await move('11:00', '2032-03-03')).statusCode, 200)
  const changed = (await me(sx)).json().items[0]
  assert.equal(changed.request_status, 'rescheduled')
  assert.equal(changed.time, '11:00')
  const recover = (email = x.creds.email) =>
    call('portal/password/request', '', { email })
  assert.deepEqual((await recover('missing@example.test')).json(), (await recover()).json())
  const reset = await receipt('patient_reset')
  const pass = password()
  assert.equal((await consume(reset, pass, 'password/reset')).statusCode, 200)
  assert.equal((await consume(reset, pass, 'password/reset')).statusCode, 400)
  assert.equal((await me(sx)).statusCode, 401)
  const fresh = await signIn({ ...x.creds, password: pass })
  assert.equal((await me(sz)).statusCode, 401)
  await recover()
  const pending = await receipt('patient_reset')
  await db.query('UPDATE clinics SET billing_blocked=false WHERE psychologist_id=$1', [a.id])
  const waiting = await enroll(a, 3, '14:00')
  const outstanding = await getLink(waiting)
  assert.equal((await waiting.schedule()).statusCode, 201)
  assert.equal((await call('appointments/patients', a.staff)).json().length, 3)
  const suspend = (active: boolean) =>
    call('admin/psychologists/' + a.id, root, { active }, 'PATCH')
  await suspend(false)
  assert.equal((await me(fresh)).statusCode, 401)
  assert.equal((await consume(outstanding, pass)).statusCode, 400)
  assert.equal((await suggest(sy)).statusCode, 401)
  assert.equal((await call('portal/login', '', y.creds)).statusCode, 401)
  await suspend(true)
  const newStaff = await login(a.creds)
  assert.equal((await call('patients/' + waiting.id, newStaff)).json().access, 'revoked')
  assert.equal((await me(sy)).statusCode, 401)
  assert.equal((await consume(outstanding, pass)).statusCode, 400)
  // A suspensão de uma clínica não revoga a recuperação da conta pessoal.
  assert.equal((await consume(pending, pass, 'password/reset')).statusCode, 200)
  const freshB = await signIn({...z.creds,password:pass})
  assert.equal((await me(freshB)).statusCode, 200)
  assert.equal(
    (await call('patients/' + z.id, b.staff, { ...z.data, email: 'another@example.test', profile_revision: (await call('patients/' + z.id, b.staff)).json().profile_revision }, 'PUT'))
      .statusCode,
    200,
  )
  assert.equal((await me(freshB)).statusCode, 401)
  assert.equal((await call('appointments/patients', b.staff)).json().length, 1)
  assert.equal((await z.schedule()).statusCode, 409, 'A reserva original ainda ocupa o horário')
  assert.equal(
    (await call('portal/login', '', { ...z.creds, email: 'another@example.test' })).statusCode,
    401,
  )
})

test('Inicialização exige configuração coerente por provedor e cookies seguros em HTTPS', () => {
  checkEnvironment({})
  checkEnvironment({ COOKIE_SECURE: 'true', MAIL_ORIGIN: 'https://example.test' })
  for (const env of [
    { GOOGLE_TOKEN_KEY: 'incompleta' },
    { ASAAS_PLATFORM_ENV: 'sandbox' },
    { ASAAS_RECEIVER_ENV: 'production' },
    { COOKIE_SECURE: 'sim' },
    { MAIL_ORIGIN: 'https://example.test' },
    { ASAAS_PLATFORM_CHECKOUT_RETURN: 'https://example.test' },
  ]) {
    assert.throws(() => checkEnvironment(env))
  }
})

test('encerramento HTTP libera pré-conexão ociosa e conclui resposta ativa com keep-alive', async (t) => {
  const { app } = await fixture(t)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  app.get('/em-andamento', async () => {
    await gate
    return 'resposta completa'
  })
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  const port = Number(new URL(url).port)
  const signal = AbortSignal.timeout(5000)
  const accepted = once(app.server, 'connection', { signal })
  const spare = createConnection(port, '127.0.0.1').resume()
  await accepted
  const active = createConnection(port, '127.0.0.1')
  let response = ''
  active.setEncoding('utf8').on('data', (part) => (response += part))
  try {
    const started = once(app.server, 'request', { signal })
    active.write('GET /em-andamento HTTP/1.1\r\nHost: localhost\r\nConnection: keep-alive\r\n\r\n')
    await started
    const finished = Promise.all([
      once(spare, 'end', { signal }),
      once(active, 'end', { signal }),
      app.close(),
    ])
    await nextTurn()
    assert.equal(app.server.listening, false)
    release()
    await finished
    assert.equal(spare.bytesRead, 0)
    assert.match(response, /^HTTP\/1.1 200 /)
    assert.ok(response.endsWith('resposta completa'))
  } finally {
    release()
    active.destroy()
    spare.destroy()
  }
})

test('Primeiro acesso administrativo sem senha do operador, ativação e suspensão seguras', async (t) => {
  const { app, db, admin, outbox } = await fixture(t, false, undefined, null, null, undefined, {
    enforceVerification: true,
  })
  const send = (
    url: string,
    payload?: object,
    token = '',
    method: 'GET' | 'POST' | 'PATCH' = payload ? 'POST' : 'GET',
  ) =>
    app.inject({
      url: '/api/' + url,
      method,
      payload,
      headers: { 'x-psique': '1' },
      cookies: { psique: token },
    })
  const root = (await send('login', admin)).cookies[0].value
  const data = {
    name: 'Titular fictício',
    email: 'initial@example.test',
    crp: '12/12001',
    plan: 'monthly',
    active: 'active',
  }
  const password = randomBytes(28).toString('hex')
  assert.equal((await send('admin/psychologists', { ...data, password }, root)).statusCode, 400)
  assert.equal((await db.query('SELECT FROM accounts WHERE email=$1', [data.email])).rowCount, 0)
  const created = await send('admin/psychologists', data, root)
  assert.equal(created.statusCode, 201, created.body)
  assert.equal(created.json().activation_pending, true)
  assert.doesNotMatch(created.body, /password|reset_hash|redefinir#|token_hash/)
  const row = (
    await db.query('SELECT activation_pending,email_verified_at FROM accounts WHERE email=$1', [
      data.email,
    ])
  ).rows[0]
  assert.equal(row.activation_pending, true)
  assert.equal(row.email_verified_at, null)
  assert.equal((await send('login', { email: data.email, password })).statusCode, 401)
  const first = await adminActivationLetter(db, outbox, data.email),
    token = first.path.split('#')[1]
  assert.equal((await send('professionals')).json().length, 0)
  assert.ok((await send('admin/psychologists', undefined, root)).json().items[0].activation_pending)
  const pair = await Promise.all([
    send('password/reset', { token, password }),
    send('password/reset', { token, password }),
  ])
  assert.deepEqual(pair.map((r) => r.statusCode).sort(), [200, 400])
  assert.equal((await send('password/reset', { token, password })).statusCode, 400)
  const login = await send('login', { email: data.email, password })
  assert.equal(login.statusCode, 200, login.body)
  const confirmed = (
    await db.query(
      'SELECT activation_pending,email_verified_at,reset_hash FROM accounts WHERE email=$1',
      [data.email],
    )
  ).rows[0]
  assert.equal(confirmed.activation_pending, false)
  assert.ok(confirmed.email_verified_at)
  assert.equal(confirmed.reset_hash, null)
  assert.equal(
    (await send('profile/verification', undefined, login.cookies[0].value)).json().email_confirmed,
    true,
  )
  assert.equal((await send('professionals')).json().length, 0)
  const unique = { ...data, email: 'suspended@example.test', crp: '12/12002', active: 'suspended' },
    before = await readdir(outbox),
    suspended = await send('admin/psychologists', unique, root)
  assert.equal(suspended.statusCode, 201)
  const org = suspended.json().psychologist_id
  assert.deepEqual((await readdir(outbox)).sort(), before.sort())
  assert.equal((await send('password/request', { email: unique.email })).statusCode, 202)
  assert.deepEqual((await readdir(outbox)).sort(), before.sort())
  const toggle = (active: boolean) => send('admin/psychologists/' + org, { active }, root, 'PATCH')
  assert.equal((await toggle(true)).statusCode, 200)
  const old = (await adminActivationLetter(db, outbox, unique.email)).path.split('#')[1]
  const count = (await readdir(outbox)).length
  assert.equal((await toggle(true)).statusCode, 200)
  assert.equal((await readdir(outbox)).length, count)
  assert.equal((await toggle(false)).statusCode, 200)
  assert.equal((await send('password/reset', { token: old, password })).statusCode, 400)
  assert.equal((await toggle(true)).statusCode, 200)
  const renewed = (await adminActivationLetter(db, outbox, unique.email)).path.split('#')[1]
  assert.notEqual(renewed, old)
  assert.equal((await send('password/reset', { token: renewed, password })).statusCode, 200)
  const sent = (await readdir(outbox)).length
  await toggle(false)
  await toggle(true)
  assert.equal((await readdir(outbox)).length, sent)
})
test('Primeiro acesso vencido pode ser reemitido pelo titular sem confirmar e-mail antes do link', async (t) => {
  const { app, db, admin, outbox } = await fixture(t)
  const post = (url: string, payload: object, token = '') =>
    app.inject({
      url: '/api/' + url,
      method: 'POST',
      payload,
      headers: { 'x-psique': '1' },
      cookies: { psique: token },
    })
  const root = (await post('login', admin)).cookies[0].value
  const person = {
    name: 'Titular fictício',
    email: 'expired@example.test',
    crp: '12/12005',
    plan: 'monthly',
    active: 'active',
  }
  assert.equal((await post('admin/psychologists', person, root)).statusCode, 201)
  const first = (await adminActivationLetter(db, outbox, person.email)).path.split('#')[1]
  await db.query(
    "UPDATE accounts SET reset_expires_at=clock_timestamp()-interval '1 minute' WHERE email=$1",
    [person.email],
  )
  const password = randomBytes(28).toString('hex')
  assert.equal((await post('password/reset', { token: first, password })).statusCode, 400)
  assert.equal((await post('password/request', { email: person.email })).statusCode, 202)
  const next = (await adminActivationLetter(db, outbox, person.email)).path.split('#')[1]
  assert.notEqual(next, first)
  assert.equal((await post('password/reset', { token: next, password })).statusCode, 200)
  assert.equal((await post('login', { email: person.email, password })).statusCode, 200)
})

test('Erros HTTP do Psique possuem código fechado e correlação gerada no servidor', async t=>{
 const {app}=await fixture(t)
 const response=await app.inject({url:'/api/login',method:'POST',headers:{'x-psique':'1','x-request-id':'forged'},payload:{email:'invalid',password:''}})
 assert.equal(response.statusCode,400)
 const body=response.json()
 assert.equal(body.code,'validation')
 assert.equal(body.message,'Revise os campos.')
 assert.ok(Array.isArray(body.fields.email))
 assert.match(body.request_id,/^[0-9a-f-]{36}$/i)
 assert.equal(response.headers['x-request-id'],body.request_id)
 assert.notEqual(body.request_id,'forged')
 const denied=await app.inject({url:'/api/admin/runtime-health'})
 assert.equal(denied.statusCode,401)
 assert.equal(denied.json().code,'unauthenticated')
 assert.notEqual(denied.json().request_id,body.request_id)
 assert.deepEqual((await app.inject({url:'/api/ready'})).json(),{ready:true})
})
