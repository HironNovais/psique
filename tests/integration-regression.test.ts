import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { fixture, seedOffice, seedSession } from './fixture.ts'
import { fakeReceiver, invoices } from './receiver-fake.ts'
import { fakeCalendar } from './google-fake.ts'
import { fakePlatform } from './platform-fake.ts'
import { runCalendarJob } from '../server/calendar.ts'
import { reconcile } from '../server/billing.ts'

function gate() {
  let release!: () => void
  let reached!: () => void
  const arrived = new Promise<void>((resolve) => (reached = resolve))
  const blocked = new Promise<void>((resolve) => (release = resolve))
  return {
    arrived,
    release,
    async park() {
      reached()
      await blocked
    },
  }
}

// O prazo é apenas de segurança: o requisito é concluir antes de liberar
// o provedor fictício, não atingir um tempo de resposta de produção.
async function watchdog<T>(work: Promise<T>, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), 5000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

const now = new Date('2032-03-01T11:00:00Z')
const clock = () => now
type Method = 'GET' | 'POST' | 'PUT'
type Settings = NonNullable<Parameters<typeof fixture>[6]> & {
  google?: Parameters<typeof fixture>[3]
  platform?: Parameters<typeof fixture>[4]
}

async function model(t: TestContext, settings: Settings = {}) {
  const f = await fixture(
    t,
    false,
    clock,
    settings.google ?? null,
    settings.platform ?? null,
    undefined,
    settings,
  )
  const call = (
    path: string,
    token: string,
    payload?: object,
    method: Method = payload ? 'POST' : 'GET',
  ) =>
    f.app.inject({
      url: '/api/' + path,
      method,
      headers: { 'x-psique': '1' },
      cookies: { psique: token },
      payload,
    })

  const offices = await Promise.all(
    (['a', 'b'] as const).map(async (token) => {
      const office = await seedOffice(
        f.db,
        token + '@example.test',
        token === 'a' ? '11/12' : '11/13',
      )
      await seedSession(f.db, token, office.id)
      const availability = await call(
        'availability',
        token,
        { days: [1], starts_at: '08:00', ends_at: '20:00', duration: '50', fee: '120' },
        'PUT',
      )
      assert.equal(availability.statusCode, 200, availability.body)
      const patients = await f.db.query<{ id: string }>(
        `INSERT INTO patients(psychologist_id,name,email,frequency,portal_password)
         VALUES($1,'Pessoa','p@example.test','single','x'),($1,'Pessoa 2','p2@example.test','single','x')
         RETURNING id`,
        [office.psychologist_id],
      )
      return { ...office, token, patients: patients.rows.map((row) => row.id) }
    }),
  )

  const book = (office: number, time = '09:00', patient = 0) =>
    call('appointments', offices[office].token, {
      date: '2032-03-01',
      time,
      mode: 'online',
      patient_id: offices[office].patients[patient],
    })
  const connectGoogle = async () => {
    const start = await call('google/start', 'a', {})
    assert.equal(start.statusCode, 200, start.body)
    return Object.fromEntries(new URL(start.json().url, 'https://example.test').searchParams)
  }
  return { ...f, call, offices, book, connectGoogle }
}

async function checkAgenda<T>(
  f: Awaited<ReturnType<typeof model>>,
  g: ReturnType<typeof gate>,
  operation: Promise<T>,
  appointment?: string,
) {
  function early(): never {
    throw new Error('A integração terminou antes de atingir a barreira fictícia.')
  }
  let writes: Promise<unknown>[] = []
  try {
    await watchdog(
      Promise.race([g.arrived, operation.then(early)]),
      'A integração não alcançou o provedor fictício.',
    )
    writes = [
      f.book(0, '12:00', 1).then((r) => assert.equal(r.statusCode, 201, r.body)),
      f.book(1, '12:00', 1).then((r) => assert.equal(r.statusCode, 201, r.body)),
    ]
    if (appointment)
      writes.push(
        f
          .call(
            'appointments/' + appointment,
            'a',
            { date: '2032-03-01', time: '10:00', mode: 'online', revision: 1 },
            'PUT',
          )
          .then((r) => {
            assert.equal(r.statusCode, 200, r.body)
            assert.equal(r.json().revision, 2)
          }),
      )
    await watchdog(
      Promise.all(writes),
      'A agenda não concluiu enquanto a integração estava suspensa.',
    )
  } finally {
    g.release()
    await Promise.allSettled([operation, ...writes])
  }
  return operation
}

