import assert from 'node:assert/strict'
import { NotPublished } from '../server/mail.ts'
import test, { type TestContext } from 'node:test'
import { randomBytes } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, seedOffice, seedMember, seedSession } from './fixture.ts'
import { initialize } from '../server/db.ts'
import { currentTrialNotice, type SignupSettings } from '../server/signup.ts'
import { Refused } from '../server/asaas.ts'
import { fakePlatform } from './platform-fake.ts'

const day = 86400000
const secret = () => randomBytes(20).toString('hex')
const address = 'dona@example.test'
const cpf = '12345678909',
  cnpj = '11222333000181'
const details = {
  name: 'Pessoa Exemplo',
  organization: 'Consultório Central',
  document: cpf,
  activity: 'psychology',
  crp: '11/908',
  consent: 'yes',
  days: 30,
}
async function setup(t: TestContext, signup?: SignupSettings) {
  let now = Date.parse('2032-01-30T11:00Z')
  const provider = fakePlatform()
  const { db, admin, app, outbox } = await fixture(
    t,
    false,
    () => new Date(now),
    null,
    provider.provider,
    undefined,
    { signup },
  )
  const password = secret()
  const call = (
    url: string,
    cookie = '',
    payload?: object,
    method: 'POST' | 'GET' | 'PUT' | 'PATCH' = payload ? 'POST' : 'GET',
  ) =>
    app.inject({
      method,
      url: '/api/' + url,
      payload,
      cookies: { [url.startsWith('portal/') ? 'psique_patient' : 'psique']: cookie },
      headers: { 'x-psique': '1' },
    })
  const seen = new Set<string>()
  async function letter(kind = 'signup') {
    const files = (await readdir(outbox)).filter((name) => !seen.has(name))
    assert.equal(files.length, 1)
    seen.add(files[0])
    const path = join(outbox, files[0])
    assert.equal((await stat(path)).mode & 0o777, 0o600)
    const message = await readFile(path, 'utf8')
    assert.ok(!message.includes(cpf) && !message.includes(cnpj))
    const item = JSON.parse(message)
    assert.equal(item.type, kind)
    return item.path.split('#')[1] as string
  }
  async function request(email = address) {
    const result = await call('signup/request', '', { email })
    assert.equal(result.statusCode, 202, result.body)
    assert.deepEqual(result.json(), { received: true })
  }
  async function issue(email = address) {
    await request(email)
    return letter()
  }
  const check = (token: string) => call('signup/check', '', { token })
  const activate = (token: string, changes: object = {}) =>
    call('signup/activate', '', { token, password, confirmation: password, ...details, ...changes })
  const login = async (email = address, pass = password) => {
    const res = await call('login', '', { email, password: pass })
    assert.equal(res.statusCode, 200, res.body)
    return res.cookies[0].value
  }
  const count = async (table: string) => (await db.query('SELECT FROM ' + table)).rowCount
  return {
    db,
    admin,
    call,
    provider,
    app,
    password,
    request,
    issue,
    letter,
    check,
    activate,
    login,
    count,
    advance: (n: number) => {
      now += n
    },
    clock: () => now,
  }
}

