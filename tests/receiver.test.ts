import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture, seedOffice, seedMember, seedSession } from './fixture.ts'
import { fakeReceiver, invoices } from './receiver-fake.ts'
import { initialize } from '../server/db.ts'
import { tokenHash } from '../server/auth.ts'
import { taxId } from '../contracts.ts'
import { asaas } from '../server/asaas.ts'
import { createApp } from '../server/app.ts'
import { localDelivery } from '../server/mail.ts'
import { localCharges } from '../server/charge-provider.ts'

async function setup(t: TestContext, hosted = false) {
  const fake = fakeReceiver()
  const remote = hosted ? invoices(fake) : undefined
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
  // Independent charge fixtures occupy distinct historical slots.
  let visitIndex=0
  const order = async (user = 'a') => {
    const org = user === 'b' ? b.psychologist_id : a.psychologist_id
    const patient = (
      await db.query(
        "INSERT INTO patients(psychologist_id,name,email,frequency,portal_password) VALUES($1,'Pessoa',$2,'single','x') RETURNING id",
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
        "INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode) VALUES($1,$2,now()-$3::int*interval '2 hours',now()-$3::int*interval '2 hours'+interval '1 hour','online') RETURNING id",
        [org, patient, visitIndex++],
      )
    ).rows[0].id
    return {
      appointment_id: appointment,
      patient_id: patient,
      revision: 1,
      amount: '157,40',
      due: '2032-03-04',
      method: 'cash',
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
    remote,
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
      ['receiver/charges', data],
      ['receiver/webhook', {}],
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
  const input = { ...data, method: 'pix' }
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
 VALUES($1,$2,$3,15740,'pix',current_date,'open','sim_b_test') RETURNING id`,
      [a.psychologist_id, q.patient_id, q.appointment_id],
    )
  ).rows[0]
  assert.equal((await receive(sim.id)).statusCode, 404)
  assert.equal((await call('charges/manual', q)).statusCode, 409)
  assert.equal((await db.query('SELECT FROM manual_receipts')).rowCount, 1)
})

async function billing(t: TestContext, offline = false) {
  const f = await setup(t, true)
  const remote = f.remote!
  const wallet = randomUUID()
  const connect = async (user = 'a', id = wallet, version = 0) => {
    assert.equal(
      (await f.call('receiver/connect', f.submit(f.issue(id), version), user)).statusCode,
      200,
    )
  }
  const enable = (user = 'a', version = 1) => f.call('receiver/webhook', f.simple(version), user)
  await connect()
  if (!offline) assert.equal((await enable()).statusCode, 200)
  const create = async (user = 'a', method = 'pix') => {
    const { state, ...order } = await f.order(user)
    return {
      ...order,
      method,
      payer: 'Pagador Teste',
      document: '12.abc.345/01de-35',
      version: 1,
      environment: 'sandbox',
      consent: 'issue-and-share-v1',
      contact_revision: 1,
    }
  }
  const emit = (data: object, user = 'a') => f.call('receiver/charges', data, user)
  const items = async (user = 'a') => (await f.call('charges', undefined, user)).json().items
  const portal = async (user = 'a') => (await f.call('portal/me', undefined, user)).json().charges
  const via = (id: string, user = 'a') => f.call('portal/invoices/' + id, undefined, user)
  const action = (id: string, op = 'reconcile', user = 'a') =>
    f.call('receiver/charges/' + id + '/' + op, {}, user)
  const resource = (prefix = 'payments', id = wallet) =>
    [...remote.records(id)].find(([key]) => key.startsWith(prefix + '/'))![1]
  const worker = f.app.getDecorator<() => Promise<void>>('runReceiver')
  const hook = (
    type: string,
    evt = 'evt_' + randomUUID(),
    payment = resource(),
    to = wallet,
    source = wallet,
  ) =>
    f.app.inject({
      url: remote.hooks.get(to)!.url,
      method: 'POST',
      headers: { 'asaas-access-token': remote.hooks.get(source)!.token },
      payload: { event: 'PAYMENT_' + type, id: evt, payment },
    })
  return {
    ...f,
    ...remote,
    wallet,
    connect,
    enable,
    create,
    emit,
    items,
    portal,
    via,
    action,
    resource,
    worker,
    hook,
  }
}

test('B • webhook reservado uma vez, segredo trocado no mesmo recurso e conta A revalidada', async (t) => {
  const f = await billing(t, true)
  const input = await f.create()
  assert.equal((await f.emit(input)).statusCode, 409)
  f.settings.lost = 'webhooks'
  assert.equal((await f.enable()).statusCode, 409)
  await Promise.all([f.enable(), f.enable()])
  assert.deepEqual(f.settings.posts, ['webhooks'])
  const original = f.hooks.get(f.wallet)!
  const proof = f.platform.walletForSeparation
  f.platform.walletForSeparation = async () => ({
    hasMore: false,
    totalCount: 1,
    data: [{ id: randomUUID() }],
  })
  assert.equal((await f.emit(input)).statusCode, 409)
  f.platform.walletForSeparation = proof
  const wh = f.resource('webhooks')
  wh.interrupted = true
  assert.equal((await f.emit(input)).statusCode, 409)
  wh.interrupted = false
  assert.equal((await f.call('receiver/rotate', f.submit(f.issue(f.wallet), 1))).statusCode, 200)
  assert.equal((await f.emit(input)).statusCode, 409)
  assert.equal((await f.enable('a', 2)).statusCode, 200)
  assert.equal(f.hooks.get(f.wallet)!.url, original.url)
  assert.ok(f.hooks.get(f.wallet)!.token !== original.token)
  assert.equal(
    (
      await f.app.inject({
        method: 'POST',
        url: original.url,
        headers: { 'asaas-access-token': original.token },
        payload: {},
      })
    ).statusCode,
    401,
  )
  assert.equal((await f.emit({ ...input, version: 2 })).statusCode, 201)
  assert.deepEqual(f.settings.posts, ['webhooks', 'customers', 'payments'])
})

test('B • emissão concorrente, pagador separado, extrato, reenvio, isolamento e reexecução do esquema', async (t) => {
  const f = await billing(t)
  const input = await f.create()
  const b = randomUUID()
  await f.connect('b', b)
  await f.enable('b')
  const second = await f.create('b', 'boleto')
  await f.order('q')
  await f.db.query(
    "UPDATE organizations SET billing_blocked=true,billing_grace_until='2030-01-01' WHERE id=$1",
    [f.a.psychologist_id],
  )
  assert.equal((await f.emit({ ...input, creditCard: {} })).statusCode, 400)
  assert.equal((await f.emit(input, 'b')).statusCode, 409)
  assert.deepEqual(
    (await Promise.all([f.emit(input), f.emit(input)])).map((r) => r.statusCode).sort(),
    [201, 409],
  )
  assert.equal((await f.emit(second, 'b')).statusCode, 201)
  assert.equal(f.resource('payments', b).billingType, 'BOLETO')
  assert.equal(f.resource('customers').cpfCnpj, '12ABC34501DE35')
  assert.equal(f.resource('customers').notificationDisabled, true)
  assert.equal(f.resource().billingType, 'PIX')
  const [item] = await f.items()
  assert.equal(item.state, 'open')
  assert.equal(item.sent, 1)
  assert.equal((await f.portal())[0].id, item.id)
  assert.doesNotMatch(
    JSON.stringify([await f.portal(), item]),
    /Pagador Teste|12ABC|invoiceUrl|https:|cus_|pay_|wallet/,
  )
  for (const user of ['b', 'q']) assert.equal((await f.via(item.id, user)).statusCode, 404)
  assert.equal((await f.action(item.id, 'resend', 'b')).statusCode, 404)
  assert.equal((await f.via(item.id)).headers.location, f.resource().invoiceUrl)
  assert.equal((await f.action(item.id, 'resend')).statusCode, 200)
  assert.equal((await f.items())[0].sent, 2)
  const { readdir, readFile } = await import('node:fs/promises')
  for (const file of await readdir(f.outbox)) {
    const data = await readFile(f.outbox + '/' + file, 'utf8')
    assert.doesNotMatch(data, /Pagador|12ABC|https:|asaas.com|cus_|pay_/)
    assert.match(data, /portal\/financeiro/)
  }
  assert.equal((await f.hook('RECEIVED', undefined, undefined, b)).statusCode, 401)
  await f.hook('RECEIVED', undefined, f.resource('payments', b))
  assert.equal((await f.db.query('SELECT FROM receiver_events')).rowCount, 0)
  const evt = 'evt_' + randomUUID()
  await Promise.all([f.hook('RECEIVED', evt), f.hook('RECEIVED', evt)])
  await f.worker()
  assert.equal((await f.items())[0].state, 'open')
  assert.equal((await f.db.query('SELECT FROM receiver_events')).rowCount, 1)
  f.resource().status = 'RECEIVED'
  await f.hook('OVERDUE')
  await f.worker()
  assert.equal((await f.items())[0].state, 'paid')
  assert.equal((await f.call('me')).json().billing_blocked, true)
  assert.equal((await f.items('b'))[0].state, 'open')
  await initialize(f.db)
  await initialize(f.db)
  assert.equal((await f.portal())[0].state, 'paid')
  assert.equal((await f.db.query('SELECT FROM receiver_events')).rowCount, 2)
  assert.equal((await f.db.query('SELECT FROM platform_events')).rowCount, 0)
  assert.equal((await f.via(item.id)).statusCode, 404)
})

for (const kind of ['customers', 'payments']) {
  test('B • POST incerto de ' + kind + ', busca paginada e retomada sem duplicar', async (t) => {
    const f = await billing(t)
    f.settings.hidden = f.settings.lost = kind
    assert.equal((await f.emit(await f.create())).statusCode, 202)
    const [item] = await f.items()
    assert.equal(item.state, 'review')
    await f.action(item.id)
    f.settings.hidden = ''
    if (kind === 'payments') {
      f.settings.conflict = true
      assert.equal((await f.action(item.id)).statusCode, 202)
      f.settings.conflict = false
    }
    const action = kind === 'customers' ? 'resume' : 'reconcile'
    if (kind === 'customers') {
      await f.action(item.id)
      assert.deepEqual(f.settings.posts, ['webhooks', 'customers'])
    }
    await Promise.all([f.action(item.id, action), f.action(item.id, action)])
    assert.deepEqual(f.settings.posts, ['webhooks', 'customers', 'payments'])
    assert.equal((await f.items())[0].state, 'open')
    assert.equal((await f.items())[0].sent, 1)
  })
}
test('B • cartão recusado, vínculo divergente, confirmação, disputa e estorno preservam reserva', async (t) => {
  const f = await billing(t)
  const data = await f.create('a', 'card')
  await f.emit(data)
  const [item] = await f.items()
  const pay = f.resource(),
    customer = f.resource('customers')
  assert.equal(pay.billingType, 'CREDIT_CARD')
  await f.hook('CREDIT_CARD_CAPTURE_REFUSED')
  await f.worker()
  assert.equal((await f.via(item.id)).statusCode, 302)
  assert.equal((await f.emit(data)).statusCode, 409)
  for (const [row, key, value] of [
    [pay, 'customer', 'cus_fake'],
    [pay, 'value', 99],
    [pay, 'billingType', 'PIX'],
    [pay, 'externalReference', 'other'],
    [pay, 'invoiceUrl', 'https://sandbox.asaas.com.evil.test/i/test'],
    [pay, 'dueDate', '2032-03-05'],
    [customer, 'cpfCnpj', '12345678909'],
    [customer, 'name', 'Outra pessoa'],
  ] as const) {
    const before = row[key]
    row[key] = value
    assert.equal((await f.via(item.id)).statusCode, 404)
    row[key] = before
  }
  for (const [status, state] of [
    ['CONFIRMED', 'confirmed'],
    ['RECEIVED', 'paid'],
    ['CHARGEBACK_DISPUTE', 'dispute'],
    ['REFUNDED', 'refunded'],
  ]) {
    pay.status = status
    await f.action(item.id)
    assert.equal((await f.portal())[0].state, state)
    assert.equal((await f.via(item.id)).statusCode, 404)
  }
  assert.equal(
    (await f.call('charges/' + item.id + '/receive', { cents: 15740, consent: 'received' }))
      .statusCode,
    404,
  )
  assert.equal((await f.emit(data)).statusCode, 409)
})

for (const scenario of ['reschedule', 'cancel', 'race', 'refused', 'completed', 'revoked']) {
  test('B • alteração de consulta e baixa canônica · ' + scenario, async (t) => {
    const f = await billing(t)
    const data = await f.create()
    await f.emit(data)
    const [item] = await f.items()
    f.settings.payOnDelete = scenario === 'race'
    f.settings.blockDelete = scenario === 'refused'
    if (scenario === 'revoked') {
      await f.call('receiver/revoke', f.simple(1))
      assert.equal((await f.portal())[0].state, 'review')
    }
    const update =
      scenario === 'reschedule'
        ? "starts_at=starts_at+interval '1 day',ends_at=ends_at+interval '1 day'"
        : scenario === 'completed'
          ? "status='completed'"
          : "status='cancelled'"
    await f.db.query('UPDATE appointments SET ' + update + ' WHERE id=$1', [data.appointment_id])
    if (['completed', 'reschedule'].includes(scenario)) {
      assert.equal((await f.via(item.id)).statusCode, 302)
      await f.worker()
      assert.equal(f.settings.deletes, 0)
      return
    }
    assert.equal((await f.via(item.id)).statusCode, 404)
    await f.worker()
    if (scenario === 'revoked') {
      assert.equal(f.settings.deletes, 0)
      await f.connect('a', f.wallet, 2)
    }
    await Promise.all([f.action(item.id), f.action(item.id)])
    assert.equal(f.settings.deletes, 1)
    assert.equal(
      (await f.items())[0].state,
      scenario === 'race' ? 'paid' : scenario === 'refused' ? 'stopping' : 'cancelled',
    )
    assert.equal((await f.via(item.id)).statusCode, 404)
  })
}

test('B • segunda via e fila revalidam conta, vencimento e pagabilidade mesmo após falha', async (t) => {
  const f = await billing(t)
  await f.emit(await f.create())
  const [item] = await f.items()
  const enqueue = async () =>
    (
      await f.db.query(
        "INSERT INTO mail_outbox(kind,psychologist_id,patient_id,charge_id,resend,contact_revision) SELECT 'patient_charge',psychologist_id,patient_id,id,true,1 FROM patient_charges WHERE id=$1 RETURNING id",
        [item.id],
      )
    ).rows[0].id
  const mail = f.app.getDecorator<import('../server/mail.ts').Mail>('mail')
  const job = await enqueue()
  f.control.offline = true
  await mail.run(job)
  assert.equal(
    (await f.db.query('SELECT state FROM mail_outbox WHERE id=$1', [job])).rows[0].state,
    'pending',
  )
  assert.equal((await f.via(item.id)).statusCode, 404)
  f.control.offline = false
  await f.db.query("UPDATE mail_outbox SET retry_at='-infinity' WHERE id=$1", [job])
  await mail.run(job)
  assert.equal((await f.items())[0].sent, 2)
  const queued = await enqueue()
  f.advance()
  await mail.run(queued)
  assert.equal((await f.items())[0].sent, 2)
  assert.equal((await f.via(item.id)).statusCode, 404)
  assert.equal((await f.action(item.id, 'resend')).json().queued, false)
  assert.equal((await f.portal())[0].state, 'late')
})

test('B • rotação e revogação sob lock impedem uso da chave antiga durante emissão e reenvio', async (t) => {
  const f = await billing(t)
  const input = await f.create()
  const tx = await f.db.connect()
  try {
    await tx.query('BEGIN')
    await tx.query('SELECT FROM organizations WHERE id=$1 FOR NO KEY UPDATE', [f.a.psychologist_id])
    const attempts = Promise.all([
      f.emit(input),
      f.call('receiver/rotate', f.submit(f.issue(f.wallet), 1)),
    ])
    const pid = (await tx.query('SELECT pg_backend_pid() AS id')).rows[0].id
    const start = Date.now()
    while (
      !(await f.db.query('SELECT FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [pid]))
        .rowCount
    ) {
      if (Date.now() - start > 5000) throw Error('Espera não observada')
      await new Promise((r) => setTimeout(r, 15))
    }
    await tx.query(
      "UPDATE receiver_accounts SET state='revoked',sealed=NULL,version=2 WHERE organization_id=$1",
      [f.a.psychologist_id],
    )
    await tx.query('COMMIT')
    for (const res of await attempts) assert.equal(res.statusCode, 409)
    assert.deepEqual(f.settings.posts, ['webhooks'])
  } finally {
    await tx.query('ROLLBACK')
    tx.release()
  }
  await f.connect('a', f.wallet, 2)
  await f.enable('a', 3)
  await f.emit({ ...input, version: 3 })
  const [item] = await f.items()
  assert.equal((await f.call('receiver/rotate', f.submit(f.issue(f.wallet), 3))).statusCode, 200)
  await f.enable('a', 4)
  assert.equal((await f.via(item.id)).statusCode, 302)
  await f.call('receiver/revoke', f.simple(4))
  assert.equal((await f.via(item.id)).statusCode, 404)
  assert.equal((await f.action(item.id, 'resend')).statusCode, 202)
  assert.equal((await f.items())[0].sent, 1)
})

test('B • autorização vinculada ao contato e à fatura, fila antiga bloqueada após reconfirmação', async (t) => {
  const f = await billing(t)
  const input = await f.create()
  assert.equal((await f.emit({ ...input, consent: 'issue' })).statusCode, 400)
  assert.equal((await f.emit({ ...input, contact_revision: 2 })).statusCode, 409)
  assert.equal((await f.emit(input)).statusCode, 201)
  const [item] = await f.items()
  const job = (
    await f.db
      .query(`INSERT INTO mail_outbox(kind,psychologist_id,patient_id,charge_id,resend,contact_revision)
 SELECT 'patient_charge',psychologist_id,patient_id,id,true,1 FROM patient_charges RETURNING id`)
  ).rows[0]
  await f.db.query("UPDATE patients SET email='outro@example.test' WHERE id=$1", [input.patient_id])
  // A sessão anterior deixa de valer no mesmo instante. O novo contato precisa
  // aceitar um convite e ainda depende de autorização específica para a fatura.
  assert.equal((await f.call('portal/me')).statusCode, 401)
  assert.equal((await f.via(item.id)).statusCode, 404)
  const email = 'outro@example.test'
  const invite = await f.call('patients/' + input.patient_id + '/invite', { expected_email: email })
  assert.equal(invite.statusCode, 202, invite.body)
  const { readdir, readFile } = await import('node:fs/promises')
  const letters = await Promise.all(
    (await readdir(f.outbox)).map(async file => JSON.parse(await readFile(f.outbox + '/' + file, 'utf8'))),
  )
  const letter = letters.find(entry => entry.type === 'patient_invite' && entry.email === email)
  assert.ok(letter)
  const password = randomUUID()
  const activated = await f.call('portal/activate', {
    token: letter.path.split('#')[1], password, confirmation: password,
  })
  assert.equal(activated.statusCode, 200, activated.body)
  const login = await f.call('portal/login', { email, password })
  assert.equal(login.statusCode, 200, login.body)
  const fresh = login.cookies.find(cookie => cookie.name === 'psique_patient')!.value
  assert.equal((await f.portal(fresh))[0].shared, false)
  assert.equal((await f.via(item.id, fresh)).statusCode, 404)
  assert.equal((await f.action(item.id, 'resend')).statusCode, 404)
  const confirm = (revision: number, user = 'a') =>
    f.call(
      'receiver/charges/' + item.id + '/share',
      { contact_revision: revision, consent: 'share-v1' },
      user,
    )
  assert.equal((await confirm(1)).statusCode, 409)
  assert.equal((await confirm(2, 'b')).statusCode, 409)
  assert.deepEqual(
    (await Promise.all([confirm(2), confirm(2)])).map((x) => x.statusCode),
    [200, 200],
  )
  assert.equal((await f.db.query('SELECT FROM receiver_sharing')).rowCount, 2)
  await f.app.getDecorator<import('../server/mail.ts').Mail>('mail').run(job.id)
  assert.equal(
    (await f.db.query('SELECT state FROM mail_outbox WHERE id=$1', [job.id])).rows[0].state,
    'discarded',
  )
  assert.equal((await f.via(item.id)).statusCode, 404)
  assert.equal((await f.via(item.id, fresh)).statusCode, 302)
  await f.db.query("UPDATE patients SET name='Outro' WHERE id=$1", [input.patient_id])
  await initialize(f.db)
  assert.equal((await f.via(item.id, fresh)).statusCode, 404)
  assert.equal((await f.items())[0].sent, 1)
  assert.deepEqual(f.settings.posts, ['webhooks', 'customers', 'payments'])
})

for (const method of ['pix', 'boleto', 'card']) {
  test(
    'B • vencimento exige pagabilidade canônica e preserva baixa posterior de ' + method,
    async (t) => {
      const f = await billing(t)
      const input = await f.create('a', method)
      await f.emit(input)
      const [item] = await f.items()
      const remote = f.resource()
      remote.status = 'OVERDUE'
      assert.equal((await f.via(item.id)).statusCode, 404)
      assert.equal((await f.action(item.id, 'resend')).json().queued, false)
      if (method === 'boleto') {
        remote.canBePaidAfterDueDate = true
        remote.daysAfterDueDateToRegistrationCancellation = 2
      }
      if (method === 'pix') f.settings.pixExpiration = '2032-03-06 23:59:59'
      assert.equal((await f.via(item.id)).statusCode, method === 'card' ? 404 : 302)
      assert.equal((await f.action(item.id, 'resend')).json().queued, method !== 'card')
      assert.equal((await f.portal())[0].state, 'late')
      f.advance()
      f.advance()
      f.advance()
      remote.status = 'PENDING'
      assert.equal((await f.via(item.id)).statusCode, 404)
      assert.equal((await f.action(item.id, 'resend')).json().queued, false)
      assert.equal((await f.emit({ ...input, due: '2032-03-07' })).statusCode, 409)
      remote.status = 'RECEIVED'
      await f.action(item.id)
      assert.equal((await f.portal())[0].state, 'paid')
      assert.equal((await f.via(item.id)).statusCode, 404)
      assert.deepEqual(f.settings.posts, ['webhooks', 'customers', 'payments'])
    },
  )
}

for (const action of ['confirmed', 'timeout', 'paid']) {
  test('B • substituição independente, sem duplicar · ' + action, async (t) => {
    const f = await billing(t)
    const input = await f.create()
    assert.equal((await f.emit(input)).statusCode, 201)
    const [old] = await f.items()
    f.resource().status = 'OVERDUE'
    await f.action(old.id)
    f.settings.blockDelete = action === 'timeout'
    f.settings.lost = action === 'confirmed' ? 'payments' : ''
    f.settings.payOnDelete = action === 'paid'
    const withdraw = await f.call('receiver/charges/' + old.id + '/withdraw', {
      confirm: 'withdraw',
    })
    assert.equal(withdraw.statusCode, action === 'timeout' ? 202 : 200)
    assert.equal((await f.via(old.id)).statusCode, 404)
    if (action !== 'confirmed') {
      assert.equal((await f.emit(input)).statusCode, 409)
      assert.equal((await f.items())[0].state, action === 'timeout' ? 'stopping' : 'paid')
      return
    }
    await initialize(f.db)
    await initialize(f.db)
    assert.equal((await f.items())[0].state, 'cancelled')
    const previous = f.resource()
    previous.deleted = false
    assert.equal((await f.emit(input)).statusCode, 409)
    previous.deleted = true
    const attempts = await Promise.all([f.emit(input), f.emit(input)])
    assert.deepEqual(attempts.map((x) => x.statusCode).sort(), [201, 409])
    assert.deepEqual((await f.items()).map((x: { state: string }) => x.state).sort(), [
      'cancelled',
      'open',
    ])
    assert.equal(
      (await f.db.query('SELECT FROM patient_charges WHERE retired_at IS NOT NULL')).rowCount,
      1,
    )
    assert.equal(
      (await f.db.query('SELECT FROM receiver_history WHERE charge_id=$1', [old.id])).rowCount! > 1,
      true,
    )
    assert.equal(f.settings.posts.filter((x) => x === 'payments').length, 2)
    assert.equal(f.settings.posts.filter((x) => x === 'customers').length, 1)
    const replacement = (await f.items()).find((x: { state: string }) => x.state === 'open')
    assert.equal((await f.via(replacement.id)).statusCode, 302)
    previous.status = 'RECEIVED'
    await f.action(old.id)
    assert.equal((await f.via(replacement.id)).statusCode, 404)
    assert.equal((await f.action(replacement.id, 'resend')).json().queued, false)
  })
}

test('B • primeira leitura indisponível fixa IDs e impede substituição por outra fatura', async (t) => {
  const f = await billing(t)
  f.settings.unreadable = 'customers'
  assert.equal((await f.emit(await f.create())).statusCode, 202)
  const [item] = await f.items()
  const saved = async () =>
    (
      await f.db.query('SELECT customer_id,payment_id FROM receiver_orders WHERE charge_id=$1', [
        item.id,
      ])
    ).rows[0]
  assert.equal((await saved()).customer_id, f.resource('customers').id)
  f.settings.unreadable = 'payments'
  await f.action(item.id, 'resume')
  const original = f.resource()
  assert.equal((await saved()).payment_id, original.id)
  await assert.rejects(f.db.query("UPDATE receiver_orders SET payment_id='pay_other'"))
  await assert.rejects(f.db.query('UPDATE patient_charges SET cents=1'))
  f.settings.unreadable = ''
  const rows = f.records(f.wallet)
  rows.delete('payments/' + original.id)
  rows.set('payments/pay_other', { ...original, id: 'pay_other', status: 'RECEIVED' })
  await f.action(item.id)
  assert.equal((await f.items())[0].state, 'review')
  assert.equal((await f.via(item.id)).statusCode, 404)
  rows.set('payments/' + original.id, original)
  await f.action(item.id)
  assert.equal((await f.items())[0].state, 'open')
  assert.deepEqual(f.settings.posts, ['webhooks', 'customers', 'payments'])
})

test('B • clientes reutilizados por documento na mesma conta, resposta perdida e dois pagamentos independentes', async (t) => {
  const f = await billing(t)
  const a = await f.create(),
    b = await f.create('q', 'boleto')
  f.settings.hidden = f.settings.lost = 'customers'
  assert.equal((await f.emit(a)).statusCode, 202)
  assert.equal((await f.emit(b)).statusCode, 202)
  const waiting = await f.items()
  assert.equal(waiting.length, 2)
  assert.equal(f.settings.posts.filter((x) => x === 'customers').length, 1)
  f.settings.hidden = ''
  await Promise.all(waiting.map((x: { id: string }) => f.action(x.id, 'resume')))
  for (const item of await f.items()) if (item.state !== 'open') await f.action(item.id, 'resume')
  assert.deepEqual((await f.items()).map((x: { state: string }) => x.state).sort(), [
    'open',
    'open',
  ])
  const rows = (
    await f.db.query('SELECT customer_id,payment_id,customer_binding_id FROM receiver_orders')
  ).rows
  assert.equal(new Set(rows.map((x) => x.customer_id)).size, 1)
  assert.equal(new Set(rows.map((x) => x.customer_binding_id)).size, 1)
  assert.equal(new Set(rows.map((x) => x.payment_id)).size, 2)
  assert.equal(f.settings.posts.filter((x) => x === 'customers').length, 1)
  assert.equal(f.settings.posts.filter((x) => x === 'payments').length, 2)
  const c = await f.create('r')
  assert.equal((await f.emit({ ...c, payer: 'Nome incompatível' })).statusCode, 202)
  assert.equal(f.settings.posts.filter((x) => x === 'customers').length, 1)
  assert.equal(f.settings.posts.filter((x) => x === 'payments').length, 2)
  await initialize(f.db)
  await initialize(f.db)
  assert.equal((await f.db.query('SELECT FROM receiver_customers')).rowCount, 1)
  assert.equal((await f.db.query('SELECT FROM receiver_orders')).rowCount, 3)
  // O mesmo documento informado em outra conta independente não compartilha a vinculação.
  await f.connect('b', randomUUID())
  assert.equal((await f.enable('b')).statusCode, 200)
  assert.equal((await f.emit(await f.create('b'), 'b')).statusCode, 201)
  assert.equal((await f.db.query('SELECT FROM receiver_customers')).rowCount, 2)
  assert.equal(f.settings.posts.filter((x) => x === 'customers').length, 2)
  assert.doesNotMatch(
    JSON.stringify((await f.db.query('SELECT * FROM receiver_customers')).rows),
    /12ABC|Pagador Teste/,
  )
})

test('B • boleto pago por Pix somente após leitura canônica compatível, método contratado preservado', async (t) => {
  const f = await billing(t)
  assert.equal((await f.emit(await f.create('a', 'boleto'))).statusCode, 201)
  const [item] = await f.items(),
    p = f.resource()
  p.billingType = 'PIX'
  assert.equal((await f.via(item.id)).statusCode, 404)
  await f.action(item.id)
  assert.equal((await f.items())[0].state, 'review')
  p.billingType = 'BOLETO'
  await f.action(item.id)
  assert.equal((await f.items())[0].state, 'open')
  p.billingType = 'PIX'
  p.status = 'CONFIRMED'
  await f.action(item.id)
  assert.equal((await f.items())[0].state, 'review')
  p.paymentDate = '2032-03-04'
  const amount = p.value
  p.value = 99
  await f.action(item.id)
  assert.equal((await f.items())[0].state, 'review')
  p.value = amount
  await f.action(item.id)
  let row = (await f.items())[0]
  assert.equal(row.state, 'confirmed')
  assert.equal(row.method, 'boleto')
  assert.equal(row.settlement_method, 'pix')
  assert.equal((await f.via(item.id)).statusCode, 404)
  p.status = 'RECEIVED'
  await f.action(item.id)
  row = (await f.portal())[0]
  assert.equal(row.state, 'paid')
  assert.equal(row.method, 'boleto')
  assert.equal(row.settlement_method, 'pix')
  p.status = 'REFUNDED'
  delete p.paymentDate
  await f.action(item.id)
  row = (await f.items())[0]
  assert.equal(row.state, 'refunded')
  assert.equal(row.settlement_method, 'pix')
  assert.equal((await f.via(item.id)).statusCode, 404)
  assert.equal(f.settings.posts.filter((x) => x === 'payments').length, 1)
})

for (const kind of ['customers', 'payments'] as const) {
  test('B • recusa de validação comprovada libera nova emissão explícita · ' + kind, async (t) => {
    const f = await billing(t)
    const input = await f.create()
    const transport = f.receiver.http
    let refused = 0
    f.receiver.http = async (url, init) => {
      if (init?.method === 'POST' && new URL(String(url)).pathname === '/v3/' + kind) {
        refused++
        return Response.json({ errors: [{ code: 'invalid_value' }] }, { status: 400 })
      }
      return transport(url, init)
    }
    const first = await f.emit(input)
    assert.equal(first.statusCode, 422, first.body)
    assert.match(first.json().message, /recusou|recusa/i)
    const rows = await f.items()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].state, 'cancelled')
    assert.equal((await f.via(rows[0].id)).statusCode, 404)
    assert.equal(refused, 1)
    f.receiver.http = transport
    assert.equal((await f.emit(input)).statusCode, 201)
    const persisted = (
      await f.db.query(`SELECT c.state,c.retired_at,o.issuing_at,o.payment_id,o.payment_refused_at,
        r.id AS binding,r.refused_at AS customer_refused_at
        FROM patient_charges c JOIN receiver_orders o ON o.charge_id=c.id
        JOIN receiver_customers r ON r.id=o.customer_binding_id ORDER BY c.retired_at NULLS LAST`)
    ).rows
    assert.equal(persisted.length, 2)
    assert.equal(persisted[0].state, 'cancelled')
    assert.ok(persisted[0].retired_at)
    assert.equal(persisted[0].payment_id, null)
    assert.ok(persisted[0][kind === 'customers' ? 'customer_refused_at' : 'payment_refused_at'])
    assert.equal(persisted[1].state, 'open')
    assert.ok(persisted[1].payment_id)
    assert.equal(persisted[0].binding === persisted[1].binding, kind === 'payments')
    assert.equal(f.settings.posts.filter((x) => x === 'payments').length, 1)
    const snapshot = JSON.stringify(persisted)
    await initialize(f.db)
    await initialize(f.db)
    assert.equal(
      JSON.stringify(
        (
          await f.db
            .query(`SELECT c.state,c.retired_at,o.issuing_at,o.payment_id,o.payment_refused_at,
        r.id AS binding,r.refused_at AS customer_refused_at
        FROM patient_charges c JOIN receiver_orders o ON o.charge_id=c.id
        JOIN receiver_customers r ON r.id=o.customer_binding_id ORDER BY c.retired_at NULLS LAST`)
        ).rows,
      ),
      snapshot,
    )
  })
}

test('B • retirada antiga restaurada no Asaas não permite substituir por lançamento manual', async (t) => {
  const f = await billing(t)
  const input = await f.create()
  assert.equal((await f.emit(input)).statusCode, 201)
  const [charge] = await f.items()
  assert.equal(
    (await f.call('receiver/charges/' + charge.id + '/withdraw', { confirm: 'withdraw' }))
      .statusCode,
    200,
  )
  const payment = f.resource()
  payment.deleted = false
  payment.status = 'PENDING'
  assert.equal((await f.emit(input)).statusCode, 409)
  const { appointment_id, patient_id, revision, amount, due } = input
  const manual = {
    appointment_id,
    patient_id,
    revision,
    amount,
    due,
    method: 'cash',
    state: 'open',
  }
  assert.equal((await f.call('charges/manual', manual)).statusCode, 409)
  assert.equal((await f.db.query('SELECT FROM patient_charges')).rowCount, 1)
  payment.deleted = true
  assert.equal((await f.call('charges/manual', manual)).statusCode, 201)
  const rows = (
    await f.db.query('SELECT source,state FROM patient_charges ORDER BY retired_at NULLS LAST')
  ).rows
  assert.deepEqual(rows, [
    { source: 'asaas', state: 'cancelled' },
    { source: 'manual', state: 'open' },
  ])
})

test('B • estorno parcial indicado pelo Asaas não reabre nem comprova baixa integral', async (t) => {
  const f = await billing(t)
  assert.equal((await f.emit(await f.create())).statusCode, 201)
  const [item] = await f.items()
  const p = f.resource()
  p.status = 'RECEIVED'
  await f.action(item.id)
  assert.equal((await f.items())[0].state, 'paid')
  p.status = 'PARTIALLY_REFUNDED'
  await f.action(item.id)
  assert.equal((await f.items())[0].state, 'dispute')
  assert.equal((await f.via(item.id)).statusCode, 404)
  p.status = 'RECEIVED'
  p.refunds = [{ status: 'DONE', value: 10.0 }]
  await f.action(item.id)
  assert.equal((await f.items())[0].state, 'dispute')
  p.status = 'PENDING'
  delete p.refunds
  await f.action(item.id)
  assert.ok(['review', 'dispute'].includes((await f.items())[0].state))
  assert.equal((await f.via(item.id)).statusCode, 404)
})

test('B • estornos DONE persistem em centavos; CANCELLED não devolve valor e ausência não apaga pendência', async (t) => {
  const f = await billing(t)
  assert.equal((await f.emit(await f.create())).statusCode, 201)
  const [item] = await f.items(),
    p = f.resource()
  p.status = 'RECEIVED'
  p.refunds = [{ status: 'CANCELLED', value: 157.4 }]
  await f.action(item.id)
  assert.equal((await f.items())[0].state, 'paid')
  p.refunds = [{ status: 'PENDING', value: 10 }]
  await f.action(item.id)
  assert.equal((await f.items())[0].state, 'dispute')
  delete p.refunds
  await f.action(item.id)
  assert.equal((await f.items())[0].state, 'dispute')
  p.refunds = [{ status: 'CANCELLED', value: 10 }]
  await f.action(item.id)
  assert.equal((await f.items())[0].state, 'paid')
  p.refunds = [
    { status: 'DONE', value: 10 },
    { status: 'DONE', value: 12.34 },
    { status: 'CANCELLED', value: 80 },
  ]
  await f.action(item.id)
  assert.equal((await f.items())[0].state, 'dispute')
  const read = async () =>
    (
      await f.db.query(
        'SELECT c.cents,o.refunded_cents,o.refund_pending FROM receiver_orders o JOIN patient_charges c ON c.id=o.charge_id WHERE c.id=$1',
        [item.id],
      )
    ).rows[0]
  assert.deepEqual(await read(), { cents: 15740, refunded_cents: 2234, refund_pending: false })
  delete p.refunds
  await f.action(item.id)
  assert.equal((await f.items())[0].state, 'dispute')
  assert.deepEqual(await read(), { cents: 15740, refunded_cents: 2234, refund_pending: false })
  p.status = 'REFUNDED'
  p.refunds = [{ status: 'DONE', value: 10 }]
  await f.action(item.id)
  assert.equal((await f.items())[0].state, 'dispute')
  assert.deepEqual(await read(), { cents: 15740, refunded_cents: 2234, refund_pending: false })
  p.refunds = [
    { status: 'DONE', value: 10 },
    { status: 'DONE', value: 12.34 },
    { status: 'DONE', value: 135.06 },
  ]
  await f.action(item.id)
  assert.equal((await f.items())[0].state, 'refunded')
  assert.deepEqual(await read(), { cents: 15740, refunded_cents: 15740, refund_pending: false })
  await assert.rejects(
    f.db.query('UPDATE receiver_orders SET refunded_cents=0 WHERE charge_id=$1', [item.id]),
  )
  await assert.rejects(
    f.db.query('UPDATE receiver_orders SET refunded_cents=999999 WHERE charge_id=$1', [item.id]),
  )
  assert.equal((await f.via(item.id)).statusCode, 404)
})

for (const kind of ['customers', 'payments'] as const) {
  test('B • 429/500 e ausência inconclusiva não autorizam novo POST · ' + kind, async (t) => {
    const f = await billing(t)
    const transport = f.receiver.http
    for (const [n, status, code, unavailableList] of [
      [0, 429, 'invalid_value', false],
      [1, 500, 'invalid_value', false],
      [2, 400, 'reference_conflict', false],
      [3, 400, 'invalid_value', true],
    ] as const) {
      const { document: _doc, ...order } = await f.create(n === 0 ? 'a' : 'case' + n)
      // Documentos válidos distintos garantem que cada consulta de clientes
      // exercite uma reserva inédita (o remoto de pagamentos reusa normalmente).
      const docs = ['12345678909', '52998224725', '11144477735', '39053344705']
      const input = { ...order, document: docs[n] }
      let posts = 0
      f.receiver.http = async (url, init) => {
        if (new URL(String(url)).pathname === '/v3/' + kind) {
          if (init?.method === 'POST') {
            posts++
            return Response.json({ errors: [{ code }] }, { status })
          }
          if (unavailableList && init?.method === 'GET') return new Response(null, { status: 503 })
        }
        return transport(url, init)
      }
      assert.equal((await f.emit(input)).statusCode, 202)
      const old = (
        await f.db.query(
          'SELECT c.id,c.retired_at,o.payment_refused_at,r.refused_at FROM patient_charges c JOIN receiver_orders o ON o.charge_id=c.id JOIN receiver_customers r ON r.id=o.customer_binding_id WHERE c.appointment_id=$1',
          [input.appointment_id],
        )
      ).rows[0]
      assert.equal(old.retired_at, null)
      assert.equal(old.payment_refused_at, null)
      assert.equal(old.refused_at, null)
      assert.equal(posts, 1)
      f.receiver.http = transport
      const withdrawal = await f.call('receiver/charges/' + old.id + '/withdraw', {
        confirm: 'withdraw',
      })
      if (kind === 'customers') {
        assert.equal(withdrawal.statusCode, 200)
        const before = f.settings.posts.filter((x) => x === kind).length
        assert.equal((await f.emit(input)).statusCode, 202)
        assert.equal(f.settings.posts.filter((x) => x === kind).length, before)
      } else {
        assert.equal(withdrawal.statusCode, 202)
        assert.equal((await f.emit(input)).statusCode, 409)
      }
    }
  })
}

test(
  'B • recusa de cliente compartilhado libera outra consulta sem repetir a autorização antiga',
  { timeout: 15000 },
  async (t) => {
    const f = await billing(t)
    const a = await f.create(),
      b = await f.create('q')
    const transport = f.receiver.http
    let enter!: () => void, release!: () => void
    const arrived = new Promise<void>((r) => (enter = r)),
      gate = new Promise<void>((r) => (release = r))
    let attempts = 0
    f.receiver.http = async (url, init) => {
      if (init?.method === 'POST' && new URL(String(url)).pathname === '/v3/customers') {
        attempts++
        enter()
        await gate
        return Response.json({ errors: [{ code: 'invalid_value' }] }, { status: 400 })
      }
      return transport(url, init)
    }
    const first = f.emit(a)
    try {
      await arrived
      assert.equal((await f.emit(b)).statusCode, 202)
    } finally {
      release()
    }
    assert.equal((await first).statusCode, 422)
    assert.equal(attempts, 1)
    const second = (
      await f.db.query('SELECT id FROM patient_charges WHERE appointment_id=$1', [b.appointment_id])
    ).rows[0]
    assert.equal((await f.action(second.id, 'resume')).statusCode, 200)
    assert.equal(
      (await f.db.query('SELECT state FROM patient_charges WHERE id=$1', [second.id])).rows[0]
        .state,
      'cancelled',
    )
    f.receiver.http = transport
    assert.equal((await f.emit(b)).statusCode, 201)
    assert.equal(f.settings.posts.filter((x) => x === 'customers').length, 1)
    assert.equal(f.settings.posts.filter((x) => x === 'payments').length, 1)
    assert.equal((await f.db.query('SELECT FROM receiver_customers')).rowCount, 2)
  },
)

test(
  'B • evento concorrente da retirada invalida prova de substituição manual',
  { timeout: 15000 },
  async (t) => {
    const f = await billing(t)
    const input = await f.create()
    assert.equal((await f.emit(input)).statusCode, 201)
    const [charge] = await f.items()
    assert.equal(
      (await f.call('receiver/charges/' + charge.id + '/withdraw', { confirm: 'withdraw' }))
        .statusCode,
      200,
    )
    const payment = f.resource()
    const transport = f.receiver.http
    let enter!: () => void, release!: () => void
    const arrived = new Promise<void>((r) => (enter = r)),
      gate = new Promise<void>((r) => (release = r))
    f.receiver.http = async (url, init) => {
      if (
        init?.method === 'GET' &&
        new URL(String(url)).pathname === '/v3/payments/' + payment.id
      ) {
        enter()
        await gate
      }
      return transport(url, init)
    }
    const { appointment_id, patient_id, revision, amount, due } = input
    const manual = {
      appointment_id,
      patient_id,
      revision,
      amount,
      due,
      method: 'cash',
      state: 'open',
    }
    const operation = f.call('charges/manual', manual)
    try {
      await arrived
      assert.equal((await f.hook('RESTORED')).statusCode, 200)
    } finally {
      release()
    }
    assert.equal((await operation).statusCode, 409)
    assert.equal((await f.db.query('SELECT FROM patient_charges')).rowCount, 1)
    f.receiver.http = transport
    // O evento por si só não restaura a cobrança. Nova leitura canônica confirma retirada.
    assert.equal((await f.call('charges/manual', manual)).statusCode, 201)
  },
)

test(
  'B • retirada em andamento não transforma conflito de reserva em substituição manual',
  { timeout: 15000 },
  async (t) => {
    const f = await billing(t)
    const input = await f.create()
    assert.equal((await f.emit(input)).statusCode, 201)
    const [charge] = await f.items()
    // Bloquear após a atualização da linha e antes do COMMIT: um INSERT
    // concorrente pode esperar o índice liberar, apesar da prova inicial vazia.
    const barrier = await f.db.connect()
    const key = '876543210'
    await barrier.query('SELECT pg_advisory_lock($1::bigint)', [key])
    await f.db.query(`CREATE FUNCTION test_gate_retirement() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_advisory_xact_lock(${key}); RETURN NEW; END $$;
    CREATE TRIGGER test_gate_retirement AFTER UPDATE OF retired_at ON patient_charges
    FOR EACH ROW WHEN (OLD.retired_at IS NULL AND NEW.retired_at IS NOT NULL)
    EXECUTE FUNCTION test_gate_retirement()`)
    const waitLock = async (pattern: string) => {
      const until = Date.now() + 3000
      while (Date.now() < until) {
        const result = await f.db.query(
          "SELECT FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE $1",
          [pattern],
        )
        if (result.rowCount) return
        await new Promise((r) => setTimeout(r, 10))
      }
      throw new Error('Espera não observada: ' + pattern)
    }
    const withdrawal = f.call('receiver/charges/' + charge.id + '/withdraw', {
      confirm: 'withdraw',
    })
    const { appointment_id, patient_id, revision, amount, due } = input
    const manual = {
      appointment_id,
      patient_id,
      revision,
      amount,
      due,
      method: 'cash',
      state: 'open',
    }
    let replacement: ReturnType<typeof f.call> | undefined
    try {
      await waitLock('%UPDATE patient_charges SET state=%')
      replacement = f.call('charges/manual', manual)
      await waitLock('%patient_charges%retired_at IS NULL%')
    } finally {
      await barrier.query('SELECT pg_advisory_unlock($1::bigint)', [key])
      barrier.release()
    }
    assert.equal((await withdrawal).statusCode, 200)
    assert.ok(replacement)
    assert.equal((await replacement).statusCode, 409)
    assert.equal((await f.db.query('SELECT FROM patient_charges')).rowCount, 1)
    assert.equal((await f.call('charges/manual', manual)).statusCode, 201)
  },
)

test('B • baixa do registro de boleto no vencimento impede acesso e reenvio sem quitar a dívida', async (t) => {
  const f = await billing(t)
  assert.equal((await f.emit(await f.create('a', 'boleto'))).statusCode, 201)
  const [item] = await f.items()
  assert.equal((await f.via(item.id)).statusCode, 302)
  const queued = (
    await f.db.query(
      "INSERT INTO mail_outbox(kind,psychologist_id,patient_id,charge_id,resend,contact_revision) SELECT 'patient_charge',psychologist_id,patient_id,id,true,1 FROM patient_charges WHERE id=$1 RETURNING id",
      [item.id],
    )
  ).rows[0].id
  const evt = 'evt_' + randomUUID()
  for (let i = 0; i < 2; i++) assert.equal((await f.hook('BANK_SLIP_CANCELLED', evt)).statusCode, 200)
  assert.equal((await f.items())[0].state, 'open')
  assert.equal((await f.via(item.id)).statusCode, 404)
  await f.app.getDecorator<import('../server/mail.ts').Mail>('mail').run(queued)
  assert.equal(
    (await f.db.query('SELECT state FROM mail_outbox WHERE id=$1', [queued])).rows[0].state,
    'discarded',
  )
  await f.worker()
  assert.equal(
    (await f.db.query('SELECT kind FROM receiver_events WHERE charge_id=$1', [item.id])).rowCount,
    1,
  )
  const via = await f.via(item.id)
  assert.equal(via.statusCode, 404)
  assert.equal(via.headers.location, undefined)
  assert.equal((await f.action(item.id, 'resend')).statusCode, 404)
  const [now] = await f.items()
  assert.equal(now.state, 'review')
  assert.equal(now.sent, item.sent)
  assert.equal(
    (await f.db.query('SELECT id FROM mail_outbox WHERE charge_id=$1', [item.id])).rowCount,
    2,
  )
  f.resource().status = 'RECEIVED'
  await f.hook('RECEIVED')
  await f.worker()
  assert.equal((await f.items())[0].state, 'paid')
  assert.equal((await f.via(item.id)).statusCode, 404)
})
