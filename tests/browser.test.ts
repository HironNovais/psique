import { fakeReceiver, invoices } from './receiver-fake.ts'
import { tokenHash } from '../server/auth.ts'
import { seedSession } from './fixture.ts'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { chromium, type Page } from 'playwright'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { fakeCalendar, manual, automated } from './google-fake.ts'
import { runCalendarJob } from '../server/calendar.ts'
import { fakePlatform } from './platform-fake.ts'
import { syncBilling } from '../server/billing.ts'
import { createApp } from '../server/app.ts'
import { localDelivery } from '../server/mail.ts'
import { remoteDelivery } from '../server/zoho.ts'
import { fixture, seedOffice, seedMember } from './fixture.ts'
import { hashPassword } from '../server/auth.ts'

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
    assert.deepEqual(
      await page.evaluate(() =>
        Array.from(document.querySelectorAll('dialog[open],button,a.button'))
          .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2)
          .map((el) => el.tagName + ' ' + el.className),
      ),
      [],
      name + ' ' + width + ' controles',
    )
    if (name === 'horas-erro') {
      await page.locator('dialog[open] [role=alert]').scrollIntoViewIfNeeded()
    }
    if (name === 'equipe-convite') {
      assert.ok(
        await page
          .locator('dialog[open] button.primary')
          .evaluate(
            (button) =>
              button.getBoundingClientRect().bottom <=
              button.closest('dialog')!.getBoundingClientRect().bottom,
          ),
        'Gerar convite visível em ' + width,
      )
    }
    if (name === 'contatos-revisao') {
      assert.ok(
        await page
          .locator('dialog[open] form button')
          .evaluate(
            (button) =>
              button.getBoundingClientRect().bottom <=
              button.closest('dialog')!.getBoundingClientRect().bottom,
          ),
        'Ação de revisão visível em ' + width,
      )
    }
    await page.screenshot({
      path: 'private/evidence/' + name + '-' + width + '.png',
      fullPage: true,
    })
  }
  await page.setViewportSize({ width: 390, height: 844 })
}

