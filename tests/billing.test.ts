import type { Pool } from 'pg'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { asaas, safeInvoice, safeCheckout } from '../server/asaas.ts'
import { reconcile, syncBilling } from '../server/billing.ts'
import { tokenHash } from '../server/auth.ts'
import { fixture, seedOffice, seedSession, activateAdminOffice } from './fixture.ts'
import { fakePlatform } from './platform-fake.ts'

const input = { amount: '137,25', due: '2032-03-12', document: '12345678909' }
// Exercitar a carteira anterior sem uma rota que crie assinaturas sem aceite.
async function legacy(
  db: Pool,
  provider: ReturnType<typeof fakePlatform>['provider'],
  org: string,
  cents: number,
) {
  const customer = await provider.customer(org, 'Teste', input.document)
  const id = await provider.subscribe({ customer, reference: org, cents, due: input.due })
  await db.query(
    "INSERT INTO platform_subscriptions(psychologist_id,reference,environment,phase,customer_id,subscription_id,cents,first_due) VALUES($1,$2,'sandbox','linked',$3,$4,$5,$6)",
    [org, org, customer, id, cents, input.due],
  )
  assert.equal(await reconcile(db, provider, org), true)
}

test('Asaas com transporte injetado, busca exata, paginação e destinos confiáveis', async () => {
  const requests: { url: string; init: RequestInit }[] = []
  const responses: unknown[] = []
  const provider = asaas('sandbox', 'local', 'fake', async (url, init) => {
    requests.push({ url: String(url), init: init! })
    return Response.json(responses.shift())
  })
  const plan = { reference: 'psique-a-test', customer: 'cus_one', cents: 13725, due: input.due }
  const client = { id: plan.customer, externalReference: plan.reference }
  const sub = {
    id: 'sub_one',
    customer: client.id,
    value: 137.25,
    cycle: 'MONTHLY',
    status: 'ACTIVE',
    externalReference: plan.reference,
  }
  const item = {
    id: 'pay_one',
    customer: client.id,
    subscription: sub.id,
    status: 'RECEIVED',
    value: 137.25,
    dueDate: plan.due,
  }
  responses.push(
    client,
    { data: [client], hasMore: false },
    sub,
    { data: [sub], hasMore: false },
    { data: [sub, sub], hasMore: false },
    sub,
    { data: [item], hasMore: true },
    { data: [{ ...item, id: 'pay_two' }], hasMore: false },
  )
  assert.equal(
    await provider.customer(
      plan.reference,
      'Pagador Legal',
      input.document,
      'payer@example.test',
      '+5547999991234',
    ),
    plan.customer,
  )
  assert.equal(provider.directPix, false)
  assert.equal(await provider.customer(plan.reference), plan.customer)
  await assert.rejects(provider.subscribe(plan))
  await assert.rejects(provider.subscribe({ ...plan, method: 'PIX' }))
  assert.equal(asaas('production', 'local', 'fake').directPix, false)
  assert.equal(await provider.subscribe({ ...plan, method: 'BOLETO' }), sub.id)
  assert.equal(await provider.find(plan), sub.id)
  await assert.rejects(provider.find(plan))
  assert.equal((await provider.get(sub.id)).value, 13725)
  assert.equal((await provider.invoices(sub.id)).length, 2)
  assert.deepEqual(JSON.parse(String(requests[0].init.body)), {
    name: 'Pagador Legal',
    cpfCnpj: input.document,
    email: 'payer@example.test',
    mobilePhone: '47999991234',
    externalReference: plan.reference,
    notificationDisabled: true,
  })
  const explicitlyEnabled = asaas(
    'production',
    'local',
    'fake',
    async (_, init) => {
      assert.equal(JSON.parse(String(init?.body)).billingType, 'PIX')
      return Response.json({ ...sub, billingType: 'PIX' })
    },
    undefined,
    true,
  )
  assert.equal(await explicitlyEnabled.subscribe({ ...plan, method: 'PIX' }), sub.id)
  assert.deepEqual(JSON.parse(String(requests[2].init.body)), {
    customer: client.id,
    value: 137.25,
    cycle: 'MONTHLY',
    billingType: 'BOLETO',
    pixAutomaticAuthorizationMode: 'DISABLED',
    nextDueDate: input.due,
    externalReference: plan.reference,
  })
  assert.match(requests[1].url, /externalReference=psique-a-test/)
  assert.match(requests.at(-1)!.url, /offset=1/)
  assert.ok(
    requests.every(
      (r) => r.init.redirect === 'error' && r.url.startsWith('https://api-sandbox.asaas.com/v3/'),
    ),
  )
  for (const url of [
    'https://www.asaas.com/i/valid',
    'https://sandbox.asaas.com.evil/i/foo',
    'https://sandbox.asaas.com/i/a?next=evil',
    'https://sandbox.asaas.com/i/../foo',
    'https://sandbox.asaas.com/i/a#evil',
    'http://sandbox.asaas.com/i/a',
  ])
    assert.equal(safeInvoice('sandbox', url), null)
})

