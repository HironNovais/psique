import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { seedMember } from './fixture.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, seedOffice, seedSession } from './fixture.ts'
import { directoryFixture, sample } from './directory-fixture.ts'

test('Descoberta começa vazia e não inclui profissionais sem consentimento', async (t) => {
  const { app, db } = await fixture(t, false, undefined, null, null, undefined, {
    enforceVerification: true,
  })
  const user = await seedOffice(db, 'cadastro@example.test', '12/12345')
  await seedSession(db, 'titular', user.id)
  const result = await app.inject({
    method: 'POST',
    url: '/api/directory/search',
    headers: { 'x-psique': '1' },
    payload: {},
  })
  assert.equal(result.statusCode, 200, result.body)
  assert.deepEqual(result.json(), { items: [], total: 0 })
  const me = await app.inject({ url: '/api/directory/me', cookies: { psique: 'titular' } })
  assert.equal(me.json().published, false)
  assert.ok(me.json().blockers.length)
})

test('Uma ficha híbrida publicada aparece na busca e tem os mesmos dados no detalhe', async (t) => {
  const { call, edit } = await directoryFixture(t)
  const saved = await edit('draft')
  assert.equal(saved.published, false)
  assert.equal((await call('search', {})).json().total, 0)
  const pub = await edit('publish')
  assert.equal(pub.published, true)
  const path = 'profiles/' + pub.preview.slug
  const found = await call('search', {
    q: 'Mariana america ansiedade',
    areas: ['clinical'],
    ufs: ['SC'],
    cities: ['4209102'],
    districts: ['América'],
    modes: ['online'],
    approaches: ['cbt'],
    topics: ['sleep', 'grief'],
  })
  assert.equal(found.statusCode, 200, found.body)
  assert.deepEqual(found.json(), { items: [pub.preview], total: 1 })
  assert.deepEqual((await call(path)).json(), pub.preview)
  assert.deepEqual((await call('options')).json().locations, [pub.preview.location])
  assert.equal(pub.preview.location?.city, 'Joinville')
  assert.equal((await call('search', { ufs: ['PR'] })).json().total, 0)
})

const contact = (revision = 1) => ({
  submission_id: randomUUID(),
  revision,
  name: 'Ana Ribeiro',
  phone: '+5547999991234',
  reasons: ['first_visit', 'fees'],
})

test('Cada solicitação chega só ao destinatário, preserva reenvios e não cadastra paciente', async (t) => {
  const { call, db, edit, token, otherToken, office, member } = await directoryFixture(t)
  const other = await seedOffice(db, 'other@example.test', '12/43210', 'Terceira pessoa')
  const secretary = await seedMember(
    db,
    office,
    'secretary',
    'assistente@example.test',
    randomUUID(),
  )
  await seedSession(db, 'externo', other.id)
  await seedSession(db, 'apoio', secretary.id)
  const page = (cookie: string, limit = 10, cursor?: string) =>
    call('requests/page', { limit, cursor }, cookie)
  const first = await edit('publish')
  const second = await edit(
    'publish',
    { ...sample, modes: ['online'], city_code: '', district: '' },
    otherToken,
  )
  const target = 'profiles/' + second.preview.slug
  const data = contact()
  const results = await Promise.all([
    call(target + '/contact', data),
    call(target + '/contact', data),
  ])
  for (const res of results) {
    assert.equal(res.statusCode, 201, res.body)
    assert.deepEqual(res.json(), { received: true })
  }
  for (const session of [token, 'externo']) assert.equal((await page(session)).json().total, 0)
  for (const path of ['me', 'cities/SC'])
    assert.equal((await call(path, undefined, 'apoio')).statusCode, 403)
  assert.equal((await page('apoio')).statusCode, 403)
  assert.equal((await page(otherToken)).json().total, 1)
  assert.equal((await call('requests/count', undefined, otherToken)).json().total, 1)
  assert.equal((await call('requests/count', undefined, token)).json().total, 0)
  assert.equal((await call('requests/count', undefined, 'apoio')).statusCode, 403)
  const [item] = (await page(otherToken)).json().items
  assert.equal(item.email, null)
  assert.equal(item.status, 'open')
  assert.equal(item.revision, 1)
  const mark = { status: 'contacted', revision: item.revision }
  const change = (session: string) => call('requests/' + item.id, mark, session, 'PUT')
  for (const session of [token, 'externo']) assert.equal((await change(session)).statusCode, 409)
  assert.equal((await change(otherToken)).statusCode, 200)
  assert.equal((await change(otherToken)).statusCode, 409)
  assert.equal((await call(target + '/contact', data)).statusCode, 201)
  assert.equal((await page(otherToken)).json().items[0].status, 'contacted')
  assert.equal((await call(target + '/contact', { ...data, reasons: ['other'] })).statusCode, 409)
  assert.equal(
    (await call(target + '/contact', { ...contact(), reasons: ['availability'] })).statusCode,
    201,
  )
  const reopened = (await page(otherToken)).json()
  assert.equal(reopened.total, 1)
  assert.equal(reopened.items[0].status, 'open')
  assert.equal(reopened.items[0].id, item.id)
  assert.equal((await db.query('SELECT * FROM directory_submissions')).rowCount, 2)
  assert.equal(
    (
      await call(target + '/contact', {
        ...contact(),
        email: 'teste@example.test',
        name: 'Outra Pessoa',
      })
    ).statusCode,
    201,
  )
  const p1 = (await page(otherToken, 1)).json()
  assert.equal(p1.total, 2)
  assert.equal(p1.items[0].review_channels, true)
  const p2 = (await page(otherToken, 1, p1.next_cursor)).json()
  assert.equal(p2.items[0].id, item.id)
  assert.equal(p2.next_cursor, null)
  assert.equal((await page(token, 1, p1.next_cursor)).statusCode, 400)
  assert.equal((await call('profiles/' + first.preview.slug + '/contact', data)).statusCode, 201)
  assert.equal((await page(token)).json().total, 1)
  assert.equal((await call(target + '/report', { category: 'registry' })).statusCode, 202)
  assert.equal(
    (await db.query('SELECT professional_id FROM professional_reports')).rows[0].professional_id,
    member.id,
  )
  for (const table of ['leads', 'patients', 'appointments'])
    assert.equal((await db.query('SELECT * FROM ' + table)).rowCount, 0)
})

