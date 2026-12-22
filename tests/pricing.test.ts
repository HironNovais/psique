import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, seedOffice, seedSession } from './fixture.ts'
import { fakePlatform } from './platform-fake.ts'
import { asaas, Refused } from '../server/asaas.ts'
import { initialize } from '../server/db.ts'
import type { Finance } from '../contracts.ts'

async function setup(t: TestContext, anchor = '20', febStatus = 'RECEIVED') {
  let day = '2032-01-' + anchor
  const fake = fakePlatform(),
    p = fake.provider
  const clock = () => new Date(day + 'T12:00Z')
  const { db, app, admin } = await fixture(t, false, clock, null, p)
  const a = await seedOffice(db, 'a@example.test', '11/1010')
  const b = await seedOffice(db, 'b@example.test', '11/2020')
  await seedSession(db, 'a', a.id)
  await seedSession(db, 'b', b.id)
  const call = (
    path: string,
    data?: object,
    user = 'a',
    method: 'PUT' | 'POST' | 'GET' | 'PATCH' = data ? 'POST' : 'GET',
  ) =>
    app.inject({
      url: '/api/' + path,
      method,
      payload: data,
      cookies: { psique: user },
      headers: { 'x-psique': '1' },
    })
  const root = (await call('login', admin, '')).cookies[0].value
  assert.equal(
    (await call('admin/price', { version: 0, amount: '90', reason: 'Preço base' }, root, 'PUT'))
      .statusCode,
    200,
  )
  const buy = (user: string, version = 1, cents = 9000) =>
    call(
      'subscription/order',
      {
        due: day,
        version,
        cents,
        document: '12345678909',
        method: 'PIX',
        payer_name: 'Pagador Exemplo',
        payer_email: 'pagador@example.test',
        consent: 'monthly-v1',
      },
      user,
    )
  assert.equal((await buy('a')).statusCode, 201)
  const list = fake.invoices.get('sub_test1')!,
    sub = fake.subscriptions.get('sub_test1')!
  const sync = async (user = 'a') => (await call('subscription/sync', {}, user)).json().confirmed
  const info = async (user = 'a'): Promise<Finance> => {
    const r = await call('subscription', undefined, user)
    assert.equal(r.statusCode, 200, r.body)
    return r.json()
  }
  const acct = async () => (await info()).accounts[0]
  const schedule = (extra = {}, user = root) =>
    call(
      'admin/price/schedule',
      { version: 1, amount: '110', reason: 'Reajuste anual', starts: '2032-03-15', ...extra },
      user,
    )
  const withdraw = (version = 2) =>
    call('admin/price/withdraw', { version, reason: 'Revisar programação' }, root)
  const accept = async (extra = {}, user = 'a') => {
    const m = await acct()
    const f = m.adjustment!
    return call(
      'subscription/accept-price',
      {
        ticket: m.ticket,
        version: f.version,
        cents: f.cents,
        old_cents: f.old_cents,
        first_due: f.first_due,
        starts: f.starts,
        terms: 'adjust-v1',
        ...extra,
      },
      user,
    )
  }
  const stop = async () => {
    const m = await acct()
    return call('subscription/cancel', {
      ticket: m.ticket,
      kind: 'subscription',
      until: m.paid_until,
      balance: m.balance,
      cutoff: day,
      consent: 'stop-v1',
    })
  }
  const add = (id: string, date: string, status = 'PENDING', value = 9000) => {
    const item = { ...list[0], id: 'pay_' + id, dueDate: date, status, value }
    list.push(item)
    return item
  }
  list[0].status = 'CONFIRMED'
  add('feb', anchor === '31' ? '2032-02-29' : '2032-02-' + anchor, febStatus)
  sub.nextDueDate = '2032-04-' + (anchor === '31' ? '30' : anchor)
  assert.ok(await sync())
  const at = (d: string) => {
    day = d
  }
  return {
    a,
    clock,
    db,
    p,
    root,
    sub,
    list,
    call,
    buy,
    info,
    acct,
    schedule,
    withdraw,
    accept,
    stop,
    sync,
    add,
    at,
  }
}