test('Cadastro por link, limite de reenvio, expiração e uso único, erro transacional e reaplicação', async (t) => {
  const { db, call, request, letter, issue, check, activate, login, count, advance, clock } =
    await setup(t)
  await Promise.all([request(), request(' DONA@example.test ')])
  const old = await letter()
  assert.equal(await count('signup_requests'), 1)
  assert.equal(await count('organizations'), 0)
  assert.equal(await count('accounts'), 1)
  advance(60000)
  const replacement = await issue()
  assert.equal((await check(old)).statusCode, 400)
  assert.equal((await check(replacement)).json().email, address)
  advance(day)
  assert.equal((await check(replacement)).statusCode, 400)
  const token = await issue()
  for (const change of [
    { document: '00000000000' },
    { role: 'admin' },
    { email: 'troca@example.test' },
    { activity: 'other' },
    { crp: undefined },
    { consent: undefined },
  ])
    assert.equal((await activate(token, change)).statusCode, 400)
  assert.equal((await call('team/invites/check', '', { token })).statusCode, 400)
  await db.query('ALTER TABLE trial_events ADD CONSTRAINT inject_failure CHECK(false)')
  assert.equal((await activate(token)).statusCode, 500)
  assert.equal(await count('organizations'), 0)
  assert.equal(await count('accounts'), 1)
  assert.equal((await check(token)).statusCode, 200)
  await db.query('ALTER TABLE trial_events DROP CONSTRAINT inject_failure')
  advance(90000)
  const both = await Promise.all([activate(token), activate(token)])
  assert.deepEqual(both.map((r) => r.statusCode).sort(), [200, 400])
  assert.equal(await count('organizations'), 1)
  assert.equal(await count('organization_trials'), 1)
  const trial = (await db.query('SELECT * FROM organization_trials')).rows[0]
  assert.equal(+trial.started_at, clock())
  assert.equal(+trial.ends_at, clock() + 30 * day)
  assert.match(trial.document_tag, /^[0-9a-f]{64}$/)
  assert.ok(!JSON.stringify(trial).includes(cpf))
  assert.equal(
    (await db.query("SELECT FROM accounts WHERE role='member' AND email_verified_at IS NOT NULL"))
      .rowCount,
    1,
  )
  const owner = await login()
  assert.equal((await call('me', owner)).json().membership_role, 'owner')
  assert.equal((await call('admin/signup-reviews', owner)).statusCode, 403)
  await initialize(db)
  assert.deepEqual((await db.query('SELECT * FROM organization_trials')).rows[0], trial)
  assert.deepEqual(
    (await db.query('SELECT days_before,due_at FROM trial_events ORDER BY due_at')).rows.map(
      (r) => [r.days_before, +r.due_at],
    ),
    [7, 3, 0].map((n) => [n, clock() + (30 - n) * day]),
  )
  await db.query("UPDATE signup_key SET fingerprint='wrong'")
  assert.equal((await call('signup/request', '', { email: address })).statusCode, 503)
})

test('Documento simultâneo só concede uma avaliação. Decisão exclusiva do administrador exige novo aceite sem gratuidade', async (t) => {
  const { db, admin, call, issue, activate, login, count, advance } = await setup(t)
  const other = 'outra@example.test'
  const credentials = { activity: 'other', crp: undefined, document: cnpj }
  const one = await issue(),
    two = await issue(other)
  const results = await Promise.all([
    activate(one, credentials),
    activate(two, { ...credentials, document: '11.222.333/0001-81' }),
  ])
  assert.deepEqual(results.map((r) => r.json().result).sort(), ['activated', 'review'])
  assert.equal(await count('organizations'), 1)
  const root = await login(admin.email, admin.password)
  const resource = 'admin/signup-reviews'
  const list = await call(resource, root)
  assert.doesNotMatch(list.body, /document_tag|11222333000181|token_hash|password/)
  const [pending] = list.json()
  assert.equal(pending.reason, 'document')
  const decide = (actor: string) =>
    call(resource + '/' + pending.id, actor, { decision: 'without_trial' })
  const enrolled = await login(pending.email === other ? address : other)
  assert.equal((await decide(enrolled)).statusCode, 403)
  const decisions = await Promise.all([decide(root), decide(root)])
  assert.deepEqual(decisions.map((r) => r.statusCode).sort(), [200, 409])
  advance(61000)
  assert.equal(
    (await activate(await issue(pending.email), { ...credentials, without_trial: 'yes' })).json()
      .result,
    'activated',
  )
  const second = (await call('me', await login(pending.email))).json()
  assert.equal(second.trial.days, 0)
  assert.equal(second.billing_blocked, true)
  assert.notEqual(second.organization_id, (await call('me', enrolled)).json().organization_id)
  assert.equal((await db.query('SELECT FROM organization_trials WHERE days>0')).rowCount, 1)
  assert.equal(
    (await db.query('SELECT FROM signup_reviews WHERE decided_by IS NOT NULL')).rowCount,
    1,
  )
  assert.equal(await count('trial_events'), 3)
})