test('Somente presencial exige bairro e município. Somente online não tem localização nem aceita endereço residual', async (t) => {
  const { call, save, edit, token, otherToken } = await directoryFixture(t)
  const c = await call('cities/SC', undefined, token)
  assert.ok(c.json().some((v: { code: string }) => v.code === '4209102'))
  for (const change of [
    { city_code: '0000000' },
    { district: '' },
    { modes: ['online'] },
    { modes: [] },
    { about: 'biografia livre' },
    { work: 'texto livre' },
    { education: [] },
    { education: [{ level: 'degree', title: 'neuro', year: 2021 }] },
    { education: [{ level: 'masters', title: 'psychology', year: 9999 }] },
    { payment: 'health_plan' as 'private' },
    { duration: 77 },
    { approaches: ['unknown'] },
    { topics: ['anxiety', 'anxiety'] },
    { languages: [] },
    { show_photo: true },
  ]) {
    const res = await save('publish', { ...sample, ...change })
    assert.equal(res.statusCode, 400, JSON.stringify(change) + res.body)
  }
  const a = await edit('publish', { ...sample, modes: ['in_person'] })
  const b = await edit(
    'publish',
    { ...sample, modes: ['online'], city_code: '', district: '' },
    otherToken,
  )
  assert.equal(b.preview.location, null)
  assert.deepEqual((await call('search', { modes: ['online'] })).json().items, [b.preview])
  assert.deepEqual((await call('search', { modes: ['in_person'] })).json().items, [a.preview])
  assert.deepEqual((await call('search', { cities: ['4209102'] })).json().items, [a.preview])
  assert.deepEqual((await call('search', { modes: ['online'], ufs: ['SC'] })).json().items, [])
  assert.deepEqual((await call('search', { favorites: [a.preview.slug] })).json().items, [
    a.preview,
  ])
  assert.equal((await call('search', { favorites: [] })).json().total, 0)
  assert.equal((await call('search', { offset: 2, limit: 1 })).json().total, 2)
  assert.equal((await call('search', { offset: 2, limit: 1 })).json().items.length, 0)
  assert.equal((await call('search', { topics: ['unknown'] })).statusCode, 400)
  for (const bad of [
    { phone: '' },
    { name: 'Ana' },
    { reasons: [] },
    { message: 'história clínica' },
    { email: 'x' },
    { phone: '+554733333333' },
  ])
    assert.equal(
      (await call('profiles/' + b.preview.slug + '/contact', { ...contact(), ...bad })).statusCode,
      400,
    )
})

