import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { NotPublished } from '../server/mail.ts'
import { randomBytes } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, seedOffice, seedSession } from './fixture.ts'
import { initialize } from '../server/db.ts'
import { hashPassword, tokenHash } from '../server/auth.ts'
import type { TeamList } from '../contracts.ts'

const secret = () => randomBytes(20).toString('hex')
const invite = { name: 'Equipe Exemplo', email: 'equipe@example.test', role: 'secretary' }
const path = 'team/invites'
async function setup(t: TestContext, offline = false) {
  let now = new Date('2032-04-01T12:00Z')
  const { app, db, outbox, mail, admin } = await fixture(
    t,
    false,
    () => now,
    null,
    null,
    undefined,
    {
      delivery: (local) => ({
        publish: async (id, letter) => {
          if (offline) throw new NotPublished()
          await local.publish(id, letter)
        },
      }),
    },
  )
  const office = await seedOffice(db, 'dona@example.test', '11/101')
  const other = await seedOffice(db, 'outra@example.test', '11/102')
  const a = secret(),
    b = secret()
  await seedSession(db, a, office.id)
  await seedSession(db, b, other.id)
  const call = (
    url: string,
    token: string,
    payload?: object,
    method: 'POST' | 'GET' | 'PATCH' | 'PUT' = payload ? 'POST' : 'GET',
  ) =>
    app.inject({
      url: '/api/' + url,
      method,
      headers: { 'x-psique': '1' },
      cookies: { psique: token },
      payload,
    })
  const list = async (token = a) => (await call('team', token)).json<TeamList>()
  const login = async (email: string, password: string) => call('login', '', { email, password })
  const seen = new Set<string>()
  async function next() {
    const files = (await readdir(outbox)).filter((name) => !seen.has(name))
    assert.equal(files.length, 1)
    seen.add(files[0])
    const file = join(outbox, files[0])
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    const data = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(data.type, 'team_invite')
    assert.match(data.path, /^\/equipe\/aceitar#[a-f0-9]{64}$/)
    return data.path.split('#')[1] as string
  }
  const accept = (token: string, role: string, password?: string) =>
    call(path + '/accept', '', {
      token,
      role,
      consent: 'yes',
      ...(password ? { password, confirmation: password } : {}),
    })
  const check = (token: string) => call(path + '/check', '', { token })
  return {
    db,
    app,
    admin,
    office,
    other,
    a,
    b,
    call,
    list,
    login,
    accept,
    check,
    next,
    mail,
    advance: () => {
      now = new Date(now.getTime() + 86400000)
    },
    online: () => {
      offline = false
    },
  }
}

test('Função ativa governa Meu Perfil e habilitação; dados profissionais históricos sobrevivem à secretaria e gestão', async (t) => {
  const { app, db, call, login, accept, next, list, a, b, office } = await setup(t)
  const person = { name: 'Profissional fictício', email: 'perfil-historico@example.test', role: 'professional', activity: 'psychology', crp: '11/777' }
  const password = secret()
  assert.equal((await call(path, a, person)).statusCode, 202)
  assert.equal((await accept(await next(), 'professional', password)).statusCode, 200)
  const signedIn = async () => {
    const r = await login(person.email, password)
    assert.equal(r.statusCode, 200, r.body)
    return r.cookies[0].value
  }
  let token = await signedIn()
  const read = async () => {
    const r = await call('profile', token)
    assert.equal(r.statusCode, 200, r.body)
    return r.json()
  }
  const p = await read()
  assert.equal(p.activity, 'psychology')
  const initial = { name: p.name, phone: '', display_name: 'Nome público fictício', specialty_codes: ['clinical'], crp: p.crp, revision: p.profile_revision, password }
  assert.equal((await call('profile', token, initial, 'PUT')).statusCode, 200)
  const member = (await list()).members[0]
  const admission = await call('patients?professional_id=self', token, { name: 'Paciente fictício', email: 'paciente-papel@example.test', frequency: 'single' })
  assert.equal(admission.statusCode, 201, admission.body)
  const patient = admission.json()
  await db.query('UPDATE patients SET portal_password=$1 WHERE id=$2', [await hashPassword(password), patient.id])
  const imported = await app.inject({method:'POST',url:'/api/portal/import',payload:{email:patient.email,password,old_password:password,psychologist_id:office.psychologist_id},headers:{'x-psique':'1'}})
  assert.equal(imported.statusCode,200,imported.body)
  const portal = await app.inject({ method:'POST',url:'/api/portal/login',payload:{ email: patient.email,password,psychologist_id:office.psychologist_id },headers:{'x-psique':'1'} })
  assert.equal(portal.statusCode,200,portal.body)
  const portalToken = portal.cookies[0].value
  const portalProfile = () => app.inject({url:'/api/portal/me',cookies:{psique_patient:portalToken}})
  assert.equal((await portalProfile()).statusCode,200)
  const snapshot = async () => (await db.query(
    'SELECT activity,crp,display_name,specialties AS legacy_specialties,(SELECT array_agg(code ORDER BY code) FROM professional_specialties s WHERE s.organization_id=p.organization_id AND s.account_id=p.account_id AND retired_at IS NULL) AS specialty_codes FROM professional_profiles p WHERE organization_id=$1 AND account_id=$2',
    [office.psychologist_id, member.id],
  )).rows[0]
  const history = await snapshot()
  async function change(role: string, fields: object = {}) {
    const m = (await list()).members[0]
    assert.equal(m.id, member.id)
    assert.equal((await call('team/members/' + m.id + '/invite', a, { revision: m.revision, role, ...fields })).statusCode, 202)
    assert.equal((await call('profile', token)).statusCode, 401)
    assert.equal((await call('me', token)).statusCode, 401)
    assert.equal((await accept(await next(), role)).statusCode, 200)
    token = await signedIn()
  }
  for (const role of ['secretary', 'manager']) {
    await change(role)
    const current = await read()
    const basic = { name: current.name, phone: '47999999999', revision: current.profile_revision }
    // Mesmo com senha correta, o vínculo administrativo não autoriza o campo profissional.
    for (const patch of [{ specialty_codes: ['health'] }, { crp: '11/778' }, { display_name: 'Nome público indevido' }]) {
      const invalid = await call('profile', token, { ...basic, ...patch, password }, 'PUT')
      assert.equal(invalid.statusCode, 403, invalid.body)
      assert.deepEqual(await snapshot(), history)
    }
    for (const k of ['activity', 'crp', 'display_name', 'legacy_specialties','specialty_codes']) assert.equal(current[k], null, k)
    const me = (await call('me', token)).json()
    assert.equal(me.membership_role, role)
    assert.equal(me.activity, null)
    assert.equal(me.crp, null)
    assert.equal((await call('profile/verification', token)).statusCode, 403)
    assert.equal((await call('patients?professional_id=self', token)).statusCode, 403)
    const patients = await call('patients?professional_id=' + member.id, a)
    assert.equal(patients.statusCode,200)
    assert.ok(patients.json().some((v:{id:string})=>v.id===patient.id))
    assert.equal((await portalProfile()).statusCode,200)
    assert.equal((await call('team/' + member.id + '/record', b)).statusCode, 404)
    assert.equal((await call('profile', token, basic, 'PUT')).statusCode, 200)
    assert.equal((await read()).phone, '+5547999999999')
    assert.deepEqual(await snapshot(), history)
  }
  await change('professional', { activity: person.activity, crp: person.crp })
  assert.deepEqual(await snapshot(), history)
  const restored = await read()
  for (const k of ['activity', 'crp', 'display_name', 'legacy_specialties','specialty_codes']) assert.deepEqual(restored[k], history[k], k)
  assert.equal(restored.phone, '+5547999999999')
  const recovered = await call('patients?professional_id=self', token)
  assert.equal(recovered.statusCode,200)
  assert.ok(recovered.json().some((v:{id:string})=>v.id===patient.id))
  assert.equal((await portalProfile()).statusCode,200)
  assert.equal((await call('profile/verification', token)).statusCode, 200)
})

test('Ficha do integrante acompanha convite e vínculo somente para o titular do consultório', async (t) => {
  const { db, call, list, login, accept, check, next, a, b } = await setup(t)
  const details = {
    birth_date: '1993-05-02',
    address: 'Rua de Teste, 12',
    marital_status: 'married',
    partner: 'Parceiro Exemplo',
    father: 'Pai Exemplo',
    mother: 'Mãe Exemplo',
    education: 'higher_complete',
    occupation: 'Assistente',
    workplace: 'Local Exemplo',
    frequency: 'biweekly',
  }
  const payload = {
    ...invite,
    ...details,
    cpf: '123.456.789-09',
    mobile: '(11) 99999-1111',
    landline: '(11) 3333-1111',
    fee: '125,25',
  }
  for (const invalid of [
    { emergency_phone: '' },
    { emergency_name: '' },
    { secondary_name: '' },
    { secondary_phone: '' },
    { birth_date: '2033-04-01' },
    { cpf: '123' },
    { photo: 'inválida' },
    { fee: '-1' },
  ])
    assert.equal((await call(path, a, { ...payload, ...invalid })).statusCode, 400)
  const expected = {
    registration: {
      ...details,
      cpf: '12345678909',
      mobile: '+5511999991111',
      landline: '+551133331111',
      fee_cents: 12525,
    },
  }
  const record = (id: string, token = a) => call('team/' + id + '/record', token)
  assert.equal((await call(path, a, payload)).statusCode, 202)
  const initial = await next()
  const pending = await list()
  const { id, revision } = pending.invites[0]
  assert.deepEqual((await record(id)).json(), expected)
  assert.equal((await record(id, b)).statusCode, 404)
  assert.doesNotMatch(
    JSON.stringify(pending) + (await check(initial)).body,
    /registration|12345678909|workplace/,
  )
  assert.equal((await call(path + '/' + id + '/resend', a, { revision })).statusCode, 202)
  const password = secret()
  assert.equal((await accept(await next(), 'secretary', password)).statusCode, 200)
  const member = (await list()).members[0]
  assert.deepEqual((await record(member.id)).json(), expected)
  assert.equal((await record(member.id, b)).statusCode, 404)
  assert.equal(
    (await record(member.id, (await login(invite.email, password)).cookies[0].value)).statusCode,
    403,
  )
  assert.equal((await record(id)).statusCode, 404)
  assert.equal(
    (
      await call('team/members/' + member.id + '/invite', a, {
        revision: member.revision,
        role: 'manager',
      })
    ).statusCode,
    202,
  )
  assert.deepEqual((await record((await list()).invites[0].id)).json(), expected)
  assert.equal((await accept(await next(), 'manager')).statusCode, 200)
  assert.deepEqual((await record(member.id)).json(), expected)
  assert.equal(
    (await call(path, a, { ...payload, email: 'cancelado@example.test' })).statusCode,
    202,
  )
  const last = (await list()).invites[0]
  assert.equal(
    (await call(path + '/' + last.id + '/cancel', a, { revision: last.revision })).statusCode,
    200,
  )
  assert.equal((await record(last.id)).statusCode, 404)
  assert.equal((await db.query("SELECT FROM team_invites WHERE registration <> '{}'")).rowCount, 0)
})

test('Convite de equipe exige aceite, persiste verificação e invalida sessões em mudança de papel e revogação', async (t) => {
  const { db, call, list, login, accept, check, next, advance, a, b, office, admin } =
    await setup(t)
  const root = (await login(admin.email, admin.password)).cookies[0].value
  for (const token of [root, ''])
    assert.equal((await call('team', token)).statusCode, token ? 403 : 401)
  for (const data of [
    { role: 'admin' },
    { role: 'owner' },
    { organization_id: office.psychologist_id },
    { password: secret() },
    { role: 'professional' },
    { activity: 'psychology' },
    { role: 'professional', activity: 'psychology' },
    { role: 'professional', activity: 'other', crp: '11/234' },
  ]) {
    assert.equal((await call(path, a, { ...invite, ...data })).statusCode, 400)
  }
  const pair = await Promise.all([
    call(path, a, invite),
    call(path, a, { ...invite, email: ' EQUIPE@EXAMPLE.TEST ' }),
  ])
  assert.deepEqual(pair.map((r) => r.statusCode).sort(), [202, 409])
  const first = await next()
  assert.equal((await db.query('SELECT FROM accounts WHERE email=$1', [invite.email])).rowCount, 0)
  const pending = await list()
  assert.equal(pending.invites.length, 1)
  const item = pending.invites[0]
  assert.doesNotMatch(JSON.stringify(pending), /token_hash|password|issuer_id|[0-9a-f]{64}/)
  assert.deepEqual((await list(b)).invites, [])
  const route = path + '/' + item.id
  assert.equal((await call(route + '/resend', b, { revision: 1 })).statusCode, 409)
  assert.equal((await call(route + '/cancel', b, { revision: 1 })).statusCode, 409)
  assert.equal((await check(first)).statusCode, 200)
  advance()
  assert.equal((await check(first)).statusCode, 400)
  assert.equal((await accept(first, 'secretary', secret())).statusCode, 400)
  assert.equal((await list()).invites[0].state, 'expired')
  assert.equal((await call(route + '/resend', a, { revision: 1 })).statusCode, 202)
  const old = await next()
  assert.equal((await call(route + '/resend', a, { revision: 2 })).statusCode, 202)
  const token = await next()
  assert.equal((await check(old)).statusCode, 400)
  assert.equal((await call('portal/activate/check', '', { token })).statusCode, 400)
  assert.equal((await accept(token, 'manager', secret())).statusCode, 400)
  assert.equal((await call(path + '/accept', '', { token, role: 'secretary' })).statusCode, 400)
  const password = secret()
  assert.equal((await accept(first, 'secretary', password)).statusCode, 400)
  const accepted = await Promise.all([
    accept(token, 'secretary', password),
    accept(token, 'secretary', password),
  ])
  assert.deepEqual(accepted.map((r) => r.statusCode).sort(), [200, 400])
  assert.equal((await check(token)).statusCode, 400)
  assert.equal(
    (
      await db.query('SELECT FROM accounts WHERE email=$1 AND email_verified_at IS NOT NULL', [
        invite.email,
      ])
    ).rowCount,
    1,
  )
  const {
    members: [member],
  } = await list()
  const staff = (await login(invite.email, password)).cookies[0].value
  assert.equal((await call('team', staff)).statusCode, 403)
  assert.equal((await call(path, staff, invite)).statusCode, 403)
  const change = 'team/members/' + member.id
  const alter = {
    revision: member.revision,
    role: 'professional',
    activity: 'psychology',
    crp: '11/234',
  }
  assert.equal((await call(change + '/invite', b, alter)).statusCode, 409)
  assert.equal(
    (await call(change + '/invite', a, { ...alter, email: 'another@example.test' })).statusCode,
    400,
  )
  assert.equal((await call(change + '/invite', a, { ...alter, role: 'owner' })).statusCode, 400)
  assert.equal(
    (await call('team/members/' + office.id + '/revoke', a, { revision: 1 })).statusCode,
    409,
  )
  const competing = await Promise.all([
    call(change + '/invite', a, alter),
    call(change + '/invite', a, alter),
  ])
  assert.deepEqual(competing.map((r) => r.statusCode).sort(), [202, 409])
  assert.equal((await call('me', staff)).statusCode, 401)
  const renewal = await next()
  assert.equal((await check(renewal)).json().returning, true)
  assert.equal((await accept(renewal, 'professional', secret())).statusCode, 400)
  assert.equal((await accept(renewal, 'professional')).statusCode, 200)
  const memberAgain = (await list()).members[0]
  assert.equal(memberAgain.id, member.id)
  assert.equal(memberAgain.crp, alter.crp)
  const fresh = (await login(invite.email, password)).cookies[0].value
  assert.equal((await call('leads/reviews', fresh)).statusCode, 403)
  assert.equal((await call('appointments', fresh)).statusCode, 403)
  assert.equal((await call('subscription', fresh)).statusCode, 403)
  assert.equal((await call(change + '/revoke', a, { revision: member.revision })).statusCode, 409)
  assert.equal(
    (await call(change + '/revoke', a, { revision: memberAgain.revision })).statusCode,
    200,
  )
  assert.equal((await call('me', fresh)).statusCode, 401)
  assert.equal((await login(invite.email, password)).statusCode, 401)
  const result = await list()
  assert.equal(result.members[0].state, 'revoked')
  assert.deepEqual(
    result.history.map((e) => e.action),
    ['revoked', 'accepted', 'invited', 'revoked', 'accepted', 'resent', 'resent', 'invited'],
  )
  await initialize(db)
  assert.deepEqual(await list(), result)
  await assert.rejects(
    db.query('UPDATE memberships SET active=false WHERE account_id=$1', [office.id]),
    { code: '23514' },
  )
  await assert.rejects(db.query('DELETE FROM memberships WHERE account_id=$1', [office.id]), {
    code: '23514',
  })
  await assert.rejects(
    db.query(
      "INSERT INTO patients(psychologist_id,professional_id,name,email,frequency) VALUES($1,$2,'Nome','nome@example.test','weekly')",
      [office.psychologist_id, member.id],
    ),
    { code: '23514' },
  )
})

test('Conflito entre organizações não captura conta, convite cancelado e fila atrasada falham fechados', async (t) => {
  const { db, call, list, a, b, next, mail, online, check, accept, login, office } = await setup(
    t,
    true,
  )
  assert.equal((await call(path, a, invite)).statusCode, 202)
  const pending = (await list()).invites[0]
  assert.equal(
    (await call(path + '/' + pending.id + '/cancel', a, { revision: 1 })).statusCode,
    200,
  )
  online()
  await db.query("UPDATE mail_outbox SET retry_at='-infinity'")
  assert.equal(await mail.run(), true)
  assert.equal((await db.query("SELECT FROM mail_outbox WHERE state='discarded'")).rowCount, 1)
  const professional = { ...invite, role: 'professional', activity: 'other' }
  assert.equal((await call(path, a, professional)).statusCode, 202)
  const x = await next()
  assert.equal((await call(path, b, professional)).statusCode, 202)
  const y = await next()
  const password = secret()
  assert.equal((await accept(x, 'professional', password)).statusCode, 200)
  assert.equal((await accept(y, 'professional', secret())).statusCode, 409)
  const session = (await login(invite.email, password)).cookies[0].value
  assert.equal((await call('me', session)).json().organization_id, office.psychologist_id)
  assert.equal((await list(b)).members.length, 0)
  assert.equal((await list(a)).members[0].crp, null)
  const extra = { ...invite, email: 'convite@example.test' }
  await call(path, a, extra)
  const z = await next()
  assert.equal((await check(z)).statusCode, 200)
  await db.query('UPDATE organizations SET active=false WHERE id=$1', [office.psychologist_id])
  await db.query('UPDATE organizations SET active=true WHERE id=$1', [office.psychologist_id])
  assert.equal((await check(z)).statusCode, 400)
  assert.equal((await accept(z, 'secretary', secret())).statusCode, 400)
  assert.equal((await call('me', session)).statusCode, 401)
})

test('Sessão de proprietário revogada enquanto aguardava bloqueio não cria convites, pacientes ou consultas', async (t) => {
  const { db, call, office, a } = await setup(t)
  const org = office.psychologist_id
  const patient = (
    await call('patients', a, {
      name: 'Paciente',
      frequency: 'weekly',
      fee: '',
      email: 'p@example.test',
    })
  ).json()
  const tx = await db.connect()
  try {
    await tx.query('BEGIN')
    await tx.query('SELECT id FROM organizations WHERE id=$1 FOR UPDATE', [org])
    const pending = Promise.all([
      call(path, a, invite),
      call('patients/' + patient.id + '/invite', a, { expected_email: patient.email }),
      call('patients', a, { name: 'Novo', frequency: 'weekly', fee: '', email: 'n@example.test' }),
      call('appointments', a, {
        patient_id: patient.id,
        date: '2032-04-12',
        time: '09:00',
        mode: 'online',
      }),
    ])
    let waiting = 0
    for (let attempt = 0; waiting < 4 && attempt < 150; attempt++) {
      waiting =
        (
          await tx.query(`WITH RECURSIVE blocked(pid) AS (SELECT pg_backend_pid() UNION SELECT p.pid FROM pg_locks p JOIN blocked b ON b.pid=ANY(pg_blocking_pids(p.pid)) WHERE NOT p.granted)
 SELECT FROM blocked WHERE pid<>pg_backend_pid()`)
        ).rowCount ?? 0
      if (waiting < 4) await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await tx.query('DELETE FROM sessions WHERE token_hash=$1', [tokenHash(a)])
    await tx.query('COMMIT')
    assert.equal(waiting, 4)
    assert.deepEqual(
      (await pending).map((r) => r.statusCode),
      [403, 403, 403, 403],
    )
    for (const table of ['team_invites', 'team_audit', 'appointments', 'mail_outbox'])
      assert.equal((await db.query('SELECT FROM ' + table)).rowCount, 0)
    assert.equal((await db.query('SELECT FROM patients WHERE link_hash IS NULL')).rowCount, 1)
  } finally {
    await tx.query('ROLLBACK')
    tx.release()
  }
})
