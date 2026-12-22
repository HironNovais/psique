import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, seedOffice, seedMember, seedSession } from './fixture.ts'
import { initialize } from '../server/db.ts'
import { NotPublished, type Delivery } from '../server/mail.ts'
import { fakePlatform } from './platform-fake.ts'
import { tokenHash } from '../server/auth.ts'
import { syncBilling } from '../server/billing.ts'

async function setup(t: TestContext, delivery?: (d: Delivery) => Delivery) {
  let day = '2032-01-01'
  const clock = () => new Date(day + 'T12:00Z'),
    at = (date: string) => {
      day = date
    }
  const fake = fakePlatform(),
    p = fake.provider
  const { db, app, admin, mail, outbox } = await fixture(t, false, clock, null, p, undefined, {
    delivery,
  })
  const a = await seedOffice(db, 'a@example.test', '11/1001'),
    b = await seedOffice(db, 'b@example.test', '11/1002')
  await seedSession(db, 'a', a.id)
  await seedSession(db, 'b', b.id)
  const call = (
    path: string,
    data?: object,
    user = 'a',
    method: 'PUT' | 'POST' | 'GET' = data ? 'POST' : 'GET',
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
    (await call('admin/price', { version: 0, amount: '90', reason: 'Preço de teste' }, root, 'PUT'))
      .statusCode,
    200,
  )
  async function trial() {
    await db.query(
      "INSERT INTO signup_requests(id,email,requested_at,expires_at,verified_at) VALUES($1,'a@example.test',$2,$2,$2)",
      [a.id, clock()],
    )
    await db.query(
      `INSERT INTO organization_trials(organization_id,account_id,request_id,document_tag,started_at,ends_at,days,notice_days,consent_version)
 VALUES($1,$2,$2,'local',$3,$3::timestamptz+interval '30 days',30,ARRAY[7,3,0],'test')`,
      [a.psychologist_id, a.id, clock()],
    )
    await db.query(
      "INSERT INTO trial_events SELECT organization_id,n,ends_at-n*interval '24 hours' FROM organization_trials CROSS JOIN unnest(notice_days) n",
    )
  }
  const feed = async (user = 'a') => {
    const res = await call('notifications', undefined, user)
    assert.equal(res.statusCode, 200, res.body)
    return res.json<{
      unread: number
      items: { id: string; category: string; read: string | null; text: string; subject: string }[]
    }>()
  }
  const read = (id: string, user = 'a') => call('notifications/read', { id }, user)
  const jobs = async () =>
    (
      await db.query(
        "SELECT id,state,attempts,published_at FROM mail_outbox WHERE kind='account_notice' ORDER BY created_at,id",
      )
    ).rows
  const letters = async () =>
    Promise.all(
      (await readdir(outbox))
        .filter((f) => f.endsWith('.json'))
        .map(async (file) => {
          const path = join(outbox, file)
          assert.equal((await stat(path)).mode & 0o777, 0o600)
          const data = await readFile(path, 'utf8')
          assert.doesNotMatch(
            data,
            /https?:|pay_|sub_test|cpf|patient|senha|token|psychologist_id|session|invoice/i,
          )
          return JSON.parse(data)
        }),
    )
  const sync = async (expected = true) =>
    assert.equal((await call('subscription/sync', {})).json().confirmed, expected)
  const order = async () => {
    const res = await call('subscription/order', {
      due: day,
      method: 'PIX',
      version: 1,
      cents: 9000,
      document: '12345678909',
      payer_name: 'Pagador Exemplo',
      payer_email: 'pagador@example.test',
      consent: 'monthly-v1',
    })
    assert.equal(res.statusCode, 201, res.body)
    const list = fake.invoices.get('sub_test1')!
    list[0].status = 'RECEIVED'
    await sync()
    return list
  }
  return {
    a,
    b,
    db,
    app,
    p,
    clock,
    at,
    trial,
    call,
    root,
    mail,
    read,
    feed,
    jobs,
    letters,
    order,
    sync,
  }
}

