import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Membership } from '../contracts.ts'
import { fixture, seedOffice, seedSession } from './fixture.ts'
import { fakeReceiver, invoices } from './receiver-fake.ts'
import { fakePlatform } from './platform-fake.ts'
import { asaas, Refused } from '../server/asaas.ts'
import { initialize } from '../server/db.ts'
import { tokenHash } from '../server/auth.ts'
import { syncBilling } from '../server/billing.ts'
import { dueRenewals } from '../server/renewal.ts'

async function setup(t: TestContext, independent?: ReturnType<typeof fakeReceiver>) {
  let now = '2032-01-31T12:00Z'
  const fake = fakePlatform(),
    p = fake.provider
  if (independent) p.walletForSeparation = independent.platform.walletForSeparation
  const { app, admin, db, payerTag } = await fixture(t, false, () => new Date(now), null, p, undefined, {
    receiver: independent?.receiver,
  })
  const a = await seedOffice(db, 'a@example.test', '22/1111')
  const b = await seedOffice(db, 'b@example.test', '22/2222')
  await seedSession(db, 'a', a.id)
  await seedSession(db, 'b', b.id)
  const send = (
    url: string,
    payload?: object,
    user = 'a',
    method: 'GET' | 'PUT' | 'POST' = payload ? 'POST' : 'GET',
  ) =>
    app.inject({
      url: '/api/' + url,
      method,
      headers: { 'x-psique': '1' },
      payload,
      cookies: { psique: user },
    })
  const root = (await send('login', admin, '')).cookies[0].value
  assert.equal(
    (await send('admin/price', { version: 0, amount: '92', reason: 'Teste mensal' }, root, 'PUT'))
      .statusCode,
    200,
  )
  const info = async (user = 'a'): Promise<Membership> =>
    (await send('subscription', undefined, user)).json().accounts[0]
  const buy = (method = 'PIX', previous?: string, user = 'a') =>
    send(
      'subscription/order',
      {
        method,
        document: '12345678909',
        due: now.slice(0, 10),
        version: 1,
        cents: 9200,
        payer_name: 'Pagador Exemplo',
        payer_email: 'pagador@example.test',
        consent: 'monthly-v1',
        previous,
      },
      user,
    )
  const sync = async () => (await send('subscription/sync', {})).json().confirmed
  const stop = (m: Membership, user = 'a') =>
    send(
      'subscription/cancel',
      {
        ticket: m.ticket,
        kind: m.cancellable,
        until: m.paid_until,
        balance: m.balance,
        cutoff: now.slice(0, 10),
        consent: 'stop-v1',
      },
      user,
    )
  const review = (ticket: string, decision = 'recheck', user = root) =>
    send(
      'admin/subscriptions/' + a.psychologist_id + '/review',
      { ticket, reason: 'Conferido em teste', decision },
      user,
    )
  const event = (id: string, event: string, data: object) =>
    app.inject({
      method: 'POST',
      url: '/api/webhooks/asaas/platform',
      headers: { 'asaas-access-token': p.webhook },
      payload: { id, event, ...data },
    })
  return {
    app,
    db,
    fake,
    p,
    a,
    root,
    send,
    review,
    buy,
    stop,
    sync,
    info,
    event,
    tick: () => syncBilling(db,p,()=>new Date(now),payerTag),
    prepare: () => dueRenewals(db,p,()=>new Date(now),payerTag),
    at: (s: string) => {
      now = s
    },
  }
}
async function paidAndStopped(t: TestContext) {
  const f = await setup(t)
  assert.equal((await f.buy('BOLETO')).statusCode, 201)
  const invoice = f.fake.invoices.get('sub_test1')![0]
  invoice.status = 'RECEIVED'
  assert.ok(await f.sync())
  assert.equal((await f.stop(await f.info())).statusCode, 200)
  const old = await f.info()
  assert.equal(old.can_schedule, true)
  assert.equal(old.paid_until, '2032-02-29')
  const data = {
    id: randomUUID(), ticket: old.ticket, method: 'BOLETO', version: 1, cents: 9200,
    due: old.paid_until, consent: 'renew-monthly-v1',
  }
  return { ...f, data, invoice, schedule: () => f.send('subscription/renewal', data) }
}

test('Reativação por boleto preserva a competência, ignora avulso e emite uma vez no vencimento', async (t) => {
  const f = await paidAndStopped(t)
  const { send, data, fake, tick, info } = f
  const route = 'subscription/renewal'
  for (const change of [{ due: '2032-01-31' }, { cents: 1 }, { due: '2032-03-01' }])
    assert.equal((await send(route, { ...data, ...change })).statusCode, 409)
  assert.equal((await send(route, data, 'b')).statusCode, 409)
  const attempts = await Promise.all([f.schedule(), f.schedule()])
  for (const response of attempts) assert.equal(response.statusCode, 200, response.body)
  assert.equal((await send(route, { ...data, id: randomUUID() })).statusCode, 409)
  assert.equal((await info()).renewal?.id, data.id)
  assert.equal((await info('b')).renewal, null)
  assert.equal((await send(route + '/start', { id: data.id })).statusCode, 409)
  f.at('2032-02-29T02:59:59.999Z')
  await tick()
  assert.equal(fake.control.subscriptions, 1)
  assert.equal((await info()).billing_blocked, false)
  f.at('2032-02-29T03:00Z')
  assert.equal((await f.buy('BOLETO', data.ticket!)).statusCode, 409)
  fake.control.loseSubscription = true
  await Promise.all([tick(), tick()])
  assert.equal(fake.control.subscriptions, 2)
  assert.equal(fake.control.customers, 1)
  assert.equal(fake.subscriptions.get('sub_test2')?.nextDueDate, data.due)
  assert.equal(fake.subscriptions.get('sub_test2')?.billingType, 'BOLETO')
  assert.ok(await f.sync())
  assert.equal(fake.control.subscriptions, 2)
  const bill = fake.invoices.get('sub_test2')![0]
  const avulso = { ...bill, id: 'pay_avulso', subscription: undefined, status: 'RECEIVED' }
  assert.equal((await f.event('evt_avulso','PAYMENT_RECEIVED',{payment: avulso})).statusCode, 200)
  assert.equal((await f.db.query("SELECT FROM platform_events WHERE event_id='evt_avulso'")).rowCount, 0)
  assert.ok(await f.sync())
  const waiting = await info()
  assert.equal(waiting.renewal, null)
  assert.equal(waiting.converted, false)
  assert.equal(waiting.paid_until, null)
  assert.equal(waiting.invoices.length, 2)
  assert.equal(waiting.invoices.filter(i => i.previous && i.state === 'paid').length, 1)
  bill.status = 'RECEIVED'
  bill.billingType = 'PIX'
  assert.ok(await f.sync())
  const paid = await info()
  assert.equal(paid.method, 'BOLETO')
  assert.equal(paid.converted, true)
  assert.equal(paid.paid_until, '2032-03-29')
  assert.equal((await f.db.query('SELECT FROM platform_conversions')).rowCount, 2)
})

test('Reativação exige novo aceite após desistência e não emite com extrato divergente', async (t) => {
  const f = await paidAndStopped(t)
  const { data, send, schedule, tick, info } = f
  assert.equal((await schedule()).statusCode, 200)
  const cancel = 'subscription/renewal/cancel'
  assert.equal((await send(cancel, {id:data.id}, 'b')).statusCode, 409)
  assert.equal((await send(cancel, {id:data.id})).statusCode, 200)
  assert.equal((await schedule()).statusCode, 409)
  assert.equal((await info()).billing_blocked, false)
  data.id = randomUUID()
  assert.equal((await schedule()).statusCode, 200)
  f.at('2032-02-29T03:00Z')
  f.invoice.status = 'REFUNDED'
  await tick()
  assert.ok((await info()).renewal?.retrying)
  assert.equal(f.fake.control.subscriptions, 1)
  f.invoice.status = 'RECEIVED'
  f.at('2032-03-01T03:00Z')
  await tick()
  assert.equal(f.fake.control.subscriptions, 1)
  assert.equal((await send(cancel, {id:data.id})).statusCode, 200)
  assert.equal((await info()).renewable, true)
})

