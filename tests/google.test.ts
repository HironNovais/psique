import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, generateKeyPairSync, sign } from 'node:crypto'
import { fixture, seedOffice, seedSession } from './fixture.ts'
import { fakeCalendar, manual, automated } from './google-fake.ts'
import { googleProvider, scope, ExpiredGrant, protect, reveal } from '../server/google.ts'
import { runCalendarJob } from '../server/calendar.ts'
import { tokenHash } from '../server/auth.ts'

test('Adaptador Calendar com transporte local, sem chamadas externas', async () => {
  const event = {
    id: 'abcde12345',
    start: new Date('2032-03-01T12:00Z'),
    end: new Date('2032-03-01T12:50Z'),
  }
  const key = randomBytes(32)
  const cipher = protect(key, 'refresh:a', 'test')
  assert.equal(reveal(key, 'refresh:a', cipher), 'test')
  assert.throws(() => reveal(key, 'refresh:b', cipher))
  const requests: { url: string; init: RequestInit }[] = []
  const responses: Response[] = []
  const provider = googleProvider(
    'test',
    'secret',
    'https://example.test/painel/google/retorno',
    async (url, init) => {
      requests.push({ url: String(url), init: init! })
      return responses.shift()!
    },
  )
  const auth = new URL(provider.authorize('abc', 'proof', 'nonce'))
  assert.equal(auth.searchParams.get('scope'), 'openid ' + scope)
  assert.equal(auth.searchParams.get('nonce'), 'nonce')
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(auth.searchParams.get('access_type'), 'offline')
  assert.ok(!auth.searchParams.has('client_secret'))
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256', use: 'sig' }
  const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const exchange = (overrides: object = {}, invalid = false) => {
    const payload = encode({
      iss: 'https://accounts.google.com',
      aud: 'test',
      sub: 'subject',
      nonce: 'nonce',
      iat: now - 60,
      exp: now + 600,
      ...overrides,
    })
    const input = encode({ kid: 'test', alg: 'RS256' }) + '.' + payload
    const signature = sign('RSA-SHA256', Buffer.from(input), privateKey)
    if (invalid) signature[0] ^= 1
    responses.push(
      Response.json({
        access_token: 'access',
        refresh_token: 'refresh',
        scope: 'openid ' + scope,
        id_token: input + '.' + signature.toString('base64url'),
      }),
      Response.json({ keys: [jwk] }),
    )
    return provider.exchange('code', 'verifier', 'nonce')
  }
  const grant = await exchange()
  assert.equal(grant.refresh, 'refresh')
  assert.equal(grant.subject, 'subject')
  assert.equal(requests.at(-1)!.url, 'https://www.googleapis.com/oauth2/v3/certs')
  assert.equal((requests.at(-2)!.init.body as URLSearchParams).get('code_verifier'), 'verifier')
  for (const wrong of [
    { iss: 'https://example.test' },
    { aud: 'different' },
    { exp: now },
    { nonce: 'other' },
    { azp: 'different' },
    { sub: '' },
  ])
    await assert.rejects(exchange(wrong))
  await assert.rejects(exchange({}, true))
  responses.push(Response.json({ error: 'invalid_grant' }, { status: 400 }))
  await assert.rejects(provider.access('refresh'), ExpiredGrant)
  const body = (statusCode: string) =>
    Response.json({
      id: event.id,
      start: { dateTime: event.start },
      end: { dateTime: event.end },
      conferenceData: {
        createRequest: { requestId: event.id, status: { statusCode } },
        entryPoints: [{ entryPointType: 'video', uri: automated }],
      },
    })
  responses.push(
    body('pending'),
    Response.json({}, { status: 409 }),
    body('success'),
    body('failure'),
  )
  assert.deepEqual(await provider.create('a', event), { state: 'pending' })
  const first = requests.at(-1)!
  assert.match(first.url, /conferenceDataVersion=1/)
  const payload = JSON.parse(String(first.init.body))
  assert.equal(payload.id, payload.conferenceData.createRequest.requestId)
  assert.equal(payload.conferenceData.createRequest.conferenceSolutionKey.type, 'hangoutsMeet')
  assert.equal(payload.attendees, undefined)
  assert.deepEqual(await provider.create('a', event), { state: 'ready', url: automated })
  assert.equal(first.init.body, requests.at(-2)!.init.body)
  assert.deepEqual(await provider.check('a', event), { state: 'failed' })
  responses.push(new Response(null, { status: 204 }), new Response(null, { status: 200 }))
  await provider.remove('a', event.id)
  await provider.revoke('refresh')
  assert.equal(requests.at(-2)!.init.method, 'DELETE')
  assert.ok(requests.every((r) => r.init.redirect === 'error'))
})

