import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { directoryFixture, sample } from './directory-fixture.ts'
import { seedOffice, seedSession } from './fixture.ts'
import { publicClinicSlug, publicProfessional } from '../server/directory.ts'

const practice = {
  title: 'Clínica Aurora',
  palette: 'ocean',
  portal_brand: true,
  reminders: true,
  minutes: null,
  revision: 0,
}
const publish = { action: 'publish', about: 'psychology', revision: 0, settings_revision: 1 }
const webp = async () =>
  (
    await sharp({ create: { width: 640, height: 400, channels: 3, background: '#207063' } })
      .webp()
      .toBuffer()
  ).toString('base64')

async function setup(t: TestContext) {
  const fixture = await directoryFixture(t)
  const { token, app } = fixture
  const request = (url: string, payload?: object, session: string = token) =>
    app.inject({
      method: payload ? 'PUT' : 'GET',
      url: '/api/settings' + url,
      cookies: { psique: session },
      headers: { 'x-psique': '1' },
      payload,
    })
  const settings = (payload?: object, session: string = token) =>
    request('/clinic', payload, session)
  return { ...fixture, request, settings }
}

test('Clínica privada por padrão, autorização pessoal separada e saída imediata da equipe', async (t) => {
  const { call, settings, request, db, edit, member, owner, otherToken, office } = await setup(t)
  const stranger = await seedOffice(db, 'alheio@example.test', '12/65432')
  await seedSession(db, 'alheio', stranger.id)
  assert.equal((await settings()).json().published, false)
  assert.equal((await settings(undefined, otherToken)).statusCode, 403)
  assert.equal((await settings(publish, otherToken)).statusCode, 403)
  assert.equal((await request('', practice)).statusCode, 200)
  const individual = await edit('publish')
  assert.equal((await settings(publish)).statusCode, 409)
  const colleague = await edit('publish', { ...sample, show_clinic: true }, otherToken)
  const post = await settings({ ...publish, cover: { type: 'image/webp', content: await webp() } })
  assert.equal(post.statusCode, 200, post.body)
  const { slug, revision } = post.json()
  assert.equal(post.json().published, true)
  assert.equal((await settings(undefined, 'alheio')).json().slug, null)
  assert.equal((await settings({ ...publish, organization_id: office })).statusCode, 400)
  assert.equal((await settings({ ...publish, revision }, 'alheio')).statusCode, 409)
  assert.equal((await settings(publish)).statusCode, 409)
  const path = 'clinics/' + slug
  const page = await call(path)
  assert.equal(page.statusCode, 200, page.body)
  assert.deepEqual(
    page.json().team.map((x: { slug: string }) => x.slug),
    [colleague.preview.slug],
  )
  assert.doesNotMatch(page.body, /organization_id|professional_id|account_id|email|@|Mariana Costa/)
  assert.equal(page.body.includes(office), false)
  assert.equal((await call('profiles/' + individual.preview.slug)).json().clinic, undefined)
  assert.deepEqual((await call('profiles/' + colleague.preview.slug)).json().clinic, {
    slug,
    title: practice.title,
  })
  const card = async (org: string) =>
    (
      await db.query(
        `SELECT ${publicProfessional('a.org', 'a.pro', '$3', '$4')} AS profile,
         ${publicClinicSlug('a.org', '$3', '$4')} AS clinic_slug
       FROM (VALUES ($1::uuid,$2::uuid)) a(org,pro)`,
        [org, member.id, '2030-01-01', new Date()],
      )
    ).rows[0]
  assert.deepEqual(await card(office), {
    profile: { slug: colleague.preview.slug, photo: null },
    clinic_slug: slug,
  })
  assert.deepEqual(await card(stranger.psychologist_id), { profile: null, clinic_slug: null })
  assert.equal((await call(path + '/cover')).headers['content-type'], 'image/webp')
  assert.equal((await call(path + '?professional_id=' + member.id)).statusCode, 400)
  assert.equal((await call('clinics/' + randomUUID())).statusCode, 404)
  await db.query('UPDATE memberships SET active=false WHERE account_id=$1', [member.id])
  assert.deepEqual(await card(office), { profile: null, clinic_slug: null })
  assert.equal((await call(path)).statusCode, 404)
  assert.equal((await call(path + '/cover')).statusCode, 404)
  await edit('publish', { ...sample, show_clinic: true })
  assert.equal((await call(path)).json().team.length, 1)
  assert.deepEqual(await card(office), { profile: null, clinic_slug: slug })
  await db.query('UPDATE organizations SET active=false WHERE id=$1', [office])
  assert.equal((await call(path)).statusCode, 404)
  await db.query('UPDATE organizations SET active=true WHERE id=$1', [office])
  assert.equal((await settings({ action: 'hide' })).statusCode, 401)
  await seedSession(db, 'nova-sessao', owner.id)
  assert.equal((await settings({ action: 'hide' }, 'nova-sessao')).statusCode, 200)
  assert.equal((await call(path)).statusCode, 404)
  assert.equal((await call('profiles/' + individual.preview.slug)).json().clinic, undefined)
  assert.equal((await db.query('SELECT 1 FROM clinic_profile_events')).rowCount, 2)
  await assert.rejects(db.query('DELETE FROM clinic_profile_events'), /imutável/)
})

test('O titular reutiliza a própria identidade por escolha explícita e revisões obsoletas não publicam', async (t) => {
  const { call, db, owner, request, settings, edit } = await setup(t)
  const photo = await webp()
  await db.query('UPDATE accounts SET photo=$1,profile_revision=profile_revision+1 WHERE id=$2', [
    'data:image/webp;base64,' + photo,
    owner.id,
  ])
  const personal = (await settings()).json().personal
  const brand = { name: true, photo: true, revision: personal.revision }
  assert.equal(
    (await request('', { ...practice, owner_brand: { ...brand, revision: brand.revision + 1 } }))
      .statusCode,
    409,
  )
  const saved = await request('', { ...practice, owner_brand: brand })
  assert.equal(saved.statusCode, 200, saved.body)
  assert.equal(saved.json().logo, photo)
  assert.equal(saved.json().title, 'Mariana Costa')
  const pro = await edit('publish', { ...sample, show_clinic: true, show_photo: true })
  assert.ok(pro.published)
  assert.equal(
    (await settings({ ...publish, cover: { type: 'image/jpeg', content: photo } })).statusCode,
    400,
  )
  assert.equal((await settings({ ...publish, settings_revision: 0 })).statusCode, 409)
  const attempts = await Promise.all([settings(publish), settings(publish)])
  assert.deepEqual(attempts.map((r) => r.statusCode).sort(), [200, 409])
  const slug = (await settings()).json().slug
  const page = await call('clinics/' + slug)
  assert.equal(page.json().logo, photo)
  assert.equal(page.json().team[0].photo, null)
  const savedProfile = await settings({ ...publish, action: 'draft', revision: 1 })
  assert.equal(savedProfile.statusCode, 200, savedProfile.body)
  assert.equal((await call('clinics/' + slug)).statusCode, 404)
  await edit('hide')
  assert.equal((await settings({ ...publish, revision: 2 })).statusCode, 409)
})