test('Reativação interrompida antes do envio libera nova proposta sem cobrar data passada', async (t) => {
  const f = await paidAndStopped(t)
  assert.equal((await f.schedule()).statusCode, 200)
  f.at('2032-02-29T03:00Z')
  await f.prepare()
  assert.equal((await f.info()).phase, 'prepared')
  f.at('2032-03-01T03:00Z')
  await f.tick()
  assert.equal(f.fake.control.subscriptions, 1)
  assert.equal((await f.info()).phase, null)
  assert.equal((await f.buy('BOLETO')).statusCode, 201)
  assert.equal(f.fake.subscriptions.get('sub_test2')!.nextDueDate, '2032-03-01')
})

test('Reativação por cartão requer o titular no vencimento e pagamento vinculado ao checkout', async (t) => {
  const f = await paidAndStopped(t)
  f.data.method = 'CREDIT_CARD'
  assert.equal((await f.schedule()).statusCode, 200)
  f.at('2032-02-29T03:00Z')
  await f.tick()
  assert.equal(f.fake.sessions.size, 0)
  const start = () => f.send('subscription/renewal/start', {id:f.data.id})
  assert.equal((await start()).statusCode, 200)
  assert.equal((await start()).statusCode, 409)
  const id = (await f.info()).checkout!
  assert.ok(id)
  assert.equal(f.fake.sessions.size, 1)
  await f.event('evt_solo','PAYMENT_RECEIVED',{payment:{id:'pay_solo',customer:f.invoice.customer,checkoutSession:id}})
  assert.equal((await f.db.query('SELECT FROM checkout_events')).rowCount, 0)
  const payment = await f.fake.complete(id)
  payment.status='CONFIRMED'
  assert.ok(await f.sync())
  assert.equal((await f.info()).converted,true)
})

test('Reativação de boleto legado mantém o cliente, ignora outro ambiente e respeita o fuso da contratação', async (t) => {
  const f = await setup(t)
  f.at('2032-12-22T12:00Z')
  const ref = 'legacy-paid-boleto'
  const customer = await f.p.customer(ref,'Titular teste','12345678909')
  const id = await f.p.subscribe({ reference:ref, customer, cents:9200, due:'2032-12-22', method:'BOLETO' })
  await f.db.query(`INSERT INTO platform_subscriptions(psychologist_id,reference,environment,customer_id,subscription_id,cents,first_due,phase,status,billing_zone)
    VALUES ($1,$2,'sandbox',$3,$4,9200,'2032-12-22','linked','ACTIVE','America/Manaus')`,
    [f.a.psychologist_id,ref,customer,id])
  f.fake.invoices.get(id)![0].status='RECEIVED'
  assert.ok(await f.sync())
  assert.equal((await f.stop(await f.info())).statusCode,200)
  const old = await f.info()
  const request = {id: randomUUID(), ticket:old.ticket, method:'BOLETO', version:1, cents:9200, due:'2033-01-22', consent:'renew-monthly-v1'}
  assert.equal((await f.send('subscription/renewal', request)).statusCode,200)
  f.at('2033-01-22T03:59:59Z')
  await f.tick()
  assert.equal(f.fake.control.subscriptions,1)
  f.at('2033-01-22T04:00Z')
  await syncBilling(f.db,{...f.p,mode:'production'},()=>new Date('2033-01-22T04:00Z'))
  assert.equal(f.fake.control.subscriptions,1)
  await f.tick()
  assert.equal(f.fake.control.subscriptions,2)
  const next=f.fake.subscriptions.get('sub_test2')!
  assert.equal(next.customer,customer)
  assert.equal(next.nextDueDate,'2033-01-22')
  assert.equal((await f.info()).converted,false)
  f.fake.invoices.get('sub_test2')![0].status='RECEIVED'
  assert.ok(await f.sync())
  assert.equal((await f.info()).paid_until,'2033-02-22')
})

test('Reativação suspensa ou com pagador alterado não cria recorrência até nova conferência',async t=>{
  const f=await paidAndStopped(t)
  assert.equal((await f.schedule()).statusCode,200)
  f.at('2032-02-29T03:00Z')
  await f.db.query('UPDATE organizations SET active=false WHERE id=$1',[f.a.psychologist_id])
  await f.tick()
  assert.equal(f.fake.control.subscriptions,1)
  await f.db.query('UPDATE organizations SET active=true WHERE id=$1',[f.a.psychologist_id])
  const payer=[...f.fake.customers.values()][0]
  const old=payer.email
  payer.email='outro@example.test'
  f.at('2032-02-29T03:06Z')
  await f.tick()
  assert.equal(f.fake.control.subscriptions,1)
  payer.email=old
  f.at('2032-02-29T03:12Z')
  await f.tick()
  assert.equal(f.fake.control.subscriptions,2)
})