test('Fluxo A isolado, reserva concorrente, conciliação, suspensão e pagamento', async (t) => {
  const { provider, subscriptions, invoices, control } = fakePlatform()
  let now = new Date('2032-03-01T12:00Z')
  const { app, db, admin, outbox } = await fixture(t, false, () => now, null, provider)
  const call = (
    url: string,
    token = '',
    payload?: object,
    method: 'GET' | 'POST' | 'PATCH' = payload ? 'POST' : 'GET',
  ) =>
    app.inject({
      url: '/api/' + url,
      method,
      payload,
      headers: { 'x-psique': '1' },
      cookies: url.startsWith('portal/') ? { psique_patient: token } : { psique: token },
    })
  const login = async (user: { email: string; password: string }) =>
    (await call('login', '', user)).cookies[0]?.value
  const root = await login(admin)
  const office = async (n: number) => {
    const user = { email: 'test' + n + '@example.test', password: randomBytes(18).toString('hex') }
    const id = (
      await call('admin/psychologists', root, {
        email: user.email,
        name: 'Clínica ' + n,
        crp: '11/' + n,
        active: 'active',
        plan: 'Teste ' + n,
      })
    ).json().psychologist_id
    await activateAdminOffice(app, db, outbox, user)
    return { id, user, token: await login(user), path: 'admin/subscriptions/' + id }
  }
  const a = await office(1),
    b = await office(2)
  assert.equal((await call(a.path, b.token, input)).statusCode, 403)
  assert.equal((await call(a.path, root, input)).statusCode, 409)
  assert.equal((await call(a.path, root, { ...input, retry: true })).statusCode, 409)
  assert.equal(control.customers, 0)
  await legacy(db, provider, a.id, 13725)
  await legacy(db, provider, b.id, 9950)
  const data = async (token: string) => (await call('subscription', token)).json()
  assert.equal((await data(root)).mrr, 23675)
  const mine = await data(a.token)
  assert.equal(mine.accounts.length, 1)
  assert.equal(mine.accounts[0].psychologist_id, a.id)
  assert.doesNotMatch(
    JSON.stringify(mine),
    /cus_test|pay_sub|12345678909|asaas.com|sub_test|mrr|externalReference/,
  )
  assert.equal((await call('subscription?psychologist_id=' + b.id, a.token)).statusCode, 400)
  const invoice = 'subscription/invoices/' + mine.accounts[0].invoices[0].id
  assert.equal((await call(invoice, b.token)).statusCode, 404)
  assert.equal((await call(invoice, root)).statusCode, 403)
  const bills = invoices.get('sub_test1')!
  const first = bills[0]
  assert.equal((await call(invoice, a.token)).headers.location, first.invoiceUrl)
  first.status = 'RECEIVED'
  assert.equal((await call(invoice, a.token)).statusCode, 404)
  first.status = 'PENDING'
  const patient = 'patient'
  await db.query(
    `WITH p AS (INSERT INTO patients(psychologist_id,name,email,frequency,portal_password)
 VALUES($1,'Teste','p@example.test','Semanal','hash') RETURNING id)
 INSERT INTO patient_sessions SELECT $2,$1,id,0,0,now()+interval '1 hour' FROM p`,
    [a.id, tokenHash(patient)],
  )
  assert.equal((await call('portal/me', patient)).statusCode, 200)
  const webhook = (id: string, event: string, resource: object, token = provider.webhook) =>
    app.inject({
      url: '/api/webhooks/asaas/platform',
      method: 'POST',
      headers: { 'asaas-access-token': token },
      payload: { id, event, ...resource },
    })
  const notice = { payment: { ...first, status: 'OVERDUE' } }
  assert.equal((await webhook('bad', 'PAYMENT_OVERDUE', notice, 'wrong')).statusCode, 401)
  await webhook('b', 'PAYMENT_OVERDUE', { payment: { ...first, subscription: undefined } })
  await webhook('mixed', 'PAYMENT_OVERDUE', { payment: { ...first, customer: 'cus_test2' } })
  const count = async () => (await db.query('SELECT * FROM platform_events')).rowCount
  assert.equal(await count(), 0)
  first.status = 'OVERDUE'
  bills.push({ ...first, id: 'pay_second', dueDate: '2032-04-12', status: 'PENDING', invoiceUrl: 'https://example.test/i/evil' })
  const post = () => webhook('evt_1', 'PAYMENT_OVERDUE', notice)
  const both = await Promise.all([post(), post()])
  assert.deepEqual(
    both.map((r) => r.statusCode),
    [200, 200],
  )
  assert.equal(await count(), 1)
  control.offline = true
  await syncBilling(db, provider)
  assert.equal(
    (await db.query('SELECT * FROM platform_events WHERE processed_at IS NULL')).rowCount,
    1,
  )
  control.offline = false
  await db.query('UPDATE platform_subscriptions SET retry_at=now() WHERE failed')
  const get = provider.get
  let reads = 0
  provider.get = async (id) => {
    reads++
    return get(id)
  }
  await Promise.all([syncBilling(db, provider), syncBilling(db, provider)])
  // Um terceiro worker pode ter listado a mesma assinatura antes da confirmação.
  assert.equal(await reconcile(db, provider, a.id, 'timer'), false)
  assert.equal(reads, 1)
  provider.get = get
  now = new Date('2032-03-20T02:59:59.999Z')
  assert.equal((await data(a.token)).accounts[0].grace_until, '2032-03-19')
  assert.equal((await call('me', a.token)).json().billing_blocked, false)
  const record = {
    name: 'Teste local',
    email: 'contato@example.test',
    frequency: 'Semanal',
    fee: '',
  }
  const lead = { name: record.name, email: record.email, psychologist_id: a.id }
  assert.equal((await call('patients', a.token, record)).statusCode, 201)
  assert.equal((await call('leads', '', lead)).statusCode, 201)
  now = new Date('2032-03-20T03:00Z')
  assert.equal((await call('patients', a.token)).statusCode, 200)
  assert.equal((await call('portal/me', patient)).statusCode, 200)
  assert.equal(
    (await call('patients', a.token, { ...record, email: 'nova@example.test' })).statusCode,
    403,
  )
  assert.equal((await call('leads', '', lead)).statusCode, 409)
  assert.equal((await call('professionals')).json().length, 1)
  assert.equal((await call('portal/professionals')).json().length, 2)
  assert.equal((await call('appointments', a.token, {})).statusCode, 403)
  assert.equal(
    (await data(root)).accounts.find(
      (row: { psychologist_id: string }) => row.psychologist_id === a.id,
    ).late_count,
    1,
  )
  assert.equal((await call('patients', b.token)).statusCode, 200)
  const restricted = await login(a.user)
  for (const route of ['summary', 'appointments', 'google', 'patients', 'leads'])
    assert.equal((await call(route, restricted)).statusCode, 200)
  assert.equal((await call(invoice, restricted)).statusCode, 302)
  const blocked = (await data(restricted)).accounts[0]
  assert.equal(blocked.billing_blocked, true)
  assert.equal(blocked.invoices.filter((x: { payable: boolean }) => x.payable).length, 1)
  now = new Date('2032-04-20T12:00Z')
  bills[1].status = 'OVERDUE'
  await webhook('evt_second_overdue','PAYMENT_OVERDUE',{payment:bills[1]})
  await syncBilling(db,provider)
  assert.equal((await data(restricted)).accounts[0].billing_blocked,true)
  first.status = 'RECEIVED'
  await webhook('evt_2', 'PAYMENT_RECEIVED', { payment: first })
  await syncBilling(db, provider)
  assert.equal((await data(restricted)).accounts[0].billing_blocked, true)
  const suspend = (active: boolean) =>
    call('admin/psychologists/' + a.id, root, { active }, 'PATCH')
  await suspend(false)
  assert.equal((await call('portal/me', patient)).statusCode, 401)
  bills[1].status = 'CONFIRMED'
  await webhook('evt_3', 'PAYMENT_CONFIRMED', { payment: bills[1] })
  await syncBilling(db, provider)
  assert.equal(await login(a.user), undefined)
  await suspend(true)
  const fresh = await login(a.user)
  assert.equal((await call('patients', fresh)).statusCode, 200)
  assert.equal((await call(invoice, fresh)).statusCode, 404)
  assert.equal((await call('portal/me', patient)).statusCode, 401)
  await post()
  await webhook('evt_late', 'PAYMENT_OVERDUE', notice)
  const sub = subscriptions.get(first.subscription)!
  sub.status = 'INACTIVE'
  await webhook('evt_inactive', 'SUBSCRIPTION_INACTIVATED', { subscription: sub })
  await syncBilling(db, provider)
  assert.equal((await data(root)).mrr, 9950)
  assert.equal((await data(fresh)).accounts[0].billing_blocked, false)
  sub.status = 'ACTIVE'
  sub.value = 15025
  await webhook('evt_old', 'SUBSCRIPTION_DELETED', { subscription: sub })
  await syncBilling(db, provider)
  assert.equal((await data(root)).mrr, 24975)
  for (const state of ['PENDING', 'OVERDUE']) {
    first.status = state
    assert.equal(await reconcile(db, provider, a.id), false)
    const reviewed = (await data(fresh)).accounts[0]
    assert.equal(reviewed.failed, true)
    assert.equal(reviewed.billing_blocked, false)
    assert.equal((await call(invoice, fresh)).statusCode, 404)
  }
  first.status = 'RECEIVED'
  assert.equal(await reconcile(db, provider, a.id), true)
  bills.push({ ...first, id: 'pay_sub_test2', status: 'OVERDUE' })
  assert.equal(await reconcile(db, provider, a.id), false)
  assert.equal((await data(b.token)).accounts[0].invoices.length, 1)
  assert.equal((await data(fresh)).accounts[0].billing_blocked, false)
})

