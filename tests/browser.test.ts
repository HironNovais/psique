import { chromium, type Page } from 'playwright'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { fixture } from './fixture.ts'

async function capture(page: Page, name: string) {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
    [320, 640],
  ]) {
    await page.setViewportSize({ width, height })
    await page.evaluate(async () => {
      await document.fonts.ready
    })
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      name + ' ' + width,
    )
    assert.ok(
      await page.evaluate(() =>
        Array.from(document.fonts).some(
          (f) => f.family.includes('Plus Jakarta Sans') && f.status === 'loaded',
        ),
      ),
    )
    if (width !== 320)
      await page.screenshot({
        path: 'private/evidence/' + name + '-' + width + '.png',
        fullPage: true,
      })
  }
  await page.setViewportSize({ width: 390, height: 844 })
}

test('Público → contato do psicólogo e controle pelo Super Admin', async (t) => {
  const { app, admin } = await fixture(t, true)
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const errors: string[] = []
  async function open() {
    const page = await browser.newPage({ locale: 'pt-BR' })
    page.setDefaultTimeout(6000)
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(url)
    return page
  }
  const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
  async function enter(page: Page, user: typeof admin) {
    await page.getByLabel('E-mail', { exact: true }).fill(user.email)
    await page.getByLabel('Senha', { exact: true }).fill(user.password)
    await button(page, 'Entrar').click()
    await page.waitForURL(url + '/painel')
  }
  const root = await open()
  await root.getByText(/não há profissionais/).waitFor()
  await root.getByText('Área profissional').click()
  await capture(root, 'login')
  await enter(root, admin)
  await root.getByText(/Nenhum registro/).waitFor()
  await button(root, 'Novo psicólogo').click()
  await capture(root, 'cadastro')
  const account = { email: 'profissional@example.test', password: randomBytes(18).toString('hex') }
  await root.getByLabel('Nome completo').fill('Joana Exemplo')
  await root.getByLabel('E-mail profissional').fill(account.email)
  await root.getByLabel('Senha de acesso').fill(account.password)
  await root.getByLabel('CRP', { exact: true }).fill('12/10000')
  await root.getByLabel('Plano', { exact: true }).fill('Plano de teste')
  await button(root, 'Cadastrar').click()
  await root.getByText('Cadastro de Joana Exemplo confirmado.').waitFor()
  await root.reload()
  await button(root, 'Suspender').waitFor()
  await capture(root, 'admin')
  const visitor = await open()
  await visitor.getByLabel('Psicólogo', { exact: true }).waitFor()
  await capture(visitor, 'inicio')
  await visitor.getByLabel('Psicólogo', { exact: true }).selectOption({ index: 1 })
  await visitor.getByLabel('Seu nome').fill('Contato de teste')
  await visitor.getByLabel('Seu e-mail').fill('sem-email')
  await button(visitor, 'Enviar contato').click()
  await visitor.getByText('Informe um e-mail válido.').waitFor()
  assert.equal(await visitor.getByLabel('Seu nome').inputValue(), 'Contato de teste')
  await visitor.getByLabel('Seu e-mail').fill('a'.repeat(60) + '@example.test')
  await button(visitor, 'Enviar contato').click()
  await visitor.getByText('Contato enviado').waitFor()
  assert.deepEqual(await visitor.context().cookies(), [])
  await visitor.getByText('Área profissional').click()
  await enter(visitor, account)
  await visitor.reload()
  await visitor.getByText('Contato de teste').waitFor()
  await capture(visitor, 'contatos')
  const menu = button(visitor, 'Abrir menu')
  await menu.click()
  await visitor.getByRole('dialog').waitFor()
  await visitor.screenshot({ path: 'private/evidence/menu-390.png' })
  await visitor.keyboard.press('Escape')
  await visitor.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.ok(await menu.evaluate((el) => document.activeElement === el))
  await button(root, 'Suspender').click()
  await button(root, 'Ativar').waitFor()
  await visitor.reload()
  await visitor.waitForURL(url + '/entrar?expirada')
  await button(root, 'Ativar').click()
  await button(root, 'Suspender').waitFor()
  await enter(visitor, account)
  await visitor.getByText('Contato de teste').waitFor()
  await menu.click()
  await button(visitor, 'Sair').click()
  await visitor.waitForURL(url + '/entrar')
  assert.deepEqual(errors, [])
})
