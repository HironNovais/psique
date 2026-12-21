import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { randomBytes } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { fixture, seedOffice, seedSession, seedMember } from './fixture.ts'
import { initialize } from '../server/db.ts'
import { tokenHash } from '../server/auth.ts'

const defaults = {
  title: '',
  palette: 'lilac',
  portal_brand: true,
  minutes: null,
  reminders: true,
  revision: 0,
}
async function setup(t: TestContext) {
  let now = new Date('2032-03-01T11:00Z')
  const { db, app, mail, outbox } = await fixture(t, false, () => now, null, null, undefined, {
    minutes: 60,
  })
  async function office(n: number) {
    const owner = await seedOffice(db, 'o' + n + '@example.test', '01/900' + n, 'Nome ' + n)
    const org = owner.psychologist_id,
      token = 'o' + n
    await seedSession(db, token, owner.id)
    const patient = async (s: string) => {
      const {
        rows: [p],
      } = await db.query(
        "INSERT INTO patients(psychologist_id,name,email,frequency,portal_password) VALUES ($1,'Pessoa',$2,'Semanal','fixture') RETURNING id",
        [org, s + '@example.test'],
      )
      await db.query("INSERT INTO patient_sessions VALUES ($1,$2,$3,0,0,now()+interval '1 hour')", [
        tokenHash(token + s),
        org,
        p.id,
      ])
      return p.id
    }
    const id = await patient('p')
    const call = (
      url: string,
      payload?: object,
      session = token,
      method: 'GET' | 'PUT' | 'POST' = payload ? 'PUT' : 'GET',
    ) =>
      app.inject({
        url: '/api/' + url,
        method,
        payload,
        headers: { 'x-psique': '1' },
        cookies: url.startsWith('portal/')
          ? { psique_patient: session + 'p' }
          : { psique: session },
      })
    const save = (rev: number, extra: object = {}) =>
      call('settings', { ...defaults, revision: rev, ...extra })
    const settings = async () => (await call('settings')).json()
    const portal = async () => (await call('portal/me')).json()
    const visible = () => call('professionals/' + org + '/appearance')
    const book = async (start = '2032-03-01T12:00Z') =>
      (
        await db.query(
          `INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode)
     VALUES($1,$2,$3,$3::timestamptz+interval '50 minutes','Online') RETURNING id`,
          [org, id, start],
        )
      ).rows[0].id
    return { owner, org, id, token, call, save, settings, portal, visible, book, patient }
  }
  return { db, mail, outbox, office, at: (iso: string) => (now = new Date(iso)) }
}

test('Configurações por titular, prévia segura, limites de raster, duas organizações e reset', async (t) => {
  const { db, office } = await setup(t)
  const a = await office(1),
    b = await office(2)
  const staff = await seedMember(
    db,
    a.org,
    'professional',
    'pro@example.test',
    randomBytes(18).toString('hex'),
  )
  await seedSession(db, 'staff', staff.id)
  assert.deepEqual(await a.settings(), { ...defaults, logo: null, default_minutes: 60 })
  for (const path of ['settings', 'settings/preview']) {
    assert.equal(
      (await a.call(path, {}, 'staff', path === 'settings' ? 'PUT' : 'POST')).statusCode,
      403,
    )
  }
  assert.equal((await a.call('settings', undefined, 'staff')).statusCode, 403)
  assert.equal((await a.call('settings?organization_id=' + b.org)).statusCode, 400)
  const build = (width = 320) =>
    sharp({ create: { width, height: 120, channels: 3, background: '#076645' } })
  const upload = (data: Buffer, type = 'image/png') => ({ type, content: data.toString('base64') })
  const png = await build().withMetadata().png().toBuffer()
  const preview = (file: object) => a.call('settings/preview', file, a.token, 'POST')
  for (const file of [
    upload(png),
    upload(await build().jpeg().toBuffer(), 'image/jpeg'),
    upload(await build().webp().toBuffer(), 'image/webp'),
  ]) {
    const res = await preview(file)
    assert.equal(res.statusCode, 200, res.body.slice(0, 80))
    const decoded = await sharp(Buffer.from(res.json().logo, 'base64')).metadata()
    assert.equal(decoded.format, 'webp')
    assert.equal(decoded.width, 256)
    assert.equal(decoded.exif, undefined)
    assert.equal(decoded.icc, undefined)
  }
  assert.equal((await a.settings()).revision, 0)
  for (const logo of [
    'https://example.test/track',
    upload(Buffer.from('<svg onload="x()"/>')),
    upload(png, 'image/jpeg'),
    upload(png.subarray(0, 22)),
    upload(Buffer.concat([png.subarray(0, 8), Buffer.from('<svg/>'), png.subarray(-12)])),
    upload(await build(2049).png().toBuffer()),
    upload(Buffer.alloc(524289)),
    upload(Buffer.concat([png, Buffer.from('extraneous')])),
  ])
    assert.equal((await a.save(0, { logo })).statusCode, 400)
  for (const invalid of [
    { organization_id: b.org },
    { title: '<script>' },
    { title: 'https://example.test' },
    { palette: 'url(https://example.test)' },
    { minutes: 0 },
    { minutes: 10081 },
    { minutes: 2.5 },
  ])
    assert.equal((await a.save(0, invalid)).statusCode, 400)
  const value = { title: 'Clínica Árvore', palette: 'forest', logo: upload(png), minutes: 15 }
  const race = await Promise.all([a.save(0, value), a.save(0, value)])
  assert.deepEqual(race.map((r) => r.statusCode).sort(), [200, 409])
  const settings = await a.settings()
  assert.equal(settings.revision, 1)
  const brand = { title: value.title, palette: value.palette, logo: settings.logo }
  assert.ok(brand.logo && brand.logo !== value.logo.content)
  assert.deepEqual((await a.visible()).json(), { appearance: brand })
  assert.deepEqual((await a.portal()).appearance, brand)
  assert.deepEqual((await a.call('me', undefined, 'staff')).json().appearance, brand)
  assert.equal((await a.portal()).professional, 'Nome 1')
  assert.equal((await a.portal()).crp, '01/9001')
  assert.equal((await b.portal()).appearance, null)
  assert.equal((await b.visible()).json().appearance, null)
  assert.equal((await b.settings()).revision, 0)
  await initialize(db)
  await initialize(db)
  assert.deepEqual(await a.settings(), settings)
  assert.equal((await a.save(1, { portal_brand: false })).statusCode, 200)
  assert.equal((await a.portal()).appearance, null)
  assert.equal((await a.settings()).logo, brand.logo)
  assert.equal((await a.save(2, { logo: null })).statusCode, 200)
  assert.equal((await a.settings()).logo, null)
  await db.query('UPDATE organizations SET active=false WHERE id=$1', [a.org])
  assert.equal((await a.visible()).statusCode, 404)
  assert.equal((await a.call('settings')).statusCode, 401)
  assert.equal((await a.call('portal/me')).statusCode, 401)
})