test('Sem configuração a plataforma não inicia cobranças nem recebe eventos', async (t) => {
  const { app, db, admin } = await fixture(t)
  const post = (url: string, payload: object, psique = '') =>
    app.inject({ method: 'POST', url, headers: { 'x-psique': '1' }, cookies: { psique }, payload })
  const token = (await post('/api/login', admin)).cookies[0].value
  const overview = await app.inject({ url: '/api/subscription', cookies: { psique: token } })
  assert.equal(overview.json().enabled, false)
  const office = await seedOffice(db, 'sem-provedor@example.test', '22/2300')
  await seedSession(db, 'titular', office.id)
  for (const method of ['PIX', 'BOLETO', 'CREDIT_CARD']) {
    const response = await post(
      '/api/subscription/order',
      {
        method,
        payer_name: 'Pagador Exemplo',
        payer_email: 'pagador@example.test',
        consent: 'monthly-v1',
        document: input.document,
        due: input.due,
        cents: 10500,
        version: 1,
      },
      'titular',
    )
    assert.equal(response.statusCode, 503)
  }
  assert.equal((await db.query('SELECT FROM platform_orders')).rowCount, 0)
  assert.equal(
    (await post('/api/admin/subscriptions/00000000-0000-4000-8000-000000000000', input, token))
      .statusCode,
    503,
  )
  assert.equal((await post('/api/webhooks/asaas/platform', {})).statusCode, 503)
})

