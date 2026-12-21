import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { asaas, safeInvoice, Refused } from '../server/asaas.ts'
import { reconcile, syncBilling } from '../server/billing.ts'
import { tokenHash } from '../server/auth.ts'
import { fixture } from './fixture.ts'
import { fakePlatform } from './platform-fake.ts'

const input = { amount: '137,25', due: '2032-03-12', document: '12345678909' }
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
  assert.equal(await provider.customer(plan.reference, 'Teste', input.document), plan.customer)
  assert.equal(await provider.customer(plan.reference), plan.customer)
  assert.equal(await provider.subscribe(plan), sub.id)
  assert.equal(await provider.find(plan), sub.id)
  await assert.rejects(provider.find(plan))
  assert.equal((await provider.get(sub.id)).value, 13725)
  assert.equal((await provider.invoices(sub.id)).length, 2)
  assert.equal(JSON.parse(String(requests[0].init.body)).notificationDisabled, true)
  assert.deepEqual(JSON.parse(String(requests[2].init.body)), {
    customer: client.id,
    value: 137.25,
    cycle: 'MONTHLY',
    billingType: 'UNDEFINED',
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
  const { app, db, admin } = await fixture(
    t,
    false,
    () => new Date('2032-03-01T12:00Z'),
    null,
    provider,
  )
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
        ...user,
        name: 'Clínica ' + n,
        crp: '11/' + n,
        active: 'active',
        plan: 'Teste ' + n,
      })
    ).json().psychologist_id
    return { id, user, token: await login(user), path: 'admin/subscriptions/' + id }
  }
  const a = await office(1),
    b = await office(2)
  assert.equal((await call(a.path, b.token, input)).statusCode, 403)
  assert.equal((await call(a.path, root, { ...input, document: '00000000000' })).statusCode, 400)
  assert.equal((await call(a.path, root, { ...input, amount: '0' })).statusCode, 400)
  assert.equal((await call(a.path, root, { ...input, card: 'x' })).statusCode, 400)
  assert.equal((await call(a.path, root, { ...input, due: '2031-11-01' })).statusCode, 400)
  control.loseCustomer = true
  control.loseSubscription = true
  const pair = await Promise.all([call(a.path, root, input), call(a.path, root, input)])
  assert.deepEqual(pair.map((r) => r.statusCode).sort(), [202, 409])
  assert.equal((await call(a.path, root, input)).statusCode, 409)
  assert.equal(await reconcile(db, provider, a.id), true)
  assert.equal(control.customers, 1)
  assert.equal(control.subscriptions, 1)
  control.loseCustomer = false
  control.loseSubscription = false
  const subscribe = provider.subscribe
  provider.subscribe = async () => {
    throw new Refused()
  }
  const initial = await call(b.path, root, { ...input, document: '11222333000181' })
  assert.equal(initial.statusCode, 202)
  assert.equal((await call(b.path, root, input)).statusCode, 409)
  provider.subscribe = subscribe
  const created = await call(b.path, root, {
    due: input.due,
    amount: '99.50',
    retry: true,
  })
  assert.equal(created.statusCode, 201, created.body)
  assert.equal(control.customers, 2)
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
  bills.push({ ...first, id: 'pay_second', invoiceUrl: 'https://example.test/i/evil' })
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
  assert.equal((await call('patients', a.token)).statusCode, 401)
  assert.equal((await call('portal/me', patient)).statusCode, 401)
  assert.equal((await call('patients', b.token)).statusCode, 200)
  const restricted = await login(a.user)
  for (const route of ['summary', 'appointments', 'google', 'patients', 'leads'])
    assert.equal((await call(route, restricted)).statusCode, 403)
  assert.equal((await call(invoice, restricted)).statusCode, 302)
  const blocked = (await data(restricted)).accounts[0]
  assert.equal(blocked.billing_blocked, true)
  assert.equal(blocked.invoices.filter((x: { payable: boolean }) => x.payable).length, 1)
  first.status = 'RECEIVED'
  await webhook('evt_2', 'PAYMENT_RECEIVED', { payment: first })
  await syncBilling(db, provider)
  assert.equal((await data(restricted)).accounts[0].billing_blocked, true)
  const suspend = (active: boolean) =>
    call('admin/psychologists/' + a.id, root, { active }, 'PATCH')
  await suspend(false)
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
  const { app, admin } = await fixture(t)
  const post = (url: string, payload: object, psique = '') =>
    app.inject({ method: 'POST', url, headers: { 'x-psique': '1' }, cookies: { psique }, payload })
  const token = (await post('/api/login', admin)).cookies[0].value
  const overview = await app.inject({ url: '/api/subscription', cookies: { psique: token } })
  assert.equal(overview.json().enabled, false)
  assert.equal(
    (await post('/api/admin/subscriptions/00000000-0000-4000-8000-000000000000', input, token))
      .statusCode,
    503,
  )
  assert.equal((await post('/api/webhooks/asaas/platform', {})).statusCode, 503)
})
