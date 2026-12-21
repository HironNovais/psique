import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture, seedOffice, seedMember, seedSession } from './fixture.ts'
import { fakeReceiver } from './receiver-fake.ts'
import { initialize } from '../server/db.ts'
import { tokenHash } from '../server/auth.ts'
import { taxId } from '../contracts.ts'
import { asaas } from '../server/asaas.ts'
import { createApp } from '../server/app.ts'
import { localDelivery } from '../server/mail.ts'
import { localCharges } from '../server/charge-provider.ts'

async function setup(t: TestContext) {
  const fake = fakeReceiver()
  let now = new Date('2032-03-04T18:00Z')
  const clock = () => now
  const { app, db, admin, outbox } = await fixture(
    t,
    false,
    clock,
    null,
    fake.platform,
    undefined,
    { receiver: fake.receiver },
  )
  const a = await seedOffice(db, 'a@example.test', '11/13'),
    b = await seedOffice(db, 'b@example.test', '11/14')
  await seedSession(db, 'a', a.id)
  await seedSession(db, 'b', b.id)
  const client =
    (server: typeof app) =>
    (path: string, payload?: object, user = 'a') =>
      server.inject({
        url: '/api/' + path,
        cookies: path.startsWith('portal/') ? { psique_patient: user } : { psique: user },
        headers: { 'x-psique': '1' },
        method: payload ? 'POST' : 'GET',
        payload,
      })
  const call = client(app)
  const get = async (user = 'a') => (await call('receiver', undefined, user)).json()
  const submit = (key: string, version = 0, extra = {}) => ({
    key,
    version,
    mode: 'sandbox',
    consent: 'dedicated',
    document: '12.abc.345/01de-35',
    ...extra,
  })
  const simple = (version: number) => ({ version, mode: 'sandbox' })
  const order = async (user = 'a') => {
    const org = user === 'b' ? b.psychologist_id : a.psychologist_id
    const patient = (
      await db.query(
        "INSERT INTO patients(psychologist_id,name,email,frequency,portal_password) VALUES($1,'Pessoa',$2,'Avulsa','x') RETURNING id",
        [org, user + '@example.test'],
      )
    ).rows[0].id
    await db.query("INSERT INTO patient_sessions VALUES($1,$2,$3,0,0,now()+interval '1 hour')", [
      tokenHash(user),
      org,
      patient,
    ])
    const appointment = (
      await db.query(
        "INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode) VALUES($1,$2,now(),now()+interval '1 hour','Online') RETURNING id",
        [org, patient],
      )
    ).rows[0].id
    return {
      appointment_id: appointment,
      patient_id: patient,
      revision: 1,
      amount: '157,40',
      due: '2032-03-04',
      method: 'Dinheiro',
      state: 'open',
    }
  }
  t.after(() => assert.equal(fake.control.unexpected, false))
  return {
    a,
    b,
    app,
    db,
    admin,
    call,
    get,
    submit,
    simple,
    order,
    client,
    outbox,
    clock,
    advance: () => {
      now = new Date(+now + 86400000)
    },
    ...fake,
  }
}

test('Contrato de documento mantém CPF e CNPJ legados e envia string alfanumérica ao Asaas', async () => {
  for (const [text, canonical] of [
    ['123.456.789-09', '12345678909'],
    ['11.222.333/0001-81', '11222333000181'],
    ['12.abc.345/01de-35', '12ABC34501DE35'],
  ])
    assert.equal(taxId.parse(text), canonical)
  for (const bad of [
    '12ABC34501DE34',
    '12ABC34501DE3X',
    '12ABC34501DEX5',
    '1234567890A',
    '00000000000000',
    '12ÁBC34501DE35',
    '12ABC34501DE3',
  ])
    assert.ok(!taxId.safeParse(bad).success)
  const provider = asaas('sandbox', 'local', 'fake', async (_, init) => {
    assert.equal(JSON.parse(String(init?.body)).cpfCnpj, '12ABC34501DE35')
    return Response.json({ id: 'cus_test', externalReference: 'psique-a-test' })
  })
  assert.equal(
    await provider.customer('psique-a-test', 'Exemplo', taxId.parse('12.abc.345/01de-35')),
    'cus_test',
  )
})