test('Quatro competências, âncora fixa, regra prospectiva e carência reduzida somente por opção', async (t) => {
  let now = new Date('2032-03-01T12:00Z')
  const platform = fakePlatform()
  const { app, db, admin, outbox } = await fixture(t, false, () => now, null, platform.provider)
  const send = (
    url: string,
    who = '',
    body?: object,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' = body ? 'POST' : 'GET',
  ) =>
    app.inject({
      url: '/api/' + url,
      method,
      payload: body,
      cookies: { psique: who },
      headers: { 'x-psique': '1' },
    })
  const root = (await send('login', '', admin)).cookies[0].value
  const user = { email: 'owner@example.test', password: randomBytes(18).toString('hex') }
  const id = (
    await send('admin/psychologists', root, {
      email: user.email,
      name: 'Clínica Teste',
      crp: '12/34567',
      active: 'active',
      plan: 'Teste',
    })
  ).json().psychologist_id
  await activateAdminOffice(app, db, outbox, user)
  const token = (await send('login', '', user)).cookies[0].value
  const finance = async () => (await send('subscription', root)).json()
  const account = async () => (await finance()).accounts[0]
  const policy = (version: number, days: string, who = root) =>
    send(
      'admin/billing-policy',
      who,
      { version, grace_days: '7', cycles: '6', threshold: '3', reduced_days: days },
      'PUT',
    )
  assert.equal((await finance()).policy.reduced_days, null)
  assert.equal((await policy(1, '2', token)).statusCode, 403)
  assert.equal((await policy(1, '7')).statusCode, 400)
  await legacy(db, platform.provider, id, 13725)
  const bills = platform.invoices.get('sub_test1')!
  const sync = async () => assert.equal(await reconcile(db, platform.provider, id), true)
  for (let i = 0; i < 4; i++) {
    const prefix = '2032-0' + (3 + i)
    const dueDate = prefix + '-12'
    now = new Date(prefix + '-13T12:00Z')
    if (i)
      bills.unshift({
        ...bills[0],
        id: 'pay_' + i,
        dueDate,
        status: 'PENDING',
        clientPaymentDate: null,
      })
    const current = bills[0]
    current.status = 'OVERDUE'
    await sync()
    const state = await account()
    assert.equal(state.anchor, '2032-03-12')
    assert.equal(state.late_count, i + 1)
    assert.equal(state.recurring, i >= 2)
    assert.equal(state.grace_until, prefix + (i === 3 ? '-14' : '-19'))
    assert.equal(state.billing_blocked, false)
    if (i === 2) {
      const changed = await Promise.all([policy(1, '2'), policy(1, '2')])
      assert.deepEqual(changed.map((x) => x.statusCode).sort(), [200, 409])
      await sync()
      assert.equal((await account()).grace_until, '2032-05-19')
    }
    now = new Date(prefix + '-19T12:00Z')
    assert.equal((await account()).billing_blocked, i === 3)
    current.status = 'RECEIVED'
    current.clientPaymentDate = prefix + '-19'
    current.dueDate = prefix + '-19'
    await sync()
    const paid = await account()
    assert.equal(paid.billing_blocked, false)
    assert.equal(paid.grace_until, null)
    assert.equal(paid.invoices.length, i + 1)
    assert.equal(paid.invoices[0].due, dueDate)
    assert.equal(paid.late_count, i + 1)
    assert.equal((await send('me', token)).statusCode, 200)
  }
  // Um aviso de atraso não prevalece sobre a data efetiva de pagamento em dia.
  bills[0].clientPaymentDate = '2032-06-12'
  await sync()
  assert.equal((await account()).late_count, 3)
  now = new Date('2032-07-16T12:00Z')
  bills.unshift({
    ...bills[0],
    id: 'pay_4',
    dueDate: '2032-07-12',
    status: 'OVERDUE',
    clientPaymentDate: null,
  })
  await sync()
  assert.equal((await account()).billing_blocked, true)
  await policy(2, '')
  await sync()
  assert.equal((await account()).grace_until, '2032-07-14')
  const trial = await db.query(
    "SELECT billing_restricted(false,null,'2032-07-16',true) AS expired, billing_restricted(false,null,'2032-07-16',false) AS active",
  )
  assert.deepEqual(trial.rows, [{ expired: true, active: false }])
})