test('Encerramento concorrente, fim de mês, dívida, portal e recontratação em outra modalidade', async (t) => {
  const independent = fakeReceiver()
  const transport = invoices(independent)
  const { app, db, fake, p, a, info, send, buy, stop, sync, event, at } = await setup(
    t,
    independent,
  )
  assert.equal((await buy()).statusCode, 201)
  const bills = fake.invoices.get('sub_test1')!
  bills[0].status = 'RECEIVED'
  bills.push(
    { ...bills[0], id: 'pay_feb', dueDate: '2032-02-29', status: 'OVERDUE' },
    { ...bills[0], id: 'pay_mar', dueDate: '2032-03-31', status: 'CONFIRMED' },
    { ...bills[0], id: 'pay_apr', dueDate: '2032-04-30', status: 'PENDING' },
  )
  at('2032-04-02T12:00Z')
  assert.ok(await sync())
  const current = await info()
  assert.equal(current.paid_until, '2032-04-30')
  assert.equal(current.balance, 9200)
  assert.equal((await stop(current, 'b')).statusCode, 409)
  assert.equal((await stop({ ...current, balance: 0 })).statusCode, 409)
  const calls: string[] = []
  const deactivate = p.deactivate,
    remove = p.removePayment
  p.deactivate = async (id) => {
    calls.push(id)
    await deactivate(id)
    throw Error('Timeout')
  }
  p.removePayment = async (id) => {
    calls.push(id)
    await remove(id)
    throw Error('Timeout')
  }
  const responses = await Promise.all([stop(current), stop(current)])
  for (const r of responses) assert.ok([200, 202].includes(r.statusCode), r.body)
  assert.deepEqual(calls, ['sub_test1', 'pay_apr'])
  const account = await info()
  assert.equal(account.stopping, 'stopped')
  assert.equal(account.invoices[0].state, 'removed')
  assert.equal((await send('subscription/invoices/' + current.invoices[0].id)).statusCode, 404)
  assert.equal((await send('subscription/invoices/' + current.invoices[2].id)).statusCode, 302)
  assert.equal(account.billing_blocked, true)
  assert.equal(account.renewable, false)
  assert.equal((await buy('PIX', account.ticket!)).statusCode, 409)
  bills[1].status = 'RECEIVED'
  await Promise.all(
    [1, 2].map(() =>
      event('duplicate', 'PAYMENT_OVERDUE', { payment: { ...bills[1], status: 'OVERDUE' } }),
    ),
  )
  await syncBilling(db, p)
  assert.equal((await info()).billing_blocked, false)
  assert.equal((await info()).status, 'INACTIVE')
  assert.equal((await db.query('select from platform_events')).rowCount, 1)
  assert.equal((await db.query("select from platform_audit where action='stop-v1'")).rowCount, 1)
  at('2032-04-30T02:59:59.999Z')
  assert.equal((await info()).billing_blocked, false)
  at('2032-04-30T03:00:00Z')
  assert.equal((await info()).billing_blocked, true)
  assert.equal((await info()).renewable, true)
  await db.query(
    `WITH p AS (INSERT INTO patients(psychologist_id,name,email,frequency,portal_password)
 VALUES($1,'Teste','p@example.test','weekly','hash') RETURNING id)
 INSERT INTO patient_sessions SELECT $2,$1,id,0,0,now()+interval '1 hour' FROM p`,
    [a.psychologist_id, tokenHash('patient')],
  )
  assert.equal(
    (await app.inject({ url: '/api/portal/me', cookies: { psique_patient: 'patient' } }))
      .statusCode,
    200,
  )
  // A nova assinatura da plataforma deve preservar a mesma sessão e fatura B.
  const mode = 'sandbox'
  assert.equal(
    (
      await send('receiver/connect', {
        key: independent.issue(),
        version: 0,
        mode,
        consent: 'dedicated',
        document: independent.control.document,
      })
    ).statusCode,
    200,
  )
  assert.equal((await send('receiver/webhook', { version: 1, mode })).statusCode, 200)
  const visit = (
    await db.query(
      "INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode) SELECT psychologist_id,id,'2032-04-30T15:00Z','2032-04-30T15:50Z','online' FROM patients WHERE psychologist_id=$1 RETURNING id AS appointment_id,patient_id,revision",
      [a.psychologist_id],
    )
  ).rows[0]
  assert.equal(
    (
      await send('receiver/charges', {
        ...visit,
        method: 'pix',
        amount: '125',
        payer: 'Pagador Exemplo',
        document: '12345678909',
        due: '2032-05-01',
        version: 1,
        environment: mode,
        consent: 'issue-and-share-v1',
        contact_revision: 1,
      })
    ).statusCode,
    201,
  )
  const original = (await db.query('SELECT charge_id FROM receiver_orders')).rows[0]
  const via = () =>
    app.inject({
      url: '/api/portal/invoices/' + original.charge_id,
      cookies: { psique_patient: 'patient' },
    })
  const link = await via()
  assert.equal(link.statusCode, 302)
  assert.equal((await buy()).statusCode, 409)
  const attempts = await Promise.all([
    buy('BOLETO', current.ticket!),
    buy('BOLETO', current.ticket!),
  ])
  assert.deepEqual(attempts.map((r) => r.statusCode).sort(), [201, 409], attempts[0].body)
  assert.equal((await stop(current)).statusCode, 409)
  const next = await info()
  assert.equal(next.invoices.filter((i) => i.previous).length, 4)
  assert.equal(next.method, 'BOLETO')
  assert.equal(next.billing_blocked, true)
  fake.invoices.get('sub_test2')![0].status = 'RECEIVED'
  await sync()
  assert.equal((await info()).billing_blocked, false)
  await initialize(db)
  await initialize(db)
  assert.equal((await db.query('select from platform_conversions')).rowCount, 2)
  assert.equal((await db.query('select from platform_subscriptions')).rowCount, 2)
  assert.equal((await via()).headers.location, link.headers.location)
  assert.deepEqual(transport.settings.posts, ['webhooks', 'customers', 'payments'])
  assert.equal(independent.control.unexpected, false)
  assert.equal((await info()).invoices.length, 5)
  assert.equal((await info('b')).invoices.length, 0)
})
test('Retirada recusada, consulta canônica e pagamento simultâneo sem reembolso', async (t) => {
  const { fake, p, info, buy, stop, sync, review, send } = await setup(t)
  await buy()
  const list = fake.invoices.get('sub_test1')!
  list[0].status = 'RECEIVED'
  list.push({ ...list[0], id: 'pay_future', dueDate: '2032-02-29', status: 'PENDING' })
  await sync()
  const account = await info()
  let removes = 0
  p.removePayment = async () => {
    removes++
    throw new Refused()
  }
  assert.equal((await stop(account)).statusCode, 202)
  assert.equal((await info()).stopping, 'review')
  assert.equal((await info()).renewable, false)
  assert.equal((await send('subscription/invoices/' + account.invoices[0].id)).statusCode, 404)
  const read = p.payment
  p.payment = async (id) => ({ ...(await read(id)), customer: 'cus_wrong' })
  assert.equal(await sync(), false)
  assert.equal(removes, 1)
  p.payment = async (id) => {
    list[1].status = 'CONFIRMED'
    return read(id)
  }
  assert.equal((await review(account.ticket!, 'recheck', 'b')).statusCode, 403)
  assert.equal((await review(account.ticket!)).json().confirmed, true)
  assert.equal(removes, 1)
  assert.equal((await info()).stopping, 'stopped')
  assert.equal((await info()).paid_until, '2032-03-31')
  assert.equal((await info()).review, null)
})
test('Estorno da primeira parcela e recuperação apenas pelo ciclo válido e vigente', async (t) => {
  const { fake, buy, info, sync, at } = await setup(t)
  await buy()
  const bills = fake.invoices.get('sub_test1')!
  bills[0].status = 'RECEIVED'
  await sync()
  bills[0].status = 'REFUNDED'
  bills.push({ ...bills[0], id: 'pay_2', status: 'RECEIVED', dueDate: '2032-02-28' })
  at('2032-02-29T14:00Z')
  await sync()
  assert.equal((await info()).billing_blocked, true)
  bills.push({ ...bills[1], id: 'pay_3', dueDate: '2032-02-29', value: 400 })
  await sync()
  assert.equal((await info()).billing_blocked, true)
  bills[2].status = 'REFUNDED'
  bills.push({ ...bills[1], id: 'pay_4', dueDate: '2032-02-29' })
  await sync()
  assert.equal((await info()).billing_blocked, false)
  at('2032-03-31T03:00Z')
  assert.equal((await info()).billing_blocked, true)
})
test('Checkout sem baixa, timeout, evento terminal e revisão auditada antes de novo aceite', async (t) => {
  const { db, p, buy, info, at, event, review, stop, send } = await setup(t)
  await buy('CREDIT_CARD')
  const account = await info(),
    id = account.checkout!
  at('2032-01-31T14:00Z')
  assert.equal((await buy('PIX', account.ticket!)).statusCode, 409)
  p.cancelCheckout = async () => {
    throw Error('Timeout')
  }
  assert.equal((await stop(account)).statusCode, 202)
  assert.equal((await review(account.ticket!, 'verified_terminal')).statusCode, 409)
  await event('evt_exp', 'CHECKOUT_EXPIRED', { checkout: { id } })
  assert.equal((await buy('PIX', account.ticket!)).statusCode, 409)
  const read = p.checkoutPayments
  p.checkoutPayments = async () => [{ id: 'pay_x' } as never]
  assert.equal((await review(account.ticket!, 'verified_terminal')).statusCode, 409)
  p.checkoutPayments = read
  assert.equal((await review(account.ticket!, 'verified_terminal')).json().confirmed, true)
  assert.equal((await send('subscription/checkout/' + id)).statusCode, 404)
  assert.equal((await buy('PIX', account.ticket!)).statusCode, 201)
  assert.equal(
    (await db.query("SELECT FROM platform_audit WHERE action='verified_terminal'")).rowCount,
    1,
  )
  assert.equal((await db.query('SELECT FROM platform_orders')).rowCount, 2)
})
test('Pix direto indisponível bloqueia cadastro e boleto liquidado via Pix converte uma vez', async (t) => {
  const { db, p, fake, buy, info, sync, send, root } = await setup(t)
  p.directPix = false
  assert.equal((await buy('PIX')).statusCode, 400)
  assert.equal(fake.control.customers, 0)
  const payload = {
    method: 'BOLETO',
    document: '12345678909',
    due: '2032-01-31',
    version: 1,
    cents: 9200,
    consent: 'monthly-v1',
    payer_name: 'Pagador Legal',
    payer_email: 'pagador@example.test',
  }
  for (const invalid of [
    { payer_name: '' },
    { payer_email: 'errado' },
    { payer_phone: '119999' },
  ]) {
    assert.equal((await send('subscription/order', { ...payload, ...invalid })).statusCode, 400)
  }
  assert.equal(fake.control.customers, 0)
  assert.equal((await db.query('SELECT FROM platform_orders')).rowCount, 0)
  const order = await buy('BOLETO')
  assert.equal(order.statusCode, 201)
  assert.equal(order.json().ticket, (await info()).ticket)
  assert.equal(fake.control.customers, 1)
  assert.equal(fake.control.subscriptions, 1)
  assert.equal(fake.subscriptions.get('sub_test1')!.billingType, 'BOLETO')
  assert.equal((await info()).payer_name, 'Pagador Exemplo')
  assert.equal((await info()).payer_type, 'CPF')
  const bill = fake.invoices.get('sub_test1')![0]
  const initial = (await info()).invoices[0]
  assert.ok(initial.initial && initial.payable && !initial.viewable)
  const path = 'subscription/invoices/' + initial.id
  assert.equal((await send(path + '/paid')).statusCode, 404)
  bill.billingType = 'PIX'
  assert.equal(await sync(), false)
  bill.status = 'RECEIVED'
  bill.billingType = 'CREDIT_CARD'
  assert.equal(await sync(), false)
  assert.equal((await info()).converted, false)
  bill.billingType = 'PIX'
  assert.equal(await sync(), true)
  assert.equal(await sync(), true)
  assert.equal((await info()).converted, true)
  assert.equal((await info()).invoices[0].viewable, true)
  assert.equal((await info()).invoices[0].contracted_method,'BOLETO')
  assert.equal((await info()).invoices[0].settlement_method,'PIX')
  assert.equal((await send(path)).statusCode, 404)
  assert.equal((await send(path + '/paid', undefined, 'b')).statusCode, 404)
  assert.equal((await send(path + '/paid', undefined, root)).statusCode, 403)
  assert.equal((await send(path + '/paid')).headers.location, bill.invoiceUrl)
  assert.equal((await db.query('SELECT FROM platform_conversions')).rowCount, 1)
  bill.status = 'REFUNDED'
  assert.equal(await sync(), true)
  assert.equal((await send(path + '/paid')).statusCode, 404)
  assert.equal((await info()).converted, false)
})
test('Recusa definitiva e cancelamento de checkout pelo titular preservam tentativas', async (t) => {
  const { db, p, buy, info, stop, send } = await setup(t)
  p.subscribe = async () => {
    throw new Refused()
  }
  const refusal = await buy()
  assert.deepEqual(refusal.json(), { confirmed: false, rejected: true })
  const refused = await info()
  assert.equal(refused.phase, 'rejected')
  assert.equal(refused.invoices.length, 0)
  assert.ok(refused.renewable)
  assert.equal((await buy('CREDIT_CARD', refused.ticket!)).statusCode, 202)
  const account = await info()
  assert.equal((await stop(account)).statusCode, 200)
  assert.equal((await send('subscription/checkout/' + account.checkout)).statusCode, 404)
  assert.ok((await info()).renewable)
  assert.equal((await db.query('select from platform_subscriptions')).rowCount, 2)
})
test('Transporte local inativa apenas a assinatura e exclui somente a cobrança indicada', async () => {
  const id = randomUUID(),
    calls: string[] = []
  const sub = { id: 'sub_1', customer: 'cus_1', cycle: 'MONTHLY', value: 92, status: 'INACTIVE' }
  const payment = {
    id: 'pay_1',
    subscription: sub.id,
    customer: sub.customer,
    status: 'PENDING',
    dueDate: '2032-02-29',
    value: 92,
  }
  const responses = [
    sub,
    payment,
    { id: payment.id, deleted: true },
    { id, status: 'CANCELED', externalReference: 'order' },
  ]
  const provider = asaas('sandbox', 'fake', 'local', async (url, init) => {
    calls.push(init!.method + ' ' + String(url).split('/v3/')[1])
    if (init!.method === 'PUT')
      assert.deepEqual(JSON.parse(String(init!.body)), { status: 'INACTIVE' })
    return Response.json(responses.shift())
  })
  await provider.deactivate(sub.id)
  assert.equal((await provider.payment(payment.id)).value, 9200)
  await provider.removePayment(payment.id)
  assert.equal(await provider.cancelCheckout(id, 'order'), 'CANCELED')
  assert.deepEqual(calls, [
    'PUT subscriptions/sub_1',
    'GET payments/pay_1',
    'DELETE payments/pay_1',
    'POST checkouts/' + id + '/cancel',
  ])
})

