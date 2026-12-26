import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { database, initialize, assertSchemaReady } from '../server/db.ts'
import { viewer } from '../server/portal-access.ts'
import { randomUUID, randomBytes, createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, seedOffice } from './fixture.ts'
import { hashPassword, tokenHash } from '../server/auth.ts'

async function setup(t: TestContext) {
  const { app, db, outbox } = await fixture(t)
  const email = 'ana@example.test',
    password = randomUUID()
  async function clinic(index: number, legacy?: string) {
    const { id: professional, psychologist_id: office } = await seedOffice(
      db,
      'owner' + index + '@example.test',
      '22/400' + index,
      'Local ' + index,
    )
    const token = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '')
    const {
      rows: [p],
    } = await db.query(
      `INSERT INTO patients(psychologist_id,name,email,frequency,portal_password,link_hash,link_expires_at,link_clinic_version)
  VALUES($1,$2,$3,'weekly',$4,$5,clock_timestamp()+interval '1 day',0) RETURNING id`,
      [
        office,
        'Paciente ' + index,
        email,
        legacy ? await hashPassword(legacy) : null,
        legacy ? null : tokenHash(token),
      ],
    )
    const {
      rows: [session],
    } = await db.query(
      `INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,status)
    VALUES($1,$2,'2025-03-10 13:00Z','2025-03-10 14:00Z','in_person','completed') RETURNING id`,
      [office, p.id],
    )
    await db.query(
      `INSERT INTO patient_charges(psychologist_id,patient_id,appointment_id,source,method,cents,due,state,reference)
    VALUES($1,$2,$3,'manual','pix',$4,'2025-03-09','open',$5)`,
      [office, p.id, session.id, 1000 * index, 'manual-b-' + randomUUID()],
    )
    return { office, token, patient: p.id, professional, session: session.id }
  }
  const call = (
    route: string,
    cookie = '',
    payload?: object,
    office?: string,
    method: 'GET' | 'POST' | 'PUT' = payload ? 'POST' : 'GET',
    context?: string,
  ) =>
    app.inject({
      method,
      url: '/api/portal/' + route,
      payload,
      cookies: { psique_patient: cookie },
      headers: {
        'x-psique': '1',
        ...(office ? { 'x-psique-office': office } : {}),
        ...(context ? { 'x-psique-context': context } : {}),
      },
    })
  async function login(pass = password) {
    const res = await call('login', '', { email, password: pass })
    assert.equal(res.statusCode, 200, res.body)
    return res.cookies[0].value
  }
  async function letter() {
    const file = (await readdir(outbox)).find((f) => f.endsWith('.json'))
    assert.ok(file)
    return JSON.parse(await readFile(join(outbox, file), 'utf8')).path.split('#')[1] as string
  }
  const activate = (token: string, pass = password) =>
    call('activate', '', { token, password: pass, confirmation: pass })
  return { app, db, clinic, call, activate, login, email, password, letter }
}

