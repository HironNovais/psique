import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture, seedOffice, seedSession, seedMember } from './fixture.ts'
import type { DirectoryDraft, DirectorySettings } from '../directory-contract.ts'

export const sample: DirectoryDraft = {
  about: 'change',
  work: '',
  topics: ['anxiety', 'sleep'],
  languages: ['pt'],
  approaches: ['cbt'],
  audiences: ['adults'],
  education: [{ level: 'degree', year: 2018, title: 'psychology' }],
  duration: 50,
  payment: 'private',
  modes: ['online', 'in_person'],
  city_code: '4209102',
  district: 'América',
  show_photo: false,
}

export async function directoryFixture(t: TestContext, serveWeb = false) {
  const { app, db } = await fixture(t, serveWeb, undefined, null, null, undefined, {
    enforceVerification: true,
  })
  const owner = await seedOffice(db, 'ana@example.test', '12/00123', 'Mariana Costa')
  const office = owner.psychologist_id
  const member = await seedMember(db, office, 'professional', 'member@example.test', randomUUID())
  await db.query(
    "UPDATE professional_profiles SET activity='psychology',crp='12/23456',display_name='Beatriz Melo' WHERE account_id=$1",
    [member.id],
  )
  const token = randomUUID(),
    otherToken = randomUUID()
  async function verify(id: string, cookie: string) {
    await db.query('UPDATE accounts SET email_verified_at=now() WHERE id=$1', [id])
    await db.query(
      "INSERT INTO professional_specialties(organization_id,account_id,code) SELECT organization_id,account_id,'clinical' FROM professional_profiles WHERE account_id=$1",
      [id],
    )
    await db.query(
      `INSERT INTO professional_verifications(organization_id,professional_id,identity_revision,membership_revision,requested_at,registry,identity,source_state,state,reviewed_at,reviewed_by,reason)
    SELECT m.organization_id,m.account_id,a.identity_revision,m.revision,now(),'active','confirmed','available','decided',now(),(SELECT id FROM accounts WHERE role='admin'),'matched'
    FROM memberships m JOIN accounts a ON a.id=m.account_id WHERE m.account_id=$1`,
      [id],
    )
    await seedSession(db, cookie, id)
  }
  await verify(owner.id, token)
  await verify(member.id, otherToken)
  const call = (
    path: string,
    payload?: Record<string, unknown>,
    cookie?: string,
    method: 'GET' | 'POST' | 'PUT' = payload ? 'POST' : 'GET',
  ) =>
    app.inject({
      method,
      url: '/api/directory/' + path,
      headers: { 'x-psique': '1' },
      cookies: cookie ? { psique: cookie } : {},
      payload,
    })
  async function me(cookie = token): Promise<DirectorySettings> {
    const res = await call('me', undefined, cookie)
    assert.equal(res.statusCode, 200, res.body)
    return res.json()
  }
  async function save(
    action: string,
    draft: DirectoryDraft = sample,
    cookie = token,
    s?: DirectorySettings,
  ) {
    const { revision, profile_revision, membership_revision } = s ?? (await me(cookie))
    return call(
      'me',
      { action, draft, revision, profile_revision, membership_revision },
      cookie,
      'PUT',
    )
  }
  async function edit(
    action: string,
    draft: DirectoryDraft = sample,
    cookie = token,
  ): Promise<DirectorySettings> {
    const res = await save(action, draft, cookie)
    assert.equal(res.statusCode, 200, res.body)
    return res.json()
  }
  return { app, db, owner, member, office, token, otherToken, call, me, save, edit, verify }
}