test('Assinatura legada conserva pagamento simultâneo e permite primeira recontratação', async (t) => {
  const { p, db, a, info, sync, stop, at, fake, buy, send } = await setup(t)
  const ref = 'legacy-subscription'
  const customer = await p.customer(ref, 'Teste', '12345678909')
  const id = await p.subscribe({ reference: ref, customer, cents: 9200, due: '2032-01-31' })
  await db.query(
    "INSERT INTO platform_subscriptions(psychologist_id,reference,environment,customer_id,subscription_id,cents,first_due,phase,status) VALUES ($1,$2,'sandbox',$3,$4,9200,'2032-01-31','linked','ACTIVE')",
    [a.psychologist_id, ref, customer, id],
  )
  const list = fake.invoices.get(id)!
  list.push({ ...list[0], id: 'pay_feb', dueDate: '2032-02-29', status: 'PENDING' })
  await sync()
  const original = await info()
  list[0].status = 'RECEIVED'
  assert.equal((await stop(original)).statusCode, 200)
  assert.equal((await info()).paid_until, '2032-02-29')
  assert.equal((await info()).billing_blocked, false)
  at('2032-02-29T03:00Z')
  assert.equal((await info()).billing_blocked, true)
  list[1].deleted = false
  assert.equal((await buy('PIX', original.ticket!)).statusCode, 409)
  list[1].deleted = true
  assert.equal((await buy('PIX', original.ticket!)).statusCode, 201)
  assert.equal((await info()).invoices.length, 3)
  assert.equal((await send('subscription/invoices/' + original.invoices[0].id)).statusCode, 404)
})
test('Pagamentos recebidos entre o aceite e a conciliação não são cancelados com o checkout', async (t) => {
  const { fake, buy, info, stop, at } = await setup(t)
  await buy('CREDIT_CARD')
  const before = await info()
  const bill = await fake.complete(before.checkout!)
  bill.status = 'CONFIRMED'
  assert.equal((await stop(before)).statusCode, 202)
  const linked = await info()
  assert.equal(linked.status, 'ACTIVE')
  assert.equal(linked.cancellable, 'subscription')
  assert.equal(linked.renewable, false)
  assert.equal(linked.converted, true)
  assert.equal((await stop(linked)).statusCode, 200)
  assert.equal((await info()).converted, true)
  at('2032-02-29T03:00Z')
  assert.equal((await info()).billing_blocked, true)
})
test('A primeira baixa concorrente preserva só o seu período e a carência exige ciclo conciliado', async (t) => {
  const { fake, buy, info, stop, sync, at } = await setup(t)
  await buy()
  const list = fake.invoices.get('sub_test1')!
  const pending = await info()
  list[0].status = 'RECEIVED'
  assert.equal((await stop(pending)).statusCode, 200)
  assert.equal((await info()).converted, true)
  at('2032-02-29T03:00Z')
  assert.equal((await info()).converted, false)
  await buy('PIX', pending.ticket!)
  const next = fake.invoices.get('sub_test2')!
  next[0].status = 'RECEIVED'
  await sync()
  at('2032-03-30T11:00Z')
  assert.equal((await info()).billing_blocked, true)
  next.push({ ...next[0], id: 'pay_next', dueDate: '2032-03-29', status: 'OVERDUE' })
  await sync()
  assert.equal((await info()).billing_blocked, false)
  at('2032-04-06T03:00Z')
  assert.equal((await info()).billing_blocked, true)
})