test('A restrição confirmada durante a escrita impede novos registros e preserva a agenda existente', async (t) => {
  let now = new Date('2032-03-01T10:00Z')
  const { app, db } = await fixture(t, false, () => now)
  const office = await seedOffice(db, 'concurrent@example.test', '11/400', 'Exemplo')
  const owner = office.psychologist_id
  const token = randomBytes(32).toString('hex')
  await seedSession(db, token, office.id)
  const send = (path: string, payload: object, method: 'POST' | 'PUT' | 'PATCH' = 'POST') =>
    app.inject({
      url: '/api/' + path,
      method,
      payload,
      cookies: { psique: token },
      headers: { 'x-psique': '1' },
    })
  const person = { name: 'Teste', email: 'person@example.test', frequency: 'Semanal', fee: '' }
  const patient_id = (await send('patients', person)).json().id
  await db.query("UPDATE patients SET portal_password='fixture' WHERE id=$1", [patient_id])
  await send(
    'availability',
    { days: [1], starts_at: '09:00', ends_at: '18:00', duration: '50', fee: '120' },
    'PUT',
  )
  const slot = { date: '2032-03-01', time: '09:00', mode: 'Online' }
  const path = 'appointments/' + (await send('appointments', { patient_id, ...slot })).json().id
  const other =
    'appointments/' + (await send('appointments', { patient_id, ...slot, time: '10:00' })).json().id
  const tx = await db.connect()
  try {
    await tx.query('BEGIN')
    const pid = (
      await tx.query(
        "UPDATE clinics SET billing_blocked=true,billing_grace_until='2032-02-29' WHERE psychologist_id=$1 RETURNING pg_backend_pid() AS pid",
        [owner],
      )
    ).rows[0].pid
    const writes = Promise.all([
      send('patients', { ...person, email: 'outro@example.test' }),
      send('appointments', { ...slot, time: '11:00', patient_id }),
      send('leads', { psychologist_id: owner, email: person.email, name: person.name }),
    ])
    // A fila de locks torna a disputa determinística, inclusive com bloqueios encadeados.
    let waiting = 0
    for (let i = 0; i < 100 && waiting < 3; i++) {
      waiting =
        (
          await db.query(
            `WITH RECURSIVE blockers(pid) AS (SELECT $1::integer UNION
       SELECT s.pid FROM pg_stat_activity s JOIN blockers b ON b.pid=ANY(pg_blocking_pids(s.pid)))
       SELECT pid FROM blockers WHERE pid<>$1`,
            [pid],
          )
        ).rowCount ?? 0
      if (waiting < 3) await new Promise((r) => setTimeout(r, 10))
    }
    await tx.query('COMMIT')
    assert.equal(waiting, 3)
    assert.deepEqual(
      (await writes).map((r) => r.statusCode),
      [403, 403, 409],
    )
  } finally {
    await tx.query('ROLLBACK')
    tx.release()
  }
  assert.equal((await db.query('SELECT * FROM appointments')).rowCount, 2)
  assert.equal((await db.query('SELECT * FROM patients')).rowCount, 1)
  assert.equal((await db.query('SELECT * FROM leads')).rowCount, 0)
  assert.equal((await send(other, { status: 'cancelled', revision: 1 }, 'PATCH')).statusCode, 200)
  assert.equal((await send(path, { ...slot, time: '11:00', revision: 1 }, 'PUT')).statusCode, 200)
  now = new Date('2032-03-01T16:00Z')
  assert.equal((await send(path, { status: 'completed', revision: 2 }, 'PATCH')).statusCode, 200)
})