test('Etapas da avaliação, leitura por titular, isolamento e descarte após conversão', async (t) => {
  const { a, db, app, trial, at, call, root, mail, read, feed, jobs, letters, order } =
    await setup(t)
  await trial()
  at('2032-01-23')
  assert.equal((await feed()).unread, 0)
  at('2032-01-24')
  await Promise.all([mail.notices(), mail.notices(), feed()])
  const first = (await feed()).items[0]
  assert.equal((await jobs()).length, 1)
  assert.equal((await jobs())[0].published_at, null)
  assert.equal((await feed('b')).unread, 0)
  assert.equal((await read(first.id, 'b')).statusCode, 404)
  assert.equal((await call('notifications?organization_id=' + a.psychologist_id)).statusCode, 400)
  assert.equal((await call('notifications', undefined, root)).statusCode, 403)
  for (const role of ['professional', 'manager', 'secretary'] as const) {
    const u = await seedMember(
      db,
      a.psychologist_id,
      role,
      role + '@example.test',
      'senha-ficticia',
    )
    await seedSession(db, role, u.id)
    assert.equal((await call('notifications', undefined, role)).statusCode, 403)
    assert.equal((await read(first.id, role)).statusCode, 403)
  }
  await db.query(
    `WITH p AS (INSERT INTO patients(psychologist_id,name,email,frequency,portal_password)
 VALUES($1,'Pessoa','p@example.test','weekly','hash') RETURNING id)
 INSERT INTO patient_sessions SELECT $2,$1,id,0,0,now()+interval '1 hour' FROM p`,
    [a.psychologist_id, tokenHash('portal')],
  )
  assert.equal(
    (await app.inject({ url: '/api/notifications', cookies: { psique_patient: 'portal' } }))
      .statusCode,
    401,
  )
  await Promise.all([read(first.id), read(first.id)])
  assert.equal((await feed()).unread, 0)
  at('2032-01-28')
  await mail.notices()
  assert.equal((await feed()).unread, 1)
  await db.query("UPDATE accounts SET email='novo@example.test' WHERE id=$1", [a.id])
  await Promise.all([mail.run(), mail.run(), mail.run()])
  assert.deepEqual(
    (await jobs()).map((j) => j.state),
    ['discarded', 'sent'],
  )
  assert.equal((await letters())[0].email, 'novo@example.test')
  assert.equal((await letters())[0].path, '/painel/assinatura')
  at('2032-01-31')
  await mail.notices()
  assert.equal((await feed()).items.length, 3)
  const list = await order()
  await mail.notices()
  while (await mail.run()) {}
  const msgs = await letters()
  assert.ok(msgs.some((n) => n.subject === 'Assinatura confirmada'))
  assert.ok(!msgs.some((n) => n.subject === 'Avaliação encerrada'))
  list[0].status = 'REFUNDED'
  await call('subscription/sync', {})
  assert.equal(await mail.notices(), 0)
  assert.equal((await feed()).items.filter((i) => i.category === 'trial').length, 3)
})

test('Retomada sem avalanche, rollback de fila, recusa segura e falha ambígua sem reenvio', async (t) => {
  let attempts = 0
  const { db, mail, trial, at, feed, jobs, letters } = await setup(t, (local) => ({
    publish: async (id, letter) => {
      if (++attempts === 1) throw new NotPublished()
      await local.publish(id, letter)
      throw new Error('Resultado perdido')
    },
  }))
  await trial()
  at('2032-02-01')
  await db.query(
    "ALTER TABLE mail_outbox ADD CONSTRAINT refuse_notice CHECK(kind<>'account_notice')",
  )
  await assert.rejects(mail.notices())
  assert.equal((await db.query('SELECT FROM account_notices')).rowCount, 0)
  await db.query('ALTER TABLE mail_outbox DROP CONSTRAINT refuse_notice')
  await Promise.all([mail.notices(), mail.notices()])
  assert.equal((await feed()).items.length, 1)
  assert.equal((await feed()).items[0].subject, 'Avaliação encerrada')
  await mail.run()
  assert.equal((await jobs())[0].state, 'pending')
  await db.query("UPDATE mail_outbox SET retry_at='-infinity'")
  await Promise.all([mail.run(), mail.run()])
  assert.equal((await jobs())[0].state, 'uncertain')
  assert.equal((await jobs())[0].published_at, null)
  assert.equal(await mail.run(), false)
  assert.equal(attempts, 2)
  assert.equal((await letters()).length, 1)
})

test('Publicação local idempotente e revogação entre a fila e a entrega', async (t) => {
  let first = true
  const { a, db, mail, trial, at, jobs, letters } = await setup(t, (local) => ({
    ...local,
    publish: async (id, l) => {
      await local.publish(id, l)
      if (first) {
        first = false
        throw new Error('Após gravar')
      }
    },
  }))
  await trial()
  at('2032-01-24')
  await mail.notices()
  await mail.run()
  assert.equal((await jobs())[0].state, 'uncertain')
  await db.query("UPDATE mail_outbox SET retry_at='-infinity'")
  await Promise.all([mail.run(), mail.run()])
  assert.ok((await jobs())[0].published_at)
  at('2032-01-28')
  await mail.notices()
  await assert.rejects(
    db.query('UPDATE memberships SET active=false WHERE account_id=$1', [a.id]),
    /titularidade/,
  )
  await db.query('UPDATE accounts SET active=false WHERE id=$1', [a.id])
  await db.query('UPDATE accounts SET active=true WHERE id=$1', [a.id])
  await mail.run()
  assert.equal((await jobs())[1].state, 'discarded')
  assert.equal((await letters()).length, 1)
})

