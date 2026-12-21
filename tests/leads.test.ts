import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { tokenHash } from '../server/auth.ts'
import { initialize } from '../server/db.ts'
import { fixture } from './fixture.ts'

async function office(db: Pool, code: number) {
  const {
    rows: [account],
  } = await db.query(
    `INSERT INTO accounts(role,name,email,password_hash,active,crp,plan,psychologist_id)
 VALUES('psychologist','Teste',$1,'x',true,$2,'Teste',gen_random_uuid()) RETURNING id,psychologist_id`,
    [code + '@example.test', '11/' + code],
  )
  const token = randomUUID()
  await db.query("INSERT INTO sessions VALUES($1,$2,0,now()+interval '1 hour')", [
    tokenHash(token),
    account.id,
  ])
  return { token, id: account.psychologist_id as string }
}
const email = 'contato@example.test'
const phone = '+5511999990001'
const first = '2032-05-01T15:00:00.000Z'
const last = '2032-05-02T18:00:00.000Z'
async function setup(t: TestContext) {
  let date = first
  const { db, app } = await fixture(t, false, () => new Date(date))
  const a = await office(db, 100)
  const b = await office(db, 101)
  const call = (path: string, token = '', payload?: object) =>
    app.inject({
      url: '/api/' + path,
      method: payload ? 'POST' : 'GET',
      headers: { 'x-psique': '1' },
      cookies: { psique: token },
      payload,
    })
  const send = (data: object, owner = a.id) =>
    call('leads', '', { name: 'Nome de teste', psychologist_id: owner, ...data })
  const received = async (data: object, owner = a.id) => {
    const result = await send(data, owner)
    assert.equal(result.statusCode, 201, result.body)
    assert.deepEqual(result.json(), { received: true })
  }
  return {
    a,
    b,
    db,
    call,
    send,
    received,
    advance: () => {
      date = last
    },
  }
}

test('Captação valida todos os canais informados, sem preencher DDI ou DDD', async (t) => {
  const { a, send, received, call } = await setup(t)
  for (const payload of [
    {},
    { phone: '  ', email: ' ' },
    { email: 'inválido', phone },
    ...[
      '11999990001',
      '+55 99999-0001',
      '+55 011 99999-0001',
      '+99999999999',
      '+55 11 99999-0001x3',
      '+55 11 99999-0001/',
    ].map((phone) => ({ phone, email })),
  ]) {
    assert.equal((await send(payload)).statusCode, 400, JSON.stringify(payload))
  }
  await received({ phone: '+44 20 7946 0123', email: '  ' })
  await received({ email: ' Outro@EXAMPLE.test ', phone: ' ' })
  const rows = (await call('leads', a.token)).json()
  assert.equal(rows.length, 2)
  assert.ok(
    rows.some(
      (row: { email: string; phone: string }) =>
        row.email === null && row.phone === '+442079460123',
    ),
  )
  assert.ok(
    rows.some(
      (row: { email: string; phone: string }) =>
        row.email === 'outro@example.test' && row.phone === null,
    ),
  )
})

test('Envios simultâneos por e-mail ou telefone mantêm identidade, datas e isolamento dos pacientes e consultórios', async (t) => {
  const { db, call, received, a, b, advance } = await setup(t)
  await db.query(
    "INSERT INTO patients(psychologist_id,name,email,frequency) VALUES($1,'Paciente', $2,'Semanal')",
    [a.id, email],
  )
  const before = (await db.query('SELECT * FROM patients')).rows
  await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      received({
        email: i % 2 ? ' CONTATO@Example.Test ' : email,
        ...(i < 3 ? { phone: '+55 (11) 99999-0001' } : {}),
      }),
    ),
  )
  const [original] = (await call('leads', a.token)).json()
  assert.equal(original.phone, phone)
  assert.equal(original.email, email)
  advance()
  const next = 'novo@example.test'
  await Promise.all([
    received({ email, phone }, b.id),
    ...Array.from({ length: 5 }, (_, i) => received({ phone, ...(i % 2 ? { email: next } : {}) })),
  ])
  await received({ email: next, name: 'Último nome' })
  assert.deepEqual((await call('leads', a.token)).json(), [
    {
      id: original.id,
      name: 'Último nome',
      email: next,
      phone,
      created_at: first,
      last_contact_at: last,
      legacy_review: false,
    },
  ])
  const others = (await call('leads', b.token)).json()
  assert.equal(others.length, 1)
  assert.notEqual(others[0].id, original.id)
  assert.equal(others[0].email, email)
  assert.equal(others[0].phone, phone)
  assert.equal((await call('summary', a.token)).json().contacts, 1)
  assert.deepEqual((await db.query('SELECT * FROM patients')).rows, before)
  assert.deepEqual(
    (
      await db.query(
        `SELECT kind,count(*)::int AS n FROM lead_events WHERE psychologist_id=$1 GROUP BY kind ORDER BY kind`,
        [a.id],
      )
    ).rows,
    [
      { kind: 'created', n: 1 },
      { kind: 'updated', n: 11 },
    ],
  )
  for (const channels of [
    [next, null],
    [null, phone],
  ])
    await assert.rejects(
      db.query("INSERT INTO leads(psychologist_id,name,email,phone) VALUES($1,'Duplo',$2,$3)", [
        a.id,
        ...channels,
      ]),
      { code: '23505' },
    )
})