test('Cadastro não captura titular, equipe, convite, Super Admin ou CRP de outro consultório', async (t) => {
  const { db, admin, call, issue, letter, activate, login, count } = await setup(t)
  const office = await seedOffice(db, 'titular@example.test', '11/0908')
  const member = await seedMember(
    db,
    office.psychologist_id,
    'secretary',
    'equipe@example.test',
    secret(),
  )
  const cookie = secret()
  await seedSession(db, cookie, office.id)
  const invited = 'convite@example.test'
  await call('team/invites', cookie, { name: 'Secretaria', email: invited, role: 'secretary' })
  const invite = await letter('team_invite')
  for (const email of [admin.email, 'titular@example.test', member.email, invited, address]) {
    const result = await activate(await issue(email))
    assert.deepEqual(result.json(), { result: 'review' })
  }
  assert.equal((await call('team/invites/check', '', { token: invite })).statusCode, 200)
  assert.equal(
    (await call('me', await login(member.email, member.password))).json().organization_id,
    office.psychologist_id,
  )
  assert.equal(await count('organizations'), 1)
  assert.equal(await count('organization_trials'), 0)
  const root = await login(admin.email, admin.password)
  const reviews = (await call('admin/signup-reviews', root)).json()
  assert.deepEqual(reviews.map((r: { reason: string }) => r.reason).sort(), [
    'identity',
    'identity',
    'identity',
    'invite',
    'registry',
  ])
  assert.equal(
    (await call('admin/signup-reviews/' + reviews[0].id, root, { decision: 'without_trial' }))
      .statusCode,
    409,
  )
  assert.equal(
    (await call('admin/signup-reviews/' + reviews[0].id, root, { decision: 'closed' })).statusCode,
    200,
  )
})

test('Término exato sem carência. Portal e agenda existente preservados, legado e dívidas independentes', async (t) => {
  const { db, admin, call, issue, activate, letter, login, advance, password } = await setup(t)
  assert.equal((await activate(await issue())).json().result, 'activated')
  const owner = await login()
  const org = (await call('me', owner)).json().organization_id
  const root = await login(admin.email, admin.password)
  assert.equal(
    (
      await call('admin/subscriptions/' + org, root, {
        document: cpf,
        due: '2032-03-02',
        amount: '90',
      })
    ).statusCode,
    409,
  )
  const patient = { name: 'Pessoa', email: 'p@example.test', frequency: 'single', fee: '' }
  const id = (await call('patients', owner, patient)).json().id
  await call(
    'availability',
    owner,
    { days: [1], starts_at: '09:00', ends_at: '12:00', duration: '50', fee: '100' },
    'PUT',
  )
  const input = { patient_id: id, date: '2032-03-01', time: '09:00', mode: 'online' }
  await call('patients/' + id + '/invite', owner, { expected_email: patient.email })
  await call('portal/activate', '', {
    token: await letter('patient_invite'),
    password,
    confirmation: password,
  })
  const booking = await call('appointments', owner, input)
  assert.equal(booking.statusCode, 201, booking.body)
  const patientLogin = await call('portal/login', '', {
    email: patient.email,
    password,
    psychologist_id: org,
  })
  const portal = patientLogin.cookies[0].value
  const legacy = await seedOffice(db, 'legado@example.test', '02/44')
  const lead = { name: 'Contato', email: 'l@example.test', psychologist_id: org }
  advance(30 * day - 1)
  assert.equal((await call('leads', '', lead)).statusCode, 201)
  const tx = await db.connect()
  try {
    await tx.query('BEGIN')
    await tx.query('SELECT FROM organizations WHERE id=$1 FOR UPDATE', [org])
    const pending = call('patients', owner, { ...patient, email: 'outra@example.test' }).then(
      (r) => r.statusCode,
    )
    let waiting = false
    for (let i = 0; !waiting && i < 120; i++) {
      waiting = !!(
        await tx.query(
          'SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))',
        )
      ).rowCount
      if (!waiting) await new Promise((done) => setTimeout(done, 10))
    }
    advance(1)
    await tx.query('COMMIT')
    assert.ok(waiting)
    assert.equal(await pending, 403)
  } finally {
    await tx.query('ROLLBACK')
    tx.release()
  }
  assert.equal((await call('leads', '', lead)).statusCode, 409)
  assert.equal(
    (await call('leads', '', { ...lead, psychologist_id: legacy.psychologist_id })).statusCode,
    201,
  )
  assert.equal((await call('professionals')).json().length, 1)
  assert.equal((await call('portal/professionals')).json().length, 2)
  assert.equal((await call('me', owner)).json().trial.state, 'expired')
  assert.equal((await call('subscription', owner)).json().accounts[0].billing_blocked, true)
  assert.equal((await call('appointments', owner, { ...input, time: '10:00' })).statusCode, 403)
  assert.equal((await call('patients', owner)).json().length, 1)
  assert.equal((await call('portal/me', portal)).statusCode, 200)
  assert.equal(
    (
      await call(
        'appointments/' + booking.json().id,
        owner,
        { status: 'cancelled', revision: booking.json().revision },
        'PATCH',
      )
    ).statusCode,
    200,
  )
  await db.query(
    "INSERT INTO platform_subscriptions(psychologist_id,environment,customer_id,subscription_id,cents,first_due,phase,status) VALUES($1,'sandbox','cus_1','sub_1',10000,'2032-02-29','linked','ACTIVE')",
    [org],
  )
  assert.equal((await call('me', owner)).json().billing_blocked, true)
  await db.query(
    "INSERT INTO platform_invoices(psychologist_id,payment_id,subscription_id,cents,due,status) VALUES($1,'pay_1','sub_1',10000,'2032-02-29','RECEIVED')",
    [org],
  )
  // Uma fatura avulsa, sem o aceite e a conciliação, não libera o teste.
  assert.equal((await call('me', owner)).json().billing_blocked, true)
  await initialize(db)
  assert.equal((await call('me', owner)).json().billing_blocked, true)
  await db.query('UPDATE organizations SET billing_blocked=true WHERE id=$1', [org])
  assert.equal((await call('me', owner)).json().billing_blocked, true)
  await db.query('UPDATE organizations SET active=false WHERE id=$1', [org])
  assert.equal((await call('me', owner)).statusCode, 401)
  assert.equal((await call('portal/me', portal)).statusCode, 401)
})