test('Cartão somente no checkout recorrente e boleto em assinatura com transporte local', async () => {
  const requests: { url: string; init: RequestInit }[] = []
  const responses: unknown[] = []
  const callback = 'https://exemplo.test/painel/assinatura'
  const provider = asaas(
    'sandbox',
    'local',
    'fake',
    async (url, init) => {
      requests.push({ url: String(url), init: init! })
      return Response.json(responses.shift())
    },
    callback,
  )
  const plan = { reference: 'psique-a-teste', customer: 'cus_123', cents: 9150, due: input.due }
  const id = randomUUID(),
    link = 'https://sandbox.asaas.com/checkoutSession/show/' + id
  const body = {
    customer: plan.customer,
    externalReference: plan.reference,
    billingTypes: ['CREDIT_CARD'],
    chargeTypes: ['RECURRENT'],
  }
  responses.push(
    { ...body, id, link, status: 'ACTIVE' },
    { hasMore: false, data: [] },
    {
      id: 'sub_123',
      customer: plan.customer,
      externalReference: plan.reference,
      value: 91.5,
      cycle: 'MONTHLY',
      billingType: 'BOLETO',
      status: 'ACTIVE',
    },
  )
  await assert.rejects(provider.subscribe({ ...plan, method: 'CREDIT_CARD' }))
  await assert.rejects(provider.checkout!({ ...plan, method: 'BOLETO' }))
  assert.deepEqual(await provider.checkout!({ ...plan, method: 'CREDIT_CARD' }), { id, link })
  assert.match(requests[0].url, /\/v3\/checkouts$/)
  const sent = JSON.parse(String(requests[0].init.body))
  assert.match(sent.items[0].imageBase64, /^iVBOR/)
  assert.deepEqual(sent, {
    ...body,
    minutesToExpire: 60,
    callback: { successUrl: callback, cancelUrl: callback, expiredUrl: callback },
    items: [
      { name: 'Psique mensal', value: 91.5, quantity: 1, imageBase64: sent.items[0].imageBase64 },
    ],
    subscription: { cycle: 'MONTHLY', nextDueDate: plan.due },
  })
  await provider.checkoutPayments(id)
  assert.ok(requests[1].url.endsWith('/v3/payments?checkoutSession=' + id))
  assert.equal(await provider.subscribe({ ...plan, method: 'BOLETO' }), 'sub_123')
  assert.deepEqual(JSON.parse(String(requests[2].init.body)), {
    customer: plan.customer,
    externalReference: plan.reference,
    value: 91.5,
    cycle: 'MONTHLY',
    billingType: 'BOLETO',
    pixAutomaticAuthorizationMode: 'DISABLED',
    nextDueDate: plan.due,
  })
  assert.ok(requests[2].url.endsWith('/v3/subscriptions'))
  for (const bad of [
    link + '?next=evil',
    link.replace('.com/', '.com.evil/'),
    link.replace('sandbox', 'www'),
    link.replace(id, randomUUID()),
  ])
    assert.equal(safeCheckout('sandbox', id, bad), null)
  assert.equal(safeCheckout('sandbox', id, link), link)
  assert.equal(safeCheckout('production', id, link), null)
  assert.equal(asaas('sandbox', 'local', 'fake').checkout, undefined)
})