test('Retirada prevalece em duas abas e elimina detalhe, contato, favoritos, denúncia, localização e foto', async (t) => {
  const { call, db, me, edit, save, owner, token } = await directoryFixture(t)
  const photo = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } })
    .webp()
    .toBuffer()
  await db.query('UPDATE accounts SET photo=$2,profile_revision=profile_revision+1 WHERE id=$1', [
    owner.id,
    'data:image/webp;base64,' + photo.toString('base64'),
  ])
  const a = await edit('publish', { ...sample, show_photo: true })
  const path = 'profiles/' + a.preview.slug
  assert.deepEqual((await call(path + '/photo')).rawPayload, photo)
  assert.equal((await call(path)).headers['cache-control'], 'no-store')
  assert.doesNotMatch(
    (await call(path)).body,
    /example\.test|data:image|professional_id|organization_id|identity_revision|profile_revision|email|phone|account_id/,
  )
  await db.query('UPDATE accounts SET profile_revision=profile_revision+1 WHERE id=$1', [owner.id])
  assert.equal((await call(path + '/photo')).statusCode, 404)
  assert.equal((await call(path)).json().photo, null)
  assert.equal((await save('publish', sample, token, a)).statusCode, 409)
  const before = await me()
  const b = await edit('publish')
  assert.equal((await call(path + '/contact', contact(a.revision))).statusCode, 409)
  assert.equal((await save('hide', sample, token, before)).statusCode, 200)
  assert.equal((await save('publish', sample, token, b)).statusCode, 409)
  assert.equal((await save('hide', sample, token, before)).statusCode, 200)
  assert.equal((await me()).authorized, false)
  assert.equal((await call('search', { favorites: [a.preview.slug] })).json().total, 0)
  assert.deepEqual((await call('options')).json().locations, [])
  for (const suffix of ['', '/photo']) assert.equal((await call(path + suffix)).statusCode, 404)
  assert.equal((await call(path + '/contact', contact(b.revision))).statusCode, 404)
  assert.equal((await call(path + '/report', { category: 'registry' })).statusCode, 404)
  assert.equal((await db.query('SELECT * FROM directory_requests')).rowCount, 0)
  assert.deepEqual(
    (await db.query('SELECT action FROM directory_events ORDER BY revision')).rows.map(
      (x) => x.action,
    ),
    ['publish', 'publish', 'hide'],
  )
  await assert.rejects(db.query('DELETE FROM directory_events'), { code: '23514' })
  const last = await me()
  const attempts = await Promise.all([
    save('publish', sample, token, last),
    save('publish', sample, token, last),
  ])
  assert.deepEqual(attempts.map((r) => r.statusCode).sort(), [200, 409])
  const latest = await me()
  await Promise.all([save('hide', sample, token, latest), save('publish', sample, token, latest)])
  assert.equal((await me()).authorized, false)
})

test('Restrições retiram o perfil da busca sem impedir a leitura privada e a revogação', async (t) => {
  const { db, owner, office, call, edit, me, save, token } = await directoryFixture(t)
  const { preview } = await edit('publish')
  const path = 'profiles/' + preview.slug
  assert.equal((await call(path + '/contact', contact())).statusCode, 201)
  await db.query('UPDATE organizations SET billing_blocked=true WHERE id=$1', [office])
  assert.equal((await call(path)).statusCode, 404)
  assert.equal((await call('requests/page', {}, token)).json().total, 1)
  assert.equal((await me()).authorized, true)
  assert.equal((await save('publish')).statusCode, 409)
  assert.equal((await edit('hide')).authorized, false)
  await db.query('UPDATE organizations SET billing_blocked=false WHERE id=$1', [office])
  assert.equal((await me()).published, false)
  await edit('publish')
  await db.query(
    "UPDATE professional_verifications SET registry='inactive',reason='inactive',version=version+1 WHERE professional_id=$1",
    [owner.id],
  )
  assert.equal((await call('search', {})).json().total, 0)
  assert.equal((await save('publish')).statusCode, 409)
  await db.query(
    "UPDATE professional_verifications SET registry='active',reason='matched',version=version+1 WHERE professional_id=$1",
    [owner.id],
  )
  assert.equal((await me()).published, false)
  await edit('publish')
  await db.query('UPDATE accounts SET identity_revision=identity_revision+1 WHERE id=$1', [
    owner.id,
  ])
  assert.equal((await call(path)).statusCode, 404)
  assert.equal((await edit('hide')).authorized, false)
})