function appointmentCalls({ app, db }: Pick<Awaited<ReturnType<typeof fixture>>, 'app' | 'db'>) {
  const call = (
    url: string,
    token: string,
    payload?: object,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' = payload ? 'POST' : 'GET',
  ) =>
    app.inject({
      url: '/api/' + url,
      method,
      headers: { 'x-psique': '1' },
      cookies: url.startsWith('portal/') ? { psique_patient: token } : { psique: token },
      payload,
    })
  async function clinic(n: number) {
    const a = await seedOffice(db, 'prof' + n + '@example.test', '12/' + n, 'Profissional')
    const staff = 'staff' + n,
      other = 'other' + n
    for (const token of [staff, other]) await seedSession(db, token, a.id)
    await call(
      'availability',
      staff,
      { days: [1], starts_at: '09:00', ends_at: '18:00', duration: '50', fee: '120' },
      'PUT',
    )
    const patients = []
    for (const i of [1, 2]) {
      const {
        rows: [p],
      } = await db.query(
        `INSERT INTO patients(psychologist_id,name,email,frequency,portal_password)
     VALUES($1,'Paciente',$2,'weekly','test') RETURNING id`,
        [a.psychologist_id, 'person' + i + '@example.test'],
      )
      const token = 'patient' + n + i
      await db.query("INSERT INTO patient_sessions VALUES($1,$2,$3,0,0,now()+interval '1 hour')", [
        tokenHash(token),
        a.psychologist_id,
        p.id,
      ])
      patients.push({ id: p.id, token })
    }
    return { id: a.psychologist_id, accountId: a.id, staff, other, patients }
  }
  return { call, clinic }
}