test('Asaas: identificação canônica de cliente por referência ou ID e recusa de vínculo divergente', async () => {
  const requests: string[] = [],
    responses: unknown[] = []
  const provider = asaas('sandbox', 'local', 'fake', async (url, init) => {
    assert.equal(init?.method, 'GET')
    assert.equal(init?.body, undefined)
    requests.push(String(url))
    return Response.json(responses.shift())
  })
  const ref = 'psique-a-customer-x',
    record = {
      id: 'cus_a',
      externalReference: ref,
      name: 'Pagador Legal',
      cpfCnpj: '12345678909',
      email: 'payer@example.test',
      phone: null,
      mobilePhone: '47999991234',
    }
  responses.push(
    { data: [record], hasMore: false },
    record,
    { ...record, externalReference: 'outro' },
    { ...record, id: 'cus_other' },
    { data: [], hasMore: false },
    { data: [record, record], hasMore: false },
    { data: [record], hasMore: true },
    { ...record, cpfCnpj: undefined },
  )
  assert.deepEqual(await provider.customerIdentity(ref), record)
  assert.match(requests[0], /customers\?externalReference=psique-a-customer-x/)
  assert.match(requests[1], /customers\/cus_a$/)
  await assert.rejects(provider.customerIdentity(ref, 'cus_a'))
  await assert.rejects(provider.customerIdentity(ref, 'cus_a'))
  await assert.rejects(provider.customerIdentity(ref))
  await assert.rejects(provider.customerIdentity(ref))
  await assert.rejects(provider.customerIdentity(ref))
  await assert.rejects(provider.customerIdentity(ref, 'cus_a'))
})

test('A legado: cobrança nova de valor estranho à assinatura não é dívida nem link', async(t)=>{
 const {provider,invoices}=fakePlatform()
 const {app,db}=await fixture(t,false,()=>new Date('2032-03-20T12:00Z'),null,provider)
 const office=await seedOffice(db,'legado-valor@example.test','12/75331')
 await seedSession(db,'legado',office.id)
 await legacy(db,provider,office.psychologist_id,13725)
 const list=invoices.get('sub_test1')!
 list[0].status='RECEIVED'
 assert.equal(await reconcile(db,provider,office.psychologist_id),true)
 list.push({...list[0],id:'pay_unexpected_value',value:500000,status:'OVERDUE',dueDate:'2032-04-12'})
 assert.equal(await reconcile(db,provider,office.psychologist_id),false)
 const data=(await app.inject({url:'/api/subscription',cookies:{psique:'legado'}})).json().accounts[0]
 assert.equal(data.billing_blocked,false)
 const row=data.invoices.find((x:{due:string})=>x.due==='2032-04-12')
 assert.equal(row.state,'review')
 assert.equal(row.payable,false)
 assert.equal((await app.inject({url:'/api/subscription/invoices/'+row.id,cookies:{psique:'legado'}})).statusCode,404)
 assert.deepEqual((await db.query("SELECT financial_verified,integrity_review FROM platform_invoices WHERE payment_id='pay_unexpected_value'")).rows,[{financial_verified:false,integrity_review:'amount'}])
})
