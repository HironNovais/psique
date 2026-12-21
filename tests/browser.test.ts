import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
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
import { fixture, seedMember } from './fixture.ts'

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
  await visitor.getByLabel('Psicólogo', { exact: true }).waitFor()
  await capture(visitor, 'inicio')
  await visitor.getByLabel('Psicólogo', { exact: true }).selectOption({ index: 1 })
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
    await visitor.getByLabel('Psicólogo', { exact: true }).selectOption({ index: 1 })
    await visitor.getByLabel('Seu nome').fill(name)
    await visitor.getByLabel('Seu e-mail').fill(email)
    await phone.fill(number)
    await button(visitor, 'Enviar contato').click()
    await visitor.getByText('Contato enviado').waitFor()
  }
  assert.deepEqual(await visitor.context().cookies(), [])
  const organization = (await db.query('SELECT id FROM organizations')).rows[0].id
  const secretary = await seedMember(
    db,
    organization,
    'secretary',
    'equipe@example.test',
    randomBytes(18).toString('hex'),
  )
  const team = await open()
  await team.getByText('Área profissional').click()
  await enter(team, secretary)
  await button(team, 'Revisar').waitFor()
  await capture(team, 'equipe-contatos')
  await team.goto(url + '/painel/assinatura')
  await team.getByRole('heading', { name: 'Contatos', exact: true }).waitFor()
  assert.equal(await button(team, 'Novo paciente').count(), 0)
  assert.equal(await team.getByText('Minha Assinatura').count(), 0)
  await button(team, 'Abrir menu').click()
  assert.deepEqual(await team.locator('dialog[open] nav a').allTextContents(), ['Contatos'])
  await team.keyboard.press('Escape')
  await db.query('UPDATE memberships SET active=false WHERE account_id=$1', [secretary.id])
  await team.reload()
  await team.waitForURL(url + '/entrar?expirada')
  await team.close()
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
  const used = new Set([file])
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
  await recovery.getByLabel('Psicólogo').selectOption({ label: 'Joana Exemplo · CRP 12/10000' })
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
  await portal.waitForURL(url + '/portal/entrar?expirada')
  await recovery.getByLabel('E-mail de acesso').fill(accountEmail)
  await recovery.getByLabel('Senha', { exact: true }).fill(renewed)
  await button(recovery, 'Entrar').click()
  await recovery.getByRole('heading', { name: /13:00/ }).waitFor()
  await button(recovery, 'Sair').click()
  await recovery.waitForURL(url + '/portal/entrar')
  await recovery.getByLabel('Psicólogo').selectOption({ label: 'Joana Exemplo · CRP 12/10000' })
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
  await recovery.getByLabel('Psicólogo').selectOption({ label: 'Joana Exemplo · CRP 12/10000' })
  await recovery.getByLabel('E-mail de acesso').fill(accountEmail)
  await recovery.getByLabel('Senha', { exact: true }).fill(renewed)
  await button(recovery, 'Entrar').click()
  await recovery.getByRole('heading', { name: /13:00/ }).waitFor()
  await visitor.goto(url + '/entrar')
  await enter(visitor, updated)
  await navigate('Minha Assinatura')
  await visitor.getByText(/ainda não criou/).waitFor()
  const adminMenu = button(root, 'Abrir menu')
  if (await adminMenu.isVisible()) await adminMenu.click()
  await root.getByRole('navigation').getByRole('link', { name: 'Assinaturas e faturas' }).click()
  const subRow = root
    .locator('tr')
    .filter({ hasText: 'Joana Exemplo' })
    .filter({ hasText: 'Plano de teste' })
  await subRow.getByRole('button', { name: 'Criar assinatura' }).click()
  await root.getByLabel('CPF ou CNPJ do titular').fill('00000000000')
  await root.getByLabel('Mensalidade (R$)').fill('147,90')
  await root.getByLabel('Primeiro vencimento').fill('2032-03-04')
  await button(root, 'Confirmar assinatura').click()
  await root.getByText('Confira o CPF ou CNPJ.').waitFor()
  await root.getByLabel('CPF ou CNPJ do titular').fill('')
  await capture(root, 'assinatura-criar')
  await root.getByLabel('CPF ou CNPJ do titular').fill('12345678909')
  await button(root, 'Confirmar assinatura').click()
  await root.getByText('Assinatura conciliada com o Asaas.').waitFor()
  await subRow.getByText('Ativa', { exact: true }).waitFor()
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
    await syncBilling(db, platform.provider)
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
  await otherOffice.getByText(/ainda não criou/).waitFor()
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
  await recovery.getByLabel('Psicólogo').selectOption({ label: 'Joana Exemplo · CRP 12/10000' })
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
    await visitor.getByText('Cobranças de pacientes indisponíveis.').waitFor()
    assert.equal(await button(visitor, 'Nova cobrança').count(), 0)
    await capture(visitor, 'cobrancas-desativadas')
    await recovery.goto(origin + pix.slice(url.length))
    await recovery.getByText(/Financeiro indisponível/).waitFor()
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
