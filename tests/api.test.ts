import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { fixture } from './fixture.ts'
import type { Account } from '../contracts.ts'

test('Captação isolada, acesso por perfil e suspensão', async (t) => {
  const { db, app, admin } = await fixture(t)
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
    method: 'GET' | 'POST' | 'PATCH' = payload ? 'POST' : 'GET',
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
  const setStatus = (active: boolean) => request(path + '/' + a, root, { active }, 'PATCH')
  assert.equal((await setStatus(false)).json().active, false)
  assert.equal((await request('/api/leads', sessionA)).statusCode, 401)
  assert.equal((await request('/api/leads', '', contact)).statusCode, 409)
  assert.equal((await request('/api/professionals')).json().length, 1)
  await login(alice, 401)
  assert.equal((await setStatus(true)).json().active, true)
  assert.equal((await request('/api/leads', sessionA)).statusCode, 401)
  assert.equal((await request('/api/leads', await login(alice))).json()[0].name, 'Contato A')
  assert.equal((await request('/api/logout', sessionB, {})).statusCode, 200)
  assert.equal((await request('/api/me', sessionB)).statusCode, 401)
  await db.query("UPDATE sessions SET expires_at=now()-interval '1 minute'")
  assert.equal((await request(path, root)).statusCode, 401)
  for (let i = 0; i < 4; i++) await request('/api/login', '', {})
  assert.equal((await request('/api/login', '', admin)).statusCode, 429)
})