test('Conciliação, vencimento, atraso, acesso restrito, baixa real e encerramento', async (t) => {
  const { at, call, feed, order, sync, db, p, clock, app, mail, letters } = await setup(t)
  const bills = await order()
  const bill = { ...bills[0], id: 'pay_feb', status: 'PENDING', dueDate: '2032-02-01' }
  bills.push(bill)
  const categories = async () => (await feed()).items.map((n) => n.category)
  at('2032-01-29')
  await Promise.all([sync(), sync()])
  assert.equal((await categories()).filter((v) => v === 'soon').length, 1)
  at('2032-02-01')
  await sync()
  assert.ok((await categories()).includes('due'))
  at('2032-02-10')
  bill.status = 'OVERDUE'
  await sync()
  assert.equal((await call('me')).json().billing_blocked, true)
  assert.equal((await categories()).filter((v) => v === 'late').length, 1)
  const event = () =>
    app.inject({
      method: 'POST',
      url: '/api/webhooks/asaas/platform',
      headers: { 'asaas-access-token': p.webhook },
      payload: {
        event: 'PAYMENT_RECEIVED',
        id: 'duplicate',
        payment: { ...bill, status: 'RECEIVED' },
      },
    })
  await Promise.all([event(), event()])
  await syncBilling(db, p, clock)
  assert.ok(!(await categories()).includes('settled'))
  bill.status = 'RECEIVED'
  await Promise.all([sync(), sync()])
  assert.equal((await categories()).filter((v) => v === 'settled').length, 1)
  assert.equal((await call('me')).json().billing_blocked, false)
  const state = (await call('subscription')).json().accounts[0]
  assert.equal(
    (
      await call('subscription/cancel', {
        ticket: state.ticket,
        kind: 'subscription',
        until: state.paid_until,
        balance: state.balance,
        cutoff: '2032-02-10',
        consent: 'stop-v1',
      })
    ).statusCode,
    200,
  )
  assert.equal((await categories()).filter((v) => v === 'ended').length, 1)
  while (await mail.run()) {}
  assert.deepEqual((await letters()).map((n) => n.subject).sort(), [
    'Mensalidade regularizada',
    'Renovação encerrada',
  ])
})

test('Ajustes compartilham leitura e entrega com a central. Aceite ou retirada invalidam a proposta', async (t) => {
  const { order, db, root, mail, call, at, read, feed, letters, jobs } = await setup(t)
  await order()
  at('2032-01-02')
  const plan = await call(
    'admin/price/schedule',
    { version: 1, amount: '110', reason: 'Atualização de teste', starts: '2032-02-01' },
    root,
  )
  assert.equal(plan.statusCode, 200)
  const price = (await feed()).items.find((n) => n.category === 'price')!
  assert.match(price.text, /90,00.*110,00/)
  await read(price.id)
  const account = async () => (await call('subscription')).json()
  assert.ok((await account()).notices[0].read_at)
  const a = (await account()).accounts[0],
    f = a.adjustment
  assert.equal(
    (
      await call('subscription/accept-price', {
        ticket: a.ticket,
        version: f.version,
        cents: f.cents,
        old_cents: f.old_cents,
        first_due: f.first_due,
        starts: f.starts,
        terms: 'adjust-v1',
      })
    ).statusCode,
    200,
  )
  await mail.run(price.id)
  assert.equal((await jobs()).find((j) => j.id === price.id).state, 'discarded')
  assert.equal(
    (await call('admin/price/withdraw', { version: 2, reason: 'Retirada do teste' }, root))
      .statusCode,
    200,
  )
  const withdrawal = (await account()).notices.find(
    (n: { event: string }) => n.event === 'withdrawn',
  )
  await call('subscription/read-notice', { id: withdrawal.id })
  await initialize(db)
  await initialize(db)
  const notices = (await feed()).items.filter((n) => n.category === 'price')
  assert.equal(notices.length, 2)
  assert.ok(notices.every((n) => n.read))
  await mail.run(withdrawal.id)
  assert.equal((await letters())[0].subject, 'Reajuste cancelado')
  assert.equal((await jobs()).filter((j) => j.id === withdrawal.id).length, 1)
})