test('Identidade de A, ambiente, carteira única em B e prova de titularidade', async (t) => {
  const { db, get, submit, call, control, platformKey, platformId, issue } = await setup(t)
  const connect = (key: string, user = 'a', extra = {}) =>
    call('receiver/connect', submit(key, 0, extra), user)
  assert.equal((await get()).state, 'absent')
  assert.equal((await connect(platformKey)).statusCode, 422)
  assert.equal((await connect(issue(platformId))).statusCode, 422)
  assert.equal((await connect(issue(), 'a', { mode: 'production' })).statusCode, 409)
  assert.equal((await connect(issue(), 'a', { document: '12345678909' })).statusCode, 422)
  control.ambiguous = true
  assert.equal((await connect(issue())).statusCode, 422)
  control.ambiguous = false
  const wallet = randomUUID()
  const k = issue(wallet)
  const race = await Promise.all([connect(k), connect(issue(wallet), 'b')])
  assert.deepEqual(race.map((r) => r.statusCode).sort(), [200, 422])
  const winner = race[0].statusCode === 200 ? 'a' : 'b'
  const other = winner === 'a' ? 'b' : 'a'
  assert.equal((await get(other)).state, 'absent')
  assert.equal((await connect(k, other)).statusCode, 422)
  assert.equal((await connect(issue(), other)).statusCode, 200)
  const dbText =
    JSON.stringify((await db.query('SELECT * FROM receiver_accounts')).rows) +
    JSON.stringify((await db.query('SELECT * FROM receiver_log')).rows)
  assert.ok(
    !dbText.includes(k) && !dbText.includes(control.document) && !dbText.includes(platformKey),
  )
  const response = JSON.stringify(await get(winner)) + race.map((r) => r.body).join('')
  assert.ok(
    !response.includes(wallet) &&
      !response.includes(k) &&
      !response.includes(control.document) &&
      !response.includes(platformKey),
  )
  assert.doesNotMatch(response, /sealed|hook|credential|holder_tag/)
  assert.equal(
    (await db.query('SELECT DISTINCT hook_tag FROM receiver_log WHERE hook_tag IS NOT NULL'))
      .rowCount,
    2,
  )
  await assert.rejects(db.query("UPDATE receiver_log SET outcome='accepted'"))
})

test('Rotação concorrente, indisponibilidade, revogação local e reconexão só da mesma conta', async (t) => {
  const { db, get, submit, simple, call, control, issue } = await setup(t)
  const wallet = randomUUID(),
    k = issue(wallet)
  assert.equal((await call('receiver/connect', submit(k))).statusCode, 200)
  assert.equal((await call('receiver/rotate', submit(issue(), 1))).statusCode, 422)
  assert.equal((await call('receiver/rotate', submit(k, 1))).statusCode, 422)
  const rotate = () => call('receiver/rotate', submit(issue(wallet), 1))
  assert.deepEqual(
    (await Promise.all([rotate(), rotate()])).map((r) => r.statusCode).sort(),
    [200, 409],
  )
  assert.equal((await call('receiver/revoke', simple(1))).statusCode, 409)
  const check = () => call('receiver/verify', simple(2))
  control.offline = true
  assert.equal((await check()).statusCode, 422)
  assert.equal((await get()).state, 'review')
  control.offline = false
  assert.equal((await check()).statusCode, 200)
  assert.equal((await get()).state, 'connected')
  await initialize(db)
  await initialize(db)
  assert.equal((await check()).statusCode, 200)
  const count = control.reads
  assert.equal((await call('receiver/revoke', simple(2))).statusCode, 200)
  assert.equal(control.reads, count)
  assert.equal((await db.query('SELECT sealed FROM receiver_accounts')).rows[0].sealed, null)
  assert.equal((await call('receiver/connect', submit(issue(), 3))).statusCode, 422)
  assert.equal((await call('receiver/connect', submit(issue(wallet)), 'b')).statusCode, 422)
  assert.equal((await call('receiver/connect', submit(issue(wallet), 3))).statusCode, 200)
  assert.equal((await get()).version, 4)
})