test('Meet por consultório, janela, suspensão, falha, renovação e concorrência', async (t) => {
  const { config, control, created, removed } = fakeCalendar()
  let now = new Date('2032-03-01T11:00Z')
  const { db, app } = await fixture(t, false, () => now, config)
  const run = () => runCalendarJob(db, config, now)
  const { call, clinic } = appointmentCalls({ app, db })
  const a = await clinic(1),
    b = await clinic(2)
  const [p, q] = a.patients
  const start = async () =>
    Object.fromEntries(
      new URL((await call('google/start', a.staff, {})).json().url, 'https://example.test')
        .searchParams,
    )
  const callback = (data: object, who = a.staff) => call('google/callback', who, data)
  const expired = await start()
  await db.query("UPDATE google_oauth SET expires_at=now()-interval '1 minute'")
  assert.equal((await callback(expired)).statusCode, 400)
  const denied = await start()
  assert.equal((await callback({ state: denied.state })).statusCode, 400)
  assert.equal((await callback(denied)).statusCode, 400)
  const state = await start()
  assert.equal((await callback(state, b.staff)).statusCode, 400)
  assert.equal((await callback(state, a.other)).statusCode, 400)
  const results = await Promise.all([callback(state), callback(state)])
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 400])
  assert.equal(control.exchanges, 1)
  assert.doesNotMatch(
    (await db.query('SELECT refresh_cipher FROM google_connections')).rows[0].refresh_cipher,
    /fictitious/,
  )
  assert.equal((await call('google', b.staff)).json().status, 'disconnected')
  const slot = { date: '2032-03-01', time: '09:00', mode: 'online' }
  const booking = await call('appointments', a.staff, { ...slot, patient_id: p.id })
  assert.equal(booking.statusCode, 201, booking.body)
  const id = booking.json().id
  const base = 'appointments/' + id
  const path = base + '/call'
  const set = (url: string, revision = 1, user = a.staff) =>
    call(path, user, { revision, action: 'manual', url }, 'PUT')
  const join = (who = p.token) => call('portal/' + path, who)
  const read = async () => (await call('appointments', a.staff)).json().items[0]
  const access = async () => {
    const me = await call('portal/me', p.token)
    assert.doesNotMatch(me.body, /meet.google|meet_url|google_event|conference|refresh_cipher/i)
    return me.json().items[0].call_access
  }
  assert.equal((await read()).conference, 'queued')
  await db.query('UPDATE clinics SET billing_blocked=true WHERE psychologist_id=$1', [a.id])
  const workers = await Promise.all([run(), run()])
  assert.equal(workers.filter(Boolean).length, 1)
  assert.equal(created.length, 1)
  assert.equal((await read()).conference, 'pending')
  await db.query('UPDATE calendar_events SET next_try=now()')
  await run()
  assert.equal((await read()).conference, 'ready')
  const before = (
    await db.query('SELECT event_id FROM calendar_events WHERE appointment_id=$1', [id])
  ).rows
  assert.equal((await call(base, a.staff, { ...slot, revision: 1 }, 'PUT')).json().revision, 1)
  assert.equal((await read()).conference, 'ready')
  assert.deepEqual(
    (await db.query('SELECT event_id FROM calendar_events WHERE appointment_id=$1', [id])).rows,
    before,
  )
  assert.equal(await run(), false)
  assert.equal(await access(), 'early')
  assert.equal((await join()).statusCode, 404)
  assert.equal((await call(path, a.staff)).statusCode, 404)
  assert.equal((await call(path, b.staff)).statusCode, 404)
  now = new Date('2032-03-01T11:50Z')
  assert.equal(await access(), 'open')
  assert.equal((await call(path, a.staff)).headers.location, automated)
  assert.equal((await call(path, b.staff)).statusCode, 404)
  assert.equal((await join()).headers.location, automated)
  for (const who of ['', q.token, b.patients[0].token])
    assert.equal((await join(who)).statusCode, 404)
  assert.equal((await call('portal/' + path + '?patient_id=' + p.id, q.token)).statusCode, 400)
  await db.query('UPDATE clinics SET active=false WHERE psychologist_id=$1', [a.id])
  assert.equal((await join()).statusCode, 404)
  await db.query('UPDATE clinics SET active=true WHERE psychologist_id=$1', [a.id])
  assert.equal((await join()).statusCode, 404)
  assert.equal((await call('me', a.staff)).statusCode, 401)
  a.staff = 'renewed-staff'
  await seedSession(db, a.staff, a.accountId)
  p.token = 'renewed-patient'
  await db.query(
    `INSERT INTO patient_sessions SELECT $1,$2,$3,0,portal_version,now()+interval '1 hour' FROM organizations WHERE id=$2`,
    [tokenHash(p.token), a.id, p.id],
  )
  now = new Date('2032-03-01T12:59:59Z')
  assert.equal((await join()).headers.location, automated)
  now = new Date('2032-03-01T13:00Z')
  assert.equal(await access(), 'closed')
  assert.equal((await call(path, a.staff)).statusCode, 404)
  assert.equal((await join()).statusCode, 404)
  const move = (time: string, revision: number, mode = 'online') =>
    call(base, a.staff, { ...slot, time, mode, revision }, 'PUT')
  assert.equal((await move('11:00', 1)).statusCode, 200)
  assert.equal(await access(), 'unavailable')
  await run()
  assert.deepEqual(removed, [created[0].id])
  control.create = async () => ({ state: 'failed' })
  await run()
  assert.equal((await read()).conference, 'failed')
  assert.notEqual(created[1].id, created[0].id)
  for (const url of [
    manual.replace('https', 'http'),
    manual + '?next=evil',
    manual + '#x',
    manual + '\n',
    manual.replace('.com', '.com.evil'),
    manual.replace('meet.', 'user@meet.'),
    manual.replace('.com', '.com:443'),
    manual + '/',
  ]) {
    assert.equal((await set(url, 2)).statusCode, 400)
  }
  assert.equal((await set(manual, 2, b.staff)).statusCode, 409)
  assert.equal((await set(manual, 2)).statusCode, 200)
  assert.equal((await set(manual, 2)).statusCode, 409)
  now = new Date('2032-03-01T13:50Z')
  assert.equal((await join()).headers.location, manual)
  assert.equal((await move('11:05', 3)).statusCode, 200)
  assert.equal((await join()).statusCode, 404)
  now = new Date('2032-03-01T13:55Z')
  await db.query(
    "UPDATE google_connections SET expires_at=now()-interval '1 second' WHERE psychologist_id=$1",
    [a.id],
  )
  assert.equal((await join()).headers.location, manual)
  assert.equal((await call(path, a.staff)).headers.location, manual)
  await db.query('UPDATE google_connections SET expires_at=NULL WHERE psychologist_id=$1', [a.id])
  assert.equal((await read()).conference, 'manual')
  assert.equal((await join()).headers.location, manual)
  assert.equal((await move('12:00', 4, 'in_person')).statusCode, 200)
  assert.equal((await join()).statusCode, 404)
  assert.equal((await set(manual, 5)).statusCode, 409)
  await run()
  assert.equal((await move('13:00', 5)).statusCode, 200)
  control.expired = true
  await run()
  assert.equal((await read()).conference, 'expired')
  assert.equal((await call('google', a.staff)).json().status, 'expired')
  control.expired = false
  assert.equal((await callback(await start())).statusCode, 200)
  const entered = gate(),
    release = gate()
  control.create = async () => {
    entered.resolve()
    await release.promise
    return { state: 'ready', url: automated }
  }
  const inFlight = run()
  await entered.promise
  try {
    assert.equal((await move('14:00', 6)).statusCode, 200)
  } finally {
    release.resolve()
  }
  await inFlight
  assert.equal(await access(), 'unavailable')
  await run()
  await run()
  assert.equal((await read()).conference, 'ready')
  now = new Date('2032-03-01T17:00Z')
  assert.equal((await join()).headers.location, automated)
  assert.equal(
    (await call(base, a.staff, { status: 'cancelled', revision: 7 }, 'PATCH')).statusCode,
    200,
  )
  assert.equal((await join()).statusCode, 404)
  const remove = config.provider.remove
  config.provider.remove = async () => {
    throw new Error('offline')
  }
  for (let i = 0; i < 3; i++) {
    await db.query("UPDATE calendar_events SET next_try=now() WHERE state='remove'")
    await run()
  }
  assert.equal((await call('google', a.staff)).json().cleanup, 1)
  assert.equal((await call('google', b.staff)).json().cleanup, 0)
  config.provider.remove = remove
  assert.equal((await call('google/cleanup', a.staff, {})).statusCode, 200)
  await run()
  assert.equal(removed.at(-1), created.at(-1)?.id)
  assert.equal((await call('google/disconnect', a.staff, {})).json().revoked, true)
  assert.equal(control.revoked, true)
  assert.equal((await callback(await start())).statusCode, 200)
  await db.query('UPDATE clinics SET billing_blocked=false WHERE psychologist_id=$1', [a.id])
  const last = await call('appointments', a.staff, { ...slot, time: '15:00', patient_id: p.id })
  assert.equal(last.statusCode, 201, last.body)
  await run()
  now = new Date('2032-03-01T18:00Z')
  const entry = 'portal/appointments/' + last.json().id + '/call'
  assert.equal((await call(entry, p.token)).headers.location, automated)
  config.provider.revoke = async () => {
    throw new Error('offline')
  }
  assert.deepEqual((await call('google/disconnect', a.staff, {})).json(), {
    disconnected: true,
    revoked: false,
  })
  assert.equal((await call(entry, p.token)).statusCode, 404)
  assert.equal((await db.query('SELECT * FROM google_connections')).rowCount, 0)
  assert.equal(await run(), false)
  assert.equal((await call('google', a.staff)).json().status, 'disconnected')
  control.subject = 'another-identity'
  const different = await start()
  assert.equal((await callback(different)).statusCode, 409)
  assert.equal((await callback(different)).statusCode, 400)
  assert.equal(await run(), false)
  assert.equal(
    (
      await db.query("SELECT * FROM calendar_events WHERE state='remove' AND psychologist_id=$1", [
        a.id,
      ])
    ).rowCount,
    1,
  )
  control.subject = 'local-identity'
  assert.equal((await callback(await start())).statusCode, 200)
  await run() // Limpa o evento retirado ao desconectar.
  const creating = gate(),
    complete = gate()
  control.create = async () => {
    creating.resolve()
    await complete.promise
    return { state: 'ready', url: automated }
  }
  const cancelled = run()
  try {
    await Promise.race([
      creating.promise,
      cancelled.then(() => assert.fail('Criação não iniciada')),
    ])
    assert.equal(
      (
        await call(
          'appointments/' + last.json().id,
          a.staff,
          { status: 'cancelled', revision: 1 },
          'PATCH',
        )
      ).statusCode,
      200,
    )
    assert.equal((await call(entry, p.token)).statusCode, 404)
  } finally {
    complete.resolve()
    await cancelled
  }
  assert.equal((await call(entry, p.token)).statusCode, 404)
  assert.equal((await call('appointments/' + last.json().id + '/call', a.staff)).statusCode, 404)
  const retired = await db.query('SELECT state,meet_url FROM calendar_events WHERE event_id=$1', [
    created.at(-1)!.id,
  ])
  assert.deepEqual(retired.rows, [{ state: 'remove', meet_url: null }])
  await run()
  assert.equal(removed.at(-1), created.at(-1)?.id)
  const extra = await call('appointments', a.staff, { ...slot, time: '16:00', patient_id: p.id })
  assert.equal(extra.statusCode, 201)
  const extraPath = 'appointments/' + extra.json().id
  await run()
  const adoptedEvent = created.at(-1)!.id
  const manage = (revision: number, url?: string) =>
    call(
      extraPath + '/call',
      a.staff,
      url ? { action: 'manual', url, revision } : { action: 'clear', revision },
      'PUT',
    )
  await db.query('UPDATE clinics SET billing_blocked=true WHERE psychologist_id=$1', [a.id])
  assert.equal((await manage(1, automated)).statusCode, 200)
  assert.equal((await manage(2, automated)).statusCode, 200)
  const moved = await call(extraPath, a.staff, { ...slot, time: '16:05', revision: 2 }, 'PUT')
  assert.equal(moved.statusCode, 200, moved.body)
  const entryState = (await call('appointments', a.staff))
    .json()
    .items.find((i: { id: string }) => i.id === extra.json().id)
  assert.equal(entryState.conference, 'manual')
  assert.equal(await run(), false)
  assert.equal(removed.includes(adoptedEvent), false)
  now = new Date('2032-03-01T18:55Z')
  const accessExtra = () => call('portal/' + extraPath + '/call', p.token)
  assert.equal((await accessExtra()).headers.location, automated)
  assert.equal((await call(extraPath + '/call', a.staff)).headers.location, automated)
  assert.equal((await accessExtra()).statusCode, 302)
  const second = 'https://meet.google.com/zzz-yyyy-xxx'
  assert.equal((await manage(3, second)).statusCode, 200)
  await run()
  assert.ok(removed.includes(adoptedEvent))
  assert.equal((await accessExtra()).headers.location, second)
  assert.equal((await manage(4)).statusCode, 200)
  assert.equal((await accessExtra()).statusCode, 404)
  assert.equal((await manage(5, manual)).statusCode, 200)
  assert.doesNotMatch((await call('appointments', a.staff)).body, /meet\.google\.com/)
  assert.equal(
    (await call(extraPath, a.staff, { status: 'cancelled', revision: 6 }, 'PATCH')).statusCode,
    200,
  )
  assert.equal((await accessExtra()).statusCode, 404)
  assert.equal((await call(extraPath + '/call', a.staff)).statusCode, 404)
})