test('Configuração de prazo e avisos persistida. Corrida com CRPs equivalentes não gera segunda avaliação', async (t) => {
  const { db, call, issue, activate, clock, advance, count } = await setup(t, {
    TRIAL_DAYS: '10',
    TRIAL_NOTICE_DAYS: '3,7,3,11',
    SIGNUP_HOURS: '1',
  })
  const old = await issue()
  advance(3600000)
  assert.equal((await call('signup/check', '', { token: old })).statusCode, 400)
  const a = await issue(),
    b = await issue('outra@example.test')
  assert.equal((await activate(a)).statusCode, 409)
  const results = await Promise.all([
    activate(a, { days: 10 }),
    activate(b, { days: 10, crp: '11/0908', document: cnpj }),
  ])
  assert.deepEqual(results.map((r) => r.json().result).sort(), ['activated', 'review'])
  assert.equal(await count('trial_events'), 3)
  const trial = (await db.query('SELECT * FROM organization_trials')).rows[0]
  assert.deepEqual(trial.notice_days, [7, 3, 0])
  assert.equal(trial.days, 10)
  const at = (days: number) =>
    currentTrialNotice(db, trial.organization_id, new Date(clock() + days * day))
  assert.equal(await at(2), undefined)
  assert.equal((await at(3)).days_before, 7)
  assert.equal((await at(7)).days_before, 3)
  assert.equal((await at(10)).days_before, 0)
  await db.query('UPDATE organizations SET active=false')
  assert.equal(await at(10), undefined)
})

test('Fila do cadastro descarta link substituído após falha. O limite diário não revoga o último link válido', async (t) => {
  let now = Date.parse('2032-01-01T12:00Z')
  let offline = true
  const { db, app, mail, outbox } = await fixture(
    t,
    false,
    () => new Date(now),
    null,
    null,
    undefined,
    {
      delivery: (local) => ({
        publish: async (id, letter) => {
          if (offline) throw new NotPublished()
          return local.publish(id, letter)
        },
      }),
    },
  )
  const call = (path: string, payload: object) =>
    app.inject({
      url: '/api/signup/' + path,
      method: 'POST',
      headers: { 'x-psique': '1' },
      payload,
    })
  for (let n = 0; n < 6; n++) {
    assert.deepEqual((await call('request', { email: address })).json(), { received: true })
    now += 60000
  }
  assert.equal((await db.query('SELECT FROM signup_requests')).rowCount, 5)
  assert.deepEqual(await readdir(outbox), [])
  offline = false
  await db.query("UPDATE mail_outbox SET retry_at='-infinity'")
  await Promise.all(Array.from({ length: 6 }, () => mail.run()))
  assert.equal((await db.query("SELECT FROM mail_outbox WHERE state='discarded'")).rowCount, 4)
  const files = await readdir(outbox)
  assert.equal(files.length, 1)
  const { path } = JSON.parse(await readFile(join(outbox, files[0]), 'utf8'))
  assert.equal((await call('check', { token: path.split('#')[1] })).json().email, address)
})

