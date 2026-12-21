import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { randomBytes } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, seedOffice, seedMember, seedSession } from './fixture.ts'
import { initialize } from '../server/db.ts'
import { currentTrialNotice, type SignupSettings } from '../server/signup.ts'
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
  const patient = { name: 'Pessoa', email: 'p@example.test', frequency: 'Avulsa', fee: '' }
  const id = (await call('patients', owner, patient)).json().id
  await call(
    'availability',
    owner,
    { days: [1], starts_at: '09:00', ends_at: '12:00', duration: '50', fee: '100' },
    'PUT',
  )
  const input = { patient_id: id, date: '2032-03-01', time: '09:00', mode: 'Online' }
  const booking = await call('appointments', owner, input)
  assert.equal(booking.statusCode, 201, booking.body)
  await call('patients/' + id + '/invite', owner, {})
  await call('portal/activate', '', {
    token: await letter('patient_invite'),
    password,
    confirmation: password,
  })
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
  assert.equal((await call('me', owner)).json().billing_blocked, false)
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
          if (offline) throw new Error('Falha simulada')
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