test('Colisão preserva as pessoas, agrupa repetições e exige revisão do próprio consultório', async (t) => {
  const { received, call, a, b, advance } = await setup(t)
  await received({ name: 'Origem e-mail', email })
  await received({ name: 'Origem telefone', phone })
  const before = (await call('leads', a.token)).json()
  advance()
  await Promise.all([received({ email, phone }), received({ email, phone })])
  const path = 'leads/reviews'
  const reviews = (await call(path, a.token)).json()
  assert.equal(reviews.length, 1)
  assert.deepEqual(
    reviews[0].candidates.map((person: { id: string }) => person.id).sort(),
    before.map((person: { id: string }) => person.id).sort(),
  )
  const target = path + '/' + reviews[0].id
  assert.equal((await call(path)).statusCode, 401)
  assert.deepEqual((await call(path, b.token)).json(), [])
  assert.equal((await call(path + '?psychologist_id=' + a.id, b.token)).statusCode, 400)
  assert.equal((await call(target, b.token, {})).statusCode, 404)
  assert.equal((await call(target, a.token, { psychologist_id: b.id })).statusCode, 400)
  await received({ email, phone })
  assert.equal((await call(target, a.token, {})).statusCode, 200)
  assert.equal((await call(target, a.token, {})).statusCode, 404)
  const remaining = (await call(path, a.token)).json()
  assert.equal(remaining.length, 1)
  assert.notEqual(remaining[0].id, reviews[0].id)
  assert.equal((await call(path + '/' + remaining[0].id, a.token, {})).statusCode, 200)
  assert.deepEqual((await call(path, a.token)).json(), [])
  assert.deepEqual((await call('leads', a.token)).json(), before)
})

test('Migração preserva origem, datas, consultórios e casos ambíguos ao reaplicar o esquema', async (t) => {
  const { db, app } = await fixture(t)
  // Apenas as duas tabelas vazias no esquema descartável e exclusivo deste teste.
  await db.query(`DROP TABLE lead_events,leads;
 CREATE TABLE leads(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),psychologist_id uuid NOT NULL REFERENCES accounts(psychologist_id),name text NOT NULL,email text NOT NULL,created_at timestamptz NOT NULL DEFAULT now())`)
  const a = await office(db, 100)
  const b = await office(db, 101)
  const raw = '\t CONTATO@Example.test \n'
  const { rows: old } = await db.query(
    `INSERT INTO leads(psychologist_id,name,email,created_at) VALUES
 ($1,'Primeiro',$3,$4),($1,'PRIMEIRO',$5,$6),($1,'Um','grupo@example.test',$4),
 ($1,'Dois','GRUPO@example.test',$6),($2,'Primeiro',$3,$4) RETURNING id`,
    [a.id, b.id, raw, first, email, last],
  )
  await initialize(db)
  const history = async () => (await db.query('SELECT * FROM lead_events ORDER BY sequence')).rows
  const snapshot = await history()
  assert.equal(snapshot.length, 5)
  assert.equal(snapshot.find((e) => e.lead_id === old[0].id).email, raw)
  assert.equal(snapshot.find((e) => e.lead_id === old[0].id).name, 'Primeiro')
  const stored = async () => (await db.query('SELECT * FROM leads ORDER BY id')).rows
  const original = await stored()
  assert.equal(original.length, 5)
  assert.equal(original.find((r) => r.id === old[1].id).merged_into, old[0].id)
  assert.equal(original.find((r) => r.id === old[4].id).merged_into, null)
  await initialize(db)
  assert.deepEqual(await history(), snapshot)
  assert.deepEqual(await stored(), original)
  const get = async (path: string) =>
    (await app.inject({ url: '/api/' + path, cookies: { psique: a.token } })).json()
  const inbox = await get('leads')
  assert.equal(inbox.length, 3)
  assert.equal((await get('summary')).contacts, 3)
  assert.deepEqual(
    inbox.find((c: { id: string }) => c.id === old[0].id),
    {
      id: old[0].id,
      name: 'PRIMEIRO',
      email,
      phone: null,
      legacy_review: false,
      created_at: first,
      last_contact_at: last,
    },
  )
  assert.equal(inbox.filter((c: { legacy_review: boolean }) => c.legacy_review).length, 2)
  assert.equal(
    (
      await app.inject({
        url: '/api/leads',
        method: 'POST',
        headers: { 'x-psique': '1' },
        payload: { psychologist_id: a.id, name: 'Visitante', email: 'grupo@example.test', phone },
      })
    ).statusCode,
    201,
  )
  assert.deepEqual(await stored(), original)
  assert.equal((await get('leads/reviews'))[0].candidates.length, 2)
})
