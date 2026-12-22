import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { fixture, seedOffice, seedMember, seedSession } from './fixture.ts'
import { hashPassword, tokenHash } from '../server/auth.ts'
import { initialize } from '../server/db.ts'

const secret = () => randomBytes(25).toString('hex')
async function setup(t: TestContext) {
  const { app, db, admin } = await fixture(
    t,
    false,
    () => new Date('2033-04-11T15:00Z'),
    null,
    null,
    undefined,
    { simulation: 'false' },
  )
  const office = await seedOffice(db, 'titular@example.test', '11/850', 'Titular')
  const other = await seedOffice(db, 'fora@example.test', '11/851', 'Externo')
  const org = office.psychologist_id
  const pro = await seedMember(db, org, 'professional', 'outro@example.test', secret())
  const manager = await seedMember(db, org, 'manager', 'gestor@example.test', secret())
  const secretary = await seedMember(db, org, 'secretary', 'secretaria@example.test', secret())
  const password = secret(),
    portalPassword = secret()
  await db.query('UPDATE accounts SET password_hash=$2 WHERE id=$1', [
    office.id,
    await hashPassword(password),
  ])
  const portalHash = await hashPassword(portalPassword)
  const sessions: Record<string, string> = {}
  const adminId = (await db.query("SELECT id FROM accounts WHERE role='admin'")).rows[0].id
  for (const [key, id] of Object.entries({
    owner: office.id,
    pro: pro.id,
    manager: manager.id,
    secretary: secretary.id,
    admin: adminId,
  })) {
    sessions[key] = secret()
    await seedSession(db, sessions[key], id)
  }
  async function add(who: string, member: string, organization = org) {
    const email = who === 'Fora' ? 'ana@example.test' : who.toLowerCase() + '@example.test'
    const {
      rows: [p],
    } = await db.query(
      `INSERT INTO patients(psychologist_id,professional_id,name,email,frequency,fee_cents,portal_password)
   VALUES($1,$2,$3,$4,'weekly',9991,$5) RETURNING id`,
      [organization, member, who, email, portalHash],
    )
    sessions[who] = secret()
    await db.query("INSERT INTO patient_sessions VALUES($1,$2,$3,0,0,now()+interval '1 hour')", [
      tokenHash(sessions[who]),
      organization,
      p.id,
    ])
    const {
      rows: [a],
    } = await db.query(
      `INSERT INTO appointments(psychologist_id,professional_id,patient_id,starts_at,ends_at,mode,request_status,requested_at,request_note,manual_meet_url)
  VALUES ($1,$2,$3,'2033-04-15T10:00Z'::timestamptz+$4::int*interval '1 hour','2033-04-15T10:45Z'::timestamptz+$4::int*interval '1 hour','online','pending','2033-04-18T11:00Z','nota oculta','https://meet.google.com/abc-defg-hij') RETURNING id`,
      [organization, member, p.id, who === 'Bia' ? 1 : 0],
    )
    await db.query(
      `INSERT INTO patient_charges(psychologist_id,patient_id,appointment_id,reference,method,cents,due,state,source) VALUES($1,$2,$3,'manual-b-'||gen_random_uuid(),'Dinheiro',12050,'2033-04-10','open','manual')`,
      [organization, p.id, a.id],
    )
    return p.id as string
  }
  const ana = await add('Ana', pro.id),
    bia = await add('Bia', pro.id),
    leo = await add('Leo', office.id),
    fora = await add('Fora', other.id, other.psychologist_id)
  let address = 0
  function call(
    who: string,
    scope: string,
    patient_id?: string,
    opts: { password?: string; context?: string; extra?: object; ip?: string } = {},
  ) {
    const portal = ['Ana', 'Fora', 'Bia'].includes(who)
    const cookie = sessions[who] ?? ''
    const context = opts.context ?? tokenHash((portal ? 'portal:' : 'staff:') + cookie)
    return app.inject({
      url: portal ? '/api/portal/export' : '/api/export',
      method: 'POST',
      remoteAddress: opts.ip ?? '127.0.1.' + ++address,
      cookies: portal ? { psique_patient: cookie } : { psique: cookie },
      headers: { 'x-psique': '1', 'x-psique-context': context },
      payload: {
        patient_id,
        scope,
        confirm: 'export-v1',
        password:
          opts.password ??
          (portal
            ? portalPassword
            : who === 'pro'
              ? pro.password
              : who === 'admin'
                ? admin.password
                : password),
        ...opts.extra,
      },
    })
  }
  return { call, db, app, org, pro, sessions, ana, bia, leo, fora }
}