test('Pix durante a avaliação preserva o teste até o pagamento e não o reativa após estorno', async (t) => {
  const { db, call, advance, admin, issue, activate, login, provider: fake } = await setup(t)
  const root = await login(admin.email, admin.password)
  await activate(await issue())
  const owner = await login()
  const profile = async () => (await call('me', owner)).json()
  const start = await profile()
  await call('admin/price', root, { version: 0, amount: '89,90', reason: 'Teste Pix' }, 'PUT')
  advance(10 * day)
  const order = {
    method: 'PIX',
    document: cpf,
    version: 1,
    cents: 8990,
    due: '2032-02-09',
    payer_name: 'Pagador Exemplo',
    payer_email: 'pagador@example.test',
    consent: 'monthly-v1',
  }
  const buy = () => call('subscription/order', owner, order)
  assert.equal((await buy()).statusCode, 201)
  assert.equal((await buy()).statusCode, 409)
  assert.equal(fake.control.subscriptions, 1)
  assert.deepEqual((await profile()).trial, start.trial)
  const bill = fake.invoices.get('sub_test1')![0]
  const sync = () => call('subscription/sync', owner, {})
  assert.equal(bill.status, 'PENDING')
  assert.equal((await profile()).billing_blocked, false)
  bill.status = 'CONFIRMED'
  await sync()
  const paid = await profile()
  assert.equal(paid.trial.state, 'converted')
  assert.equal(Date.parse(paid.trial.ends_at), Date.parse('2032-02-09T11:00:00Z'))
  assert.equal(paid.billing_blocked, false)
  assert.equal((await call('subscription', owner)).json().accounts[0].converted, true)
  await sync()
  assert.equal((await db.query('SELECT FROM platform_conversions')).rowCount, 1)
  bill.status = 'REFUNDED'
  await sync()
  assert.equal((await profile()).trial.state, 'expired')
  assert.equal((await profile()).billing_blocked, true)
})