test('Conta pessoal: convite explícito, visão consolidada, histórico, escopo de ficha e revogação independente', async (t) => {
  const { clinic, db, call, activate, login, password } = await setup(t)
  const a = await clinic(1),
    b = await clinic(2),
    c = await clinic(3)
  const ok = await activate(a.token)
  assert.equal(ok.statusCode, 200, ok.body)
  const first = await login()
  assert.equal((await activate(b.token, randomUUID())).statusCode, 400)
  assert.deepEqual(
    (await Promise.all([activate(b.token), activate(b.token)])).map((r) => r.statusCode).sort(),
    [200, 400],
  )
  assert.equal((await call('summary', first)).json().offices.length, 1)
  assert.equal((await call('profile', first, undefined, b.office)).statusCode, 401)
  await db.query(
    `INSERT INTO office_preferences(organization_id,title,palette,portal_brand,reminders)
   VALUES($1,'Nome reservado','lilac',false,false),($2,'Horizonte','lilac',true,false)`,
    [a.office, b.office],
  )
  const cookie = await login()
  const r = await call('summary', cookie)
  assert.equal(r.statusCode, 200, r.body)
  const data = r.json()
  assert.equal(data.offices.length, 2)
  assert.equal(
    data.offices.find((o: { office_id: string }) => o.office_id === b.office).office_name,
    'Horizonte',
  )
  assert.doesNotMatch(r.body, /Nome reservado/)
  assert.equal(data.counts.completed, 2)
  assert.equal(data.finance.cents, 3000)
  assert.deepEqual(
    data.offices.map((o: { professionals: { completed: number }[] }) => o.professionals[0].completed),
    [1, 1],
  )
  assert.equal(data.offices[0].professionals[0].photo, null)
  assert.doesNotMatch(
    r.body,
    /Paciente 3|Local 3|portal_password|portal_account_id|registration|token_hash/,
  )
  const page = await call('sessions/page', cookie, {
    filter: 'completed',
    office_id: b.office,
    professional_id: b.professional,
  })
  assert.equal(page.statusCode, 200, page.body)
  assert.deepEqual(
    page.json().items.map((i: { id: string }) => i.id),
    [b.session],
  )
  assert.equal(
    (await call('sessions/page', cookie, { filter: 'completed', office_id: c.office })).json().total,
    0,
  )
  const charges = await call('statement/page', cookie, {})
  assert.deepEqual(
    charges
      .json()
      .items.map((i: { office_id: string }) => i.office_id)
      .sort(),
    [a.office, b.office].sort(),
  )
  assert.doesNotMatch(charges.body, /Nome reservado/)
  assert.equal(
    charges.json().items.find((i: { office_id: string }) => i.office_id === b.office).office_name,
    'Horizonte',
  )
  assert.equal((await call('profile', cookie)).statusCode, 401)
  assert.equal((await call('profile', cookie, undefined, b.office)).json().name, 'Paciente 2')
  assert.equal((await call('profile', cookie, undefined, c.office)).statusCode, 401)
  assert.equal((await call('reminders', cookie, { reminders: false }, c.office, 'PUT')).statusCode, 401)
  assert.equal(
    (await call('professional-reports', cookie, { category: 'other' }, c.office)).statusCode,
    401,
  )
  assert.equal(
    (
      await call(
        'professional-reports',
        cookie,
        { category: 'other', professional_id: c.professional },
        a.office,
      )
    ).statusCode,
    401,
  )
  const context = String(r.headers['x-psique-context'])
  const payload = { scope: 'self', password, confirm: 'export-v1' }
  assert.equal((await call('export', cookie, payload, c.office, 'POST', context)).statusCode, 403)
  const own = await call('export', cookie, payload, b.office, 'POST', context)
  assert.equal(own.statusCode, 200, own.body.slice(0, 240))
  assert.match(own.body, /Paciente 2/)
  assert.doesNotMatch(own.body, /Paciente 1/)
  await db.query('UPDATE organizations SET active=false WHERE id=$1', [b.office])
  assert.deepEqual(
    (await call('summary', cookie)).json().offices.map((o: { office_id: string }) => o.office_id),
    [a.office],
  )
  await db.query('UPDATE organizations SET active=true WHERE id=$1', [b.office])
  assert.equal((await call('summary', cookie)).json().offices.length, 1)
  const renewed = await login()
  assert.equal((await call('summary', renewed)).json().offices.length, 2)
  await db.query("UPDATE patients SET email='novo@example.test' WHERE id=$1", [a.patient])
  assert.equal((await call('profile', renewed, undefined, a.office)).statusCode, 401)
  assert.equal((await call('summary', renewed)).json().offices[0].office_id, b.office)
})

test('Acesso antigo requer ambas as senhas. Recuperação é pessoal e invalida sessões e links anteriores', async (t) => {
  const { clinic, call, login, email, password, letter, db } = await setup(t)
  const old = randomUUID(),
    a = await clinic(1, old),
    b = await clinic(2, old)
  const claim = (id: string, personal: string, prior = old) =>
    call('import', '', { psychologist_id: id, email, old_password: prior, password: personal })
  assert.equal((await claim(a.office, password, randomUUID())).statusCode, 400)
  assert.equal((await claim(a.office, password)).statusCode, 200)
  const first = await login()
  assert.equal((await claim(b.office, randomUUID())).statusCode, 400)
  assert.equal((await claim(b.office, password)).statusCode, 200)
  assert.equal((await claim(b.office, password)).statusCode, 400)
  const second = await login()
  assert.equal((await call('summary', first)).json().offices.length, 1)
  assert.equal((await call('summary', second)).json().offices.length, 2)
  const request = await call('password/request', '', { email })
  assert.equal(request.statusCode, 202, request.body)
  const token = await letter()
  assert.equal((await call('password/reset/check', '', { token })).json().email, email)
  const next = randomUUID()
  const reset = () => call('password/reset', '', { token, password: next, confirmation: next })
  assert.deepEqual((await Promise.all([reset(), reset()])).map((r) => r.statusCode).sort(), [200, 400])
  for (const s of [first, second]) assert.equal((await call('summary', s)).statusCode, 401)
  const session = await login(next),
    other = await login(next)
  assert.equal(
    (
      await call(
        'password',
        session,
        { current: next, password, confirmation: password },
        undefined,
        'PUT',
      )
    ).statusCode,
    200,
  )
  assert.equal((await call('summary', other)).statusCode, 401)
  assert.equal((await call('summary', session)).json().offices.length, 2)
  await db.query('UPDATE patients SET portal_password=NULL WHERE email=$1', [email])
  const empty = await login()
  assert.deepEqual((await call('summary', empty)).json().offices, [])
  assert.deepEqual((await call('statement/page', empty, {})).json().items, [])
})