test('Exportação • duas organizações, conta do portal, senha, sessão, carteira e papéis', async (t) => {
  const { call, db, ana, leo, fora, org, sessions } = await setup(t)
  await db.query(
    "UPDATE organizations SET billing_blocked=true,billing_grace_until='2033-01-02' WHERE id=$1",
    [org],
  )
  await db.query('UPDATE patients SET registration=$1 WHERE id=$2', [
    { occupation: 'Profissão fictícia', cpf: '12345678909', photo: 'data:image/webp;base64,aAAA' },
    ana,
  ])
  const personal = await call('Ana', 'self')
  assert.equal(personal.statusCode, 200)
  assert.match(personal.headers['content-type']!, /application\/json; charset=utf-8/i)
  assert.equal(personal.headers['cache-control'], 'no-store')
  assert.equal(
    personal.headers['content-disposition'],
    'attachment; filename="psique-self-v1.json"',
  )
  const data = personal.json()
  assert.deepEqual(
    data.registros.find((r: { tipo: string }) => r.tipo === 'cadastro').dados_complementares,
    { occupation: 'Profissão fictícia' },
  )
  assert.equal(data.versao, 1)
  assert.equal(data.registros.length, 3)
  assert.equal(
    data.registros.find((r: { tipo: string }) => r.tipo === 'sessao').solicitacao,
    'pending',
  )
  assert.equal(
    data.registros.find((r: { tipo: string }) => r.tipo === 'lancamento').situacao,
    'late',
  )
  assert.match(personal.body, /ana@example.test/)
  assert.doesNotMatch(
    personal.body,
    /Bia|Leo|Fora|9991|nota oculta|https:|hash|cookie|token|invoice|manual-b-|[a-f\d]{8}-[a-f\d]{4}-/,
  )
  assert.equal((await call('Ana', 'self', ana)).statusCode, 400)
  assert.equal((await call('Ana', 'self', undefined, { password: secret() })).statusCode, 403)
  assert.equal(
    (await call('owner', 'office', undefined, { context: tokenHash('staff:' + sessions.pro) }))
      .statusCode,
    409,
  )
  assert.equal((await call('owner', 'office', undefined, { context: '' })).statusCode, 403)
  assert.equal((await call('owner', 'office', undefined, { password: secret() })).statusCode, 403)
  assert.equal(
    (await call('owner', 'office', undefined, { extra: { organization_id: org } })).statusCode,
    400,
  )
  for (const key of ['manager', 'secretary', 'admin', 'pro', 'none'])
    assert.equal((await call(key, 'office')).statusCode, 403)
  for (const key of ['owner', 'pro'])
    assert.equal((await call(key, 'patient', fora)).statusCode, 403)
  assert.equal((await call('pro', 'patient', leo)).statusCode, 403)
  const own = await call('pro', 'practice')
  assert.equal(own.statusCode, 200)
  assert.equal(own.json().registros.length, 4)
  assert.doesNotMatch(
    own.body,
    /Leo|Fora|centavos|lancamento|12050|manual|nota oculta|https:|password|hash|@fora/,
  )
  const one = await call('owner', 'patient', ana)
  assert.doesNotMatch(one.body, /dados_complementares|foto-de-teste|12345678909/)
  assert.equal(one.json().registros.length, 3)
  assert.doesNotMatch(one.body, /Bia|Leo|Fora/)
  const all = await call('owner', 'office')
  assert.equal(all.json().registros.length, 9)
  assert.match(all.body, /9991/)
  assert.doesNotMatch(all.body, /Fora|nota oculta|https:|hash|cookie|token|invoice|manual-b-/)
  await initialize(db)
  await initialize(db)
  const audit = await db.query('SELECT * FROM export_audit')
  assert.equal(audit.rowCount, 4)
  assert.doesNotMatch(JSON.stringify(audit.rows), /@example|password|hash|nome|Ana|token/)
  await assert.rejects(db.query('DELETE FROM export_audit'))
  await db.query('UPDATE organizations SET active=false WHERE id=$1', [org])
  assert.equal((await call('Ana', 'self')).statusCode, 403)
  assert.equal((await call('owner', 'office')).statusCode, 403)
  assert.equal((await call('Fora', 'self')).statusCode, 200)
})

test('Exportação • múltiplos lotes, expiração do trial, ausência de segredos e limite por IP', async (t) => {
  const { db, org, call } = await setup(t)
  await db.query(
    `INSERT INTO patients(psychologist_id,name,email,frequency)
 SELECT $1,'Teste '||n,n||'@example.test','weekly' FROM generate_series(1,415) n`,
    [org],
  )
  await db.query(
    `WITH prior AS (INSERT INTO signup_requests(id,email,requested_at,expires_at,verified_at)
 SELECT id,email,'2033-01-01','2033-01-02','2033-01-01' FROM accounts WHERE email='titular@example.test' RETURNING id)
 INSERT INTO organization_trials(organization_id,account_id,request_id,document_tag,started_at,ends_at,days,notice_days,consent_version)
 SELECT $1,id,id,'fixture','2033-01-01','2033-01-31',30,ARRAY[7,3],'fixture' FROM prior`,
    [org],
  )
  const result = await call('owner', 'office')
  assert.equal(result.statusCode, 200)
  const records = result.json().registros
  assert.equal(records.length, 424)
  assert.equal(new Set(records.map((r: { paciente: number }) => r.paciente)).size, 418)
  for (let i = 0; i < 6; i++)
    assert.equal(
      (await call('owner', 'office', undefined, { ip: '127.0.0.99', context: '' })).statusCode,
      i === 5 ? 429 : 403,
    )
})

test('Exportação • revogação já em andamento prevalece sobre pedido com senha válida', async (t) => {
  const { db, org, pro, call } = await setup(t)
  const tx = await db.connect()
  try {
    await tx.query('BEGIN')
    await tx.query('SELECT FROM organizations WHERE id=$1 FOR UPDATE', [org])
    await tx.query(
      'UPDATE memberships SET active=false WHERE organization_id=$1 AND account_id=$2',
      [org, pro.id],
    )
    const pending = call('pro', 'practice').then((x) => x)
    const pid = (await tx.query('SELECT pg_backend_pid() AS id')).rows[0].id
    let waiting = false
    for (let i = 0; i < 160 && !waiting; i++) {
      await wait(15)
      waiting = !!(
        await db.query(
          "SELECT FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT FROM organizations WHERE id=$1 AND active FOR SHARE%' AND $1=ANY(pg_blocking_pids(pid))",
          [pid],
        )
      ).rowCount
    }
    await tx.query('COMMIT')
    assert.equal((await pending).statusCode, 403)
    assert.ok(waiting)
    assert.equal((await db.query('SELECT FROM export_audit')).rowCount, 0)
  } finally {
    await tx.query('ROLLBACK')
    tx.release()
  }
})