test('Preço vigente e contratação Pix no limite exato, perda de resposta, prova durável e estorno', async (t) => {
  const { db, call, advance, admin, issue, activate, login, provider: fake } = await setup(t)
  const root = await login(admin.email, admin.password)
  await activate(await issue())
  const owner = await login()
  const path = 'subscription/order'
  const contract = {
    method: 'PIX',
    document: cpf,
    version: 1,
    cents: 10990,
    due: '2032-02-29',
    payer_name: 'Pagador Exemplo',
    payer_email: 'pagador@example.test',
    consent: 'monthly-v1',
  }
  const setPrice = (version: number, amount: string, user = root) =>
    call('admin/price', user, { version, amount, reason: 'Teste de preço' }, 'PUT')
  const blocked = async () => (await call('me', owner)).json().billing_blocked
  const sync = () => call('subscription/sync', owner, {})
  assert.equal((await call('signup')).json().price, null)
  assert.equal((await setPrice(0, '10', owner)).statusCode, 403)
  assert.equal((await setPrice(0, '0')).statusCode, 400)
  const pair = await Promise.all([setPrice(0, '109,90'), setPrice(0, '109,90')])
  assert.deepEqual(pair.map((x) => x.statusCode).sort(), [200, 409], pair[0].body)
  assert.deepEqual((await call('signup')).json().price, { version: 1, cents: 10990 })
  advance(10 * day)
  assert.equal((await call(path, owner, contract)).statusCode, 409)
  advance(20 * day - 1)
  assert.equal((await call(path, owner, { ...contract, due: '2032-02-28' })).statusCode, 409)
  assert.equal(fake.control.customers, 0)
  advance(1)
  assert.equal(await blocked(), true)
  for (const extra of [
    { consent: 'no' },
    { card: 'x' },
    { document: '00000000000' },
    { organization_id: 'other' },
  ])
    assert.equal((await call(path, owner, { ...contract, ...extra })).statusCode, 400)
  for (const extra of [{ version: 2 }, { cents: 100 }, { due: '2032-03-01' }])
    assert.equal((await call(path, owner, { ...contract, ...extra })).statusCode, 409)
  fake.control.loseCustomer = true
  fake.control.loseSubscription = true
  const res = await Promise.all([call(path, owner, contract), call(path, owner, contract)])
  assert.deepEqual(res.map((r) => r.statusCode).sort(), [202, 409], res[0].body)
  const mappingBefore = (await db.query('SELECT state,customer_id FROM platform_payers')).rows
  assert.deepEqual(mappingBefore, [{ state: 'creating', customer_id: null }])
  await sync()
  assert.equal((await sync()).json().confirmed, true)
  assert.equal(fake.control.customers, 1)
  assert.equal(fake.control.subscriptions, 1)
  assert.equal(
    (await db.query("SELECT FROM platform_payers WHERE state='linked' AND customer_id IS NOT NULL"))
      .rowCount,
    1,
  )
  assert.equal(await blocked(), true)
  const bill = fake.invoices.get('sub_test1')![0]
  assert.equal(bill.billingType, 'PIX')
  const history = (await db.query('SELECT * FROM platform_orders')).rows
  assert.equal(history.length, 1)
  assert.equal(history[0].terms, 'monthly-v1')
  assert.ok(!JSON.stringify(history).includes(cpf))
  await assert.rejects(db.query('UPDATE platform_orders SET cents=20'))
  await assert.rejects(db.query('DELETE FROM platform_prices'))
  bill.status = 'RECEIVED'
  bill.value = 10989
  await sync()
  assert.equal(await blocked(), true)
  bill.value = 10990
  const original = bill.id
  bill.id = 'pay_new'
  await sync()
  assert.equal(await blocked(), true)
  bill.id = original
  // Desaparecer da listagem não prova a retirada da cobrança divergente.
  await sync()
  assert.equal(await blocked(), true)
  const disputed = { ...bill, id:'pay_new', status:'REFUNDED' }
  fake.invoices.get('sub_test1')!.push(disputed)
  // Somente a prova canônica do desfecho permite recuperar o contrato.
  await sync()
  assert.equal(await blocked(), false)
  assert.equal((await setPrice(1, '134')).statusCode, 409) // sem atalho imediato após o preço inicial
  assert.equal(
    (
      await call('admin/price/schedule', root, {
        version: 1,
        amount: '134',
        starts: '2032-04-01',
        reason: 'Teste de preço',
      })
    ).statusCode,
    200,
  )
  fake.subscriptions.get('sub_test1')!.value = 13400
  await sync()
  await initialize(db)
  assert.equal((await call('me', owner)).json().trial.state, 'converted')
  assert.equal(
    (await db.query('SELECT payment_id FROM platform_conversions')).rows[0].payment_id,
    bill.id,
  )
  assert.deepEqual((await db.query('SELECT * FROM platform_orders')).rows, history)
  const sub = fake.subscriptions.get('sub_test1')!
  sub.status = 'INACTIVE'
  await sync()
  assert.equal(await blocked(), true)
  sub.status = 'ACTIVE'
  await sync()
  assert.equal(await blocked(), false)
  bill.status = 'REFUNDED'
  bill.value = 1
  await sync()
  assert.equal(await blocked(), true)
  assert.equal((await db.query('SELECT FROM platform_conversions')).rowCount, 1)
})