test('Reajuste global, antecedência, avisos por titular, aceite, cancelamento e histórico imutável', async (t) => {
  const { db, root, schedule, withdraw, accept, call, at, info, acct, buy, sync, sub } =
    await setup(t)
  assert.equal((await schedule({}, 'a')).statusCode, 403)
  assert.equal((await schedule({ amount: '0' })).statusCode, 400)
  assert.equal((await schedule({ starts: '2032-01-01' })).statusCode, 409)
  assert.equal((await schedule({ starts: '2032-02-01' })).statusCode, 409)
  assert.deepEqual(
    (await Promise.all([schedule(), schedule()])).map((r) => r.statusCode).sort(),
    [200, 409],
  )
  assert.equal((await info()).notices.length, 0)
  assert.equal((await info(root)).history![0].notice, 30)
  at('2032-02-14')
  await Promise.all([info(), info()])
  const notice = (await info()).notices[0]
  assert.ok(notice)
  assert.equal((await info()).notices.length, 1)
  assert.equal((await info('b')).notices.length, 0)
  assert.equal((await call('subscription/read-notice', { id: notice.id }, 'b')).statusCode, 404)
  assert.equal((await call('subscription/read-notice', { id: notice.id })).statusCode, 200)
  assert.ok((await info()).notices[0].read_at)
  at('2032-02-21')
  assert.equal((await info()).notices.length, 2)
  assert.equal((await accept({}, 'b')).statusCode, 409)
  assert.equal((await accept({ old_cents: 1 })).statusCode, 409)
  assert.equal((await accept()).statusCode, 200)
  assert.equal((await withdraw()).statusCode, 200)
  assert.equal((await withdraw()).statusCode, 409)
  assert.equal((await acct()).adjustment, null)
  assert.ok((await info()).notices.some((n) => n.event === 'withdrawn'))
  assert.equal((await schedule({ notice: '10', cadence: '3' })).json().version, 3)
  at('2032-03-14')
  assert.equal((await call('signup')).json().price.version, 1)
  at('2032-03-15')
  assert.equal((await withdraw(3)).statusCode, 409)
  assert.equal((await call('signup')).json().price.version, 3)
  assert.equal((await buy('b')).statusCode, 409)
  assert.equal((await buy('b', 3, 11000)).statusCode, 201)
  assert.ok(await sync())
  assert.equal(sub.value, 9000)
  await assert.rejects(db.query('DELETE FROM platform_acceptances'))
  await assert.rejects(db.query('DELETE FROM platform_withdrawals'))
  await initialize(db)
  assert.equal((await acct()).adjustment?.version, 3)
})

test('15/03, dívida anterior, parcela de 20/03 gerada, futura liquidada, atraso e encerramento', async (t) => {
  const { db, p, root, sub, schedule, accept, at, info, acct, sync, stop, add, list } = await setup(t,'20','OVERDUE')
  const overdue = list.find(i=>i.id==='pay_feb')!
  const due = add('mar', '2032-03-20')
  const prepaid = add('may', '2032-05-20', 'RECEIVED')
  await schedule()
  at('2032-03-01')
  assert.equal((await acct()).adjustment?.first_due, '2032-03-20')
  for (const r of await Promise.all([accept(), accept()])) assert.equal(r.statusCode, 200, r.body)
  assert.equal((await db.query('SELECT FROM platform_acceptances')).rowCount, 1)
  assert.ok(await sync())
  assert.equal(sub.value, 9000)
  at('2032-03-15')
  let puts = 0
  const original = p.updatePayment
  p.updatePayment = async (i, c) => {
    puts++
    await original(i, c)
    throw Error('Resposta perdida')
  }
  await Promise.all([sync(), sync()])
  assert.equal((await acct()).adjustment?.stage, 'processed')
  assert.equal(puts, 1)
  assert.equal(sub.value, 11000)
  assert.equal(due.value, 11000)
  assert.equal(overdue.value, 9000)
  assert.equal(prepaid.value, 9000)
  assert.equal((await info(root)).mrr, 11000)
  assert.equal((await acct()).paid_until, '2032-06-20')
  assert.equal((await acct()).grace_until, '2032-02-27')
  at('2032-03-20')
  assert.equal((await acct()).billing_blocked, true)
  overdue.status = 'RECEIVED'
  due.status = 'RECEIVED'
  const next = add('apr', '2032-04-20', 'PENDING', 11000)
  assert.ok(await sync())
  assert.equal((await acct()).billing_blocked, false)
  assert.equal((await db.query('SELECT FROM platform_periods')).rowCount, 4)
  assert.equal((await stop()).statusCode, 200)
  assert.ok(next.deleted)
  assert.equal(prepaid.deleted, undefined)
  assert.equal((await acct()).paid_until, '2032-06-20')
  assert.equal((await info(root)).mrr, 0)
})