test('Migração 15 preserva acessos separados e só promove a credencial única', async (t) => {
  const schema = 'portal_migration_' + randomBytes(8).toString('hex')
  const db = database('-c search_path=' + schema)
  await db.query('CREATE SCHEMA ' + schema)
  t.after(async () => {
    try {
      await db.query('DROP SCHEMA ' + schema + ' CASCADE')
    } finally {
      await db.end()
    }
  })
  // Reconstruir o formato exato da versão publicada anterior. O ledger nasce
  // aqui, sem truncar ou desproteger um ledger de instalação existente.
  const migrations = (await readdir(new URL('../server/migrations/', import.meta.url)))
    .filter((f) => /^00(?:0[2-9]|1[0-5])_.*\.sql$/.test(f))
    .sort()
  assert.equal(migrations.length, 14)
  const priorSql = await Promise.all([
    readFile(new URL('../server/schema.sql', import.meta.url), 'utf8'),
    ...migrations.map((f) => readFile(new URL('../server/migrations/' + f, import.meta.url), 'utf8')),
  ])
  const tx = await db.connect()
  try {
    await tx.query('BEGIN')
    await tx.query(
      `CREATE TABLE psique_schema_migrations (version integer PRIMARY KEY CHECK(version>0),sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),applied_at timestamptz NOT NULL DEFAULT clock_timestamp())`,
    )
    await tx.query(
      `CREATE FUNCTION psique_protect_schema_migrations() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Histórico de migração imutável' USING ERRCODE='23514'; END $$`,
    )
    await tx.query(
      `CREATE TRIGGER psique_protect_schema_migrations BEFORE UPDATE OR DELETE OR TRUNCATE ON psique_schema_migrations FOR EACH STATEMENT EXECUTE FUNCTION psique_protect_schema_migrations()`,
    )
    for (let i = 0; i < priorSql.length; i++) {
      const sql = priorSql[i].replace(/\r\n/g, '\n')
      await tx.query(sql)
      await tx.query('INSERT INTO psique_schema_migrations(version,sha256) VALUES($1,$2)', [
        i + 1,
        createHash('sha256').update(sql, 'utf8').digest('hex'),
      ])
    }
    await tx.query('COMMIT')
  } finally {
    await tx.query('ROLLBACK').catch(() => {})
    tx.release()
  }

  const a = await seedOffice(db, 'migrate-a@example.test', '22/4011')
  const b = await seedOffice(db, 'migrate-b@example.test', '22/4012')
  const unique = 'migrate-one@example.test',
    shared = 'migrate-two@example.test'
  const insert = async (office: string, email: string, pass: string | null) => {
    const {
      rows: [p],
    } = await db.query(
      "INSERT INTO patients(psychologist_id,name,email,frequency,portal_password) VALUES($1,'Paciente fictício',$2,'weekly',$3) RETURNING id,portal_version",
      [office, email, pass],
    )
    if (pass)
      await db.query(
        "INSERT INTO patient_sessions(token_hash,psychologist_id,patient_id,patient_version,clinic_version,expires_at) VALUES($1,$2,$3,$4,0,now()+interval '1 day')",
        [tokenHash(p.id), office, p.id, p.portal_version],
      )
    return p.id
  }
  const one = await insert(a.psychologist_id, unique, 'credential-one')
  const inactive = await insert(b.psychologist_id, unique, null)
  const left = await insert(a.psychologist_id, shared, 'left-password')
  const right = await insert(b.psychologist_id, shared, 'right-password')
  await initialize(db)
  await assertSchemaReady(db)
  await initialize(db)
  assert.deepEqual((await db.query('SELECT email,password_hash FROM portal_accounts')).rows, [
    { email: unique, password_hash: 'credential-one' },
  ])
  assert.deepEqual(
    (await db.query('SELECT id FROM patients WHERE portal_account_id IS NOT NULL')).rows,
    [{ id: one }],
  )
  assert.equal(
    (await db.query('SELECT portal_password FROM patients WHERE id=$1', [inactive])).rows[0]
      .portal_password,
    null,
  )
  assert.equal(
    (await db.query('SELECT count(*)::int AS n FROM patient_professionals WHERE active')).rows[0].n,
    4,
  )
  const access = async (id: string) =>
    (await db.query(viewer, [tokenHash(id)])).rows.map((row) => row.id)
  assert.deepEqual(await access(one), [])
  for (const [id, password] of [
    [left, 'left-password'],
    [right, 'right-password'],
  ]) {
    assert.deepEqual(await access(id), [id])
    assert.equal(
      (await db.query('SELECT portal_password FROM patients WHERE id=$1', [id])).rows[0].portal_password,
      password,
    )
  }
  await db.query("UPDATE patients SET email='changed@example.test' WHERE id=$1", [left])
  assert.deepEqual(await access(left), [])
  assert.deepEqual(await access(right), [right])
})