test('Sessão e autorização financeira sob lock, separação de papéis e credencial vinculada ao consultório', async (t) => {
  const { a, db, call, submit, simple, issue, admin, order, control } = await setup(t)
  const data = await order()
  const root = (await call('login', admin, '')).cookies[0].value
  for (const role of ['professional', 'secretary', 'manager'] as const) {
    const u = await seedMember(db, a.psychologist_id, role, role + '@example.test', 'teste')
    await seedSession(db, role, u.id)
  }
  for (const token of [root, 'professional', 'manager', 'secretary']) {
    for (const [path, payload] of [
      ['receiver', undefined],
      ['receiver/connect', submit(issue())],
      ['charges/manual', data],
      ['charges', undefined],
    ] as const)
      assert.equal((await call(path, payload, token)).statusCode, 403)
  }
  assert.equal((await call('receiver?organization_id=' + a.psychologist_id)).statusCode, 400)
  assert.equal(
    (await call('receiver/connect', submit(issue(), 0, { organization_id: a.psychologist_id })))
      .statusCode,
    400,
  )
  for (const u of ['a', 'b'])
    assert.equal((await call('receiver/connect', submit(issue()), u)).statusCode, 200)
  await db.query(
    'UPDATE receiver_accounts SET sealed=(SELECT sealed FROM receiver_accounts WHERE organization_id<>$1) WHERE organization_id=$1',
    [a.psychologist_id],
  )
  const count = control.reads
  assert.equal((await call('receiver/verify', simple(1))).statusCode, 422)
  assert.equal(control.reads, count)
  const tx = await db.connect()
  try {
    await tx.query('BEGIN')
    await tx.query('SELECT FROM organizations WHERE id=$1 FOR NO KEY UPDATE', [a.psychologist_id])
    const task = Promise.all([
      call('receiver/rotate', submit(issue(), 1)),
      call('charges/manual', data),
    ])
    const start = Date.now()
    while (
      (
        await db.query('SELECT FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [
          (await tx.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,
        ])
      ).rowCount === 0
    ) {
      if (Date.now() - start > 4000) throw Error('Espera não observada')
      await new Promise((r) => setTimeout(r, 15))
    }
    await tx.query('UPDATE accounts SET active=false WHERE id=$1', [a.id])
    await tx.query('COMMIT')
    for (const res of await task) assert.ok([401, 403].includes(res.statusCode))
  } finally {
    await tx.query('ROLLBACK')
    tx.release()
  }
  assert.equal(control.reads, count)
  assert.equal((await db.query('SELECT FROM patient_charges')).rowCount, 0)
})

test('Lançamento e baixa manuais únicos durante atraso de A, isolados e auditáveis no extrato', async (t) => {
  const { db, a, call, order, advance, control } = await setup(t)
  const data = await order(),
    q = await order('q'),
    b = await order('b')
  await db.query(
    "UPDATE organizations SET billing_blocked=true,billing_grace_until='2030-01-01' WHERE id=$1",
    [a.psychologist_id],
  )
  const create = (input: object) => call('charges/manual', input)
  const view = async (token = 'a') => (await call('portal/me', undefined, token)).json().charges
  assert.equal((await create(b)).statusCode, 409)
  assert.equal((await create({ ...data, patient_id: q.patient_id })).statusCode, 409)
  assert.equal((await create({ ...data, revision: 3 })).statusCode, 409)
  assert.equal((await create({ ...data, cardNumber: 'no' })).statusCode, 400)
  assert.equal((await create({ ...data, amount: '0' })).statusCode, 400)
  assert.deepEqual(
    (await Promise.all([create(data), create(data)])).map((r) => r.statusCode).sort(),
    [201, 409],
  )
  const [item] = await view()
  assert.equal(item.source, 'manual')
  assert.equal(item.state, 'open')
  assert.equal(item.cents, 15740)
  assert.doesNotMatch(JSON.stringify(item), /author|history|payment_id|actor|patient_id|wallet/)
  for (const u of ['q', 'b']) assert.deepEqual(await view(u), [])
  advance()
  assert.equal((await view())[0].state, 'late')
  assert.equal((await call('summary')).json().outstanding, 1)
  const receive = (user = 'a', cents = 15740) =>
    call('charges/' + item.id + '/receive', { cents, consent: 'received' }, user)
  assert.equal((await receive('b')).statusCode, 404)
  assert.equal((await receive('a', 100)).statusCode, 404)
  for (const result of await Promise.all([receive(), receive()]))
    assert.equal(result.statusCode, 200)
  assert.equal((await view())[0].state, 'paid')
  const [paid] = (await call('charges')).json().items
  assert.deepEqual(
    paid.history.map((h: { state: string }) => h.state),
    ['open', 'paid'],
  )
  assert.equal((await call('me')).json().billing_blocked, true)
  assert.equal((await call('summary')).json().outstanding, 0)
  assert.equal((await create({ ...q, state: 'paid' })).statusCode, 201)
  assert.equal((await view('q'))[0].state, 'paid')
  await db.query("UPDATE appointments SET status='cancelled' WHERE id=$1", [data.appointment_id])
  assert.equal((await view())[0].state, 'paid')
  await initialize(db)
  await initialize(db)
  assert.equal(
    (await db.query('SELECT FROM manual_receipts WHERE actor=$1 AND cents=15740', [a.id])).rowCount,
    3,
  )
  assert.equal(
    (await db.query('SELECT FROM patient_charges WHERE payment_id IS NOT NULL')).rowCount,
    0,
  )
  await assert.rejects(db.query('UPDATE manual_receipts SET cents=1'))
  await assert.rejects(db.query("UPDATE patient_charges SET source='simulation'"))
  assert.equal((await db.query('SELECT FROM mail_outbox')).rowCount, 0)
  assert.equal(control.reads, 0)
})