test('Asaas B: timeout de conciliação não impede nova reserva nem remarcação da consulta vinculada', async (t) => {
  const fake = fakeReceiver()
  invoices(fake)
  const f = await model(t, { platform: fake.platform, receiver: fake.receiver })
  const connect = await f.call('receiver/connect', 'a', {
    key: fake.issue(randomUUID()),
    version: 0,
    mode: 'sandbox',
    consent: 'dedicated',
    document: '12.abc.345/01de-35',
  })
  assert.equal(connect.statusCode, 200, connect.body)
  const hook = await f.call('receiver/webhook', 'a', { version: 1, mode: 'sandbox' })
  assert.equal(hook.statusCode, 200, hook.body)
  const ap = await f.book(0)
  assert.equal(ap.statusCode, 201, ap.body)
  const created = await f.call('receiver/charges', 'a', {
    appointment_id: ap.json().id,
    patient_id: f.offices[0].patients[0],
    revision: 1,
    amount: '157,40',
    due: '2032-03-01',
    method: 'pix',
    payer: 'Pagador Teste',
    document: '12.abc.345/01de-35',
    version: 1,
    environment: 'sandbox',
    consent: 'issue-and-share-v1',
    contact_revision: 1,
  })
  assert.equal(created.statusCode, 201, created.body)
  const list = await f.call('charges', 'a')
  assert.equal(list.statusCode, 200, list.body)
  const id = list.json().items[0].id
  const original = fake.receiver.http
  const g = gate()
  let reads = 0
  fake.receiver.http = async (url, init) => {
    if (new URL(String(url)).pathname.includes('/payments/pay_')) {
      reads++
      await g.park()
      throw new DOMException('Tempo esgotado no transporte fictício.', 'TimeoutError')
    }
    return original(url, init)
  }
  const result = await checkAgenda(
    f,
    g,
    f.call('receiver/charges/' + id + '/reconcile', 'a', {}),
    ap.json().id,
  )
  assert.equal(result.statusCode, 202, result.body)
  assert.equal(result.json().pending, true)
  assert.equal(reads, 1)
})

test('Google OAuth: troca lenta de código não impede agendar', async (t) => {
  const fake = fakeCalendar()
  const f = await model(t, { google: fake.config })
  const state = await f.connectGoogle()
  const g = gate()
  const original = fake.config.provider.exchange
  fake.config.provider.exchange = async (...args) => {
    await g.park()
    return original(...args)
  }
  const result = await checkAgenda(f, g, f.call('google/callback', 'a', state))
  assert.equal(result.statusCode, 200, result.body)
  assert.equal(result.json().connected, true)
  assert.equal(fake.control.exchanges, 1)
})

test('Google Calendar: indisponibilidade do worker não impede agendar', async (t) => {
  const fake = fakeCalendar()
  const f = await model(t, { google: fake.config })
  const oauth = await f.call('google/callback', 'a', await f.connectGoogle())
  assert.equal(oauth.statusCode, 200, oauth.body)
  const booking = await f.book(0)
  assert.equal(booking.statusCode, 201, booking.body)
  const g = gate()
  fake.control.create = async () => {
    await g.park()
    throw new Error('Calendar fictício indisponível.')
  }
  assert.equal(await checkAgenda(f, g, runCalendarJob(f.db, fake.config, now)), true)
  const {
    rows: [event],
  } = await f.db.query(
    'SELECT state,attempts,meet_url FROM calendar_events WHERE appointment_id=$1',
    [booking.json().id],
  )
  assert.deepEqual(event, { state: 'queued', attempts: 1, meet_url: null })
})

test('Zoho: lembrete com timeout não impede agendar e mantém envio incerto', async (t) => {
  const g = gate()
  const f = await model(t, {
    minutes: 60,
    delivery: () => ({
      channel: 'zeptomail',
      idempotent: true,
      route: randomBytes(32).toString('hex'),
      publish: async () => {
        await g.park()
        throw new DOMException('Tempo esgotado no transporte fictício.', 'TimeoutError')
      },
    }),
  })
  const booking = await f.book(0)
  assert.equal(booking.statusCode, 201, booking.body)
  assert.equal(await f.mail.reminders(), 1)
  const {
    rows: [job],
  } = await f.db.query(
    "SELECT id FROM mail_outbox WHERE kind='session_reminder' AND psychologist_id=$1",
    [f.offices[0].psychologist_id],
  )
  assert.ok(job)
  assert.equal(await checkAgenda(f, g, f.mail.run(job.id)), true)
  const {
    rows: [delivery],
  } = await f.db.query('SELECT state,attempts,published_at FROM mail_outbox WHERE id=$1', [job.id])
  assert.deepEqual(delivery, { state: 'uncertain', attempts: 1, published_at: null })
})

test('Asaas A: timeout da conciliação usual não impede agendar nem muda o extrato', async (t) => {
  const { provider } = fakePlatform()
  const f = await model(t, { platform: provider })
  const org = f.offices[0].psychologist_id
  const cents = 12000
  const due = '2032-03-12'
  const customer = await provider.customer(org, 'Teste', '12345678909')
  const id = await provider.subscribe({ customer, reference: org, cents, due, method: 'PIX' })
  await f.db.query(
    "INSERT INTO platform_subscriptions(psychologist_id,reference,environment,phase,customer_id,subscription_id,cents,first_due) VALUES($1,$2,'sandbox','linked',$3,$4,$5,$6)",
    [org, org, customer, id, cents, due],
  )
  const sync = () => reconcile(f.db, provider, org, 'manual', () => '2032-03-01', undefined, clock)
  assert.equal(await sync(), true)
  const list = () =>
    f.db.query('SELECT payment_id,status,cents FROM platform_invoices WHERE subscription_id=$1', [
      id,
    ])
  const before = (await list()).rows
  const g = gate()
  provider.get = async () => {
    await g.park()
    throw new DOMException('Tempo esgotado no transporte fictício.', 'TimeoutError')
  }
  assert.equal(await checkAgenda(f, g, sync()), false)
  assert.deepEqual((await list()).rows, before)
})