test('Captação, gestão de contas, agenda, convites, portal, recuperação, assinatura e cobranças de pacientes', async (t) => {
  let now = new Date('2032-03-01T11:00:00Z')
  const { config } = fakeCalendar()
  const platform = fakePlatform()
  const { app, admin, outbox, db, mail } = await fixture(
    t,
    true,
    () => now,
    config,
    platform.provider,
    undefined,
    { simulation: 'true' },
  )
  const run = () => runCalendarJob(db, config, now)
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
  await root.getByLabel('Senha', { exact: true }).waitFor()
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
  now = new Date('2032-02-29T13:00:00Z')
  const visitor = await open()
  await visitor.getByLabel('Consultório', { exact: true }).waitFor()
  await capture(visitor, 'inicio')
  await visitor.getByLabel('Consultório', { exact: true }).selectOption({ index: 1 })
  await visitor.getByLabel('Seu nome').fill('Contato de teste')
  await visitor.getByLabel('Seu e-mail').fill('sem-email')
  await button(visitor, 'Enviar contato').click()
  await visitor.getByText('Informe um e-mail válido.').waitFor()
  await visitor.locator('input[aria-invalid=true]:focus').waitFor()
  assert.equal(await visitor.getByLabel('Seu nome').inputValue(), 'Contato de teste')
  const address = 'a'.repeat(60) + '@example.test'
  const phone = visitor.getByLabel('Telefone ou WhatsApp')
  await visitor.getByLabel('Seu e-mail').fill(address)
  await phone.fill('99999-0001')
  await button(visitor, 'Enviar contato').click()
  await visitor.getByText(/Informe um número válido/).waitFor()
  await visitor.locator('input#phone:focus').waitFor()
  await visitor.getByLabel('Seu nome').fill('Contato original')
  await phone.fill('+55 (11) 99999-0001')
  await button(visitor, 'Enviar contato').click()
  await visitor.getByText('Contato enviado').waitFor()
  now = new Date('2032-03-01T11:00:00Z')
  for (const [name, number, email] of [
    ['Contato de teste', '+5511999990001', ''],
    ['Outra pessoa', '+55 11 98765-4321', ''],
    ['Envio para revisar', '+5511987654321', address],
  ]) {
    await visitor.goto(url)
    await visitor.getByLabel('Consultório', { exact: true }).selectOption({ index: 1 })
    await visitor.getByLabel('Seu nome').fill(name)
    await visitor.getByLabel('Seu e-mail').fill(email)
    await phone.fill(number)
    await button(visitor, 'Enviar contato').click()
    await visitor.getByText('Contato enviado').waitFor()
  }
  assert.deepEqual(await visitor.context().cookies(), [])
  await visitor.getByText('Área profissional').click()
  await enter(visitor, account)
  const menu = button(visitor, 'Abrir menu')
  const navigate = async (label: string) => {
    await visitor.locator('header').waitFor()
    if (await menu.isVisible()) await menu.click()
    await visitor
      .getByRole('navigation')
      .getByRole('link', { name: new RegExp(label === 'Agenda Clínica' ? 'Agenda' : label) })
      .click()
    await visitor.getByRole('heading', { name: label, level: 1 }).waitFor()
  }
  await navigate('Notificações')
  await visitor.getByText('Você ainda não recebeu avisos.').waitFor()
  await capture(visitor, 'avisos-vazio')
  await navigate('Equipe')
  const secretary = { email: 'equipe@example.test', password: randomBytes(18).toString('hex') }
  const teamFiles = new Set<string>()
  async function teamLetter() {
    const fresh = (await readdir(outbox)).filter((name) => !teamFiles.has(name))
    assert.equal(fresh.length, 1)
    teamFiles.add(fresh[0])
    const letter = JSON.parse(await readFile(join(outbox, fresh[0]), 'utf8'))
    assert.equal(letter.type, 'team_invite')
    return url + letter.path
  }
  await button(visitor, 'Convidar integrante').click()
  await visitor.getByLabel('Nome completo').fill('Renata Exemplo')
  await visitor.getByLabel('E-mail do integrante').fill(secretary.email)
  await visitor.getByLabel('Função', { exact: true }).selectOption('professional')
  await visitor.getByLabel('Atividade', { exact: true }).selectOption('psychology')
  await visitor.getByLabel('CRP', { exact: true }).waitFor()
  await capture(visitor, 'equipe-convite')
  await visitor.getByLabel('Função', { exact: true }).selectOption('secretary')
  assert.equal(await visitor.getByLabel('CRP', { exact: true }).count(), 0)
  await button(visitor, 'Gerar convite').click()
  await button(visitor, 'Reenviar').waitFor()
  await capture(visitor, 'equipe-pendente')
  const original = await teamLetter()
  await button(visitor, 'Reenviar').click()
  await button(visitor, 'Confirmar reenvio').click()
  await visitor.getByText('Convite reenviado', { exact: true }).waitFor()
  const team = await open()
  await team.goto(original)
  await team.getByText(/Convite inválido ou vencido/).waitFor()
  await team.goto(await teamLetter())
  await button(team, 'Aceitar convite').waitFor()
  assert.equal(team.url(), url + '/equipe/aceitar')
  await capture(team, 'equipe-aceite')
  await team.getByLabel('Criar senha').fill(secretary.password)
  await team.getByLabel('Confirmar senha').fill(secretary.password)
  await team.getByRole('checkbox').check()
  await button(team, 'Aceitar convite').click()
  await team.getByText(/Convite aceito/).waitFor()
  await team.getByText('Entrar na área profissional').click()
  await enter(team, secretary)
  await button(team, 'Revisar').waitFor()
  await capture(team, 'equipe-contatos')
  await team.goto(url + '/painel/assinatura')
  await team.getByRole('heading', { name: 'Contatos', exact: true }).waitFor()
  assert.equal(await button(team, 'Novo paciente').count(), 0)
  assert.equal(await team.getByText('Minha Assinatura').count(), 0)
  assert.equal(await team.getByText('Notificações').count(), 0)
  await button(team, 'Abrir menu').click()
  assert.deepEqual(await team.locator('dialog[open] nav a').allTextContents(), [
    'Pacientes',
    'Agenda',
    'Contatos',
  ])
  await team.keyboard.press('Escape')
  await visitor.reload()
  await button(visitor, 'Revogar acesso').click()
  await button(visitor, 'Confirmar revogação').click()
  await visitor.getByText('Revogado', { exact: true }).waitFor()
  await capture(visitor, 'equipe-revogada')
  await team.reload()
  await team.waitForURL(url + '/entrar?destino=assinatura')
  await team.getByRole('heading', { name: 'Área profissional' }).waitFor()
  await button(visitor, 'Convidar novamente').click()
  await visitor.getByLabel('Função', { exact: true }).selectOption('professional')
  await visitor.getByLabel('Atividade', { exact: true }).selectOption('other')
  await button(visitor, 'Gerar novo convite').click()
  await button(visitor, 'Reenviar').waitFor()
  await team.goto(await teamLetter())
  await team.getByText('Sua senha permanece a mesma.').waitFor()
  assert.equal(await team.locator('input[type=password]').count(), 0)
  await team.getByRole('checkbox').check()
  await button(team, 'Aceitar convite').click()
  await team.getByText(/Convite aceito/).waitFor()
  await team.getByText('Entrar na área profissional').click()
  await enter(team, secretary)
  await team
    .getByText(/Somente leitura/)
    .first()
    .waitFor()
  await team.getByText('Contato de teste').first().waitFor()
  assert.equal(await button(team, 'Revisar').count(), 0)
  await team.close()
  await navigate('Visão Geral')
  await visitor.getByText('Cadastros internos').waitFor()
  await capture(visitor, 'visao-vazia')
  await navigate('Disponibilidade')
  await visitor.getByLabel('Segunda').check()
  await visitor.getByLabel('Quarta').check()
  await visitor.getByLabel('Início').first().fill('09:00')
  await visitor.getByLabel('Fim', { exact: true }).first().fill('09:10')
  await visitor.getByLabel('Duração (minutos)').fill('50')
  await visitor.getByLabel('Valor padrão (R$)').fill('157,90')
  await button(visitor, 'Salvar disponibilidade').click()
  await visitor.getByText(/precisa comportar/).waitFor()
  await visitor.getByLabel('Fim', { exact: true }).first().fill('15:00')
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
  await button(visitor, 'Ativo').press('Enter')
  await visitor.getByText('Nenhum paciente encontrado.').waitFor()
  await button(visitor, 'Todos').press('Space')
  await visitor.getByText('Pessoa Fictícia', { exact: true }).waitFor()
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
  await button(visitor, 'Novo paciente').click()
  await visitor.getByLabel('Nome completo').fill('Pessoa da Agenda')
  await visitor.getByLabel('E-mail', { exact: true }).fill('agenda@example.test')
  await button(visitor, 'Cadastrar').click()
  await visitor.getByText(/Cadastro confirmado/).waitFor()
  await navigate('Agenda Clínica')
  await visitor.getByText('Nenhuma sessão nesta categoria.').waitFor()
  const start = async (time: string) => {
    await button(visitor, 'Novo Agendamento').first().click()
    const modal = visitor.getByRole('dialog')
    await modal.getByLabel('Paciente', { exact: true }).selectOption({ index: 1 })
    await modal.getByLabel('Horário', { exact: true }).fill(time)
  }
  const confirm = async () => {
    await button(visitor, 'Confirmar sessão').click()
    await visitor.getByText(/Consulta agendada para/).waitFor()
    await visitor.getByRole('article').first().waitFor()
  }
  await start('09:00')
  await capture(visitor, 'novo-agendamento')
  await confirm()
  await button(visitor, 'Reagendar').click()
  await visitor.getByLabel('Data', { exact: true }).fill('2032-03-03')
  await visitor.getByLabel('Horário', { exact: true }).fill('11:00')
  await button(visitor, 'Salvar novo horário').click()
  await visitor.getByText(/Consulta reagendada para 03/).waitFor()
  await visitor.getByRole('article').getByText('03/03/2032').waitFor()
  await button(visitor, 'Cancelar').click()
  await button(visitor, 'Confirmar cancelamento').click()
  await visitor.getByText('Cancelada', { exact: true }).waitFor()
  await visitor.reload()
  await button(visitor, 'Canceladas').click()
  await visitor.getByText('Cancelada', { exact: true }).waitFor()
  await start('09:00')
  await confirm()
  await start('09:30')
  await button(visitor, 'Confirmar sessão').click()
  await visitor.getByText('O horário coincide com outra consulta.').waitFor()
  await visitor.getByLabel('Horário', { exact: true }).fill('10:30')
  await visitor.getByLabel('Modalidade').selectOption('Presencial')
  await confirm()
  now = new Date('2032-03-01T13:00:00Z')
  await visitor.evaluate(() => window.dispatchEvent(new Event('focus')))
  await button(visitor, 'Marcar como realizada').waitFor()
  await capture(visitor, 'agenda')
  await navigate('Visão Geral')
  await visitor.getByRole('link', { name: /Sessões na semana 2 0 realizadas/ }).waitFor()
  await capture(visitor, 'painel-sessoes')
  await button(visitor, 'Marcar como realizada').click()
  await button(visitor, 'Confirmar realização').click()
  await visitor
    .getByRole('link', { name: /Sessões na semana 2 1 realizada · 1 agendada/ })
    .waitFor()
  assert.equal(await visitor.getByRole('article').count(), 2)
  await visitor.getByText('Realizada', { exact: true }).waitFor()
  await visitor.getByText('Ver agenda completa').click()
  await button(visitor, 'Realizadas').click()
  await visitor.getByText('Realizada', { exact: true }).waitFor()
  assert.equal(await button(visitor, 'Reagendar').count(), 0)
  await navigate('Pacientes')
  await button(visitor, 'Excluir Pessoa da Agenda').click()
  await button(visitor, 'Confirmar exclusão').click()
  await visitor.getByText(/Não é possível excluir este paciente/).waitFor()
  await button(visitor, 'Cancelar').click()
  await navigate('Contatos')
  await visitor.reload()
  await visitor.getByText('Contato de teste').waitFor()
  const list = visitor.locator('tbody tr')
  assert.equal(await list.count(), 2)
  const updatedContact = list.filter({ hasText: 'Contato de teste' })
  await updatedContact.getByText(address).waitFor()
  await updatedContact.getByText('+5511999990001').waitFor()
  assert.deepEqual(
    await updatedContact
      .locator('time')
      .evaluateAll((times) => times.map((time) => time.getAttribute('datetime'))),
    ['2032-02-29T13:00:00.000Z', '2032-03-01T11:00:00.000Z'],
  )
  await capture(visitor, 'contatos')
  const review = button(visitor, 'Revisar')
  await review.press('Enter')
  await visitor.getByRole('dialog').getByText('Outra pessoa').waitFor()
  await capture(visitor, 'contatos-revisao')
  await visitor.keyboard.press('Escape')
  await visitor.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.ok(await review.evaluate((el) => document.activeElement === el))
  await review.click()
  await button(visitor, 'Manter separados').click()
  await visitor.getByText(/Revisão registrada/).waitFor()
  // A confirmação pode aparecer antes da recarga das duas listas.
  await review.waitFor({ state: 'hidden' })
  await updatedContact.waitFor()
  assert.equal(await list.count(), 2)
  assert.equal(await review.count(), 0)
  await menu.click()
  await visitor.getByRole('dialog').waitFor()
  await visitor.screenshot({ path: 'private/evidence/menu-390.png' })
  await visitor.setViewportSize({ width: 320, height: 640 })
  await visitor.keyboard.press('Tab')
  assert.ok(await visitor.locator('dialog[open] :focus-visible').count())
  await visitor.screenshot({ path: 'private/evidence/menu-320.png' })
  await visitor.setViewportSize({ width: 390, height: 844 })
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
  const [file] = (await readdir(outbox)).filter((name) => !teamFiles.has(name))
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
  await visitor.getByRole('link', { name: /Sessões na semana 2 1 realizada/ }).waitFor()
  const other = { email: 'outra@example.test', password: randomBytes(18).toString('hex') }
  await button(root, 'Novo psicólogo').click()
  await root.getByLabel('Nome completo').fill('Clara Exemplo')
  await root.getByLabel('E-mail profissional').fill(other.email)
  await root.getByLabel('Senha de acesso').fill(other.password)
  await root.getByLabel('CRP', { exact: true }).fill('12/10001')
  await root.getByLabel('Plano', { exact: true }).fill('Plano de teste')
  await button(root, 'Cadastrar').click()
  await root.getByText('Cadastro de Clara Exemplo confirmado.').waitFor()
  const otherOffice = await open()
  await otherOffice.getByText('Área profissional').click()
  await enter(otherOffice, other)
  await otherOffice.getByRole('link', { name: /Sessões na semana 0 0 realizadas/ }).waitFor()
  await otherOffice.getByText('Ver agenda completa').click()
  for (const filter of ['Hoje', 'Próximas', 'Realizadas', 'Canceladas']) {
    await button(otherOffice, filter).click()
    await otherOffice.getByText('Nenhuma sessão nesta categoria.').waitFor()
  }
  const addSession = button(otherOffice, 'Novo Agendamento').first()
  await addSession.click()
  await otherOffice.getByText('Configurar disponibilidade', { exact: true }).waitFor()
  await otherOffice.keyboard.press('Escape')
  await otherOffice.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.ok(await addSession.evaluate((el) => el === document.activeElement))
  now = new Date('2032-03-02T04:00:00Z')
  await visitor.getByText('Ver agenda completa').click()
  await button(visitor, 'Anteriores').click()
  await visitor.getByRole('article').getByText('Pessoa da Agenda').waitFor()
  await button(visitor, 'Marcar como realizada').waitFor()
  await navigate('Integrações')
  await button(visitor, 'Conectar Google').click()
  await visitor.getByText('Conectado', { exact: true }).waitFor()
  await capture(visitor, 'integracoes')
  await navigate('Agenda Clínica')
  await start('11:00')
  await visitor.getByLabel('Data', { exact: true }).fill('2032-03-03')
  await confirm()
  assert.ok(await run())
  await visitor.reload()
  await button(visitor, 'Próximas').click()
  await visitor.getByText('Conferência em criação').waitFor()
  await db.query('UPDATE calendar_events SET next_try=now()')
  assert.ok(await run())
  await visitor.reload()
  await button(visitor, 'Próximas').click()
  await visitor.getByText('Link criado pelo Calendar').waitFor()
  const staffJoin = visitor.getByRole('link', { name: 'Entrar na Chamada' })
  assert.equal(await staffJoin.count(), 0)
  await navigate('Pacientes')
  const used = new Set([file, ...teamFiles])
  async function delivery(type = 'patient_invite') {
    const fresh = (await readdir(outbox)).filter((name) => !used.has(name))
    assert.equal(fresh.length, 1)
    used.add(fresh[0])
    const record = JSON.parse(await readFile(join(outbox, fresh[0]), 'utf8'))
    assert.equal(record.type, type)
    return url + record.path
  }
  await button(visitor, 'Enviar convite').click()
  await visitor.getByText(/Convite gerado para/).waitFor()
  const outdated = await delivery()
  await button(visitor, 'Aguardando ativação').press('Enter')
  await button(visitor, 'Reenviar convite').waitFor()
  await capture(visitor, 'convite')
  await button(visitor, 'Reenviar convite').click()
  await visitor.getByText(/Convite substituído/).waitFor()
  const current = await delivery()
  const portal = await open()
  await portal.getByText('Área do paciente').click()
  await portal.getByRole('heading', { name: 'Portal do Paciente' }).waitFor()
  await portal.goto(outdated)
  await portal.getByText(/Link inválido/).waitFor()
  const accountEmail = 'agenda@example.test'
  async function activate(page: Page, link: string, email: string, main = false) {
    const password = randomBytes(16).toString('hex')
    await page.goto(link)
    const emailField = page.getByLabel('Seu e-mail')
    await emailField.waitFor()
    assert.equal(await emailField.inputValue(), email)
    assert.equal(page.url(), url + '/portal/ativar')
    if (main) await capture(page, 'portal-ativacao')
    await page.getByLabel('Nova senha').fill(password)
    if (main) {
      await page.getByLabel('Confirmar senha').fill('incompatível')
      await button(page, 'Ativar minha conta').click()
      await page.getByText('As senhas precisam ser iguais.').waitFor()
    }
    await page.getByLabel('Confirmar senha').fill(password)
    await button(page, 'Ativar minha conta').click()
    await page.getByText('Entrar no portal').click()
    await page.getByLabel('E-mail de acesso').fill(email)
    await page.getByLabel('Senha', { exact: true }).fill(password)
    await button(page, 'Entrar').click()
    await page.waitForURL(url + '/portal')
    await page.getByRole('heading', { name: /Olá,/ }).waitFor()
  }
  await activate(portal, current, accountEmail, true)
  const portalMenu = button(portal, 'Abrir menu')
  const tab = async (title: string) => {
    if (await portalMenu.isVisible()) await portalMenu.click()
    await portal
      .getByRole('navigation')
      .getByRole('link', { name: new RegExp(title) })
      .click()
    await portal
      .getByRole('heading', { name: title === 'Visão Geral' ? /Olá,/ : title, level: 1 })
      .waitFor()
  }
  await portal.getByRole('heading', { name: /11:00/ }).waitFor()
  assert.equal(await portal.locator('a[href*="meet."]').count(), 0)
  await portal.getByText(/A chamada será liberada/).waitFor()
  assert.equal(await portal.getByRole('link', { name: 'Entrar na Chamada' }).count(), 0)
  await capture(portal, 'portal-inicio')
  await portalMenu.press('Enter')
  await portal.getByRole('dialog').waitFor()
  for (const [width, height] of [
    [320, 640],
    [390, 844],
  ]) {
    await portal.setViewportSize({ width, height })
    await portal.screenshot({ path: 'private/evidence/portal-menu-' + width + '.png' })
  }
  await portal.keyboard.press('Escape')
  await portal.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.ok(await portalMenu.evaluate((el) => document.activeElement === el))
  await tab('Meu Perfil')
  assert.equal(await portal.getByLabel('E-mail de acesso').inputValue(), accountEmail)
  await capture(portal, 'portal-perfil')
  await tab('Financeiro')
  await portal.getByText(/Nenhuma cobrança no extrato/).waitFor()
  await tab('Minhas Sessões')
  now = new Date('2032-03-02T14:00:00Z')
  assert.equal(await mail.reminders(), 1)
  await mail.run()
  const reminder = await delivery('session_reminder')
  assert.equal(reminder, url + '/portal/sessoes')
  await portal.goto(reminder)
  await portal.getByRole('article').getByText(/11:00/).waitFor()
  await capture(portal, 'portal-sessoes')
  await button(portal, 'Realizadas (1)').click()
  await portal.getByRole('article').getByText(/09:00/).waitFor()
  await button(portal, 'A Realizar (1)').click()
  async function suggest(first = false) {
    await button(portal, 'Reagendar').click()
    if (first) {
      await capture(portal, 'portal-pedido')
      await portal.getByLabel('Nova data sugerida').fill('2032-02-29')
      await portal.getByLabel('Horário preferido').fill('13:00')
      await button(portal, 'Enviar solicitação').click()
      await portal.getByText(/horário futuros válidos/).waitFor()
    }
    await portal.getByLabel('Nova data sugerida').fill('2032-03-03')
    await portal.getByLabel('Horário preferido').fill('13:00')
    await portal.getByLabel(/Mensagem para/).fill('Prefiro o início da tarde.')
    await button(portal, 'Enviar solicitação').click()
    await portal.getByText(/Solicitação enviada/).waitFor()
    await portal
      .getByRole('article')
      .getByText(/em análise/)
      .waitFor()
  }
  await suggest(true)
  await navigate('Agenda Clínica')
  await button(visitor, 'Solicitações').click()
  await visitor.getByText('Prefiro o início da tarde.').waitFor()
  await visitor.locator('time').filter({ hasText: '11:00' }).waitFor()
  await capture(visitor, 'pedido-agenda')
  await button(visitor, 'Manter horário').click()
  await button(visitor, 'Confirmar recusa').click()
  await visitor.getByText(/Pedido recusado/).waitFor()
  await portal.reload()
  await portal.getByText(/Pedido recusado/).waitFor()
  await suggest()
  await visitor.reload()
  await button(visitor, 'Solicitações').click()
  await button(visitor, 'Reagendar').click()
  assert.equal(await visitor.getByLabel('Horário', { exact: true }).inputValue(), '13:00')
  await button(visitor, 'Salvar novo horário').click()
  await visitor.getByText(/Consulta reagendada para/).waitFor()
  await portal.reload()
  await portal.getByRole('article').getByText(/13:00/).waitFor()
  await portal.getByText('Reagendada pelo consultório.').waitFor()
  await portal.getByText('Chamada ainda indisponível.').waitFor()
  await button(visitor, 'Google Meet').click()
  await visitor.getByLabel('Link manual do Google Meet').fill('https://example.test/not-a-meeting')
  await button(visitor, 'Salvar link').click()
  await visitor.getByText(/Use o formato/).waitFor()
  await visitor.getByLabel('Link manual do Google Meet').fill('')
  await capture(visitor, 'meet-manual')
  await visitor.getByLabel('Link manual do Google Meet').fill(manual)
  await button(visitor, 'Salvar link').click()
  await visitor.getByText('Link manual salvo.').waitFor()
  await visitor.getByText('Link manual', { exact: true }).waitFor()
  for (const time of ['13:10', '13:00']) {
    await button(visitor, 'Reagendar').click()
    await visitor.getByLabel('Horário', { exact: true }).fill(time)
    await button(visitor, 'Salvar novo horário').click()
    await visitor.getByText(/Consulta reagendada para/).waitFor()
    await visitor.getByText('Link manual', { exact: true }).waitFor()
  }
  await capture(visitor, 'meet-agenda')
  now = new Date('2032-03-03T15:50:00Z')
  await tab('Visão Geral')
  const joinLink = portal.getByRole('link', { name: 'Entrar na Chamada' })
  await joinLink.waitFor()
  const href = await joinLink.getAttribute('href')
  assert.match(href!, /^\/api\/portal\/appointments\/[a-f0-9-]+\/call$/)
  const local = await portal.request.get(url + href, { maxRedirects: 0 })
  assert.equal(local.status(), 302)
  assert.equal(local.headers().location, manual)
  assert.ok(!(await portal.content()).includes(automated))
  assert.ok(!(await portal.content()).includes(manual))
  await capture(portal, 'meet-portal')
  // A próxima consulta não deve esconder a chamada que ainda está na janela de acesso.
  const future = await db.query(
    `INSERT INTO appointments (psychologist_id,patient_id,starts_at,ends_at,mode)
      SELECT psychologist_id,patient_id,starts_at+interval '1 hour 30 minutes',
      ends_at+interval '1 hour 30 minutes','Presencial' FROM appointments WHERE id=$1 RETURNING id`,
    [href!.split('/').at(-2)],
  )
  assert.equal(future.rowCount, 1)
  now = new Date('2032-03-03T16:51:00Z')
  await portal.reload()
  await portal.getByText('Acesso à sessão', { exact: true }).waitFor()
  assert.equal(await joinLink.getAttribute('href'), href)
  await portal.locator('.portalStats').getByText(/14:30/).waitFor()
  await db.query("UPDATE appointments SET status='cancelled' WHERE id=$1", [future.rows[0].id])
  now = new Date('2032-03-03T15:50:00Z')
  await tab('Minhas Sessões')
  await joinLink.waitFor()
  await capture(portal, 'meet-sessoes')
  await visitor.reload()
  await button(visitor, 'Hoje').click()
  await staffJoin.waitFor()
  const staffHref = await staffJoin.getAttribute('href')
  assert.match(staffHref!, /^\/api\/appointments\/[a-f0-9-]+\/call$/)
  const staffRedirect = await visitor.request.get(url + staffHref, { maxRedirects: 0 })
  assert.equal(staffRedirect.status(), 302)
  assert.equal(staffRedirect.headers().location, manual)
  await capture(visitor, 'meet-hoje')
  await navigate('Integrações')
  await button(visitor, 'Desconectar').click()
  await button(visitor, 'Confirmar desconexão').click()
  await visitor.getByText('Desconectado', { exact: true }).waitFor()
  await portal.reload()
  await joinLink.waitFor()
  assert.equal(
    (await portal.request.get(url + href, { maxRedirects: 0 })).headers().location,
    manual,
  )
  await navigate('Pacientes')
  await visitor.getByText('Ativado', { exact: true }).waitFor()
  await otherOffice
    .getByRole('navigation')
    .getByRole('link', { name: /Pacientes/ })
    .click()
  for (const [office, email] of [
    [visitor, 'separado@example.test'],
    [otherOffice, accountEmail],
  ] as const) {
    await button(office, 'Novo paciente').click()
    await office.getByLabel('Nome completo').fill('Outro Paciente')
    await office.getByLabel('E-mail', { exact: true }).fill(email)
    await button(office, 'Cadastrar').click()
    await office.getByText(/Cadastro confirmado/).waitFor()
    await button(office, 'Enviar convite').click()
    await office.getByText(/Convite gerado para/).waitFor()
    const isolated = await open()
    await activate(isolated, await delivery(), email)
    await isolated.getByText('Nenhuma sessão agendada').waitFor()
    assert.equal(await isolated.getByText(/Pessoa da Agenda/).count(), 0)
    if (office === visitor) await capture(isolated, 'portal-vazio')
    await isolated.close()
  }
  const recovery = await open()
  await recovery.getByText('Área do paciente').click()
  await recovery.getByText('Esqueci minha senha').click()
  await recovery.getByLabel('Consultório').selectOption({ label: 'Joana Exemplo · CRP 12/10000' })
  await recovery.getByLabel('E-mail de acesso').fill(accountEmail)
  await button(recovery, 'Solicitar link').click()
  await recovery.getByText(/Se houver acesso ativo/).waitFor()
  await recovery.goto(await delivery('patient_reset'))
  const renewed = randomBytes(16).toString('hex')
  await recovery.getByLabel('Nova senha').fill(renewed)
  await recovery.getByLabel('Confirmar senha').fill(renewed)
  await button(recovery, 'Salvar nova senha').click()
  await recovery.getByText('Entrar no portal').click()
  await portal.reload()
  await portal.waitForURL(url + '/portal/entrar?destino=sessoes')
  await recovery.getByLabel('E-mail de acesso').fill(accountEmail)
  await recovery.getByLabel('Senha', { exact: true }).fill(renewed)
  await button(recovery, 'Entrar').click()
  await recovery.getByRole('heading', { name: /13:00/ }).waitFor()
  await button(recovery, 'Sair').click()
  await recovery.waitForURL(url + '/portal/entrar')
  await recovery.getByLabel('Consultório').selectOption({ label: 'Joana Exemplo · CRP 12/10000' })
  await recovery.getByLabel('E-mail de acesso').fill(accountEmail)
  await recovery.getByLabel('Senha', { exact: true }).fill(renewed)
  await button(recovery, 'Entrar').click()
  await recovery.getByRole('heading', { name: /13:00/ }).waitFor()
  const row = root.locator('tr').filter({ hasText: 'Joana Exemplo' })
  await row.getByRole('button', { name: 'Suspender' }).click()
  await row.getByRole('button', { name: 'Ativar' }).waitFor()
  await recovery.reload()
  await recovery.waitForURL(url + '/portal/entrar?expirada')
  await recovery.goto(current)
  await recovery.getByText(/Link inválido/).waitFor()
  await row.getByRole('button', { name: 'Ativar' }).click()
  await row.getByRole('button', { name: 'Suspender' }).waitFor()
  await recovery.goto(url + '/portal/entrar')
  await recovery.getByLabel('Consultório').selectOption({ label: 'Joana Exemplo · CRP 12/10000' })
  await recovery.getByLabel('E-mail de acesso').fill(accountEmail)
  await recovery.getByLabel('Senha', { exact: true }).fill(renewed)
  await button(recovery, 'Entrar').click()
  await recovery.getByRole('heading', { name: /13:00/ }).waitFor()
  await visitor.goto(url + '/entrar')
  await enter(visitor, updated)
  await navigate('Minha Assinatura')
  await visitor.getByText('Contratação indisponível', { exact: true }).waitFor()
  const adminMenu = button(root, 'Abrir menu')
  if (await adminMenu.isVisible()) await adminMenu.click()
  await root.getByRole('navigation').getByRole('link', { name: 'Assinaturas e faturas' }).click()
  const subRow = root
    .locator('tr')
    .filter({ hasText: 'Joana Exemplo' })
    .filter({ hasText: 'Plano de teste' })

  await button(root, 'Definir preço').click()
  await root.getByLabel('Mensalidade (R$)').fill('147,90')
  await root.getByLabel('Motivo da alteração').fill('Plano de teste')
  await capture(root, 'plano-preco')
  await button(root, 'Salvar preço').click()
  await root.getByText('Preço salvo para novas contratações.').waitFor()
  now = new Date('2032-03-04T12:00Z')
  await visitor.reload()
  await button(visitor, 'Contratar plano').click()
  await visitor.getByLabel('CPF ou CNPJ do titular').fill('00000000000')
  await visitor.getByRole('checkbox', { name: /Confirmo a contratação/ }).check()
  await button(visitor, 'Confirmar contratação').click()
  await visitor.getByText('Confira o CPF ou CNPJ.').waitFor()
  await visitor.getByLabel('CPF ou CNPJ do titular').fill('')
  await capture(visitor, 'assinatura-criar')
  await visitor.getByLabel('CPF ou CNPJ do titular').fill('12345678909')
  await button(visitor, 'Confirmar contratação').click()
  await visitor.getByRole('link', { name: 'Abrir fatura' }).waitFor()
  await root.reload()
  await subRow.getByText('Pagamento não confirmado').waitFor()
  await capture(root, 'assinaturas-admin')
  await button(root, 'Editar carência').click()
  assert.equal(await root.getByLabel('Carência em dias corridos').inputValue(), '7')
  await root.getByLabel('Atrasos', { exact: true }).fill('7')
  await button(root, 'Salvar regra').click()
  await root.getByText('Use no máximo a quantidade de ciclos.').waitFor()
  await capture(root, 'carencia-admin')
  await root.getByLabel('Atrasos', { exact: true }).fill('3')
  await button(root, 'Salvar regra').click()
  await root.getByText('Regra salva para vencimentos a partir de amanhã.').waitFor()
  await visitor.reload()
  const billLink = visitor.getByRole('link', { name: 'Abrir fatura' })
  await billLink.waitFor()
  const localBill = await billLink.getAttribute('href')
  assert.match(localBill!, /^\/api\/subscription\/invoices\/[a-f0-9-]+$/)
  const billingRedirect = await visitor.request.get(url + localBill, { maxRedirects: 0 })
  assert.equal(billingRedirect.status(), 302)
  assert.equal(billingRedirect.headers().location, 'https://sandbox.asaas.com/i/sub_test1')
  assert.ok(!(await visitor.content()).includes('sandbox.asaas.com'))
  await capture(visitor, 'minha-assinatura')
  await button(visitor, 'Vencidas').click()
  await visitor.getByText('Nenhuma fatura neste filtro.').waitFor()
  const bill = platform.invoices.get('sub_test1')![0]
  const event = async (status: string) => {
    bill.status = status
    const response = await app.inject({
      method: 'POST',
      url: '/api/webhooks/asaas/platform',
      headers: { 'asaas-access-token': platform.provider.webhook },
      payload: { id: 'evt_' + status, event: 'PAYMENT_' + status, payment: bill },
    })
    assert.equal(response.statusCode, 200)
    await syncBilling(db, platform.provider, () => now)
  }
  now = new Date('2032-03-05T15:00Z')
  await event('OVERDUE')
  await visitor.reload()
  await visitor.getByText(/Acesso integral até 11.03.2032/).waitFor()
  await visitor.locator('header button:enabled').filter({ hasText: 'Novo paciente' }).waitFor()
  await capture(visitor, 'assinatura-carencia')
  now = new Date('2032-03-12T03:00Z')
  await visitor.reload()
  await visitor.getByText(/Assinatura em atraso/).waitFor()
  await billLink.waitFor()
  assert.ok(await button(visitor, 'Novo paciente').isDisabled())
  await capture(visitor, 'assinatura-restrita')
  await navigate('Notificações')
  await visitor.getByRole('heading', { name: 'Mensalidade em atraso' }).waitFor()
  await capture(visitor, 'avisos-atraso')
  const overdue = visitor.getByRole('article').filter({ hasText: 'Mensalidade em atraso' })
  await overdue.getByRole('link', { name: 'Regularizar assinatura' }).press('Enter')
  await billLink.waitFor()
  await navigate('Agenda Clínica')
  await button(visitor, 'Anteriores').click()
  assert.ok(await button(visitor, 'Novo Agendamento').last().isDisabled())
  await capture(visitor, 'agenda-restrita')
  await navigate('Pacientes')
  assert.ok(await button(visitor, 'Cadastrar paciente').isDisabled())
  await capture(visitor, 'pacientes-restritos')
  await recovery.reload()
  await recovery.getByText(/Nenhuma sessão agendada/).waitFor()
  await capture(recovery, 'portal-durante-atraso')
  await otherOffice.goto(url + '/painel/assinatura')
  await button(otherOffice, 'Contratar plano').waitFor()
  assert.equal((await otherOffice.request.get(url + localBill, { maxRedirects: 0 })).status(), 404)

  await navigate('Cobranças')
  await visitor.getByText('Nenhuma cobrança nesta seleção.').waitFor()
  const generate = button(visitor, 'Gerar cobrança')
  let pix = ''
  for (const [i, method] of ['Pix', 'Boleto', 'Cartão'].entries()) {
    await button(visitor, 'Nova cobrança').click()
    const amount = visitor.getByLabel('Valor (R$)')
    assert.equal(await visitor.locator('#appointment option').count(), 3 - i)
    if (i === 0) {
      await amount.fill('0')
      await generate.click()
      await visitor.getByText('Informe um valor maior que zero.').waitFor()
    }
    await amount.fill('137,90')
    await visitor.getByLabel('Forma de pagamento').selectOption(method)
    await visitor.getByLabel('Vencimento', { exact: true }).fill('2032-03-' + (12 + i))
    if (i === 1) await capture(visitor, 'cobranca-criar')
    await generate.click()
    await visitor.locator('tr').filter({ hasText: method }).waitFor()
    const link = await delivery('patient_charge')
    assert.match(link.slice(url.length), /^\/portal\/financeiro#simulacao-[a-f0-9-]{36}$/)
    if (!i) pix = link
  }
  const pixRow = visitor.locator('tr').filter({ hasText: 'Pix' })
  await pixRow.getByRole('button', { name: /Reenviar link/ }).click()
  await pixRow.getByText(/Reenviar link .2×/).waitFor()
  assert.equal(await delivery('patient_charge'), pix)
  now = new Date('2032-03-13T12:00Z')
  await recovery.context().clearCookies()
  await recovery.goto(pix)
  await recovery.getByLabel('Consultório').selectOption({ label: 'Joana Exemplo · CRP 12/10000' })
  await recovery.getByLabel('E-mail de acesso').fill(accountEmail)
  await recovery.getByLabel('Senha', { exact: true }).fill(renewed)
  await button(recovery, 'Entrar').click()
  await recovery.getByText(/Referência fictícia de Pix/).waitFor()
  await capture(recovery, 'extrato-pix')
  await button(recovery, 'Voltar').click()
  await button(recovery, '2ª via Boleto').click()
  await recovery.getByText(/Referência fictícia de Boleto/).waitFor()
  await button(recovery, 'Voltar').click()
  await button(recovery, 'Checkout simulado').click()
  await recovery.getByText(/checkout hospedado/).waitFor()
  assert.equal(await recovery.locator('dialog input').count(), 0)
  await capture(recovery, 'extrato-cartao')
  await button(recovery, 'Simular pagamento').click()
  await recovery.getByText(/Pagamento simulado registrado/).waitFor()
  for (const state of ['Pago', 'Pendente', 'Vencido'])
    await recovery.locator('tbody').getByText(state, { exact: true }).waitFor()
  await capture(recovery, 'extrato')
  await recovery.goto(url + '/portal')
  await recovery.getByText(/275,80/).waitFor()
  await capture(recovery, 'extrato-resumo')
  await recovery.getByText('Ver extrato simulado').click()
  await button(recovery, '2ª via Pix').waitFor()
  await visitor.reload()
  await visitor.locator('tbody').getByText('Recebido', { exact: true }).waitFor()
  assert.equal(
    await visitor
      .locator('.billTotals strong')
      .filter({ hasText: /137,90/ })
      .count(),
    3,
  )
  await visitor.getByLabel('Buscar paciente').fill('Outro')
  await visitor.getByText('Nenhuma cobrança nesta seleção.').waitFor()
  await visitor.getByLabel('Buscar paciente').fill('')
  await visitor.mouse.move(0, 0)
  await capture(visitor, 'cobrancas')
  await button(visitor, 'Vencido').click()
  assert.equal(await visitor.locator('tbody tr').count(), 1)
  await pixRow.waitFor()
  await navigate('Visão Geral')
  await visitor.getByText(/275,80/).waitFor()
  await capture(visitor, 'cobrancas-resumo')
  await otherOffice.goto(url + '/painel/cobrancas')
  await otherOffice.getByText('Nenhuma cobrança nesta seleção.').waitFor()
  await event('RECEIVED')
  await visitor.evaluate(() => window.dispatchEvent(new Event('focus')))
  await visitor.locator('header button:enabled').filter({ hasText: 'Novo paciente' }).waitFor()
  await navigate('Minha Assinatura')
  await visitor.getByText('Recebida', { exact: true }).waitFor()
  await visitor.locator('header button:enabled').filter({ hasText: 'Novo paciente' }).waitFor()
  assert.equal(await billLink.count(), 0)
  await capture(visitor, 'assinatura-paga')
  // Mesma base e sessões no navegador, segundo servidor local sem simulador.
  const disabled = await createApp(
    db,
    true,
    { key: randomBytes(32), delivery: localDelivery(outbox) },
    () => now,
    'America/Sao_Paulo',
    null,
    null,
    undefined,
    '',
    'false',
  )
  try {
    const origin = await disabled.listen({ host: '127.0.0.1', port: 0 })
    await visitor.goto(origin + '/painel/cobrancas')
    await visitor.getByText(/Registros manuais/).waitFor()
    assert.equal(await button(visitor, 'Nova cobrança').count(), 0)
    await capture(visitor, 'cobrancas-desativadas')
    await recovery.goto(origin + pix.slice(url.length))
    await recovery.getByText(/Nenhuma cobrança no extrato/).waitFor()
    assert.equal(await recovery.getByRole('dialog').count(), 0)
    assert.deepEqual(
      (await (await recovery.request.get(origin + '/api/portal/me')).json()).charges,
      [],
    )
    await capture(recovery, 'extrato-desativado')
  } finally {
    await disabled.close()
  }
  // Uma troca de login em outra aba não pode gravar o formulário anterior no novo consultório.
  await visitor.goto(url + '/painel/pacientes')
  await button(visitor, 'Novo paciente').click()
  await visitor.getByLabel('Nome completo').fill('Cadastro da aba antiga')
  await visitor.getByLabel('E-mail', { exact: true }).fill('antiga@example.test')
  const changed = await visitor.request.post(url + '/api/login', {
    headers: { 'x-psique': '1' },
    data: other,
  })
  assert.equal(changed.status(), 200)
  const rejected = visitor.waitForResponse(
    (r) => r.url() === url + '/api/patients' && r.request().method() === 'POST',
  )
  await button(visitor, 'Cadastrar').click()
  assert.equal((await rejected).status(), 409)
  await visitor.getByText('Outro Paciente', { exact: true }).waitFor()
  assert.equal(
    (await db.query("SELECT id FROM patients WHERE email='antiga@example.test'")).rowCount,
    0,
  )
  assert.deepEqual(errors, [])
})

test('Site, ativação profissional, fim da avaliação e análise administrativa de colisão', async (t) => {
  let now = new Date('2032-02-01T13:00Z')
  const platform = fakePlatform()
  const { app, outbox, admin } = await fixture(t, true, () => now, null, platform.provider)
  const origin = await app.listen({ host: '127.0.0.1', port: 0 })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ locale: 'pt-BR' })
  page.setDefaultTimeout(6500)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const field = (name: string) => page.getByLabel(name, { exact: true })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const link = (name: string) => page.getByRole('link', { name, exact: true })
  const files = new Set<string>()
  const account = { email: 'ativar@example.test', password: randomBytes(20).toString('hex') }
  const login = async (user: typeof account) => {
    await field('E-mail').fill(user.email)
    await field('Senha').fill(user.password)
    await button('Entrar').click()
    await page.waitForURL(origin + '/painel')
  }
  async function enrollment(email: string, first: boolean) {
    await page.goto(origin)
    await page.getByText('30 dias grátis · Sem cartão').waitFor()
    if (first) {
      await capture(page, 'cadastro-site')
      await link('Solicitar contato').click()
      await page.locator('#contato').waitFor()
      assert.equal(page.url(), origin + '/#contato')
    }
    await link('Criar meu consultório').click()
    await field('E-mail profissional').waitFor()
    if (first) await capture(page, 'cadastro-link')
    await field('E-mail profissional').fill(email)
    await button('Receber link de confirmação').click()
    await page.getByText('Confira seu e-mail', { exact: true }).waitFor()
    assert.equal(await page.locator('input[type=password]').count(), 0)
    assert.ok(await page.getByRole('button', { name: /Reenviar em/ }).isDisabled())
    const [file] = (await readdir(outbox)).filter((f) => !files.has(f))
    files.add(file)
    const msg = JSON.parse(await readFile(join(outbox, file), 'utf8'))
    assert.equal(msg.type, 'signup')
    await page.goto(origin + msg.path)
    await field('Seu nome completo').fill('Marina Exemplo')
    assert.equal(page.url(), origin + '/cadastro/confirmar')
    await field('Nome público do consultório').fill(first ? 'Espaço Central' : 'Espaço Sul')
    await field('Atividade').selectOption(first ? 'psychology' : 'other')
    if (first) {
      await field('CRP público').fill('01/4567')
      await capture(page, 'cadastro-ativacao')
    } else assert.equal(await field('CRP público').count(), 0)
    await field('CPF ou CNPJ do responsável').fill('12.abc.345/01de-35')
    await field('Criar senha').fill(account.password)
    await field('Confirmar senha').fill(account.password)
    await page.getByRole('checkbox').check()
    await button('Ativar consultório').click()
    await page
      .getByText(first ? 'Consultório criado' : 'Cadastro em revisão', { exact: true })
      .waitFor()
    await link('Entrar na área profissional').click()
  }
  await enrollment(account.email, true)
  await login(account)
  await page.getByText(/Avaliação gratuita até/).waitFor()
  await page.getByText('Cadastros internos').waitFor()
  assert.ok(await button('Novo paciente').isEnabled())
  await capture(page, 'cadastro-avaliacao')
  await link('Ver plano e contratação').click()
  await page.getByText('Contratação indisponível', { exact: true }).waitFor()
  await capture(page, 'cadastro-plano')
  const headers = { 'x-psique': '1' }
  const resp = await app.inject({
    method: 'POST',
    url: '/api/login',
    payload: admin,
    headers,
  })
  const saved = await app.inject({
    method: 'PUT',
    url: '/api/admin/price',
    payload: { version: 0, amount: '89,90', reason: 'Preço de teste' },
    headers,
    cookies: { psique: resp.cookies[0].value },
  })
  assert.equal(saved.statusCode, 200)
  await page.goto(origin)
  await page.getByText(/89,90 por mês/).waitFor()
  await capture(page, 'plano-site')
  await page.goto(origin + '/painel/assinatura')
  await page.getByText(/Você poderá contratar ao término/).waitFor()
  assert.equal(await button('Contratar plano').count(), 0)
  await capture(page, 'plano-proposta')
  now = new Date(+now + 30 * 86400000)
  await page.goto(origin + '/painel')
  await page.getByText(/Avaliação encerrada em/).waitFor()
  await page.getByText('Cadastros internos').waitFor()
  assert.ok(await button('Novo paciente').isDisabled())
  assert.ok(await button('Novo Agendamento').isDisabled())
  await capture(page, 'cadastro-expirado')
  await page.goto(origin + '/painel/assinatura')
  await button('Contratar plano').click()
  await page.getByLabel('Forma de pagamento').selectOption('CREDIT_CARD')
  await capture(page, 'plano-cartao')
  await field('CPF ou CNPJ do titular').fill('12ABC34501DE35')
  await page.getByRole('checkbox', { name: /Confirmo a contratação/ }).check()
  await button('Confirmar contratação').click()
  const checkout = link('Abrir checkout do Asaas')
  await checkout.waitFor()
  await capture(page, 'plano-checkout')
  const audit = await browser.newPage({ locale: 'pt-BR' })
  audit.setDefaultTimeout(6500)
  await audit.context().addCookies([{ name: 'psique', value: resp.cookies[0].value, url: origin }])
  await audit.goto(origin + '/painel/assinatura')
  await audit.getByRole('button', { name: 'Revisar', exact: true }).click()
  await audit.getByLabel('Motivo da revisão').fill('Consulta local de teste')
  await capture(audit, 'ciclo-revisao')
  await audit.getByRole('button', { name: 'Registrar revisão' }).click()
  await audit.getByText(/Revisão registrada/).waitFor()
  const target = await page.request.get(origin + (await checkout.getAttribute('href')), {
    maxRedirects: 0,
  })
  const [id] = platform.sessions.keys()
  assert.equal(target.status(), 302)
  assert.equal(target.headers().location, 'https://sandbox.asaas.com/checkoutSession/show/' + id)
  const bill = await platform.complete(id)
  bill.status = 'RECEIVED'
  await button('Atualizar situação').click()
  await page.getByText('Primeira mensalidade confirmada.').waitFor()
  await page.getByText(/Avaliação encerrada em/).waitFor({ state: 'hidden' })
  await capture(page, 'plano-pago')
  platform.invoices.get(bill.subscription)!.push({
    ...bill,
    id: 'pay_follow',
    dueDate: '2032-04-02',
    status: 'PENDING',
    checkoutSession: null,
  })
  await button('Atualizar situação').click()
  await page.getByText('02/04/2032', { exact: true }).waitFor()
  await button('Cancelar renovação').click()
  assert.ok(await button('Confirmar cancelamento').isDisabled())
  await capture(page, 'ciclo-confirma')
  await page.keyboard.press('Escape')
  await button('Cancelar renovação').click()
  await page.getByRole('checkbox', { name: /Quero interromper/ }).check()
  await button('Confirmar cancelamento').click()
  await page.getByText(/Renovação cancelada com corte/).waitFor()
  await page.getByText('Cancelada', { exact: true }).waitFor()
  assert.equal(await button('Contratar plano').count(), 0)
  await capture(page, 'ciclo-encerrado')
  await page.goto(origin + '/painel')
  await page.getByText('Cadastros internos').waitFor()
  assert.ok(await button('Novo paciente').isEnabled())
  now = new Date('2032-04-02T03:00Z')
  await page.goto(origin + '/painel/assinatura')
  await button('Contratar plano').waitFor()
  await capture(page, 'ciclo-retomada')
  await button('Contratar plano').click()
  await page.getByLabel('Forma de pagamento').selectOption('BOLETO')
  await field('CPF ou CNPJ do titular').fill('12ABC34501DE35')
  await page.getByRole('checkbox', { name: /Confirmo a contratação/ }).check()
  await button('Confirmar contratação').click()
  await link('Abrir fatura').waitFor()
  assert.equal(await page.getByText('Contrato anterior', { exact: true }).count(), 2)
  await capture(page, 'ciclo-boleto')
  const active = platform.subscriptions.get('sub_test2')!
  active.nextDueDate = '2032-06-02'
  const list = platform.invoices.get(active.id)!
  list[0].status = 'RECEIVED'
  list.push({ ...list[0], id: 'pay_may', status: 'PENDING', dueDate: '2032-05-02' })
  await button('Atualizar situação').click()
  await page.getByText('Primeira mensalidade confirmada.').waitFor()
  await audit.reload()
  const manage = (name: string) => audit.getByRole('button', { name, exact: true })
  await manage('Programar reajuste').press('Enter')
  await audit.getByLabel('Mensalidade (R$)').fill('98,50')
  await audit.getByLabel('Início da vigência').fill('2032-04-15')
  await audit.getByLabel('Antecedência (dias)').fill('13')
  await audit.getByLabel('Motivo da alteração').fill('Atualização de teste')
  await capture(audit, 'reajuste-programar')
  await manage('Confirmar programação').click()
  await manage('Cancelar reajuste').waitFor()
  await capture(audit, 'reajuste-admin')
  await audit.close()
  await page.reload()
  await page.getByText(/Avisos de reajuste/).click()
  await capture(page, 'reajuste-aviso')
  await button('Marcar como lido').click()
  await page.getByText(/Aviso marcado como lido/).waitFor()
  await button('Revisar reajuste').click()
  assert.ok(await button('Aceitar reajuste').isDisabled())
  await capture(page, 'reajuste-aceite')
  await page.getByRole('checkbox', { name: /Aceito a nova/ }).check()
  await button('Aceitar reajuste').click()
  await page.getByText('Aceite registrado', { exact: true }).waitFor()
  now = new Date('2032-04-15T12:00Z')
  await button('Atualizar situação').click()
  await page.getByText('Processado', { exact: true }).waitFor()
  assert.equal(list[1].value, 9850)
  await capture(page, 'reajuste-processado')
  await button('Abrir menu').press('Enter')
  const bell = page.getByRole('navigation').getByRole('link', { name: /Notificações/ })
  await bell.locator('.counter').waitFor()
  await capture(page, 'avisos-menu')
  await bell.press('Enter')
  await page.getByRole('heading', { name: 'Reajuste da mensalidade' }).waitFor()
  const price = page.getByRole('article').filter({ hasText: 'Reajuste da mensalidade' })
  await price.getByText('Lido', { exact: true }).waitFor()
  await capture(page, 'avisos-central')
  await button('Não lidas').press('Enter')
  await page.getByRole('button', { name: 'Marcar como lido' }).first().press('Enter')
  await page.getByRole('status').filter({ hasText: 'Aviso marcado como lido.' }).waitFor()
  await button('Lidas').click()
  await capture(page, 'avisos-lidos')
  await page.reload()
  await price.getByText('Lido', { exact: true }).waitFor()
  await price.getByRole('link', { name: 'Conferir reajuste' }).click()
  await page.getByText('Processado', { exact: true }).waitFor()
  await page.context().clearCookies()
  await enrollment('revisao@example.test', false)
  await login(admin)
  await button('Autorizar sem avaliação').waitFor()
  await capture(page, 'cadastro-revisao')
  await button('Autorizar sem avaliação').click()
  await button('Confirmar decisão').click()
  await page.getByText(/Decisão registrada/).waitFor()
  assert.deepEqual(errors, [])
})