test('Reserva incerta, baixa manual e simulador disputam o mesmo atendimento sem troca de origem', async (t) => {
  const { db, call, order, client, outbox, clock } = await setup(t)
  const local = localCharges(db)
  const app = await createApp(
    db,
    false,
    { key: Buffer.alloc(32), delivery: localDelivery(outbox) },
    clock,
    'America/Sao_Paulo',
    null,
    null,
    {
      ...local,
      create: async () => {
        throw Error('timeout')
      },
    },
    '',
    'true',
    {},
    null,
  )
  t.after(() => app.close())
  const sim = client(app)
  const { state, ...data } = await order()
  const input = { ...data, method: 'Pix' }
  assert.equal((await sim('charges', input)).statusCode, 202)
  const [pending] = (await sim('charges')).json().items
  assert.equal((await call('charges/manual', { ...input, state })).statusCode, 409)
  assert.equal(
    (await call('charges/' + pending.id + '/receive', { cents: 15740, consent: 'received' }))
      .statusCode,
    404,
  )
  assert.deepEqual((await call('portal/me')).json().charges, [])
  const q = await order('q')
  assert.equal((await call('charges/manual', q)).statusCode, 201)
  const [entry] = (await call('charges')).json().items
  assert.equal((await sim('charges/' + entry.id + '/resend', {})).statusCode, 404)
  assert.equal((await sim('portal/charges/' + entry.id + '/simulate', {}, 'q')).statusCode, 404)
  assert.equal((await db.query('SELECT FROM manual_receipts')).rowCount, 1)
})

test('Sem prova de A, em ambiente divergente ou com identidade de A alterada, B fica fechado', async (t) => {
  const {
    db,
    platform,
    receiver,
    client,
    call,
    outbox,
    clock,
    control,
    issue,
    submit,
    simple,
    get,
  } = await setup(t)
  const alternate = async (a: typeof platform | null, mode: 'sandbox' | 'production') => {
    const app = await createApp(
      db,
      false,
      { key: Buffer.alloc(32), delivery: localDelivery(outbox) },
      clock,
      'America/Sao_Paulo',
      null,
      a,
      undefined,
      '',
      'false',
      {},
      { ...receiver, mode },
    )
    t.after(() => app.close())
    return client(app)
  }
  for (const disabled of [
    await alternate(null, 'sandbox'),
    await alternate(platform, 'production'),
    await alternate({ ...platform, walletForSeparation: undefined }, 'sandbox'),
  ]) {
    assert.equal((await disabled('receiver')).json().enabled, false)
    assert.equal((await disabled('receiver/connect', submit(issue()))).statusCode, 503)
  }
  assert.equal(control.reads, 0)
  assert.equal((await call('receiver/connect', submit(issue()))).statusCode, 200)
  const original = platform.walletForSeparation
  platform.walletForSeparation = async () => ({
    hasMore: false,
    totalCount: 1,
    data: [{ id: randomUUID() }],
  })
  assert.equal((await call('receiver/verify', simple(1))).statusCode, 422)
  assert.equal((await get()).state, 'review')
  assert.equal((await call('receiver/connect', submit(issue()), 'b')).statusCode, 422)
  platform.walletForSeparation = original
  assert.equal((await call('receiver/verify', simple(1))).statusCode, 200)
})

test('Cancelamento, estorno da transação de auditoria e cobrança de provedor já aberta', async (t) => {
  const { db, call, order, a } = await setup(t)
  const data = await order()
  const create = () => call('charges/manual', data)
  await db.query('ALTER TABLE manual_receipts ADD CONSTRAINT artificial_failure CHECK (cents=1)')
  assert.equal((await create()).statusCode, 500)
  assert.equal((await db.query('SELECT FROM patient_charges')).rowCount, 0)
  await db.query('ALTER TABLE manual_receipts DROP CONSTRAINT artificial_failure')
  assert.equal((await create()).statusCode, 201)
  const [charge] = (await call('charges')).json().items
  await db.query("UPDATE appointments SET status='cancelled' WHERE id=$1", [data.appointment_id])
  const receive = (id: string) =>
    call('charges/' + id + '/receive', { consent: 'received', cents: 15740 })
  assert.equal((await receive(charge.id)).statusCode, 404)
  assert.equal((await call('portal/me')).json().charges[0].state, 'cancelled')
  const q = await order('q')
  const sim = (
    await db.query(
      `INSERT INTO patient_charges(psychologist_id,patient_id,appointment_id,cents,method,due,state,payment_id)
 VALUES($1,$2,$3,15740,'Pix',current_date,'open','sim_b_test') RETURNING id`,
      [a.psychologist_id, q.patient_id, q.appointment_id],
    )
  ).rows[0]
  assert.equal((await receive(sim.id)).statusCode, 404)
  assert.equal((await call('charges/manual', q)).statusCode, 409)
  assert.equal((await db.query('SELECT FROM manual_receipts')).rowCount, 1)
})
