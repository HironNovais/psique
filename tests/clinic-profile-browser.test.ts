import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { chromium, type Page } from 'playwright'
import { directoryFixture, sample } from './directory-fixture.ts'
import { clinicAbout } from '../directory-contract.ts'

async function fits(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
}

test('O titular publica a clínica, o profissional controla a participação e a página mantém o histórico separado', async (t) => {
  const { app, db, token, owner, otherToken, edit } = await directoryFixture(t, true)
  const photo = await sharp({
    create: { width: 100, height: 100, channels: 3, background: '#045e5a' },
  })
    .webp()
    .toBuffer()
  await db.query('UPDATE accounts SET photo=$1,profile_revision=profile_revision+1 WHERE id=$2', [
    'data:image/webp;base64,' + photo.toString('base64'),
    owner.id,
  ])
  const member = await edit('publish', { ...sample, show_clinic: true }, otherToken)
  await edit('draft', { ...sample, show_photo: true })
  const origin = await app.listen({ host: '127.0.0.1', port: 0 })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const desktop = { width: 1440, height: 900 }
  const mobile = { width: 390, height: 844 }
  const admin = await browser.newPage({ locale: 'pt-BR', viewport: desktop })
  const visitor = await browser.newPage({ locale: 'pt-BR', viewport: mobile })
  const errors: string[] = []
  for (const page of [admin, visitor]) {
    page.setDefaultTimeout(10000)
    page.on('pageerror', (e) => errors.push(e.message))
  }
  await admin.context().addCookies([{ name: 'psique', value: token, url: origin }])
  await admin.goto(origin + '/painel/perfil')
  const editor = admin.getByRole('region', { name: 'Perfil público' })
  await editor.getByRole('button', { name: 'Editar perfil público' }).click()
  await editor.getByRole('checkbox', { name: /Quero aparecer na equipe/ }).check()
  await editor.getByRole('checkbox', { name: /Autorizo a publicação/ }).check()
  await editor.getByRole('button', { name: 'Publicar perfil' }).click()
  await editor.getByRole('link', { name: 'Abrir perfil' }).waitFor()
  await admin.goto(origin + '/painel/configuracoes')
  await admin.getByRole('checkbox', { name: /Usar meu nome profissional/ }).check()
  await admin.getByRole('checkbox', { name: /Usar minha foto profissional/ }).check()
  await admin.getByRole('button', { name: 'Salvar configurações' }).click()
  await admin.getByText('Configurações salvas.').waitFor()
  const clinic = admin.getByRole('region', { name: 'Página pública do consultório' })
  await clinic.getByRole('radio', { name: clinicAbout.psychology }).check()
  const cover = await sharp({
    create: { width: 920, height: 300, channels: 3, background: '#87c8c3' },
  })
    .png()
    .toBuffer()
  await clinic
    .getByLabel('Foto de capa')
    .setInputFiles({ name: 'capa.png', mimeType: 'image/png', buffer: cover })
  await clinic.getByAltText('Prévia da capa').waitFor()
  const publish = clinic.getByRole('button', { name: 'Publicar página' })
  assert.ok(await publish.isDisabled())
  const consent = clinic.getByRole('checkbox', { name: /Autorizo a publicação/ })
  await consent.check()
  await admin.getByRole('button', { name: 'Oceano', exact: true }).click()
  await admin.getByRole('button', { name: 'Salvar configurações' }).click()
  await clinic.locator('input[type="checkbox"]:enabled:not(:checked)').waitFor()
  assert.ok(await publish.isDisabled())
  await consent.check()
  await publish.click()
  const link = clinic.getByRole('link', { name: /Abrir página/ })
  const href = await link.getAttribute('href')
  assert.match(href ?? '', /^\/consultorios\/[\da-f-]{36}$/)
  await admin.setViewportSize(mobile)
  await fits(admin)
  await visitor.goto(origin + href)
  const title = visitor.getByRole('heading', { level: 1, name: 'Mariana Costa' })
  await title.waitFor()
  const colleague = visitor.getByRole('link', { name: 'Ver perfil de Beatriz Melo' })
  await colleague.waitFor()
  assert.equal(await visitor.locator('.clinicPerson').count(), 2)
  assert.equal(await visitor.locator('.clinicPerson img').count(), 0)
  await visitor.waitForFunction(() => [...document.images].every((image) => image.naturalWidth))
  await fits(visitor)
  await visitor.setViewportSize(desktop)
  await fits(visitor)
  await colleague.click()
  await visitor.waitForURL(origin + '/psicologos/' + member.preview.slug)
  await visitor.getByRole('link', { name: /Conhecer a equipe/ }).click()
  await title.waitFor()
  await clinic.getByRole('button', { name: 'Retirar página do ar' }).click()
  await link.waitFor({ state: 'detached' })
  await visitor.reload()
  await visitor.getByText('A página deste consultório está indisponível.').waitFor()
  assert.deepEqual(errors, [])
})