test('Preferências e antecedência revalidadas, descarte reversível e chave estável após entrega', async (t) => {
  const { db, office, mail, outbox, at } = await setup(t)
  const a = await office(1),
    b = await office(2)
  await a.book()
  await b.book()
  await db.query(
    "UPDATE organizations SET billing_blocked=true,billing_grace_until='2032-01-01' WHERE id=$1",
    [a.org],
  )
  assert.equal(await mail.reminders(), 2)
  assert.equal((await a.save(0, { minutes: 30 })).statusCode, 200)
  await Promise.all([mail.run(), mail.run()])
  const jobs = async () =>
    (await db.query('SELECT id,state,psychologist_id FROM mail_outbox ORDER BY state')).rows
  const first = await jobs()
  assert.deepEqual(
    first.map((r) => r.state),
    ['discarded', 'sent'],
  )
  assert.equal(first[0].psychologist_id, a.org)
  assert.equal((await readdir(outbox)).length, 1)
  at('2032-03-01T11:30Z')
  assert.equal(await mail.reminders(), 1)
  assert.equal(
    (await a.call('portal/reminders', { reminders: false, patient_id: b.id })).statusCode,
    400,
  )
  assert.equal((await a.call('portal/reminders', { reminders: false })).statusCode, 200)
  await mail.run()
  assert.equal((await a.portal()).reminders, false)
  assert.equal((await b.portal()).reminders, true)
  assert.equal(await mail.reminders(), 0)
  assert.equal((await a.save(1, { minutes: 30, reminders: false })).statusCode, 200)
  assert.equal((await a.portal()).office_reminders, false)
  assert.equal((await a.call('portal/reminders', { reminders: true })).statusCode, 200)
  assert.equal(await mail.reminders(), 0)
  assert.equal((await a.save(2, { minutes: 30 })).statusCode, 200)
  await Promise.all([mail.reminders(), mail.reminders(), mail.reminders()])
  assert.equal((await jobs())[0].id, first[0].id)
  await Promise.all([mail.run(), mail.run()])
  assert.equal((await readdir(outbox)).length, 2)
  assert.equal((await a.save(3, { minutes: 15 })).statusCode, 200)
  at('2032-03-01T11:45Z')
  assert.equal(await mail.reminders(), 0)
  assert.equal((await jobs()).length, 2)
  assert.ok((await jobs()).every((r) => r.state === 'sent'))
})

test('Fila relê preferência inserida enquanto aguardava bloqueio e respeita revogação', async (t) => {
  const { db, office, mail, outbox } = await setup(t)
  const a = await office(1)
  await a.book()
  assert.equal(await mail.reminders(), 1)
  const tx = await db.connect()
  try {
    await tx.query('BEGIN')
    await tx.query('SELECT id FROM organizations WHERE id=$1 FOR NO KEY UPDATE', [a.org])
    const pending = mail.run()
    let waiting = false
    for (let i = 0; i < 200 && !waiting; i++) {
      waiting = !!(
        await tx.query(
          'SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))',
        )
      ).rowCount
      if (!waiting) await new Promise((done) => setTimeout(done, 10))
    }
    assert.ok(waiting)
    await tx.query(
      "INSERT INTO office_preferences(organization_id,title,palette,portal_brand,reminders) VALUES($1,'','lilac',true,false)",
      [a.org],
    )
    await tx.query('COMMIT')
    await pending
  } finally {
    await tx.query('ROLLBACK')
    tx.release()
  }
  assert.equal((await readdir(outbox)).length, 0)
  assert.equal((await a.save(1)).statusCode, 200)
  assert.equal(await mail.reminders(), 1)
  await db.query('UPDATE accounts SET active=false WHERE id=$1', [a.owner.id])
  await mail.run()
  assert.equal((await readdir(outbox)).length, 0)
  assert.equal(await mail.reminders(), 0)
})
