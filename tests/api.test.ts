import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { bootstrap } from '../server/db.ts'
import { tokenHash } from '../server/auth.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { fixture } from './fixture.ts'
import type { Account } from '../contracts.ts'

test('Captação isolada, acesso por perfil e suspensão', async (t) => {
  const { db, app, admin, outbox } = await fixture(t)
  const password = randomBytes(20).toString('hex')
  const alice = {
    name: 'Alice Teste',
    email: 'alice@example.test',
    password,
    crp: '01/10001',
    plan: 'Teste',
    active: 'active',
  }
  const bia = { ...alice, name: 'Bia Teste', email: 'bia@example.test', crp: '01/10002' }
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
  assert.equal((await request(path, root, { ...alice, crp: 'invalido' })).statusCode, 400)
  const create = async (data: typeof alice) => {
    const response = await request(path, root, data)
    assert.equal(response.statusCode, 201, response.body)
    assert.ok(!response.body.includes('password'))
    return response.json<Account>().psychologist_id
  }
  const a = await create(alice)
  const b = await create(bia)
  assert.equal(
    (await request(path, root, { ...alice, email: 'outro@example.test' })).statusCode,
    409,
  )
  assert.equal((await request(path, root, { ...bia, crp: '01/00000' })).statusCode, 409)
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
      frequency: 'Semanal',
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
    const created = await request(patients, sessionA, sample)
    assert.equal(created.statusCode, 201, created.body)
    const item = patients + '/' + created.json().id
    assert.equal((await request(item, sessionA)).json().fee_cents, 12345)
    assert.equal((await request(patients, sessionA, sample)).statusCode, 409)
    assert.deepEqual((await request(patients, sessionB)).json(), [])
    assert.equal((await request(item, sessionB)).statusCode, 404)
    assert.equal((await request(item, sessionB, sample, 'PUT')).statusCode, 404)
    assert.equal((await request(item, sessionB, {}, 'DELETE')).statusCode, 404)
    assert.equal(
      (await request(patients, sessionB, { ...sample, name: 'Paciente B' })).statusCode,
      201,
    )
    assert.equal(
      (await request(item, sessionA, { ...sample, name: 'Nome atualizado' }, 'PUT')).json().name,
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
  const accepted = await resetRequest()
  const [receiptFile] = await readdir(outbox)
  const beforeSuspension = JSON.parse(await readFile(join(outbox, receiptFile), 'utf8')).path.split(
    '#',
  )[1]
  assert.equal((await setStatus(false)).json().active, false)
  const suspended = await resetRequest()
  assert.equal(suspended.statusCode, 202)
  assert.equal(suspended.body, accepted.body)
  assert.deepEqual(await readdir(outbox), [receiptFile])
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