test('Worker pula organização em conciliação e não publica cópia antiga ou fatura ausente', async (t) => {
  const { a, db, at, trial, mail, order, jobs, feed, sync, letters } = await setup(t)
  await trial()
  at('2032-01-31')
  const tx = await db.connect()
  try {
    await tx.query('BEGIN')
    await tx.query('SELECT FROM organizations WHERE id=$1 FOR NO KEY UPDATE', [a.psychologist_id])
    assert.equal(await mail.notices(), 0)
  } finally {
    await tx.query('ROLLBACK')
    tx.release()
  }
  assert.equal(await mail.notices(), 1)
  at('2032-02-03')
  await mail.run()
  assert.equal((await jobs())[0].state, 'discarded')
  assert.equal((await feed()).unread, 1)
  const bills = await order()
  const bill = { ...bills[0], id: 'pay_mar', status: 'PENDING', dueDate: '2032-03-03' }
  bills.push(bill)
  at('2032-03-01')
  await sync()
  assert.ok((await feed()).items.some((n) => n.category === 'soon'))
  bills.pop()
  await sync(false)
  while (await mail.run()) {}
  assert.equal((await letters()).length, 0)
  at('2032-03-04')
  bill.status = 'OVERDUE'
  bills.push(bill)
  await sync()
  assert.ok((await feed()).items.some((n) => n.category === 'late'))
  bill.status = 'CHARGEBACK_DISPUTE'
  await sync()
  while (await mail.run()) {}
  assert.equal((await letters()).length, 0)
  assert.ok(!(await feed()).items.some((n) => n.category === 'settled'))
  assert.ok((await jobs()).every((j) => j.state === 'discarded'))
})

test('Aviso financeiro em transporte lento não bloqueia agenda no mesmo consultório nem em outro', async(t)=>{
 let arrive!:()=>void,release!:()=>void
 const entered=new Promise<void>(r=>arrive=r), gate=new Promise<void>(r=>release=r)
 const f=await setup(t,d=>({...d,channel:'zeptomail',idempotent:true,route:'a'.repeat(64),publish:async()=>{arrive();await gate;return {requestId:'ficticio'}}}))
 await f.trial()
 f.at('2032-01-24')
 await f.mail.notices()
 const [job]=await f.jobs()
 const weekday=new Date('2032-01-24T12:00Z').getUTCDay()||7
 const patients=[]
 for(const [u,office] of [['a',f.a],['b',f.b]] as const){
  const avail=await f.call('availability',{days:[weekday],starts_at:'08:00',ends_at:'20:00',duration:'50',fee:'120'},u,'PUT')
  assert.equal(avail.statusCode,200,avail.body)
  patients.push((await f.db.query("INSERT INTO patients(psychologist_id,name,email,frequency,portal_password) VALUES($1,'Paciente fictício','p@example.test','single','fixture') RETURNING id",[office.psychologist_id])).rows[0].id)
 }
 const sent=f.mail.run(job.id)
 let calls:Promise<unknown>[]=[]
 try {
  await Promise.race([entered,new Promise((_,reject)=>setTimeout(()=>reject(Error('Transporte não iniciou')),1500))])
  calls=patients.map((id,i)=>f.call('appointments',{date:'2032-01-24',time:'10:00',mode:'online',patient_id:id},i===0?'a':'b').then(r=>assert.equal(r.statusCode,201,r.body)))
  await Promise.race([Promise.all(calls),new Promise((_,reject)=>setTimeout(()=>reject(Error('Agenda bloqueada enquanto o transporte aguarda')),1000))])
 } finally {
  release()
  await Promise.allSettled([sent,...calls])
 }
 assert.equal((await f.jobs())[0].state,'accepted')
 assert.equal((await f.db.query('SELECT count(*)::int n FROM appointments')).rows[0].n,2)
})

test('Aviso ocupado pela conciliação espera sem descartar ou contar tentativa de envio',async(t)=>{
 let requests=0
 const f=await setup(t,d=>({...d,channel:'zeptomail',idempotent:true,route:'a'.repeat(64),publish:async()=>{requests++;return {requestId:'ficticio'}}}))
 await f.trial()
 f.at('2032-01-24')
 await f.mail.notices()
 const [j]=await f.jobs()
 const tx=await f.db.connect()
 try{
  await tx.query("SELECT pg_advisory_lock(hashtextextended('psique:sync:A:'||$1::text,0))",[f.a.psychologist_id])
  await f.mail.run(j.id)
  assert.equal(requests,0)
  assert.equal((await f.jobs())[0].state,'pending')
  assert.equal((await f.jobs())[0].attempts,0)
 } finally {
  await tx.query("SELECT pg_advisory_unlock(hashtextextended('psique:sync:A:'||$1::text,0))",[f.a.psychologist_id])
  tx.release()
 }
 f.at('2032-01-25')
 await f.mail.run(j.id)
 assert.equal(requests,1)
 assert.equal((await f.jobs())[0].state,'accepted')
})