test('Checkout de cartão separado da liquidação, webhooks autenticados, expiração e recuperação por referência', async (t) => {
  const { app, db, call, advance, admin, issue, activate, login, provider: fake } = await setup(t)
  const root = await login(admin.email, admin.password)
  await activate(await issue())
  const owner = await login()
  const other = await seedOffice(db, 'other@example.test', '12/992')
  await seedSession(db, 'other', other.id)
  await call('admin/price', root, { version: 0, amount: '79', reason: 'Preço de teste' }, 'PUT')
  const order = {
    version: 1,
    method: 'CREDIT_CARD',
    due: '2032-02-29',
    document: cpf,
    payer_name: 'Pagador Exemplo',
    payer_email: 'pagador@example.test',
    consent: 'monthly-v1',
    cents: 7900,
  }
  const buy = (user = owner) => call('subscription/order', user, order)
  const account = async () => (await call('subscription', owner)).json().accounts[0]
  const sync = () => call('subscription/sync', owner, {})
  advance(30 * day)
  assert.equal((await buy()).statusCode, 202)
  const id = (await account()).checkout
  assert.ok(id)
  const url = 'subscription/checkout/' + id
  assert.equal(
    (await call(url, owner)).headers.location,
    'https://sandbox.asaas.com/checkoutSession/show/' + id,
  )
  assert.equal((await call(url, 'other')).statusCode, 404)
  assert.equal((await call(url, root)).statusCode, 403)
  const post = (key: string, event: string, checkout: object, token = fake.provider.webhook) =>
    app.inject({
      url: '/api/webhooks/asaas/platform',
      method: 'POST',
      headers: { 'asaas-access-token': token },
      payload: { id: key, event, checkout },
    })
  assert.equal((await post('bad', 'CHECKOUT_PAID', { id }, 'fake')).statusCode, 401)
  await post('cross', 'CHECKOUT_PAID', { id, customer: 'cus_other' })
  assert.equal((await account()).checkout, id)
  await Promise.all([post('paid', 'CHECKOUT_PAID', { id }), post('paid', 'CHECKOUT_PAID', { id })])
  assert.equal((await db.query('SELECT FROM checkout_events')).rowCount, 1)
  await post('old', 'CHECKOUT_CREATED', { id })
  assert.equal((await call(url, owner)).statusCode, 404)
  await sync()
  assert.equal((await account()).billing_blocked, true)
  const item = await fake.complete(id)
  const read = fake.provider.checkoutPayments
  for (const change of [
    { checkoutSession: other.id },
    { customer: 'cus_other' },
    { subscription: 'sub_other' },
    { id: 'pay_wrong' },
    { value: 1 },
    { billingType: 'PIX' },
    {},
    { dueDate: '2032-03-03' },
  ]) {
    fake.provider.checkoutPayments = async () => [{ ...item, ...change, status: 'RECEIVED' }]
    await sync()
    assert.equal((await account()).billing_blocked, true)
    assert.equal((await db.query('SELECT FROM platform_invoices')).rowCount, 0)
  }
  fake.provider.checkoutPayments = read
  await sync()
  assert.equal((await account()).invoices[0].payable, false)
  assert.equal((await account()).billing_blocked, true)
  item.status = 'CONFIRMED'
  await sync()
  assert.equal((await account()).billing_blocked, false)
  assert.equal((await buy()).statusCode, 409)
  fake.control.loseCheckout = true
  assert.equal((await buy('other')).statusCode, 202)
  const lost = [...fake.sessions.keys()][1]
  const plan = fake.sessions.get(lost)!
  await post('wrong', 'CHECKOUT_PAID', {
    id: lost,
    externalReference: plan.reference,
    customer: 'cus_other',
  })
  assert.equal(
    (await db.query('SELECT FROM platform_checkouts WHERE checkout_id=$1', [lost])).rowCount,
    0,
  )
  await post('lost', 'CHECKOUT_CREATED', {
    id: lost,
    externalReference: plan.reference,
    customer: plan.customer,
    link: 'https://example.test',
  })
  assert.equal((await call('subscription/checkout/' + lost, 'other')).statusCode, 404)
  const recovered = await fake.complete(lost)
  recovered.status = 'RECEIVED'
  assert.ok((await call('subscription/sync', 'other', {})).json().confirmed)
  assert.equal((await db.query('SELECT FROM platform_conversions')).rowCount, 2)
  assert.equal(fake.sessions.size, 2)
  // A cobrança pode ser conciliada antes de chegar o evento do checkout.
  await post('after-conversion', 'CHECKOUT_PAID', { id: lost })
  await post('stale-cancel', 'CHECKOUT_CANCELED', { id: lost })
  const otherAccount = (await call('subscription', 'other')).json().accounts[0]
  assert.equal(otherAccount.checkout_state, 'PAID')
  assert.equal(otherAccount.converted, true)
  const third = await seedOffice(db, 'third@example.test', '12/993')
  await seedSession(db, 'third', third.id)
  fake.control.loseCheckout = false
  await buy('third')
  const expired = [...fake.sessions.keys()][2]
  advance(3600000)
  assert.equal((await call('subscription/checkout/' + expired, 'third')).statusCode, 404)
  await post('expire', 'CHECKOUT_EXPIRED', { id: expired })
  await post('late', 'CHECKOUT_CREATED', { id: expired })
  assert.equal((await buy('third')).statusCode, 409)
  assert.equal(fake.sessions.size, 3)
})

