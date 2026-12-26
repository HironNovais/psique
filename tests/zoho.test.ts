import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID, randomBytes } from 'node:crypto'
import { readdir, readFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SMTPServer } from 'smtp-server'
import { remoteDelivery, sendSmtp } from '../server/zoho.ts'
import { type Letter, type Delivery, NotPublished, createMail } from '../server/mail.ts'
import { initialize } from '../server/db.ts'
import { fixture, seedOffice } from './fixture.ts'

const base = { MAIL_FROM: 'teste@example.test', MAIL_ORIGIN: 'https://psique.example.test' }
const api = { ...base, MAIL_TRANSPORT: 'zeptomail', ZOHO_REGION: 'eu', ZOHO_SEND_KEY: randomUUID() }
const smtp = {
  ...base,
  MAIL_TRANSPORT: 'zoho-smtp',
  ZOHO_SMTP_HOST: 'smtppro.zoho.com',
  ZOHO_SMTP_PORT: '587',
  ZOHO_SMTP_PASSWORD: randomUUID(),
}
const cpaas = {
  ...smtp,
  MAIL_TRANSPORT: 'zeptomail-smtp',
  ZOHO_SMTP_HOST: 'smtp.zeptomail.com',
  ZOHO_SMTP_PORT: '465',
}
const success = () =>
  Response.json(
    { message: 'OK', data: [{ code: 'EM_104', message: 'OK' }], request_id: 'req_001' },
    { status: 201 },
  )
const duplicate = () =>
  Response.json({ code: 'TM_7001', details: [{ code: 'SM_158' }] }, { status: 400 })