test('Pagador idêntico por consultório e ambiente é reutilizado; contato alterado não modifica histórico', async (t) => {
  const { db, a, fake, buy, info, stop, sync, send } = await setup(t)
  assert.equal((await buy('CREDIT_CARD')).statusCode, 202)
  const first = await info(),
    c1 = fake.sessions.get(first.checkout!)!.customer
  assert.equal(fake.control.customers, 1)
  assert.equal((await stop(first)).statusCode, 200)
  assert.ok((await info()).renewable)
  const remote = [...fake.customers.values()][0],
    originalEmail = remote.email
  remote.email = 'outro-email@example.test'
  assert.equal((await buy('CREDIT_CARD', first.ticket!)).statusCode, 202)
  assert.equal(fake.sessions.size, 1)
  assert.equal(fake.control.customers, 1)
  remote.email = originalEmail
  await sync()
  const second = await info()
  assert.ok(second.checkout)
  assert.notEqual(second.checkout, first.checkout)
  assert.equal(fake.sessions.get(second.checkout!)!.customer, c1)
  assert.equal((await stop(second)).statusCode, 200)
  const changed = {
    method: 'CREDIT_CARD',
    document: '12345678909',
    due: '2032-01-31',
    version: 1,
    cents: 9200,
    payer_name: 'Pagador Exemplo',
    payer_email: 'novo@example.test',
    consent: 'monthly-v1',
    previous: second.ticket!,
  }
  assert.equal((await send('subscription/order', changed)).statusCode, 202)
  const third = await info(),
    c2 = fake.sessions.get(third.checkout!)!.customer
  assert.notEqual(c2, c1)
  assert.equal(fake.control.customers, 2)
  assert.equal(remote.email, originalEmail)
  assert.equal((await buy('CREDIT_CARD', undefined, 'b')).statusCode, 202)
  const other = await info('b')
  assert.notEqual(fake.sessions.get(other.checkout!)!.customer, c1)
  assert.equal(fake.control.customers, 3)
  const local = (
    await db.query(
      'SELECT s.customer_id,o.payer_id FROM platform_orders o JOIN platform_subscriptions s USING(reference) WHERE s.psychologist_id=$1 ORDER BY o.accepted_at,s.retired_at NULLS LAST',
      [a.psychologist_id],
    )
  ).rows
  assert.equal(local.length, 3)
  assert.equal(new Set(local.map((x) => x.customer_id)).size, 2)
  assert.equal(new Set(local.map((x) => x.payer_id)).size, 2)
  assert.doesNotMatch(
    JSON.stringify((await db.query('SELECT * FROM platform_payers')).rows),
    /12345678909|novo@example.test/,
  )
  const thirdOffice = await seedOffice(db, 'cross@example.test', '22/3333')
  await assert.rejects(
    db.query(
      "INSERT INTO platform_subscriptions(psychologist_id,environment,customer_id,subscription_id,cents,first_due,phase,status) VALUES($1,'sandbox',$2,'sub_cross',9200,'2032-01-31','linked','ACTIVE')",
      [thirdOffice.psychologist_id, c1],
    ),
    { code: '23503' },
  )
  await initialize(db)
  await initialize(db)
  assert.equal((await db.query('SELECT FROM platform_payers')).rowCount, 3)
  assert.equal((await db.query('SELECT FROM platform_customer_owners')).rowCount, 3)
})

test('A: estorno confirmado não volta a ser pagável por leitura contraditória', async (t) => {
  const { db, fake, buy, info, sync, send } = await setup(t)
  assert.equal((await buy('BOLETO')).statusCode,201)
  const remote = fake.invoices.get('sub_test1')![0]
  remote.status='RECEIVED'
  remote.clientPaymentDate='2032-01-31'
  assert.equal(await sync(),true)
  const id=(await info()).invoices[0].id
  remote.status='REFUNDED'
  assert.equal(await sync(),true)
  assert.equal((await info()).invoices[0].payable,false)
  for(const state of ['PENDING','OVERDUE']) {
    remote.status=state
    assert.equal(await sync(),false)
    const saved=(await db.query("SELECT status,paid_on::text,invoice_url FROM platform_invoices WHERE id=$1",[id])).rows[0]
    assert.deepEqual(saved,{status:'REFUNDED',paid_on:'2032-01-31',invoice_url:null})
    assert.equal((await info()).invoices[0].payable,false)
    assert.equal((await send('subscription/invoices/'+id)).statusCode,404)
  }
  remote.status='REFUNDED'
  assert.equal(await sync(),true)
  assert.equal((await info()).invoices[0].payable,false)
})

test('A: competência duplicada ou fora da âncora não oferece cobrança nem cria dívida espúria', async (t) => {
  const { db, fake, buy, info, sync, send } = await setup(t)
  assert.equal((await buy('BOLETO')).statusCode,201)
  const list=fake.invoices.get('sub_test1')!
  list[0].status='RECEIVED'
  list[0].clientPaymentDate='2032-01-31'
  assert.equal(await sync(),true)
  const valid={...list[0],id:'pay_fev_valid',status:'PENDING',dueDate:'2032-02-29',originalDueDate:null,clientPaymentDate:null,invoiceUrl:'https://sandbox.asaas.com/i/valid'}
  list.push(valid)
  assert.equal(await sync(),true)
  const first=(await info()).invoices.find(x=>x.due==='2032-02-29')!
  assert.equal(first.payable,true)
  const duplicate={...valid,id:'pay_fev_duplicate',invoiceUrl:'https://sandbox.asaas.com/i/dup'}
  const outOfCycle={...valid,id:'pay_off_anchor',dueDate:'2032-02-15',status:'OVERDUE',invoiceUrl:'https://sandbox.asaas.com/i/off'}
  list.push(duplicate,outOfCycle)
  // Mesmo antes da próxima conciliação, reler a competência impede o redirecionamento.
  assert.equal((await send('subscription/invoices/'+first.id)).statusCode,404)
  assert.equal(await sync(),false)
  let bills=(await info()).invoices
  assert.equal(bills.filter(x=>x.due==='2032-02-29').length,2)
  assert.ok(bills.filter(x=>x.due==='2032-02-29'||x.due==='2032-02-15').every(x=>x.state==='review'&&!x.payable))
  assert.equal((await info()).billing_blocked,false)
  assert.equal((await send('subscription/invoices/'+first.id)).statusCode,404)
  await assert.rejects(db.query("UPDATE platform_invoices SET financial_verified=true WHERE payment_id='pay_fev_duplicate'"))
  await assert.rejects(db.query("UPDATE platform_invoices SET invoice_url='https://sandbox.asaas.com/i/forged' WHERE payment_id='pay_fev_duplicate'"))
  const snapshot=(await db.query('SELECT payment_id,status,cents,due::text,financial_verified,integrity_review FROM platform_invoices ORDER BY payment_id')).rows
  await initialize(db)
  assert.deepEqual((await db.query('SELECT payment_id,status,cents,due::text,financial_verified,integrity_review FROM platform_invoices ORDER BY payment_id')).rows,snapshot)
  // Uma cobrança que some da listagem não comprova retirada.
  list.splice(list.indexOf(duplicate),1)
  assert.equal(await sync(),false)
  assert.equal((await info()).invoices.find(x=>x.id===first.id)?.payable,false)
  duplicate.status='REFUNDED'
  list.push(duplicate)
  // A API pode retornar a nova cobrança antes do estorno anterior.
  // A anomalia da segunda competência não contamina a mensalidade válida.
  assert.equal(await sync(),false)
  bills=(await info()).invoices
  assert.equal(bills.find(x=>x.id===first.id)?.payable,true)
  assert.ok(bills.every(x=>x.due!=='2032-02-15'||!x.payable))
  assert.equal((await db.query("SELECT count(*)::int n FROM platform_invoices")).rows[0].n,4)
  assert.equal((await send('subscription/invoices/'+first.id)).statusCode,302)
})