test('Boleto requer preço e aceite do titular. Recusa definitiva de cadastro permite novo aceite', async (t) => {
  const { db, call, admin, login, provider: fake } = await setup(t)
  const root = await login(admin.email, admin.password)
  const office = await seedOffice(db, 'titular@example.test', '12/1000')
  await seedSession(db, 'titular', office.id)
  const manager = await seedMember(
    db,
    office.psychologist_id,
    'manager',
    'gestor@example.test',
    secret(),
  )
  await seedSession(db, 'gestor', manager.id)
  const order = {
    document: cpf,
    method: 'BOLETO',
    cents: 8600,
    version: 1,
    due: '2032-01-30',
    payer_name: 'Pagador Exemplo',
    payer_email: 'pagador@example.test',
    consent: 'monthly-v1',
  }
  const buy = (user = 'titular') => call('subscription/order', user, order)
  assert.equal((await buy()).statusCode, 409)
  await call('admin/price', root, { version: 0, amount: '86', reason: 'Valor de teste' }, 'PUT')
  assert.equal((await buy('gestor')).statusCode, 403)
  assert.equal((await buy(root)).statusCode, 403)
  assert.equal(fake.control.customers, 0)
  const client = fake.provider.customer
  fake.provider.customer = async () => {
    throw new Refused()
  }
  assert.equal((await buy()).statusCode, 400)
  fake.provider.customer = client
  assert.equal((await buy()).statusCode, 201)
  assert.equal((await db.query('SELECT FROM platform_orders')).rowCount, 2)
  assert.equal(fake.sessions.size, 0)
  const account = async () => (await call('subscription', 'titular')).json().accounts[0]
  const current = await account()
  assert.equal(current.method, 'BOLETO')
  assert.equal(current.invoices[0].payable, true)
  const first = fake.invoices.get('sub_test1')![0]
  first.status = 'RECEIVED'
  await call('subscription/sync', 'titular', {})
  assert.equal((await account()).converted, true)
  fake.subscriptions.get('sub_test1')!.status = 'INACTIVE'
  fake.provider.invoices = async () => {
    throw new Error('Falha na leitura de faturas')
  }
  await call('subscription/sync', 'titular', {})
  assert.equal((await account()).converted, false)
  assert.equal((await account()).billing_blocked, true)
  assert.equal((await account()).invoices[0].state, 'paid')
})

test('Recuperação tardia de cliente não cria recorrência com vencimento passado', async (t) => {
  const { db, call, admin, login, advance, provider: fake } = await setup(t)
  const root = await login(admin.email, admin.password)
  const office = await seedOffice(db, 'teste2@example.test', '12/1010')
  await seedSession(db, 'titular', office.id)
  await call('admin/price', root, { version: 0, amount: '86', reason: 'Valor de teste' }, 'PUT')
  fake.control.loseCustomer = true
  const order = {
    document: cpf,
    method: 'CREDIT_CARD',
    cents: 8600,
    version: 1,
    due: '2032-01-30',
    payer_name: 'Pagador Exemplo',
    payer_email: 'pagador@example.test',
    consent: 'monthly-v1',
  }
  assert.equal((await call('subscription/order', 'titular', order)).statusCode, 202)
  advance(day)
  await call('subscription/sync', 'titular', {})
  assert.equal(fake.sessions.size, 0)
  assert.equal(
    (await call('subscription/order', 'titular', { ...order, due: '2032-01-31' })).statusCode,
    409,
  )
  assert.equal(fake.control.customers, 1)
})

test('CNPJ alfanumérico formatado e sem máscara produzem uma única identidade de avaliação', async (t) => {
  const { db, issue, activate } = await setup(t)
  const first = await issue()
  const second = await issue('segunda@example.test')
  assert.equal(
    (await activate(first, { document: '12.abc.345/01de-35' })).json().result,
    'activated',
  )
  assert.equal(
    (await activate(second, { document: '12ABC34501DE35', crp: '11/909' })).json().result,
    'review',
  )
  const review = (
    await db.query(
      'SELECT reason,signup_reviews.document_tag=organization_trials.document_tag AS same FROM signup_reviews CROSS JOIN organization_trials',
    )
  ).rows[0]
  assert.deepEqual(review, { reason: 'document', same: true })
})