test('Equipe seleciona profissional, agenda e confere permissões por função', async (t) => {
  const { app, db } = await fixture(t, true, () => new Date('2032-03-01T11:00Z'))
  const office = { email: 'owner@example.test', password: randomBytes(18).toString('hex') }
  const owner = await seedOffice(db, office.email, '01/1212', 'Titular Exemplo')
  await db.query('UPDATE accounts SET password_hash=$1 WHERE id=$2', [
    await hashPassword(office.password),
    owner.id,
  ])
  const member = await seedMember(
    db,
    owner.psychologist_id,
    'professional',
    'pro@example.test',
    randomBytes(18).toString('hex'),
  )
  const secretary = await seedMember(
    db,
    owner.psychologist_id,
    'secretary',
    'desk@example.test',
    randomBytes(18).toString('hex'),
  )
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const errors: string[] = []
  const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
  async function login(user: typeof office) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(6000)
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(url + '/entrar')
    await page.getByLabel('E-mail', { exact: true }).fill(user.email)
    await page.getByLabel('Senha', { exact: true }).fill(user.password)
    await button(page, 'Entrar').click()
    await page.waitForURL(url + '/painel')
    return page
  }
  async function navigate(page: Page, title: string) {
    const open = button(page, 'Abrir menu')
    if (await open.isVisible()) await open.press('Enter')
    await page
      .getByRole('link', { name: new RegExp('^' + title) })
      .first()
      .press('Enter')
  }
  const pro = await login(member)
  await navigate(pro, 'Disponibilidade')
  await pro.getByLabel('Segunda').check()
  await pro.getByLabel('Início').fill('08:00')
  await pro.getByLabel('Fim', { exact: true }).fill('16:00')
  await pro.getByLabel('Duração (minutos)').fill('45')
  assert.equal(await pro.getByLabel(/Valor padrão/).count(), 0)
  await button(pro, 'Salvar disponibilidade').click()
  await pro.getByText('Disponibilidade salva.').waitFor()
  const page = await login(office)
  await navigate(page, 'Pacientes')
  const select = page.getByLabel('Profissional responsável')
  await select.selectOption(member.id)
  await page.waitForURL('**/pacientes?professional_id=' + member.id)
  await page.getByText(/Nenhum paciente cadastrado/).waitFor()
  await button(page, 'Novo paciente').press('Enter')
  await page
    .getByRole('dialog')
    .getByText(/Equipe de teste/)
    .waitFor()
  await page.getByLabel('Nome completo').fill('Paciente da Equipe')
  await page.getByLabel('E-mail', { exact: true }).fill('paciente@example.test')
  await button(page, 'Cadastrar').click()
  await page.getByText(/Cadastro confirmado/).waitFor()
  await capture(page, 'clinica-pacientes')
  await navigate(page, 'Agenda')
  await button(page, 'Novo Agendamento').first().click()
  const modal = page.getByRole('dialog')
  await modal.getByLabel('Paciente', { exact: true }).selectOption({ index: 1 })
  await modal.getByLabel('Horário', { exact: true }).fill('10:00')
  await capture(page, 'clinica-modal')
  await button(page, 'Confirmar sessão').click()
  await page.getByText(/Consulta agendada para/).waitFor()
  await page
    .getByRole('article')
    .getByText(/45 min/)
    .waitFor()
  assert.equal(await button(page, 'Google Meet').count(), 0)
  await select.selectOption(owner.id)
  await page.waitForURL(url + '/painel/agenda')
  await page.getByText('Nenhuma sessão nesta categoria.').waitFor()
  await navigate(pro, 'Agenda')
  await button(pro, 'Google Meet').waitFor()
  await capture(pro, 'clinica-agenda')
  await navigate(pro, 'Pacientes')
  await button(pro, 'Editar Paciente da Equipe').waitFor()
  assert.equal(await pro.getByText('Valor da sessão').count(), 0)
  assert.equal(await button(pro, 'Enviar convite').count(), 0)
  await capture(pro, 'clinica-pro')
  await navigate(pro, 'Integrações')
  await pro.getByRole('heading', { name: /Google Calendar/ }).waitFor()
  assert.equal(await pro.getByText('Asaas').count(), 0)
  const desk = await login(secretary)
  await navigate(desk, 'Agenda')
  await desk.getByLabel('Profissional responsável').selectOption(member.id)
  await button(desk, 'Reagendar').waitFor()
  assert.equal(await button(desk, 'Google Meet').count(), 0)
  await capture(desk, 'clinica-secretaria')
  await button(desk, 'Reagendar').click()
  await desk.getByLabel('Horário', { exact: true }).fill('11:00')
  await desk.locator('dialog[open] button.primary').click()
  await desk.getByText(/Consulta reagendada/).waitFor()
  await navigate(desk, 'Pacientes')
  await desk.getByText('paciente@example.test').waitFor()
  assert.equal(await desk.getByText('Frequência').count(), 0)
  assert.equal(await button(desk, 'Novo paciente').count(), 0)
  await capture(desk, 'clinica-contatos')
  assert.deepEqual(errors, [])
})

