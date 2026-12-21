import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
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

test('Captação, gestão de contas, consultório e recuperação local', async (t) => {
  const { app, admin, outbox } = await fixture(t, true)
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
  const menu = button(visitor, 'Abrir menu')
  const navigate = async (label: string) => {
    if (await menu.isVisible()) await menu.click()
    await visitor
      .getByRole('navigation')
      .getByRole('link', { name: new RegExp(label) })
      .click()
    await visitor.getByRole('heading', { name: label, level: 1 }).waitFor()
  }
  await visitor.getByText('Cadastros internos').waitFor()
  await capture(visitor, 'visao-vazia')
  await navigate('Disponibilidade')
  await visitor.getByLabel('Segunda').check()
  await visitor.getByLabel('Quarta').check()
  await visitor.getByLabel('Início').fill('09:00')
  await visitor.getByLabel('Fim', { exact: true }).fill('09:10')
  await visitor.getByLabel('Duração (minutos)').fill('50')
  await visitor.getByLabel('Valor padrão (R$)').fill('157,90')
  await button(visitor, 'Salvar disponibilidade').click()
  await visitor.getByText(/precisa comportar/).waitFor()
  await visitor.getByLabel('Fim', { exact: true }).fill('15:00')
  await button(visitor, 'Salvar disponibilidade').click()
  await visitor.getByText('Disponibilidade salva.').waitFor()
  await visitor.reload()
  await visitor.getByLabel('Segunda').waitFor()
  assert.ok(await visitor.getByLabel('Segunda').isChecked())
  await capture(visitor, 'disponibilidade')
  await navigate('Pacientes')
  await visitor.getByText(/Nenhum paciente cadastrado/).waitFor()
  await button(visitor, 'Novo paciente').click()
  assert.equal(await visitor.getByLabel('Valor da sessão (R$)').inputValue(), '157,90')
  await capture(visitor, 'novo-paciente')
  await visitor.getByLabel('Nome completo').fill('Pessoa Exemplo')
  await visitor.getByLabel('E-mail', { exact: true }).fill('paciente@example.test')
  await visitor.getByLabel('Frequência', { exact: true }).selectOption({ label: 'Quinzenal' })
  await button(visitor, 'Cadastrar').click()
  await visitor.getByText(/Cadastro confirmado/).waitFor()
  await visitor.reload()
  await button(visitor, 'Editar Pessoa Exemplo').click()
  await visitor.getByLabel('Nome completo').fill('Pessoa Fictícia')
  await button(visitor, 'Salvar alterações').click()
  await visitor.getByText(/Dados atualizados/).waitFor()
  await visitor.reload()
  await visitor.getByText('Pessoa Fictícia', { exact: true }).waitFor()
  await capture(visitor, 'pacientes')
  await visitor.getByLabel('Buscar paciente').fill('Outro nome')
  await visitor.getByText('Nenhum paciente encontrado.').waitFor()
  await visitor.getByLabel('Buscar paciente').fill('paciente@')
  await visitor.getByText('Pessoa Fictícia', { exact: true }).waitFor()
  await navigate('Visão Geral')
  await visitor.getByText('50 min', { exact: true }).waitFor()
  await visitor.getByRole('link', { name: /Pacientes 1 Cadastros internos/ }).waitFor()
  await capture(visitor, 'visao')
  await visitor.getByLabel('Buscar paciente').fill('Fictícia')
  await visitor.getByText('Pessoa Fictícia', { exact: true }).waitFor()
  await visitor.getByLabel('Buscar paciente').fill('')
  await visitor.getByText('Cadastros internos').waitFor()
  await navigate('Pacientes')
  await button(visitor, 'Excluir Pessoa Fictícia').click()
  await button(visitor, 'Cancelar').click()
  await button(visitor, 'Excluir Pessoa Fictícia').click()
  await button(visitor, 'Confirmar exclusão').click()
  await visitor.getByText(/Nenhum paciente cadastrado/).waitFor()
  await navigate('Contatos')
  await visitor.reload()
  await visitor.getByText('Contato de teste').waitFor()
  await capture(visitor, 'contatos')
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
  await visitor.getByText('Cadastros internos').waitFor()
  await navigate('Contatos')
  await visitor.getByText('Contato de teste').waitFor()
  await menu.click()
  await button(visitor, 'Sair').click()
  await visitor.waitForURL(url + '/entrar')
  const second = await open()
  await second.goto(url + '/entrar')
  await enter(second, account)
  await second.getByText('Cadastros internos').waitFor()
  await visitor.getByText('Esqueci minha senha').click()
  await visitor.getByLabel('E-mail da conta').fill(account.email)
  await capture(visitor, 'recuperar')
  await button(visitor, 'Solicitar link').click()
  await visitor.getByText(/caixa de saída local/).waitFor()
  const [file] = await readdir(outbox)
  const receipt = JSON.parse(await readFile(join(outbox, file), 'utf8'))
  assert.equal(receipt.email, account.email)
  await visitor.goto(url + receipt.path)
  await visitor.waitForURL(url + '/redefinir')
  await capture(visitor, 'redefinir')
  const updated = { ...account, password: randomBytes(18).toString('hex') }
  await visitor.getByLabel('Nova senha').fill(updated.password)
  await button(visitor, 'Salvar nova senha').click()
  await visitor.getByText(/Senha alterada/).waitFor()
  await second.reload()
  await second.waitForURL(url + '/entrar?expirada')
  await visitor.getByText('Voltar ao login').click()
  await enter(visitor, updated)
  await visitor.getByText('Cadastros internos').waitFor()
  assert.deepEqual(errors, [])
})