test('A: baixa após disputa comprovada não reabre instrumento e estorno termina dívida observada', async(t)=>{
  const {db,fake,buy,info,sync,send}=await setup(t)
  await buy('PIX')
  const bill=fake.invoices.get('sub_test1')![0]
  bill.status='RECEIVED'
  assert.equal(await sync(),true)
  bill.status='CHARGEBACK_REQUESTED'
  assert.equal(await sync(),true)
  bill.status='CHARGEBACK_DISPUTE'
  assert.equal(await sync(),true)
  bill.status='PENDING'
  assert.equal(await sync(),false)
  assert.equal((await info()).invoices[0].payable,false)
  bill.status='AWAITING_CHARGEBACK_REVERSAL'
  assert.equal(await sync(),true)
  bill.status='RECEIVED'
  assert.equal(await sync(),true)
  assert.equal((await info()).invoices[0].state,'paid')
  const late={...bill,id:'pay_older',status:'OVERDUE',dueDate:'2032-02-29',originalDueDate:null,clientPaymentDate:null}
  fake.invoices.get('sub_test1')!.push(late)
  assert.equal(await sync(),true)
  late.status='REFUNDED'
  assert.equal(await sync(),true)
  assert.equal((await db.query("SELECT status FROM platform_invoices WHERE payment_id='pay_older'")).rows[0].status,'REFUNDED')
  const invoice=(await info()).invoices.find(i=>i.due==='2032-02-29')!
  assert.equal(invoice.payable,false)
  assert.equal((await send('subscription/invoices/'+invoice.id)).statusCode,404)
})

test('A: substituição comprovada independe da ordem da listagem e preserva baixa original',async(t)=>{
 const {db,fake,buy,sync,info}=await setup(t)
 await buy('PIX')
 const list=fake.invoices.get('sub_test1')!
 list[0].status='RECEIVED'
 assert.equal(await sync(),true)
 const a={...list[0],id:'pay_fev_old',dueDate:'2032-02-29',status:'PENDING'}
 list.push(a)
 assert.equal(await sync(),true)
 a.status='REFUNDED'
 const b={...a,id:'pay_fev_new',status:'RECEIVED'}
 list.unshift(b) // nova baixa vem antes do estorno do instrumento anterior
 assert.equal(await sync(),true)
 const rows=(await db.query("SELECT payment_id,status,financial_verified FROM platform_invoices WHERE due='2032-02-29' ORDER BY payment_id")).rows
 assert.deepEqual(rows,[{payment_id:b.id,status:'RECEIVED',financial_verified:true},{payment_id:a.id,status:'REFUNDED',financial_verified:true}])
 assert.equal((await info()).invoices.filter(i=>i.due==='2032-02-29'&&i.payable).length,0)
})

test('A: primeira mensalidade substituída no provedor exige desfecho canônico do instrumento anterior',async(t)=>{
 const {db,fake,buy,info,sync}=await setup(t)
 await buy('BOLETO')
 const items=fake.invoices.get('sub_test1')!
 const first=items[0]
 const replacement={...first,id:'pay_first_replacement',status:'RECEIVED'}
 items.splice(0,1,replacement)
 assert.equal(await sync(),false)
 assert.equal((await info()).converted,false)
 first.status='REFUNDED'
 items.push(first)
 assert.equal(await sync(),true)
 assert.equal((await info()).converted,true)
 assert.equal((await db.query('SELECT payment_id FROM platform_initial_invoices')).rows[0].payment_id,first.id)
 assert.equal((await db.query('SELECT payment_id FROM platform_conversions')).rows[0].payment_id,replacement.id)
 assert.equal((await db.query('SELECT count(*)::int n FROM platform_invoices')).rows[0].n,2)
})

test('A: estorno parcial canônico preserva valor bruto e nunca comprova quitação integral',async(t)=>{
 const {db,fake,buy,sync,info,send}=await setup(t)
 assert.equal((await buy('BOLETO')).statusCode,201)
 const bill=fake.invoices.get('sub_test1')![0] as import('../server/asaas.ts').Invoice
 bill.status='RECEIVED'
 bill.refunds=[{status:'DONE',value:25},{status:'CANCELLED',value:10}]
 assert.equal(await sync(),true)
 assert.equal((await info()).converted,false)
 const invoice=(await info()).invoices[0]
 assert.equal(invoice.payable,false)
 assert.equal((await send('subscription/invoices/'+invoice.id+'/paid')).statusCode,404)
 const recorded=async()=> (await db.query('SELECT cents,status,refunded_cents,refund_pending FROM platform_invoices WHERE payment_id=$1',[bill.id])).rows[0]
 assert.deepEqual(await recorded(),{cents:9200,status:'PARTIALLY_REFUNDED',refunded_cents:2500,refund_pending:false})
 bill.refunds=[]
 assert.equal(await sync(),false)
 assert.equal((await recorded()).refunded_cents,2500)
 assert.equal((await info()).converted,false)
 bill.refunds=[{status:'DONE',value:25},{status:'PENDING',value:67}]
 assert.equal(await sync(),true)
 assert.equal((await recorded()).refund_pending,true)
 bill.refunds=[{status:'DONE',value:25},{status:'DONE',value:67}]
 assert.equal(await sync(),true)
 assert.equal((await recorded()).status,'REFUNDED')
 assert.equal((await recorded()).refunded_cents,9200)
})

test('A: nenhuma via de fatura pendente durante estorno; cancelamento explícito restaura baixa sem nova cobrança',async(t)=>{
 const {db,fake,buy,sync,info,send}=await setup(t)
 assert.equal((await buy('PIX')).statusCode,201)
 const bill=fake.invoices.get('sub_test1')![0]
 const invoice=(await info()).invoices[0]
 assert.equal((await send('subscription/invoices/'+invoice.id)).statusCode,302)
 bill.refunds=[{status:'PENDING',value:92}]
 assert.equal((await send('subscription/invoices/'+invoice.id)).statusCode,404)
 bill.status='RECEIVED'
 assert.equal(await sync(),true)
 assert.equal((await info()).converted,false)
 bill.refunds=null
 assert.equal(await sync(),false)
 assert.equal((await info()).converted,false)
 bill.refunds=[{status:'CANCELLED',value:92}]
 assert.equal(await sync(),true)
 assert.equal((await info()).converted,true)
 assert.equal((await db.query('SELECT refunded_cents,refund_pending FROM platform_invoices')).rows[0].refund_pending,false)
})