test('Disponibilidade avançada, conflito de série, horário especial e revisão após alteração', async (t) => {
  const { db, app } = await fixture(t, true, () => new Date('2032-03-01T11:00Z'))
  const office = { email: 'agenda@example.test', password: randomBytes(18).toString('hex') }
  const owner = await seedOffice(db, office.email, '01/9191', 'Profissional Exemplo')
  await db.query('UPDATE accounts SET password_hash=$1 WHERE id=$2', [
    await hashPassword(office.password),
    owner.id,
  ])
  await db.query(
    "INSERT INTO patients(psychologist_id,name,email,frequency) VALUES ($1,'Pessoa Fictícia','p@example.test','Semanal')",
    [owner.psychologist_id],
  )
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'pt-BR' })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(6000)
  const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
  async function navigate(title: string) {
    if (await button('Abrir menu').isVisible()) await button('Abrir menu').press('Enter')
    await page
      .getByRole('link', { name: new RegExp('^' + title) })
      .first()
      .press('Enter')
  }
  await page.goto(url + '/entrar')
  await page.getByLabel('E-mail', { exact: true }).fill(office.email)
  await page.getByLabel('Senha', { exact: true }).fill(office.password)
  await button('Entrar').click()
  await page.waitForURL(url + '/painel')
  await navigate('Disponibilidade')
  await page.getByText(/Semana fechada/).waitFor()
  await capture(page, 'horas-vazio')
  await page.getByLabel('Segunda').check()
  await page.getByLabel('Fim', { exact: true }).first().fill('12:00')
  await button('Adicionar período').click()
  await page.getByLabel('Início', { exact: true }).last().fill('11:00')
  await page.getByLabel('Fim', { exact: true }).last().fill('18:00')
  await page.getByLabel('Duração (minutos)').fill('50')
  await page.getByLabel('Intervalo após').fill('10')
  await page.getByLabel('Valor padrão (R$)').fill('125')
  await page.getByLabel('Fuso do consultório').selectOption('America/New_York')
  await button('Salvar disponibilidade').click()
  await page.getByText(/não podem se sobrepor/).waitFor()
  await page.getByLabel('Início', { exact: true }).last().fill('14:00')
  await button('Adicionar exceção').click()
  await page.getByLabel('De', { exact: true }).fill('2032-03-08')
  await page.getByLabel('Até', { exact: true }).fill('2032-03-08')
  await button('Adicionar exceção').click()
  await page.getByLabel('De', { exact: true }).last().fill('2032-03-09')
  await page.getByLabel('Até', { exact: true }).last().fill('2032-03-09')
  await page.getByRole('button', { name: 'Abrir horário especial' }).last().click()
  await page.getByLabel('Início', { exact: true }).last().fill('15:00')
  await page.getByLabel('Fim', { exact: true }).last().fill('18:00')
  await button('Salvar disponibilidade').click()
  await page.getByText('Disponibilidade salva.').waitFor()
  await page.reload()
  await page
    .getByText(/Horário especial/)
    .first()
    .waitFor()
  await capture(page, 'horas-config')
  await navigate('Agenda')
  await page.getByText('Horários em America/New_York').waitFor()
  await button('Novo Agendamento').click()
  const modal = page.getByRole('dialog')
  await modal.getByLabel('Paciente', { exact: true }).selectOption({ index: 1 })
  await modal.getByLabel('Horário', { exact: true }).fill('10:00')
  await modal.getByLabel('Duração (minutos)').fill('40')
  await modal.getByLabel('Repetição').selectOption('1')
  await modal.getByLabel('Total de sessões').fill('3')
  await capture(page, 'horas-serie')
  await button('Confirmar sessão').click()
  await modal.getByText(/Nenhuma sessão foi reservada.*08\/03\/2032/).waitFor()
  await modal.getByRole('alert').evaluate(async (alert) => {
    await new Promise((done) => requestAnimationFrame(done))
    const box = alert.getBoundingClientRect()
    const dialog = alert.closest('dialog')!.getBoundingClientRect()
    if (box.bottom > dialog.bottom + 1 || box.top < dialog.top - 1)
      throw new Error('Conflito fora da área visível')
  })
  await capture(page, 'horas-erro')
  assert.equal((await db.query('SELECT FROM appointments')).rowCount, 0)
  await modal.getByLabel('Repetição').selectOption('2')
  await button('Confirmar sessão').click()
  await page.getByText(/3 consultas agendadas/).waitFor()
  await page
    .getByRole('article')
    .getByText(/40 min/)
    .waitFor()
  await button('Próximas').click()
  assert.equal(await page.getByRole('article').count(), 2)
  await navigate('Disponibilidade')
  await page.getByLabel('Início', { exact: true }).first().fill('11:00')
  await button('Salvar disponibilidade').click()
  await page.getByText('Disponibilidade salva.').waitFor()
  await navigate('Agenda')
  await button('Revisar').click()
  assert.equal(await page.getByRole('article').count(), 3)
  await capture(page, 'horas-revisao')
  await button('Reagendar').click()
  await modal.getByLabel('Horário', { exact: true }).fill('11:00')
  await button('Salvar novo horário').click()
  await page.getByText(/Consulta reagendada/).waitFor()
  await button('Revisar').click()
  assert.equal(await page.getByRole('article').count(), 2)
  assert.deepEqual(errors, [])
})