function gate() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

test('Calendar descarta tarefa lida antes do commit de outro worker', async (t) => {
  const { config, control, created } = fakeCalendar()
  const { db } = await fixture(t, false, undefined, config)
  const owner = (await seedOffice(db, 'worker@example.test', '11/123')).psychologist_id
  await db.query('INSERT INTO google_connections(psychologist_id,refresh_cipher) VALUES($1,$2)', [
    owner,
    protect(config.key, 'refresh:' + owner, 'fictitious-grant'),
  ])
  await db.query(
    `WITH patient AS (INSERT INTO patients(psychologist_id,name,email,frequency)
 VALUES($1,'Teste','teste@example.test','weekly') RETURNING id),
 ap AS (INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode)
 SELECT $1,id,now(),now()+interval '1 hour','online' FROM patient RETURNING id)
 INSERT INTO calendar_events(psychologist_id,appointment_id,state) SELECT $1,id,'queued' FROM ap`,
    [owner],
  )

  // Somente no esquema descartável: a leitura de clinics pausa o segundo SELECT
  // depois de obter o snapshot, antes de tentar o bloqueio de google_connections.
  await db.query(`ALTER VIEW clinics RENAME TO worker_clinics;
 CREATE TABLE barrier (key bigint PRIMARY KEY);
 CREATE VIEW clinics AS SELECT * FROM worker_clinics
 WHERE coalesce((SELECT pg_advisory_xact_lock(key) IS NOT NULL FROM barrier),true)`)
  const run = () => runCalendarJob(db, config, new Date())
  const entered = gate(),
    release = gate()
  control.create = async () => {
    entered.resolve()
    await release.promise
    return { state: 'pending' }
  }
  const lock = await db.connect()
  const first = run()
  let second: Promise<boolean> | undefined
  try {
    await Promise.race([
      entered.promise,
      first.then(() => assert.fail('Primeiro worker não entrou no provedor')),
    ])
    await lock.query('INSERT INTO barrier VALUES(pg_backend_pid())')
    await lock.query('BEGIN')
    await lock.query('SELECT pg_advisory_xact_lock(pg_backend_pid()::bigint)')
    second = run()
    const deadline = Date.now() + 5000
    while (
      !(
        await lock.query(`SELECT 1 FROM pg_locks WHERE locktype='advisory'
 AND objid=pg_backend_pid() AND NOT granted`)
      ).rowCount
    ) {
      assert.ok(Date.now() < deadline, 'Segundo worker não chegou à barreira')
    }
    release.resolve()
    assert.equal(await first, true)
  } finally {
    release.resolve()
    await lock.query('ROLLBACK')
    lock.release()
    await Promise.allSettled([first, second])
  }
  assert.equal(await second, false)
  assert.equal(created.length, 1)
  assert.equal((await db.query('SELECT state FROM calendar_events')).rows[0].state, 'pending')
})