test('Aceite tardio não muda o ciclo já iniciado. Conciliação de resposta ambígua sem segundo PUT', async (t) => {
  const { sub, p, add, schedule, accept, at, sync, acct } = await setup(t)
  const mar = add('mar', '2032-03-20', 'OVERDUE')
  const apr = add('apr', '2032-04-20')
  await schedule()
  at('2032-03-21')
  assert.ok(await sync())
  assert.equal((await acct()).adjustment?.first_due, '2032-04-20')
  assert.equal((await accept({ first_due: '2032-03-20' })).statusCode, 409)
  assert.equal((await accept()).statusCode, 200)
  let writes = 0
  p.updateSubscription = async () => {
    writes++
    throw Error('Incerto')
  }
  assert.equal(await sync(), false)
  assert.equal(await sync(), false)
  assert.equal(writes, 1)
  assert.equal((await acct()).adjustment?.stage, 'review')
  sub.value = apr.value = 11000
  assert.ok(await sync())
  assert.equal((await acct()).adjustment?.stage, 'processed')
  assert.equal(mar.value, 9000)
})

test('Âncora 31 e pagamento entre as leituras impedem a alteração da fatura', async (t) => {
  const { p, add, schedule, accept, at, acct, sync } = await setup(t, '31')
  const mar = add('mar', '2032-03-31')
  await schedule()
  at('2032-03-15')
  assert.equal((await acct()).adjustment?.first_due, '2032-03-31')
  await accept()
  const get = p.payment
  let n = 0,
    writes = 0
  p.payment = async (id) => {
    if (++n === 2) mar.status = 'CONFIRMED'
    return get(id)
  }
  p.updatePayment = async () => {
    writes++
  }
  assert.ok(await sync())
  assert.equal(writes, 0)
  assert.equal(mar.value, 9000)
  assert.equal((await acct()).paid_until, '2032-04-30')
})

test('Recusa, divergência de vencimento, reprocessamento e cancelamento concorrente', async (t) => {
  const { p, sub, add, schedule, accept, at, acct, sync, stop } = await setup(t)
  const mar = add('mar', '2032-03-20')
  mar.originalDueDate = '2032-03-19'
  await schedule()
  at('2032-03-15')
  await accept()
  assert.equal(await sync(), false)
  assert.equal(sub.value, 9000)
  mar.originalDueDate = mar.dueDate
  let count = 0
  p.updateSubscription = async () => {
    count++
    throw new Refused()
  }
  assert.equal(await sync(), false)
  assert.equal((await acct()).adjustment?.stage, 'failed')
  await Promise.all([stop(), sync()])
  assert.equal(count, 1)
  assert.equal((await acct()).stopping, 'stopped')
  assert.equal(mar.deleted, true)
})

test('PUT Asaas isolado por assinatura e cobrança preserva o meio e o vencimento', async () => {
  const calls: unknown[] = []
  const s = {
    id: 'sub_a',
    customer: 'cus_b',
    cycle: 'MONTHLY',
    billingType: 'PIX',
    status: 'ACTIVE',
    value: 110,
  }
  const i = {
    id: 'pay_a',
    customer: 'cus_b',
    subscription: 'sub_a',
    value: 110,
    billingType: 'PIX',
    dueDate: '2032-03-20',
    status: 'PENDING',
  }
  const p = asaas('sandbox', 'local', 'fake', async (url, opt) => {
    calls.push([url, opt?.method, JSON.parse(String(opt?.body))])
    return Response.json(String(url).includes('subscriptions') ? s : i)
  })
  await p.updateSubscription(s.id, 11000)
  await p.updatePayment({ ...i, value: 9000 }, 11000)
  assert.deepEqual(calls, [
    [
      'https://api-sandbox.asaas.com/v3/subscriptions/sub_a',
      'PUT',
      { value: 110, updatePendingPayments: false },
    ],
    [
      'https://api-sandbox.asaas.com/v3/payments/pay_a',
      'PUT',
      { value: 110, billingType: 'PIX', dueDate: i.dueDate },
    ],
  ])
})