test('Aparência do consultório, contato público, portal e preferência de lembretes', async (t) => {
  const { db, app } = await fixture(t, true, () => new Date('2032-03-01T11:00Z'))
  const office = await seedOffice(db, 'exemplo@example.test', '01/9971', 'Profissional Exemplo')
  const other = await seedOffice(db, 'outro@example.test', '01/9972', 'Outro Exemplo')
  const pass = randomBytes(20).toString('hex')
  const hash = await hashPassword(pass)
  await db.query('UPDATE accounts SET password_hash=$1 WHERE id=$2', [hash, office.id])
  await db.query(
    `WITH p AS (INSERT INTO patients(psychologist_id,name,email,frequency,portal_password)
 VALUES($1,'Pessoa Exemplo','teste@example.test','Semanal',$2) RETURNING *)
 INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode)
 SELECT psychologist_id,id,'2032-03-02T14:00Z','2032-03-02T14:50Z','Online' FROM p`,
    [office.psychologist_id, hash],
  )
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const errors: string[] = []
  async function tab() {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'pt-BR' })
    p.setDefaultTimeout(6000)
    p.on('pageerror', (e) => errors.push(e.message))
    p.on('request', (r) => {
      if (!r.url().startsWith(url + '/') && !r.url().startsWith('data:'))
        errors.push('Recurso externo')
    })
    return p
  }
  const page = await tab()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto(url + '/entrar')
  await page.getByLabel('E-mail', { exact: true }).fill('exemplo@example.test')
  await page.getByLabel('Senha', { exact: true }).fill(pass)
  await button('Entrar').click()
  await page.getByRole('link', { name: 'Configurações' }).press('Enter')
  const title = page.getByLabel('Nome de exibição')
  const logo = page.getByLabel('Logotipo', { exact: true })
  const save = button('Salvar configurações')
  const brand = 'Consultório Horizonte'
  await title.waitFor()
  await capture(page, 'marca-padrao')
  await title.fill('Clínica '.padEnd(60, 'x'))
  await logo.setInputFiles({
    name: 'falso.png',
    mimeType: 'image/png',
    buffer: Buffer.from('<svg onload="x()"/>'),
  })
  await page.getByText(/Logotipo inválido/).waitFor()
  await capture(page, 'marca-erro')
  await title.fill(brand)
  const png = await sharp({
    create: { width: 120, height: 120, channels: 3, background: '#096955' },
  })
    .composite([
      { input: { create: { width: 64, height: 32, channels: 3, background: '#dcf5ec' } } },
    ])
    .png()
    .toBuffer()
  await logo.setInputFiles({ name: 'imagem.png', mimeType: 'image/png', buffer: png })
  await page.locator('.brandPreview img').first().waitFor()
  for (const color of ['Lilás', 'Oceano', 'Floresta']) {
    await button(color).press('Enter')
    const swatch = page.locator('.previewSession')
    const ratio = await swatch.evaluate((el) => {
      const rgb = getComputedStyle(el)
        .backgroundColor.match(/\d+/g)!
        .map((v) => Number(v) / 255)
      const light = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)))
      return 1.05 / (0.05 + light[0] * 0.2126 + light[1] * 0.7152 + light[2] * 0.0722)
    })
    assert.ok(ratio >= 4.5)
  }
  await page.getByLabel('Antecedência em minutos').fill('45')
  await save.click()
  await page.getByText('Configurações salvas.').waitFor()
  await page.reload()
  await page.getByRole('button', { name: 'Floresta', pressed: true }).waitFor()
  assert.equal(await page.getByLabel('Antecedência em minutos').inputValue(), '45')
  await capture(page, 'marca-opcoes')
  await button('Abrir menu').press('Enter')
  await page.getByRole('dialog').locator('.brand').filter({ hasText: brand }).waitFor()
  await page.getByRole('dialog').getByRole('link', { name: 'Visão Geral' }).press('Enter')
  await page.waitForURL(url + '/painel')
  await page.locator('.layout[data-palette=forest]').waitFor()
  await page.getByText('Visão Geral', { exact: true }).last().waitFor()
  await capture(page, 'marca-painel')
  const contact = await tab()
  await contact.goto(url + '/?consultorio=' + office.psychologist_id + '#contato')
  await contact.locator('.contact').locator('.brand').filter({ hasText: brand }).waitFor()
  await capture(contact, 'marca-contato')
  await contact.getByLabel('Consultório', { exact: true }).selectOption(other.psychologist_id)
  await contact.locator('.brandPreview').waitFor({ state: 'detached' })
  assert.equal(await contact.locator('.officeLogo').count(), 0)
  const patient = await tab()
  await patient.goto(url + '/portal/entrar')
  await patient.getByLabel('Consultório').selectOption(office.psychologist_id)
  await patient.getByLabel('E-mail de acesso').fill('teste@example.test')
  await patient.getByLabel('Senha', { exact: true }).fill(pass)
  await patient.getByRole('button', { name: 'Entrar', exact: true }).click()
  await patient.locator('.portal[data-palette=forest] .nextSession').waitFor()
  await patient.locator('aside .officeLogo').evaluate(async (el) => {
    await (el as HTMLImageElement).decode()
  })
  await capture(patient, 'marca-portal')
  await patient.getByRole('button', { name: 'Abrir menu' }).click()
  await patient.getByRole('link', { name: 'Meu Perfil' }).click()
  const checkbox = patient.getByLabel('Receber lembretes de sessão por e-mail (45 min antes)')
  await checkbox.press('Space')
  await patient.getByRole('button', { name: 'Salvar alterações' }).click()
  await patient.getByText('Preferência salva.').waitFor()
  await patient.reload()
  assert.equal(await checkbox.isChecked(), false)
  await capture(patient, 'marca-perfil')
  await page.goto(url + '/painel/configuracoes')
  await button('Restaurar aparência padrão').click()
  await save.click()
  await page.getByText('Configurações salvas.').waitFor()
  await patient.reload()
  await patient.locator('.portal[data-palette=lilac]').waitFor()
  assert.equal(await patient.locator('.officeLogo').count(), 0)
  assert.equal(await checkbox.isChecked(), false)
  await button('Abrir menu').press('Enter')
  await button('Sair').click()
  await page.waitForURL(url + '/entrar')
  assert.equal(await page.locator('[data-palette]').count(), 0)
  assert.deepEqual(errors, [])
})