function onlineBooking(call: ReturnType<typeof appointmentCalls>['call'], staff: string) {
  return async (patient_id: string, time: string) => {
    const r = await call('appointments', staff, {
      date: '2032-03-01',
      mode: 'online',
      time,
      patient_id,
    })
    assert.equal(r.statusCode, 201, r.body)
    return 'appointments/' + r.json().id + '/call'
  }
}

test('Meet • uma sala não atende duas consultas do mesmo consultório', async (t) => {
  const { config, control } = fakeCalendar()
  let now = new Date('2032-03-01T11:00Z')
  const { db, app } = await fixture(t, false, () => now, config)
  const { call, clinic } = appointmentCalls({ app, db })
  const a = await clinic(1)
  const [p, q] = a.patients
  const book = onlineBooking(call, a.staff)
  const first = await book(p.id, '09:00'),
    second = await book(q.id, '10:00')
  const set = (path: string) =>
    call(path, a.staff, { action: 'manual', revision: 1, url: manual }, 'PUT')
  const writes = await Promise.all([set(first), set(second)])
  assert.deepEqual(writes.map((w) => w.statusCode).sort(), [200, 409])
  assert.match(writes.find((w) => w.statusCode === 409)!.json().message, /sala exclusiva/)
  const start = await call('google/start', a.staff, {})
  const callback = Object.fromEntries(new URL(start.json().url, 'https://example.test').searchParams)
  assert.equal((await call('google/callback', a.staff, callback)).statusCode, 200)
  control.create = async () => ({ state: 'ready', url: manual })
  assert.equal(await runCalendarJob(db, config, now), true)
  const missing = [first, second][writes.findIndex((w) => w.statusCode === 409)].split('/')[1]
  assert.deepEqual((await db.query('SELECT appointment_id,state,meet_url FROM calendar_events')).rows, [
    { appointment_id: missing, state: 'failed', meet_url: null },
  ])
  now = new Date('2032-03-01T12:55Z')
  const enters = await Promise.all([call('portal/' + first, p.token), call('portal/' + second, q.token)])
  assert.deepEqual(enters.map((w) => w.statusCode).sort(), [302, 404])
  const winner = writes.findIndex((w) => w.statusCode === 200)
  assert.equal(enters[winner].headers.location, manual)
  assert.equal(enters[1 - winner].headers.location, undefined)
  // Duplicidade anterior ao controle. Nem painel nem portal podem redirecionar.
  await db.query('UPDATE appointments SET manual_meet_url=$1 WHERE psychologist_id=$2', [manual, a.id])
  for (const [route, token] of [
    [first, p.token],
    [second, q.token],
  ]) {
    for (const denied of [await call(route, a.staff), await call('portal/' + route, token)]) {
      assert.equal(denied.statusCode, 404)
      assert.equal(denied.headers.location, undefined)
    }
  }
})