const letter: Letter = {
  type: 'patient_charge',
  path: '/portal/financeiro',
  email: 'destino@example.test',
  subject: 'Fatura no portal',
  text: 'Confira o extrato.',
  created_at: new Date(),
}
test('Transporte local por padrão, configuração fechada e mensagens limitadas às rotas do Psique', async () => {
  assert.equal(remoteDelivery({}), undefined)
  for (const change of [
    { ...api, MAIL_TRANSPORT: 'local' },
    { ...api, ZOHO_REGION: 'example.test' },
    { ...api, ZOHO_SEND_KEY: '' },
    { ...smtp, ZOHO_SMTP_PORT: '25' },
    { ...smtp, ZOHO_SMTP_HOST: 'smtp.zoho.com.fake' },
    { ...cpaas, MAIL_TRANSPORT: 'zoho-smtp' },
    { ...api, MAIL_ORIGIN: 'https://example.test@evil.test' },
    { ...api, MAIL_ORIGIN: 'http://example.test' },
    { ...api, MAIL_FROM: 'a@example.test\r\nBcc:b@example.test' },
    { ...smtp, ZOHO_SMTP_PASSWORD: 'bad\npassword' },
    { ...api, LOCAL_CHARGE_SIMULATION: 'true' },
    { ...api, NODE_TLS_REJECT_UNAUTHORIZED: '0' },
  ])
    assert.throws(() => remoteDelivery(change), /Configuração/)
  let calls = 0
  const send = remoteDelivery(api, {
    request: async () => {
      calls++
      return success()
    },
  })!
  for (const bad of [
    { email: 'a@example.test,b@example.test' },
    { subject: 'A\r\nBCC: a@example.test' },
    { path: '//example.test' },
    { path: '/portal/financeiro?key=abc' },
    { text: 'https://meet.google.com/exemplo' },
    { simulation: true },
  ])
    await assert.rejects(send.publish(randomUUID(), { ...letter, ...bad }), NotPublished)
  assert.equal(calls, 0)
  for (const response of [
    new Response(null, { status: 302 }),
    Response.json({ message: 'OK' }, { status: 201 }),
    Response.json({ code: 'TM_7001', details: [{ code: 'SM_159' }] }, { status: 400 }),
    Response.json(
      { message: 'OK', data: [{ code: 'EM_104', message: 'OK' }], request_id: letter.email },
      { status: 201 },
    ),
  ])
    await assert.rejects(
      remoteDelivery(api, { request: async () => response })!.publish(randomUUID(), letter),
      /incerto/,
    )
})
test('REST envia as nove categorias com referência estável, fragmentos privados e apenas o destino necessário', async () => {
  const logs: { url: string; init: RequestInit }[] = []
  const transport = remoteDelivery(api, {
    request: async (url, init) => {
      logs.push({ url: String(url), init: init! })
      return success()
    },
  })!
  const token = randomBytes(32).toString('hex')
  const paths: Record<Letter['type'], string> = {
    account_reset: '/redefinir#' + token,
    account_email_change: '/confirmar-email#' + token,
    patient_reset: '/portal/redefinir#' + token,
    signup: '/cadastro/confirmar#' + token,
    patient_invite: '/portal/ativar#' + token,
    team_invite: '/equipe/aceitar#' + token,
    session_reminder: '/portal/sessoes',
    patient_charge: '/portal/financeiro',
    account_notice: '/painel/assinatura',
  }
  for (const type of Object.keys(paths) as Letter['type'][]) {
    const id = randomUUID()
    await transport.publish(id, {
      ...letter,
      type,
      professional: 'Nome privado',
      path: paths[type],
    })
    const { url, init } = logs.at(-1)!
    assert.equal(url, 'https://cpaas.zoho.eu/v1.1/email')
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal)
    assert.ok(
      new Headers(init.headers).get('Authorization') === 'Zoho-enczapikey ' + api.ZOHO_SEND_KEY,
    )
    const body = JSON.parse(String(init.body))
    assert.deepEqual(body, {
      from: { address: base.MAIL_FROM },
      to: [{ email_address: { address: letter.email } }],
      subject: letter.subject,
      textbody: letter.text + '\n\n' + base.MAIL_ORIGIN + paths[type],
      track_clicks: false,
      track_opens: false,
      idempotency_key: id,
      client_reference: id,
    })
  }
})
async function queue(t: TestContext, delivery: Delivery) {
  let now = Date.parse('2032-03-10T12:00Z')
  const clock = () => new Date(now)
  const f = await fixture(t, false, clock, null, null, undefined, {
    minutes: 60,
    delivery: () => delivery,
    signup: { SIGNUP_HOURS: '72' },
  })
  const { db, app } = f
  const post = (url: string, payload: object) =>
    app.inject({ method: 'POST', url: '/api/' + url, payload, headers: { 'x-psique': '1' } })
  const enqueue = async (email = 'pessoa@example.test') => {
    const response = await post('signup/request', { email })
    assert.equal(response.statusCode, 202)
    return (
      await db.query('SELECT id FROM signup_requests WHERE email=$1 AND token_hash IS NOT NULL', [
        email,
      ])
    ).rows[0].id as string
  }
  const job = async (id: string) =>
    (await db.query('SELECT * FROM mail_outbox WHERE id=$1', [id])).rows[0]
  const crash = async (id: string) => {
    await db.query("ALTER TABLE mail_outbox ADD CONSTRAINT lose_commit CHECK(state<>'accepted')")
    await assert.rejects(f.mail.run(id), { code: '23514' })
    await db.query('ALTER TABLE mail_outbox DROP CONSTRAINT lose_commit')
    assert.equal((await job(id)).state, 'uncertain')
    assert.equal((await job(id)).published_at, null)
  }
  return {
    ...f,
    job,
    enqueue,
    post,
    clock,
    advance: (ms = 120000) => {
      now += ms
    },
    crash,
  }
}
test('REST • confirmação perdida, reserva já visível, concorrência, retorno duplicado e migração 2x', async (t) => {
  const calls: string[] = []
  let visible = false
  const delivery = remoteDelivery(api, {
    request: async (_, init) => {
      calls.push(String(init!.body))
      const row = await f.job(JSON.parse(calls.at(-1)!).client_reference)
      visible =
        row.state === 'uncertain' && row.payload_tag.length === 64 && row.attempts === calls.length
      return calls.length === 1 ? success() : duplicate()
    },
  })!
  const f = await queue(t, delivery)
  const id = await f.enqueue()
  assert.equal(calls.length, 0)
  await f.crash(id)
  assert.ok(visible)
  const before = await f.job(id)
  await initialize(f.db)
  await initialize(f.db)
  assert.deepEqual(await f.job(id), before)
  assert.equal(await f.mail.run(), false)
  f.advance()
  assert.equal(
    (await Promise.all(Array.from({ length: 6 }, () => f.mail.run()))).filter(Boolean).length,
    1,
  )
  assert.ok(visible)
  assert.equal(calls.length, 2)
  assert.ok(calls[0] === calls[1])
  const row = await f.job(id)
  assert.equal(row.state, 'accepted')
  assert.equal(row.deduplicated, true)
  assert.ok(row.published_at)
  assert.doesNotMatch(JSON.stringify(row), /example\.test|confirmar#/)
  assert.deepEqual(await readdir(f.outbox), [])
})
test('REST • 429, espera mínima e jitter, limite de tentativas e resposta inesperada', async (t) => {
  let policy: 'limit' | 'ok' | 'duplicate' = 'limit'
  const f = await queue(
    t,
    remoteDelivery(api, {
      request: async () =>
        policy === 'ok'
          ? success()
          : policy === 'duplicate'
            ? duplicate()
            : new Response(null, { status: 429, headers: { 'Retry-After': '150' } }),
    })!,
  )
  const id = await f.enqueue()
  await f.mail.run()
  assert.equal((await f.job(id)).state, 'pending')
  f.advance(150000)
  assert.equal(await f.mail.run(), false)
  f.advance(11000)
  policy = 'ok'
  await f.mail.run()
  assert.equal((await f.job(id)).provider_request, 'req_001')
  policy = 'duplicate'
  const other = await f.enqueue('outro@example.test')
  await f.mail.run()
  assert.equal((await f.job(other)).state, 'uncertain')
  policy = 'limit'
  const third = await f.enqueue('mais@example.test')
  for (let n = 0; n < 6; n++) {
    await f.mail.run()
    f.advance(600000)
  }
  assert.equal((await f.job(third)).state, 'failed')
  assert.equal(await f.mail.run(), false)
})
test('REST • timeout, outra origem, mudança de endereço, substituição e limite de 23 horas', async (t) => {
  let n = 0
  const request = async () => {
    n++
    throw new Error('timeout')
  }
  const f = await queue(t, remoteDelivery(api, { request })!)
  const id = await f.enqueue()
  await f.mail.run()
  f.advance()
  const rotated = remoteDelivery(
    { ...api, ZOHO_SEND_KEY: randomBytes(32).toString('hex') },
    { request },
  )!
  const before = await f.job(id)
  assert.equal(
    await createMail(f.db, { key: randomBytes(32), delivery: rotated }, f.clock, 'UTC', false).run(
      id,
    ),
    false,
  )
  assert.deepEqual(await f.job(id), before)
  assert.equal(n, 1)
  const other = remoteDelivery({ ...api, MAIL_ORIGIN: 'https://outra.example.test' }, { request })!
  assert.equal(
    await createMail(f.db, { key: randomBytes(32), delivery: other }, f.clock, 'UTC', false).run(),
    false,
  )
  await f.db.query("UPDATE signup_requests SET email='outra@example.test' WHERE id=$1", [id])
  await f.mail.run()
  assert.equal((await f.job(id)).state, 'uncertain')
  const id2 = await f.enqueue()
  await f.mail.run()
  f.advance()
  const newId = await f.enqueue()
  assert.notEqual(newId, id2)
  await f.mail.run(id2)
  assert.equal((await f.job(id2)).state, 'uncertain')
  await f.mail.run(newId)
  f.advance(23 * 3600000)
  await f.mail.run(newId)
  assert.equal((await f.job(newId)).state, 'uncertain')
  assert.equal(await f.mail.run(), false)
  assert.equal(n, 3)
})
test('Lembrete com resultado incerto não volta após mudança de preferência, nem cruza consultórios', async (t) => {
  let count = 0
  const f = await queue(
    t,
    remoteDelivery(api, {
      request: async () => {
        if (++count === 1) throw new Error()
        return success()
      },
    })!,
  )
  const offices = []
  for (const i of [1, 2]) {
    const a = await seedOffice(f.db, 'conta' + i + '@example.test', '11/00' + i)
    offices.push(a.psychologist_id)
    await f.db.query(
      "WITH p AS (INSERT INTO patients(psychologist_id,name,email,frequency,portal_password) VALUES($1,'Paciente','p@example.test','weekly','fixture') RETURNING *) INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode) SELECT $1,id,$2::timestamptz+interval '1 hour',$2::timestamptz+interval '2 hours','online' FROM p",
      [a.psychologist_id, f.clock()],
    )
  }
  await f.mail.reminders()
  const jobs = (
    await f.db.query('SELECT id FROM mail_outbox ORDER BY psychologist_id=$1 DESC', [offices[0]])
  ).rows
  await f.mail.run(jobs[0].id)
  await f.mail.run(jobs[1].id)
  f.advance()
  await f.db.query(
    "INSERT INTO office_preferences(organization_id,reminders,title,palette,portal_brand) VALUES($1,false,'Teste','lilac',false)",
    [offices[0]],
  )
  await f.mail.run()
  await f.db.query('UPDATE office_preferences SET reminders=true')
  f.advance()
  await f.mail.reminders()
  assert.equal((await f.job(jobs[0].id)).state, 'uncertain')
  assert.equal((await f.job(jobs[1].id)).state, 'accepted')
  assert.equal(await f.mail.run(), false)
  assert.equal(count, 2)
})
test('SMTP comum • falha de conexão, timeout após DATA e queda antes de confirmar no banco', async (t) => {
  let attempts = 0
  const f = await queue(
    t,
    remoteDelivery(smtp, {
      smtp: async (options, m) => {
        attempts++
        if (attempts === 1) throw { code: 'ETIMEDOUT', timeoutType: 'GREETING_TIMEOUT' }
        if (attempts === 2)
          throw { code: 'ETIMEDOUT', timeoutType: 'SOCKET_TIMEOUT', command: 'CONN' }
        return { accepted: [m.to], rejected: [], response: '250 OK' }
      },
    })!,
  )
  const id = await f.enqueue()
  await f.mail.run()
  assert.equal((await f.job(id)).state, 'pending')
  f.advance()
  await f.mail.run()
  assert.equal((await f.job(id)).state, 'uncertain')
  const second = await f.enqueue('segundo@example.test')
  await f.crash(second)
  f.advance(86400000)
  assert.equal(await f.mail.run(), false)
  assert.equal(attempts, 3)
})
for (const cfg of [smtp, cpaas]) {
  test(
    'Servidor SMTP local • certificado, TLS obrigatório e cabeçalhos em ' + cfg.ZOHO_SMTP_PORT,
    async (t) => {
      const dir = await mkdtemp(join(tmpdir(), 'psique-tls-'))
      t.after(() => rm(dir, { recursive: true, force: true }))
      const path = join(dir, 'test.key')
      const pem = execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'ec',
          '-pkeyopt',
          'ec_paramgen_curve:prime256v1',
          '-nodes',
          '-keyout',
          path,
          '-days',
          '1',
          '-subj',
          '/CN=localhost',
          '-addext',
          'subjectAltName=DNS:localhost',
        ],
        { stdio: ['ignore', 'pipe', 'ignore'] },
      )
      const key = await readFile(path)
      const messages: string[] = []
      let secure = false
      const server = new SMTPServer({
        name: 'localhost',
        secure: cfg === cpaas,
        cert: pem,
        key,
        disabledCommands: ['VRFY'],
        disableReverseLookup: true,
        onAuth(auth, session, done) {
          secure = !!session.secure
          done(null, { user: 'test' })
        },
        onData(stream, session, done) {
          let raw = ''
          stream.on('data', (chunk) => {
            raw += chunk
          })
          stream.on('end', () => {
            messages.push(raw)
            done(null, 'OK')
          })
        },
      })
      server.on('error', () => {})
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      t.after(() => new Promise<void>((resolve) => server.close(resolve)))
      const address = server.server.address()
      assert.ok(address && typeof address !== 'string')
      let trust = false
      const client = remoteDelivery(cfg, {
        smtp: (options, msg) =>
          sendSmtp(
            {
              ...options,
              host: '127.0.0.1',
              port: address.port,
              servername: 'localhost',
              tls: { ...options.tls, servername: 'localhost', ca: trust ? pem : undefined },
            },
            msg,
          ),
      })!
      const id = randomUUID()
      await assert.rejects(client.publish(id, letter))
      assert.equal(messages.length, 0)
      trust = true
      await client.publish(id, letter)
      assert.equal(messages.length, 1)
      assert.ok(secure)
      assert.ok(messages[0].includes('Message-ID: <' + id + '@example.test>'))
      assert.equal(messages[0].toLowerCase().includes('x-tm-idempotency-key: ' + id), cfg === cpaas)
      assert.ok(!messages[0].includes(cfg.ZOHO_SMTP_PASSWORD))
    },
  )
}