test('Conta independente do consultório, verificação, recebimento manual e extrato do paciente', async (t) => {
  const fake = fakeReceiver()
  const provider = invoices(fake)
  const { db, app } = await fixture(
    t,
    true,
    () => new Date('2032-03-05T15:00:00Z'),
    null,
    fake.platform,
    undefined,
    { receiver: fake.receiver },
  )
  const org = await seedOffice(db, 'titular@example.test', '15/300', 'Titular Exemplo')
  const cookie = randomBytes(24).toString('hex')
  const patient = randomBytes(24).toString('hex')
  await seedSession(db, cookie, org.id)
  await db.query(
    `WITH p AS (INSERT INTO patients(psychologist_id,name,email,frequency,fee_cents,portal_password)
 VALUES($1,'Paciente Exemplo','paciente@example.test','Semanal',13200,'x') RETURNING id),
 a AS (INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,status)
 SELECT $1,id,'2032-03-04T14:00Z','2032-03-04T14:50Z','Presencial','completed' FROM p)
 INSERT INTO patient_sessions SELECT $2,$1,id,0,0,now()+interval '1 hour' FROM p`,
    [org.psychologist_id, tokenHash(patient)],
  )
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ locale: 'pt-BR' }),
    portal = await browser.newPage({ locale: 'pt-BR' })
  for (const p of [page, portal]) p.setDefaultTimeout(5500)
  await page.context().addCookies([{ url, name: 'psique', value: cookie }])
  await portal.context().addCookies([{ url, name: 'psique_patient', value: patient }])
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  const modal = page.getByRole('dialog')
  const submit = (name: string) => modal.getByRole('button', { name, exact: true }).click()
  await page.goto(url + '/painel/integracoes')
  await btn('Conectar Asaas').press('Enter')
  await capture(page, 'receber-conectar')
  await submit('Conectar Asaas')
  await page.getByText('Confirme a titularidade e as permissões.').waitFor()
  await capture(page, 'receber-erro')
  await modal.getByLabel('CPF ou CNPJ do titular no Asaas').fill('12.abc.345/01de-35')
  await modal.getByLabel('Chave de API dedicada').fill(fake.issue())
  await modal.getByRole('checkbox').check()
  await submit('Conectar Asaas')
  await page.getByText('Conta verificada', { exact: true }).waitFor()
  assert.equal(await page.locator('input[type=password]').count(), 0)
  await capture(page, 'receber-conta')
  await btn('Verificar conexão').click()
  await submit('Verificar conexão')
  await page.getByText('Conta verificada no Asaas.').waitFor()
  await page.getByRole('link', { name: 'Ver lançamentos' }).click()
  await btn('Novo lançamento').click()
  await modal.getByLabel('Forma de pagamento').selectOption('Dinheiro')
  await modal.getByLabel('Vencimento').fill('2032-03-04')
  await capture(page, 'receber-novo')
  await submit('Salvar lançamento')
  await btn('Dar baixa').waitFor()
  await capture(page, 'receber-lista')
  await portal.goto(url + '/portal/financeiro')
  await portal.getByText('Vencido', { exact: true }).waitFor()
  await portal.getByText('Registro manual').waitFor()
  assert.equal(await portal.locator('table button').count(), 0)
  await capture(portal, 'receber-extrato')
  await btn('Dar baixa').click()
  await capture(page, 'receber-baixa')
  await submit('Confirmar recebimento')
  await btn('Histórico').click()
  await modal.getByText('Recebimento registrado').waitFor()
  await capture(page, 'receber-historico')
  await page.keyboard.press('Escape')
  await page.goto(url + '/painel/integracoes')
  await btn('Configurar webhook').click()
  await submit('Configurar webhook')
  await page.getByText('Webhook verificado.', { exact: true }).waitFor()
  await capture(page, 'emitir-conta')
  await db.query(
    `INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode)
 SELECT psychologist_id,id,'2032-03-09T14:00Z'::timestamptz+offset_days,'2032-03-09T14:50Z'::timestamptz+offset_days,'Online' FROM patients CROSS JOIN (VALUES (interval '0 days'),(interval '1 day')) v(offset_days) WHERE psychologist_id=$1`,
    [org.psychologist_id],
  )
  await page.getByRole('link', { name: 'Ver lançamentos' }).click()
  await btn('Fatura Asaas').press('Enter')
  await capture(page, 'emitir-novo')
  await submit('Emitir fatura')
  await modal.getByText('Confirme para emitir a fatura.').waitFor()
  await capture(page, 'emitir-erro')
  const consent = modal.getByRole('checkbox')
  await modal.getByLabel('Nome do pagador').fill('Primeiro Exemplo')
  await consent.check()
  await modal.getByLabel('CPF ou CNPJ do pagador').fill('12.abc.345/01de-35')
  assert.equal(await consent.isChecked(), false)
  await consent.check()
  await modal.getByLabel('Paciente e consulta').selectOption({ index: 1 })
  assert.equal(await consent.isChecked(), false)
  assert.equal(await modal.getByLabel('Nome do pagador').inputValue(), '')
  assert.equal(await modal.getByLabel('CPF ou CNPJ do pagador').inputValue(), '')
  await modal.getByLabel('Nome do pagador').fill('Responsável Exemplo')
  await modal.getByLabel('CPF ou CNPJ do pagador').fill('12.abc.345/01de-35')
  await modal.getByRole('checkbox').check()
  await submit('Emitir fatura')
  await btn('Reenviar link').waitFor()
  await capture(page, 'emitir-lista')
  await btn('Reenviar link').click()
  await page.getByText('Fatura verificada. Aviso do extrato registrado na fila local.').waitFor()
  await portal.reload()
  const via = portal.getByRole('link', { name: '2ª via Pix' })
  await via.waitFor()
  await capture(portal, 'emitir-extrato')
  const location = await via.getAttribute('href')
  assert.ok(location?.startsWith('/api/portal/invoices/'))
  const response = await portal.request.get(url + location, { maxRedirects: 0 })
  assert.equal(response.status(), 302)
  assert.match(response.headers().location, /^https:\/\/sandbox\.asaas\.com\/i\//)
  const row = (await db.query('SELECT wallet,payment_id FROM receiver_orders')).rows[0]
  await db.query("UPDATE patients SET name=name||' Atual' WHERE psychologist_id=$1", [
    org.psychologist_id,
  ])
  await page.reload()
  await btn('Compartilhar fatura').click()
  await capture(page, 'emitir-autorizacao')
  await modal.getByRole('checkbox').check()
  await submit('Confirmar autorização')
  await btn('Reenviar link').waitFor()
  provider.records(row.wallet).get('payments/' + row.payment_id)!.status = 'OVERDUE'
  await btn('Conciliar').click()
  await page.getByText(/Confira a fatura original/).waitFor()
  await capture(page, 'emitir-vencida')
  await portal.reload()
  await portal.getByText(/validade da fatura original/).waitFor()
  assert.equal(await via.count(), 0)
  await capture(portal, 'extrato-vencida')
  provider.records(row.wallet).get('payments/' + row.payment_id)!.status = 'RECEIVED'
  await btn('Conciliar').click()
  await page.getByText('Situação consultada no Asaas.').waitFor()
  await page.getByText(/Confira a fatura original/).waitFor({ state: 'hidden' })
  await portal.reload()
  await portal.getByText('Pago', { exact: true }).nth(1).waitFor()
  await capture(portal, 'emitir-pago')
  await page.goto(url + '/painel/integracoes')
  await btn('Desconectar Asaas').click()
  await submit('Desconectar Asaas')
  await page.getByText('Acesso removido', { exact: true }).waitFor()
  await portal.reload()
  await portal.getByText('Pago', { exact: true }).nth(1).waitFor()
  await capture(portal, 'receber-pago')
  assert.equal(fake.control.unexpected, false)
})