test(
  'A: releitura da recontratação não bloqueia remarcação independente durante GET lento',
  { timeout: 15000 },
  async (t) => {
    const f = await setup(t)
    assert.equal((await f.buy()).statusCode, 201)
    f.fake.invoices.get('sub_test1')![0].status = 'RECEIVED'
    assert.equal(await f.sync(), true)
    assert.equal(
      (
        await f.send(
          'availability',
          {
            days: [1, 2, 3, 4, 5, 6, 7],
            starts_at: '08:00',
            ends_at: '20:00',
            duration: '50',
            fee: '120',
          },
          'a',
          'PUT',
        )
      ).statusCode,
      200,
    )
    const patient = (
      await f.db.query(
        "INSERT INTO patients(psychologist_id,name,email,frequency,portal_password) VALUES($1,'Pessoa','p@example.test','single','x') RETURNING id",
        [f.a.psychologist_id],
      )
    ).rows[0].id
    const booked = await f.send('appointments', {
      date: '2032-03-01',
      time: '09:00',
      mode: 'online',
      patient_id: patient,
    })
    assert.equal(booked.statusCode, 201, booked.body)
    assert.equal((await f.stop(await f.info())).statusCode, 200)
    f.at('2032-02-29T03:00Z')
    const old = await f.info()
    assert.equal(old.renewable, true)
    let arrived!: () => void, release!: () => void
    const entered = new Promise<void>((r) => (arrived = r)),
      barrier = new Promise<void>((r) => (release = r))
    const get = f.p.get
    f.p.get = async (id) => {
      if (id === 'sub_test1') {
        arrived()
        await barrier
      }
      return get(id)
    }
    const renewing = f.buy('BOLETO', old.ticket!)
    let moving: ReturnType<typeof f.send> | undefined
    try {
      await entered
      moving = f.send(
        'appointments/' + booked.json().id,
        { date: '2032-03-01', time: '10:00', mode: 'online', revision: 1 },
        'a',
        'PUT',
      )
      let timer: NodeJS.Timeout | undefined
      try {
        const result = await Promise.race([
          moving,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(Error('Agenda não concluiu antes de liberar GET Asaas')),
              3000,
            )
          }),
        ])
        assert.equal(result.statusCode, 200, result.body)
        assert.equal(result.json().revision, 2)
      } finally {
        clearTimeout(timer)
      }
    } finally {
      release()
      await Promise.allSettled([renewing, moving])
    }
    assert.equal((await renewing).statusCode, 201)
    assert.equal(f.fake.control.subscriptions, 2)
    const rows = (
      await f.db.query(
        'SELECT retired_at,phase FROM platform_subscriptions WHERE psychologist_id=$1 ORDER BY retired_at NULLS LAST',
        [f.a.psychologist_id],
      )
    ).rows
    assert.equal(rows.length, 2)
    assert.ok(rows[0].retired_at)
    assert.equal(rows[1].retired_at, null)
  },
)

test(
  'A: revogar sessão durante prova de encerramento impede nova contratação sem retirar anterior',
  { timeout: 15000 },
  async (t) => {
    const f = await setup(t)
    assert.equal((await f.buy()).statusCode, 201)
    f.fake.invoices.get('sub_test1')![0].status = 'RECEIVED'
    assert.equal(await f.sync(), true)
    assert.equal((await f.stop(await f.info())).statusCode, 200)
    f.at('2032-02-29T03:00Z')
    const old = await f.info()
    assert.equal(old.renewable, true)
    let arrived!: () => void, release!: () => void
    const entered = new Promise<void>((r) => (arrived = r)),
      barrier = new Promise<void>((r) => (release = r))
    const get = f.p.get
    f.p.get = async (id) => {
      if (id === 'sub_test1') {
        arrived()
        await barrier
      }
      return get(id)
    }
    const renewing = f.buy('BOLETO', old.ticket!)
    try {
      await entered
      // Revogação deve progredir sem esperar a leitura; a confirmação final
      // precisa reler a sessão. Não basta a primeira autorização da rota.
      const revoked = await f.db.query('DELETE FROM sessions WHERE token_hash=$1', [tokenHash('a')])
      assert.equal(revoked.rowCount, 1)
    } finally {
      release()
      await renewing
    }
    assert.equal((await renewing).statusCode, 403)
    assert.equal(f.fake.control.subscriptions, 1)
    assert.equal(f.fake.control.customers, 1)
    const rows = (await f.db.query('SELECT retired_at FROM platform_subscriptions')).rows
    assert.deepEqual(rows, [{ retired_at: null }])
  },
)

test('A: falha em GET de encerramento e nova tentativa preservam contrato anterior até prova', async (t) => {
  const f = await setup(t)
  assert.equal((await f.buy()).statusCode, 201)
  f.fake.invoices.get('sub_test1')![0].status = 'RECEIVED'
  assert.equal(await f.sync(), true)
  assert.equal((await f.stop(await f.info())).statusCode, 200)
  f.at('2032-02-29T03:00Z')
  const old = await f.info()
  assert.equal(old.renewable, true)
  const get = f.p.get
  f.p.get = async (id) => {
    if (id === 'sub_test1') throw Error('Resposta perdida')
    return get(id)
  }
  const failure = await f.buy('BOLETO', old.ticket!)
  assert.equal(failure.statusCode, 503, failure.body)
  assert.equal(f.fake.control.subscriptions, 1)
  assert.deepEqual((await f.db.query('SELECT retired_at FROM platform_subscriptions')).rows, [
    { retired_at: null },
  ])
  f.p.get = get
  assert.equal((await f.buy('BOLETO', old.ticket!)).statusCode, 201)
  assert.equal(f.fake.control.subscriptions, 2)
})

test(
  'A: primeira conciliação após criar assinatura não bloqueia remarcação em GET lento',
  { timeout: 15000 },
  async (t) => {
    const f = await setup(t)
    assert.equal(
      (
        await f.send(
          'availability',
          {
            days: [1, 2, 3, 4, 5, 6, 7],
            starts_at: '08:00',
            ends_at: '20:00',
            duration: '50',
            fee: '120',
          },
          'a',
          'PUT',
        )
      ).statusCode,
      200,
    )
    const patient = (
      await f.db.query(
        "INSERT INTO patients(psychologist_id,name,email,frequency,portal_password) VALUES($1,'Pessoa','p@example.test','single','x') RETURNING id",
        [f.a.psychologist_id],
      )
    ).rows[0].id
    const booked = await f.send('appointments', {
      date: '2032-03-01',
      time: '09:00',
      mode: 'online',
      patient_id: patient,
    })
    assert.equal(booked.statusCode, 201, booked.body)
    let arrived!: () => void, release!: () => void
    const entered = new Promise<void>((r) => (arrived = r)),
      barrier = new Promise<void>((r) => (release = r))
    const get = f.p.get
    f.p.get = async (id) => {
      arrived()
      await barrier
      return get(id)
    }
    const enrolling = f.buy('BOLETO')
    let moving: ReturnType<typeof f.send> | undefined
    try {
      await entered
      moving = f.send(
        'appointments/' + booked.json().id,
        { date: '2032-03-01', time: '10:00', mode: 'online', revision: 1 },
        'a',
        'PUT',
      )
      let timer: NodeJS.Timeout | undefined
      try {
        const result = await Promise.race([
          moving,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(Error('Agenda não concluiu antes de liberar GET da primeira conciliação')),
              3000,
            )
          }),
        ])
        assert.equal(result.statusCode, 200, result.body)
        assert.equal(result.json().revision, 2)
      } finally {
        clearTimeout(timer)
      }
    } finally {
      release()
      await Promise.allSettled([enrolling, moving])
    }
    assert.equal((await enrolling).statusCode, 201)
    assert.equal(f.fake.control.subscriptions, 1)
  },
)

