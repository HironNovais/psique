import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, seedMember } from './fixture.ts'
import { registerPractice } from '../server/organizations.ts'
import { hashPassword } from '../server/auth.ts'
import { totpCode } from '../server/security.ts'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
const password = 'senha fictícia de teste'
async function letters(outbox: string) {
  return Promise.all(
    (await readdir(outbox))
      .filter((n) => n.endsWith('.json'))
      .map(async (f) => JSON.parse(await readFile(join(outbox, f), 'utf8'))),
  )
}
test('Meu Perfil: identidade própria, reautenticação, organização, e-mail confirmado, sessão e CRP protegido', async (t) => {
  const { app, db, outbox } = await fixture(t)
  const owner = await registerPractice(
      db,
      {
        name: 'Pessoa fictícia',
        email: 'owner@example.test',
        plan: 'monthly',
        active: true,
        crp: '12/54321',
      },
      await hashPassword(password),
    ),
    other = await registerPractice(
      db,
      {
        name: 'Outra pessoa',
        email: 'other@example.test',
        plan: 'monthly',
        active: true,
        crp: '12/12',
      },
      await hashPassword(password),
    ),
    secretary = await seedMember(
      db,
      owner.psychologist_id,
      'secretary',
      'staff@example.test',
      password,
    )
  const login = (email: string, pw: string, factor?: string) =>
      app.inject({
        method: 'POST',
        url: '/api/login',
        payload: { email, password: pw, factor },
        headers: { 'x-psique': '1' },
      }),
    tok = (r: Awaited<ReturnType<typeof login>>) =>
      r.cookies.find((c) => c.name === 'psique')!.value,
    call = (url: string, token = '', method: 'GET' | 'POST' | 'PUT' = 'GET', payload?: object) =>
      app.inject({
        url: '/api/' + url,
        method,
        payload,
        headers: { 'x-psique': '1', cookie: 'psique=' + token },
      })
  const a = tok(await login(owner.email, password)),
    b = tok(await login(owner.email, password)),
    s = tok(await login(secretary.email, password)),
    o = tok(await login(other.email, password))
  assert.equal((await call('profile')).statusCode, 401)
  const p = (await call('profile', a)).json()
  assert.equal(p.complete, false)
  assert.equal(p.organization.name, owner.name)
  assert.equal(p.identity_revision, 1)
  assert.equal((await call('profile', s)).json().organization, null)
  const info = {
    name: 'Nome civil novo',
    phone: '47999999999',
    display_name: 'Nome público',
    crp: '12/54321',
    specialty_codes: ['clinical'],
    revision: p.profile_revision,
  }
  assert.equal((await call('profile', a, 'PUT', info)).statusCode, 403)
  assert.equal(
    (await call('profile', a, 'PUT', { ...info, password, crp: '12/00012' })).statusCode,
    409,
  )
  assert.equal((await call('profile', a, 'PUT', { ...info, password })).statusCode, 200)
  const q = (await call('profile', a)).json()
  assert.equal(q.name, info.name)
  assert.equal(q.phone, '+5547999999999')
  assert.equal(q.identity_revision, 2)
  assert.equal((await call('profile', a, 'PUT', { ...info, password })).statusCode, 409)
  const specialization = {name:q.name, phone:q.phone, specialty_codes:['health'], revision:q.profile_revision}
  assert.equal((await call('profile',a,'PUT',specialization)).statusCode,403)
  assert.equal((await call('profile',a,'PUT',{...specialization,password})).statusCode,200)
  const changedSpecialty = (await call('profile',a)).json()
  assert.equal(changedSpecialty.identity_revision,q.identity_revision+1)
  assert.deepEqual(changedSpecialty.specialty_codes,specialization.specialty_codes)
  assert.equal(changedSpecialty.specialty_options.length,13)
  assert.equal((await call('profile',o)).json().specialty_codes.length,0)
  const specialtySnapshot = await db.query('SELECT code,retired_at IS NOT NULL AS retired FROM professional_specialties WHERE account_id=(SELECT id FROM accounts WHERE email=$1) ORDER BY id',[owner.email])
  assert.deepEqual(specialtySnapshot.rows,[{code:'clinical',retired:true},{code:'health',retired:false}])
  const choice={name:q.name,phone:q.phone,revision:changedSpecialty.profile_revision,password}
  for(const patch of [{specialties:'Texto livre'},{specialty_codes:['unknown']},{specialty_codes:['health','health']},{specialty_codes:null}])
    assert.equal((await call('profile',a,'PUT',{...choice,...patch})).statusCode,400)
  await db.query("UPDATE professional_specialty_catalog SET active=false WHERE code='clinical'")
  assert.equal((await call('profile',a,'PUT',{...choice,specialty_codes:['clinical']})).statusCode,400)


  const office = {
    name: 'Consultório de teste',
    legal_name: 'Pessoa fictícia',
    document: '12345678909',
    contact_email: 'contact@example.test',
    contact_phone: '',
    professional_address: 'Endereço profissional fictício',
    professional_cep: '89200-000',
    revision: q.organization.profile_revision,
    password,
  }
  assert.equal((await call('profile/organization', s, 'PUT', office)).statusCode, 403)
  assert.equal((await call('profile/organization', a, 'PUT', office)).statusCode, 200)
  assert.equal((await call('profile', a)).json().organization.document_kind, 'CPF')
  assert.equal((await call('profile', o)).json().organization.name, other.name)
  assert.ok(!(await call('profile', a)).body.includes(office.document))
  assert.ok(!(await call('professionals')).body.includes('contact@example.test'))
  const sessions = (await call('profile/sessions', a)).json()
  assert.equal(sessions.length, 2)
  assert.ok(!JSON.stringify(sessions).includes('token_hash'))
  const otherId = (await call('profile/sessions', o)).json()[0].id
  assert.equal(
    (await call('profile/sessions/revoke', a, 'POST', { id: otherId, password })).statusCode,
    404,
  )
  assert.equal(
    (
      await call('profile/sessions/revoke', a, 'POST', {
        id: sessions.find((x: { current: boolean }) => !x.current).id,
        password,
      })
    ).statusCode,
    200,
  )
  assert.equal((await call('me', b)).statusCode, 401)
  assert.equal(
    (await call('profile/email', a, 'POST', { email: other.email, password })).statusCode,
    409,
  )
  assert.equal(
    (await call('profile/email', a, 'POST', { email: 'new@example.test', password })).statusCode,
    202,
  )
  assert.equal((await call('profile', a)).json().email, owner.email)
  const old = (await letters(outbox)).find((x) => x.email === 'new@example.test').path.split('#')[1]
  assert.equal(
    (await call('profile/email', a, 'POST', { email: 'final@example.test', password })).statusCode,
    202,
  )
  const pending = (await letters(outbox))
    .find((x) => x.email === 'final@example.test')
    .path.split('#')[1]
  assert.equal((await call('profile/email/confirm', '', 'POST', { token: old })).statusCode, 400)
  const pair = await Promise.all([
    call('profile/email/confirm', '', 'POST', { token: pending }),
    call('profile/email/confirm', '', 'POST', { token: pending }),
  ])
  assert.deepEqual(pair.map((r) => r.statusCode).sort(), [200, 400])
  assert.equal((await call('me', a)).statusCode, 401)
  assert.equal((await login(owner.email, password)).statusCode, 401)
  const fresh = tok(await login('final@example.test', password))
  assert.ok((await call('profile', fresh)).json().email_verified_at)
  const newPassword = 'nova senha fictícia longa'
  assert.equal(
    (
      await call('profile/password', fresh, 'POST', {
        password,
        new_password: newPassword,
        confirmation: newPassword,
      })
    ).statusCode,
    200,
  )
  assert.equal((await call('me', fresh)).statusCode, 401)
  assert.equal((await login('final@example.test', password)).statusCode, 401)
  assert.equal((await login('final@example.test', newPassword)).statusCode, 200)
})
test('TOTP: código RFC, ativação, rejeição de replay, recuperação de uso único e reset preserva segundo fator', async (t) => {
  let now = new Date('2026-12-22T12:00:00Z'),
    ip = 1
  const { app, db, outbox } = await fixture(t, false, () => now)
  const owner = await registerPractice(
    db,
    {
      name: 'Pessoa teste',
      email: 'totp@example.test',
      plan: 'monthly',
      active: true,
      crp: '12/54321',
    },
    await hashPassword(password),
  )
  const login = (pw: string, factor?: string) =>
      app.inject({
        remoteAddress: '192.0.2.' + ip++,
        method: 'POST',
        url: '/api/login',
        payload: { email: owner.email, password: pw, factor },
        headers: { 'x-psique': '1' },
      }),
    tok = (r: Awaited<ReturnType<typeof login>>) =>
      r.cookies.find((c) => c.name === 'psique')!.value,
    call = (url: string, token = '', method: 'GET' | 'POST' = 'GET', payload?: object) =>
      app.inject({
        url: '/api/' + url,
        method,
        payload,
        headers: { 'x-psique': '1', cookie: 'psique=' + token },
      })
  assert.equal(totpCode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', new Date(59000)), '287082')
  const a = tok(await login(password)),
    b = tok(await login(password))
  const setup = (await call('profile/totp/start', a, 'POST', { password })).json()
  assert.match(setup.secret, /^[A-Z2-7]{32}$/)
  const code = totpCode(setup.secret, now),
    response = await call('profile/totp/confirm', a, 'POST', { password, code })
  assert.equal(response.statusCode, 200, response.body)
  const { codes } = response.json()
  assert.equal(codes.length, 10)
  assert.equal((await call('me', b)).statusCode, 401)
  assert.equal((await call('me', a)).statusCode, 200)
  const sessions = async () =>
    (await db.query('SELECT count(*) AS n FROM sessions WHERE account_id=$1', [owner.account_id])).rows[0].n
  const before = await sessions()
  const wrong = await login('outra senha de teste')
  assert.equal(wrong.statusCode, 401)
  assert.equal(wrong.json().code, 'unauthenticated')
  assert.doesNotMatch(wrong.json().message, /código|fatores/i)
  const challenge = await login(password)
  assert.equal(challenge.statusCode, 401)
  assert.equal(challenge.json().code, 'factor_required')
  assert.equal(challenge.cookies.length, 0)
  const replay = await login(password, code)
  assert.equal(replay.statusCode, 401)
  assert.ok(replay.json().fields.factor.length)
  assert.equal(await sessions(), before)
  now = new Date(+now + 30000)
  assert.equal((await login(password, totpCode(setup.secret, now))).statusCode, 200)
  assert.equal((await login(password, totpCode(setup.secret, now))).statusCode, 401)
  const recovery = await Promise.all([login(password, codes[0]), login(password, codes[0])])
  assert.deepEqual(recovery.map((r) => r.statusCode).sort(), [200, 401])
  assert.equal((await call('profile', a)).json().recovery_remaining, 9)
  const stored = (
    await db.query('SELECT totp_sealed,totp_pending FROM accounts WHERE id=$1', [owner.account_id])
  ).rows[0]
  assert.ok(stored.totp_sealed && !stored.totp_sealed.includes(setup.secret))
  assert.equal(stored.totp_pending, null)
  assert.ok(
    !(await db.query('SELECT code_hash FROM account_recovery_codes')).rows.some((x) =>
      codes.includes(x.code_hash),
    ),
  )
  assert.equal((await call('password/request', '', 'POST', { email: owner.email })).statusCode, 202)
  const token = (await letters(outbox)).find((x) => x.type === 'account_reset').path.split('#')[1]
  const newer = 'nova senha fictícia longa'
  assert.equal(
    (await call('password/reset', '', 'POST', { token, password: newer })).statusCode,
    400,
  )
  assert.equal(
    (await call('password/reset', '', 'POST', { token, password: newer, factor: codes[1] }))
      .statusCode,
    200,
  )
  assert.equal((await login(newer)).statusCode, 401)
  await db.query('UPDATE organizations SET active=false WHERE id=$1', [owner.psychologist_id])
  const inactive = await login(newer)
  assert.equal(inactive.statusCode, 401)
  assert.equal(inactive.json().code, wrong.json().code)
  assert.equal(inactive.json().message, wrong.json().message)
  await db.query('UPDATE organizations SET active=true WHERE id=$1', [owner.psychologist_id])
  const fresh = tok(await login(newer, codes[2]))
  assert.equal(
    (await call('profile/totp/disable', fresh, 'POST', { password: newer, factor: codes[3] }))
      .statusCode,
    200,
  )
  assert.equal((await call('me', fresh)).statusCode, 401)
  assert.equal((await login(newer)).statusCode, 200)
})