test('Meet • gravação manual durante a criação no Calendar preserva o primeiro vínculo', async (t) => {
  const { config, control } = fakeCalendar()
  let now = new Date('2032-03-01T11:00Z')
  const { db, app } = await fixture(t, false, () => now, config)
  const { call, clinic } = appointmentCalls({ app, db })
  const a = await clinic(1)
  const start = await call('google/start', a.staff, {})
  const callback = Object.fromEntries(new URL(start.json().url, 'https://example.test').searchParams)
  assert.equal((await call('google/callback', a.staff, callback)).statusCode, 200)
  const [p, q] = a.patients
  const book = onlineBooking(call, a.staff)
  const first = await book(p.id, '09:00')
  const entered = gate(),
    release = gate()
  control.create = async () => {
    entered.resolve()
    await release.promise
    return { state: 'ready', url: manual }
  }
  const worker = runCalendarJob(db, config, now)
  let second: string
  try {
    await Promise.race([
      entered.promise,
      worker.then(() => assert.fail('O Calendar não iniciou a criação')),
    ])
    second = await book(q.id, '10:00')
    const saved = await call(second, a.staff, { action: 'manual', revision: 1, url: manual }, 'PUT')
    assert.equal(saved.statusCode, 200, saved.body)
  } finally {
    release.resolve()
    assert.equal(await worker, true)
  }
  assert.deepEqual(
    (await db.query('SELECT state,meet_url FROM calendar_events WHERE appointment_id=$1', [
      first.split('/')[1],
    ])).rows,
    [{ state: 'failed', meet_url: null }],
  )
  now = new Date('2032-03-01T12:45Z')
  assert.equal((await call('portal/' + first, p.token)).statusCode, 404)
  const recovered = await call(first, a.staff, { action: 'manual', revision: 1, url: automated }, 'PUT')
  assert.equal(recovered.statusCode, 200)
  now = new Date('2032-03-01T12:55Z')
  assert.equal((await call('portal/' + first, p.token)).headers.location, automated)
  assert.equal((await call('portal/' + second, q.token)).headers.location, manual)
})