for (const method of ['BOLETO', 'CREDIT_CARD'] as const) {
  test(
    'A: recuperação de assinatura ou checkout não bloqueia remarcação por leitura lenta · ' +
      method,
    { timeout: 15000 },
    async (t) => {
      const f = await setup(t)
      assert.equal(
        (
          await f.send(
            'availability',
            {
              days: [1, 2, 3, 4, 5, 6, 7],
              starts_at: '08:00',
              ends_at: '20:00',
              duration: '50',
              fee: '120',
            },
            'a',
            'PUT',
          )
        ).statusCode,
        200,
      )
      const patient = (
        await f.db.query(
          "INSERT INTO patients(psychologist_id,name,email,frequency,portal_password) VALUES($1,'Pessoa','p@example.test','single','x') RETURNING id",
          [f.a.psychologist_id],
        )
      ).rows[0].id
      const booked = await f.send('appointments', {
        date: '2032-03-01',
        time: '09:00',
        mode: 'online',
        patient_id: patient,
      })
      assert.equal(booked.statusCode, 201, booked.body)
      if (method === 'BOLETO') f.fake.control.loseSubscription = true
      assert.equal((await f.buy(method)).statusCode, 202)
      f.fake.control.loseSubscription = false
      if (method === 'CREDIT_CARD') await f.fake.complete((await f.info()).checkout!)
      let arrived!: () => void, release!: () => void
      const entered = new Promise<void>((r) => (arrived = r)),
        barrier = new Promise<void>((r) => (release = r))
      if (method === 'BOLETO') {
        const find = f.p.find
        f.p.find = async (plan) => {
          arrived()
          await barrier
          return find(plan)
        }
      } else {
        const read = f.p.checkoutPayments
        f.p.checkoutPayments = async (id) => {
          arrived()
          await barrier
          return read(id)
        }
      }
      const recovery = f.send('subscription/sync', {})
      let moving: ReturnType<typeof f.send> | undefined
      try {
        await entered
        moving = f.send(
          'appointments/' + booked.json().id,
          { date: '2032-03-01', time: '10:00', mode: 'online', revision: 1 },
          'a',
          'PUT',
        )
        let timer: NodeJS.Timeout | undefined
        try {
          const result = await Promise.race([
            moving,
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(Error('Agenda não concluiu antes de liberar GET de recuperação')),
                3000,
              )
            }),
          ])
          assert.equal(result.statusCode, 200, result.body)
          assert.equal(result.json().revision, 2)
        } finally {
          clearTimeout(timer)
        }
      } finally {
        release()
        await Promise.allSettled([recovery, moving])
      }
      assert.equal((await recovery).json().confirmed, true)
      assert.equal(f.fake.control.subscriptions, 1)
      assert.equal((await f.info()).phase, 'linked')
    },
  )
}

test(
  'A: webhook autenticado durante pré-leitura do checkout invalida snapshot anterior',
  { timeout: 15000 },
  async (t) => {
    const f = await setup(t)
    assert.equal((await f.buy('CREDIT_CARD')).statusCode, 202)
    const checkout = (await f.info()).checkout!
    const invoice = await f.fake.complete(checkout)
    const read = f.p.checkoutPayments
    let arrived!: () => void, release!: () => void
    const entered = new Promise<void>((r) => (arrived = r)),
      barrier = new Promise<void>((r) => (release = r))
    f.p.checkoutPayments = async (id) => {
      arrived()
      await barrier
      return read(id)
    }
    const first = f.send('subscription/sync', {})
    try {
      await entered
      const event = await f.event('checkout_preflight_race', 'CHECKOUT_PAID', {
        checkout: { id: checkout, customer: invoice.customer },
      })
      assert.equal(event.statusCode, 200, event.body)
    } finally {
      release()
      await first
    }
    assert.equal((await first).json().confirmed, false)
    assert.equal((await f.info()).phase, 'confirming')
    f.p.checkoutPayments = read
    assert.equal(await f.sync(), true)
    assert.equal((await f.info()).phase, 'linked')
    assert.equal(f.fake.control.subscriptions, 1)
    assert.equal((await f.db.query('SELECT FROM checkout_events')).rowCount, 1)
    assert.equal((await f.db.query('SELECT FROM platform_conversions')).rowCount, 0)
  },
)

for (const kind of ['subscribe', 'deactivate', 'deactivate-timeout', 'cancelCheckout'] as const)
  test('A: agenda independente durante chamada lenta ' + kind, { timeout: 15000 }, async (t) => {
    const f = await setup(t)
    assert.equal(
      (
        await f.send(
          'availability',
          {
            days: [1, 2, 3, 4, 5, 6, 7],
            starts_at: '08:00',
            ends_at: '20:00',
            duration: '50',
            fee: '120',
          },
          'a',
          'PUT',
        )
      ).statusCode,
      200,
    )
    const patient = (
      await f.db.query(
        "INSERT INTO patients(psychologist_id,name,email,frequency,portal_password) VALUES($1,'Pessoa','p@example.test','single','x') RETURNING id",
        [f.a.psychologist_id],
      )
    ).rows[0].id
    const booked = await f.send('appointments', {
      date: '2032-03-01',
      time: '09:00',
      mode: 'online',
      patient_id: patient,
    })
    assert.equal(booked.statusCode, 201, booked.body)
    if (kind !== 'subscribe') {
      assert.equal(
        (await f.buy(kind === 'cancelCheckout' ? 'CREDIT_CARD' : 'BOLETO')).statusCode,
        kind === 'cancelCheckout' ? 202 : 201,
      )
    }
    const membership = await f.info()
    let arrived!: () => void, release!: () => void
    const entered = new Promise<void>((r) => (arrived = r)),
      barrier = new Promise<void>((r) => (release = r))
    if (kind === 'subscribe') {
      const orig = f.p.subscribe
      f.p.subscribe = async (plan) => {
        arrived()
        await barrier
        return orig(plan)
      }
    } else if (kind === 'deactivate' || kind === 'deactivate-timeout') {
      const orig = f.p.deactivate
      f.p.deactivate = async (id) => {
        arrived()
        await barrier
        const result = await orig(id)
        if (kind === 'deactivate-timeout') throw Error('Timeout após inativação')
        return result
      }
    } else {
      const orig = f.p.cancelCheckout
      f.p.cancelCheckout = async (id, ref) => {
        arrived()
        await barrier
        return orig(id, ref)
      }
    }
    const ongoing = kind === 'subscribe' ? f.buy('BOLETO') : f.stop(membership)
    let moving: ReturnType<typeof f.send> | undefined
    try {
      await entered
      moving = f.send(
        'appointments/' + booked.json().id,
        { date: '2032-03-01', time: '10:00', mode: 'online', revision: 1 },
        'a',
        'PUT',
      )
      let timer: NodeJS.Timeout | undefined
      try {
        const result = await Promise.race([
          moving,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(Error('Agenda não concluiu antes de liberar ' + kind)),
              3000,
            )
          }),
        ])
        assert.equal(result.statusCode, 200, result.body)
        assert.equal(result.json().revision, 2)
      } finally {
        clearTimeout(timer)
      }
    } finally {
      release()
      await Promise.allSettled([ongoing, moving])
    }
    assert.equal((await ongoing).statusCode, kind === 'subscribe' ? 201 : 200)
  })

test('Aviso de conta conserva associação do destinatário e instrumento ao contrato autorizado',async t=>{
 const f=await setup(t)
 assert.equal((await f.buy('BOLETO')).statusCode,201)
 const {rows:[contract]}=await f.db.query("SELECT reference,psychologist_id,subscription_id FROM platform_subscriptions WHERE psychologist_id=$1",[f.a.psychologist_id])
 const {rows:[invoice]}=await f.db.query('SELECT payment_id,due,cents FROM platform_invoices WHERE subscription_id=$1',[contract.subscription_id])
 const {rows:[other]}=await f.db.query("SELECT id FROM accounts WHERE email='b@example.test'")
 const insert=(recipient:string)=>f.db.query("INSERT INTO account_notices(organization_id,recipient,reference,event,payment_id,due,cents,delivered_at) VALUES($1,$2,$3,'late',$4,$5,$6,clock_timestamp())",[contract.psychologist_id,recipient,contract.reference,invoice.payment_id,invoice.due,invoice.cents])
 await assert.rejects(insert(other.id),{code:'23514'})
 await insert(f.a.id)
 await assert.rejects(f.db.query("UPDATE account_notices SET recipient=$1 WHERE recipient=$2 AND event='late'",[other.id,f.a.id]),{code:'23514'})
 await f.db.query("UPDATE account_notices SET read_at=clock_timestamp() WHERE recipient=$1 AND event='late'",[f.a.id])
 assert.equal((await f.db.query("SELECT FROM account_notices WHERE recipient=$1 AND event='late' AND read_at IS NOT NULL",[f.a.id])).rowCount,1)
 await assert.rejects(f.db.query("UPDATE platform_initial_invoices SET payment_id=payment_id WHERE reference=$1",[contract.reference]),{code:'23514'})
})