test('Mensagens externas com transporte injetado • convite, ativação e recuperação pelo portal', async (t) => {
  const links: URL[] = []
  const remote = remoteDelivery(
    {
      MAIL_TRANSPORT: 'zeptomail',
      MAIL_FROM: 'equipe@example.test',
      MAIL_ORIGIN: 'https://psique.example.test',
      ZOHO_REGION: 'us',
      ZOHO_SEND_KEY: randomBytes(32).toString('hex'),
    },
    {
      request: async (_, init) => {
        const { textbody } = JSON.parse(String(init!.body))
        links.push(new URL(textbody.split('\n').at(-1)))
        return Response.json(
          { message: 'OK', data: [{ code: 'EM_104', message: 'OK' }] },
          { status: 201 },
        )
      },
    },
  )!
  const { app, db, mail, outbox } = await fixture(t, true, undefined, null, null, undefined, {
    delivery: () => remote,
  })
  const owner = await seedOffice(db, 'conta@example.test', '11/3344', 'Profissional Exemplo')
  const email = 'receber@example.test'
  await db.query(
    "INSERT INTO patients(psychologist_id,name,email,frequency) VALUES($1,'Paciente Exemplo',$2,'Semanal')",
    [owner.psychologist_id, email],
  )
  const session = randomBytes(32).toString('hex')
  await seedSession(db, session, owner.id)
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const office = await browser.newPage({ locale: 'pt-BR' })
  const portal = await browser.newPage({ locale: 'pt-BR' })
  for (const p of [portal, office]) p.setDefaultTimeout(6500)
  await office.context().addCookies([{ url, name: 'psique', value: session }])
  await office.goto(url + '/painel/pacientes')
  await office.getByRole('button', { name: 'Enviar convite', exact: true }).click()
  await office.getByText(/O envio por e-mail foi solicitado/).waitFor()
  assert.equal(links.length, 0)
  await capture(office, 'zoho-convite')
  const open = async (path: string) => {
    assert.equal(await mail.run(), true)
    const dest = links.at(-1)!
    assert.equal(dest.origin, 'https://psique.example.test')
    assert.equal(dest.pathname, path)
    assert.equal(dest.search, '')
    assert.ok(/^#[a-f0-9]{64}$/.test(dest.hash))
    await portal.goto(url + path + dest.hash)
    await portal.getByLabel('Nova senha').waitFor()
    assert.equal(portal.url(), url + path)
  }
  await open('/portal/ativar')
  await capture(portal, 'zoho-ativacao')
  const password = randomBytes(25).toString('hex')
  await portal.getByLabel('Nova senha').fill(password)
  await portal.getByLabel('Confirmar senha').fill(password)
  await portal.getByRole('button', { name: 'Ativar minha conta' }).click()
  await portal.getByText('Entrar no portal').waitFor()
  await portal.goto(url + '/portal/recuperar')
  await portal.getByLabel('Consultório').selectOption(owner.psychologist_id)
  await portal.getByLabel('E-mail de acesso').fill(email)
  await portal.getByRole('button', { name: 'Solicitar link' }).click()
  await portal.getByText(/confira seu e-mail para redefinir/).waitFor()
  await capture(portal, 'zoho-recuperacao')
  await open('/portal/redefinir')
  await portal.goto(url + '/portal/financeiro')
  await portal.waitForURL(url + '/portal/entrar?destino=financeiro')
  await portal.getByLabel('Consultório').selectOption(owner.psychologist_id)
  await portal.getByLabel('E-mail de acesso').fill(email)
  await portal.getByLabel('Senha', { exact: true }).fill(password)
  await portal.getByRole('button', { name: 'Entrar', exact: true }).click()
  await portal.waitForURL(url + '/portal/financeiro')
  await portal.getByRole('heading', { name: 'Financeiro', exact: true }).waitFor()
  assert.equal(links.length, 2)
  assert.deepEqual(await readdir(outbox), [])
  assert.equal((await db.query("SELECT FROM mail_outbox WHERE state='accepted'")).rowCount, 2)
})

test('Exportação de JSON pelo titular, profissional e portal na restrição', async (t) => {
  const { db, app } = await fixture(t, true)
  const clinic = await seedOffice(db, 'titular@example.test', '03/7780', 'Titular Exemplo')
  const org = clinic.psychologist_id
  const password = randomBytes(23).toString('hex')
  const hash = await hashPassword(password)
  const pro = await seedMember(db, org, 'professional', 'membro@example.test', password)
  await db.query('UPDATE accounts SET password_hash=$1 WHERE id=$2', [hash, clinic.id])
  await db.query(
    "UPDATE organizations SET billing_blocked=true,billing_grace_until='2025-01-01' WHERE id=$1",
    [org],
  )
  await db.query(
    `INSERT INTO patients(psychologist_id,professional_id,name,email,frequency,portal_password,fee_cents)
 VALUES($1,$2,'João Exemplo','joao@example.test','Semanal',$3,15000),($1,$4,'Outra Pessoa','outra@example.test','Avulsa',$3,17000)`,
    [org, clinic.id, hash, pro.id],
  )
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ locale: 'pt-BR' })
  page.setDefaultTimeout(8000)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const check = async (name: string, scope: string, expected: number) => {
    await button(name).press('Enter')
    const submit = button('Confirmar e baixar')
    const field = page.getByLabel('Senha atual')
    await field.waitFor()
    await capture(page, 'exportar-' + scope)
    if (scope === 'patient') {
      await field.fill(randomBytes(20).toString('hex'))
      await submit.click()
      await page.getByText('Confira sua senha e seu acesso aos dados.').waitFor()
      assert.equal(await field.inputValue(), '')
      await capture(page, 'exportar-erro')
    }
    await field.fill(password)
    const [file] = await Promise.all([page.waitForEvent('download'), submit.click()])
    assert.equal(file.suggestedFilename(), 'psique-' + scope + '-v1.json')
    const data = await readFile(await file.path(), 'utf8')
    assert.equal(JSON.parse(data).registros.length, expected)
    assert.equal(JSON.parse(data).escopo, scope)
    assert.doesNotMatch(data, /https:|portal_password|token|hash/)
    if (scope === 'practice') assert.doesNotMatch(data, /João|centavos/)
    else assert.match(data, /João/)
    if (scope === 'self') assert.doesNotMatch(data, /Outra Pessoa|centavos/)
    await file.delete()
    await submit.waitFor({ state: 'hidden' })
  }
  for (const [id, scope] of [
    [clinic.id, 'office'],
    [pro.id, 'practice'],
  ]) {
    const key = randomBytes(20).toString('hex')
    await seedSession(db, key, id)
    await page.context().addCookies([{ url, name: 'psique', value: key }])
    await page.goto(
      url + '/painel/pacientes' + (scope === 'practice' ? '?professional_id=self' : ''),
    )
    const label = scope === 'office' ? 'Exportar consultório' : 'Exportar meus pacientes'
    await button(label).waitFor()
    await capture(page, 'exportar-lista-' + scope)
    if (scope === 'office') await check('Exportar dados de João Exemplo', 'patient', 1)
    await check(label, scope, scope === 'office' ? 2 : 1)
  }
  await page.goto(url + '/portal/entrar')
  await page.getByLabel('Consultório').selectOption(org)
  await page.getByLabel('E-mail de acesso').fill('joao@example.test')
  await page.getByLabel('Senha', { exact: true }).fill(password)
  await button('Entrar').click()
  await page.waitForURL(url + '/portal')
  await page.goto(url + '/portal/perfil')
  await button('Baixar meus dados').waitFor()
  await capture(page, 'exportar-perfil')
  await check('Baixar meus dados', 'self', 1)
  assert.equal((await db.query('SELECT FROM export_audit')).rowCount, 4)
})