test('Meet • duplicidade entre páginas bloqueia só as consultas afetadas no consultório', async (t) => {
  const { db, app } = await fixture(t, false, () => new Date('2032-03-01T11:00Z'))
  const { call, clinic } = appointmentCalls({ app, db })
  const a = await clinic(1),
    b = await clinic(2)
  for (const office of [a, b]) {
    await db.query(
      `INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,manual_meet_url)
       SELECT $1,CASE WHEN n=1199 THEN $3::uuid ELSE $2::uuid END,ts,ts+interval '50 min','online',
         'https://meet.google.com/abc-defg-'||chr(97+(n/676)%26)||chr(97+(n/26)%26)||chr(97+n%26)
       FROM (SELECT n,'2032-03-02 12:00Z'::timestamptz+interval '1 day'*n AS ts
             FROM generate_series(0,1199) n) x`,
      [office.id, office.patients[0].id, office.patients[1].id],
    )
  }
  await db.query('ANALYZE appointments')
  const page = async (staff: string, cursor?: string) => {
    const r = await call('appointments/page', staff, { filter: 'upcoming', limit: 50, cursor })
    assert.equal(r.statusCode, 200)
    assert.ok(!r.body.includes('meet.google.com'))
    return r.json()
  }
  for (const office of [a, b]) {
    let cursor: string | undefined
    const ids = new Set<string>()
    for (let i = 0; i < 24; i++) {
      const data = await page(office.staff, cursor)
      assert.equal(data.items.length, 50)
      for (const item of data.items) {
        assert.equal(item.call_access, 'early')
        assert.equal(item.conference, 'manual')
        assert.ok(office.patients.some((p) => p.id === item.patient_id))
        ids.add(item.id)
      }
      cursor = data.next_cursor
    }
    assert.ok(!cursor)
    assert.equal(ids.size, 1200)
  }

  // No primeiro consultório, o último paciente recebeu pelo Calendar a sala
  // manual do primeiro. A página inicial e os dois portais precisam perceber.
  await db.query(
    `WITH changed AS (
       UPDATE appointments SET manual_meet_url=NULL WHERE psychologist_id=$1 AND patient_id=$2
       RETURNING id,psychologist_id,professional_id
     ) INSERT INTO calendar_events(psychologist_id,professional_id,appointment_id,state,meet_url)
       SELECT psychologist_id,professional_id,id,'ready','https://meet.google.com/abc-defg-aaa' FROM changed`,
    [a.id, a.patients[1].id],
  )
  const first = await page(a.staff)
  assert.equal(first.items[0].call_access, 'unavailable')
  assert.equal(first.items[1].call_access, 'early')
  assert.equal((await page(b.staff)).items[0].call_access, 'early')
  for (const office of [a, b]) {
    for (const patient of office.patients) {
      const summary = await call('portal/summary', patient.token)
      assert.equal(summary.statusCode, 200)
      assert.equal(summary.json().next.call_access, office === a ? 'unavailable' : 'early')
      assert.ok(!summary.body.includes('meet.google.com'))
    }
  }
})