test('A primeira competência já quitada fica fora da proposta e a carência usa o valor novo', async (t) => {
  const { list, sub, add, at, acct, sync, accept, schedule, db } = await setup(t)
  await schedule()
  const mar = add('mar', '2032-03-20', 'CONFIRMED')
  at('2032-03-10')
  assert.ok(await sync())
  assert.equal((await acct()).adjustment?.first_due, '2032-04-20')
  assert.equal((await accept()).statusCode, 200)
  at('2032-03-15')
  assert.ok(await sync())
  assert.equal(sub.value, 11000)
  assert.equal(mar.value, 9000)
  await initialize(db)
  list[0].status = 'REFUNDED'
  add('apr', '2032-04-20', 'OVERDUE', 11000)
  at('2032-04-21')
  assert.ok(await sync())
  assert.equal((await acct()).billing_blocked, false)
  assert.equal((await acct()).grace_until, '2032-04-27')
  at('2032-04-28')
  assert.equal((await acct()).billing_blocked, true)
})

test('Recorrência atualizada com uma fatura incerta oculta o link até a releitura e preserva a âncora', async (t) => {
  const { p, add, at, acct, sync, accept, schedule } = await setup(t)
  const mar = add('mar', '2032-03-20')
  await schedule()
  at('2032-03-15')
  await accept()
  let calls = 0
  p.updatePayment = async () => {
    calls++
    throw Error('Falha após envio')
  }
  assert.equal(await sync(), false)
  const m = await acct()
  assert.equal(m.adjustment?.stage, 'review')
  assert.equal(m.invoices[0].payable, false)
  assert.equal(m.invoices[0].state, 'review')
  assert.equal(await sync(), false)
  mar.value = 11000
  assert.ok(await sync())
  assert.equal((await acct()).invoices[0].payable, true)
  assert.equal(calls, 1)
})

test('A: agenda independente durante PUT de reajuste lento', { timeout: 15000 }, async (t) => {
  const f = await setup(t)
  assert.equal(
    (
      await f.call(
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
  const booked = await f.call('appointments', {
    date: '2032-04-01',
    time: '09:00',
    mode: 'online',
    patient_id: patient,
  })
  assert.equal(booked.statusCode, 201, booked.body)
  f.add('mar', '2032-03-20')
  await f.schedule()
  f.at('2032-03-15')
  assert.equal((await f.accept()).statusCode, 200)
  const original = f.p.updateSubscription
  let arrived!: () => void, release!: () => void
  const entered = new Promise<void>((r) => (arrived = r)),
    barrier = new Promise<void>((r) => (release = r))
  f.p.updateSubscription = async (id, cents) => {
    arrived()
    await barrier
    return original(id, cents)
  }
  const ongoing = f.sync()
  let moving: ReturnType<typeof f.call> | undefined
  try {
    await entered
    moving = f.call(
      'appointments/' + booked.json().id,
      { date: '2032-04-01', time: '10:00', mode: 'online', revision: 1 },
      'a',
      'PUT',
    )
    let timer: NodeJS.Timeout | undefined
    try {
      const result = await Promise.race([
        moving,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(Error('Agenda não concluiu antes de liberar PUT reajuste')),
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
  assert.equal(await ongoing, true)
})

test(
  'A: suspensão administrativa se serializa com PUT reservado de reajuste',
  { timeout: 15000 },
  async (t) => {
    const f = await setup(t)
    f.add('mar', '2032-03-20')
    await f.schedule()
    f.at('2032-03-15')
    assert.equal((await f.accept()).statusCode, 200)
    const original = f.p.updateSubscription
    let arrived!: () => void, release!: () => void
    const entered = new Promise<void>((r) => (arrived = r)),
      barrier = new Promise<void>((r) => (release = r))
    let writes = 0
    f.p.updateSubscription = async (id, cents) => {
      writes++
      arrived()
      await barrier
      return original(id, cents)
    }
    const ongoing = f.sync()
    let suspension: ReturnType<typeof f.call> | undefined
    try {
      await entered
      suspension = f.call(
        'admin/psychologists/' + f.a.psychologist_id,
        { active: false },
        f.root,
        'PATCH',
      )
      const result = await Promise.race([
        suspension.then(() => true),
        new Promise<false>((r) => setTimeout(() => r(false), 500)),
      ])
      assert.equal(result, false, 'Suspensão não deve passar à frente de PUT já reservado')
    } finally {
      release()
      await Promise.allSettled([ongoing, suspension])
    }
    assert.equal(await ongoing, true)
    assert.equal((await suspension!).statusCode, 200)
    assert.equal(writes, 1)
    assert.deepEqual(
      (await f.db.query('SELECT active FROM organizations WHERE id=$1', [f.a.psychologist_id]))
        .rows,
      [{ active: false }],
    )
  },
)
