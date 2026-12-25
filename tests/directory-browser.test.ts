import { randomUUID } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium, type Locator, type Page } from 'playwright'
import { directoryLabels, type PublicEntry } from '../directory-contract.ts'
import { seedOffice } from './fixture.ts'
import { directoryFixture, sample } from './directory-fixture.ts'

const button = (scope: Page | Locator, name: string | RegExp) =>
  scope.getByRole('button', { name, exact: true })

async function fits(page: Page, step: string) {
  const overflow = await page.evaluate(async () => {
    await document.fonts.ready
    const containers = document.querySelectorAll(
      'html, dialog[open], .directoryEditor, .directoryInbox, .booking, .discovery, .pickfoot',
    )
    return Array.from(containers)
      .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1)
      .map((el) => el.tagName + '.' + el.className)
  })
  assert.deepEqual(overflow, [], step + ' em ' + page.viewportSize()?.width + 'px')
}

async function staticAttendance(scope: Page | Locator, profile: PublicEntry) {
  const location = profile.location
  assert.ok(location)
  const card = scope.locator('aside.booking')
  await card.getByRole('heading', { name: 'Atendimento', exact: true }).waitFor()
  for (const text of [
    'Presencial',
    location.district + ' · ' + location.city + ', ' + location.uf,
    'Online',
    /Consulta por vídeo/,
    'Sessões de ' + profile.duration + ' minutos',
    'Atendimento particular',
  ])
    await card.getByText(text, { exact: true }).waitFor()
  assert.equal(await card.getByRole('button', { name: /^(Presencial|Online)$/ }).count(), 0)
  assert.equal(
    await card.locator('input,select,[role="tab"],[role="radio"],[role="switch"]').count(),
    0,
  )
}

test('Busca de psicólogos no navegador: publicação, filtro, contato privado e retirada', async (t) => {
  const { app, token, otherToken, me, edit } = await directoryFixture(t, true)
  const settings = await edit('draft')
  const origin = await app.listen({ host: '127.0.0.1', port: 0 })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const errors: string[] = []
  const desktop = { width: 1440, height: 900 }
  const mobile = { width: 390, height: 844 }
  async function open(viewport: typeof desktop) {
    const page = await browser.newPage({ locale: 'pt-BR', viewport })
    page.setDefaultTimeout(6000)
    page.on('pageerror', (e) => errors.push(e.message))
    return page
  }
  const professional = await open(desktop)
  await professional.context().addCookies([{ name: 'psique', value: token, url: origin }])
  const visitor = await open(mobile)
  await visitor.goto(origin + '/psicologos')
  await visitor.getByRole('heading', { name: 'Nenhum perfil disponível' }).waitFor()
  await professional.goto(origin + '/painel/perfil')
  assert.equal(settings.authorized, false)
  assert.deepEqual(settings.blockers, [])
  const profile = settings.preview
  const location = profile.location
  assert.ok(location)
  const editor = professional.getByRole('region', { name: 'Perfil público' })
  await button(editor, 'Editar perfil público').click()
  assert.equal(await editor.locator('select,textarea:not([readonly])').count(), 0)
  for (const mode of ['Presencial', 'Online'])
    assert.ok(await editor.getByRole('checkbox', { name: mode, exact: true }).isChecked())
  const consent = editor.getByRole('checkbox', { name: /Autorizo a publicação/ })
  assert.equal(await consent.isChecked(), false)
  assert.ok(await button(editor, 'Publicar perfil').isDisabled())
  await button(editor, 'Sobre mim').click()
  await button(
    professional.getByRole('dialog', { name: 'Sobre mim' }),
    directoryLabels.about.daily,
  ).click()
  await button(editor, 'Como trabalho (opcional)').click()
  await button(
    professional.getByRole('dialog', { name: 'Como trabalho (opcional)' }),
    directoryLabels.work.goals,
  ).click()
  const district = editor.getByLabel('Bairro', { exact: true })
  assert.equal(await district.inputValue(), location.district)
  await consent.check()
  await district.fill('Centro')
  let personalWrites = 0
  professional.on('request', (r) => {
    if (r.method() === 'PUT' && r.url() === origin + '/api/profile') personalWrites++
  })
  await button(professional, 'Salvar meu perfil').click()
  assert.equal(await district.inputValue(), 'Centro')
  assert.equal(personalWrites, 0)
  assert.equal(await consent.isChecked(), false, 'Alterar o perfil requer nova confirmação')
  await button(editor, 'Salvar rascunho').click()
  await professional.getByText(/Rascunho salvo/).waitFor()
  await professional.reload()
  await button(editor, 'Editar perfil público').click()
  assert.equal(await district.inputValue(), 'Centro')
  await district.fill(location.district)
  await editor
    .getByRole('button', { name: 'Município' })
    .filter({ hasText: location.city })
    .waitFor()
  await fits(professional, 'Editor')
  await button(editor, 'Ver prévia').click()
  const preview = professional.getByRole('dialog', { name: 'Prévia do perfil' })
  await preview.getByRole('heading', { name: profile.name, exact: true }).waitFor()
  await preview.getByText(directoryLabels.about.daily, { exact: true }).waitFor()
  await preview.getByText(directoryLabels.work.goals, { exact: true }).waitFor()
  await staticAttendance(preview, profile)
  assert.equal(await preview.getByRole('button', { name: /Solicitar contato/ }).count(), 0)
  await fits(professional, 'Prévia')
  await professional.keyboard.press('Escape')
  await preview.waitFor({ state: 'hidden' })
  await consent.check()
  await button(editor, 'Publicar perfil').click()
  await button(editor, 'Retirar da busca').waitFor()
  await visitor.reload()
  const view = visitor.getByRole('link', { name: 'Ver perfil de ' + profile.name })
  await view.waitFor()
  await fits(visitor, 'Busca')
  assert.equal(await visitor.locator('select').count(), 0)
  const search = visitor.getByLabel('Nome ou área de atuação')
  await search.fill('nomeinexistente')
  await visitor.getByRole('heading', { name: 'Nenhum profissional encontrado' }).waitFor()
  await search.clear()
  await view.waitFor()
  await button(visitor, /^Localização/).click()
  const places = visitor.getByRole('dialog', { name: 'Localização' })
  await places
    .getByRole('checkbox', { name: location.city + ' · ' + location.uf, exact: true })
    .check()
  await places.getByRole('checkbox', { name: location.district, exact: true }).check()
  await fits(visitor, 'Filtro de localização')
  await button(places, 'Ver 1 resultado').click()
  await button(visitor, 'Remover ' + location.district).waitFor()
  await view.waitFor()
  await visitor.setViewportSize(desktop)
  await button(visitor, 'Área de atuação').click()
  const areas = visitor.getByRole('dialog', { name: 'Área de atuação' })
  await areas.getByRole('checkbox', { name: profile.areas[0].label, exact: true }).check()
  await button(areas, 'Ver 1 resultado').click()
  await button(visitor, 'Remover ' + profile.areas[0].label).waitFor()
  await fits(visitor, 'Resultados filtrados')
  await view.click()
  const publicUrl = origin + '/psicologos/' + profile.slug
  await visitor.waitForURL(publicUrl)
  await visitor.getByRole('heading', { name: profile.name, exact: true }).waitFor()
  await visitor.getByText(directoryLabels.about.daily, { exact: true }).waitFor()
  await visitor.getByText(directoryLabels.work.goals, { exact: true }).waitFor()
  for (const size of [desktop, { width: 320, height: 640 }, mobile]) {
    await visitor.setViewportSize(size)
    await staticAttendance(visitor, profile)
    await fits(visitor, 'Atendimento')
  }

  const patient = 'Luana Exemplo'
  await button(visitor, 'Solicitar contato com ' + profile.name).click()
  const contact = visitor.getByRole('dialog', { name: 'Solicitar contato', exact: true })
  await contact.getByLabel('Nome completo').fill(patient)
  await contact.getByLabel('WhatsApp').fill('11987654321')
  assert.equal(await contact.locator('select,textarea').count(), 0)
  await button(contact, 'Motivo do contato').click()
  const reasons = visitor.getByRole('dialog', { name: 'Motivos do contato' })
  for (const reason of ['Consultar valores', 'Consultar disponibilidade'])
    await reasons.getByRole('checkbox', { name: reason }).check()
  await button(reasons, 'Aplicar').click()
  await fits(visitor, 'Solicitar contato')
  await button(contact, 'Solicitar contato').click()
  await visitor.getByRole('heading', { name: 'Solicitação enviada' }).waitFor()
  await button(visitor, 'Concluir').click()
  assert.equal(visitor.url(), publicUrl)
  const visitorCookies = await visitor.context().cookies(origin)
  assert.equal(
    visitorCookies.some((c) => ['psique', 'psique_patient'].includes(c.name)),
    false,
  )
  const colleague = await open(desktop)
  await colleague.context().addCookies([{ name: 'psique', value: otherToken, url: origin }])
  await colleague.goto(origin + '/painel/contatos')
  await colleague
    .getByRole('region', { name: 'Solicitações do meu perfil' })
    .getByText(/Nenhuma solicitação recebida/)
    .waitFor()
  assert.equal(await colleague.getByText(patient, { exact: true }).count(), 0)
  await colleague.close()

  await professional.setViewportSize(mobile)
  await professional.goto(origin + '/painel/contatos')
  const inbox = professional.getByRole('region', { name: 'Solicitações do meu perfil' })
  await inbox.getByText(patient, { exact: true }).waitFor()
  assert.match(await inbox.innerText(), /Consultar disponibilidade/)
  assert.match(await inbox.innerText(), /Consultar valores/)
  const whatsapp = inbox.getByRole('link', { name: /Abrir WhatsApp/ })
  assert.equal(await whatsapp.getAttribute('href'), 'https://wa.me/5511987654321')
  assert.equal(await professional.getByText(patient, { exact: true }).count(), 1)
  await fits(professional, 'Caixa pessoal')
  await button(inbox, 'Marcar como contatado').click()
  await button(inbox, 'Reabrir solicitação').waitFor()
  await professional.reload()
  await button(inbox, 'Reabrir solicitação').waitFor()
  await professional.goto(origin + '/painel/perfil')
  await button(editor, 'Editar perfil público').click()
  const inPerson = editor.getByRole('checkbox', { name: 'Presencial', exact: true })
  const online = editor.getByRole('checkbox', { name: 'Online', exact: true })
  const attendance = visitor.locator('aside.booking')
  async function updateProfile() {
    await consent.check()
    const saving = professional.waitForResponse(
      (response) =>
        response.url() === origin + '/api/directory/me' && response.request().method() === 'PUT',
    )
    await button(editor, 'Publicar perfil').click()
    assert.equal((await saving).status(), 200)
    await visitor.reload()
    await attendance.getByRole('heading', { name: 'Atendimento', exact: true }).waitFor()
  }

  // Atender apenas online remove a localização da publicação e do rascunho salvo.
  await inPerson.uncheck()
  assert.equal(await editor.getByLabel('Bairro').count(), 0)
  await updateProfile()
  const onlyOnline = await me()
  assert.equal(onlyOnline.preview.location, null)
  assert.equal(onlyOnline.draft.city_code, '')
  assert.equal(onlyOnline.draft.district, '')
  await attendance.getByText('Online', { exact: true }).waitFor()
  assert.equal(await attendance.getByText('Presencial', { exact: true }).count(), 0)
  assert.equal((await visitor.locator('body').innerText()).includes(location.district), false)

  await online.uncheck()
  await inPerson.check()
  await button(editor, 'Estado').click()
  await button(professional.getByRole('dialog', { name: 'Estado' }), location.uf).click()
  await button(editor, 'Município').click()
  const cities = professional.getByRole('dialog', { name: 'Município' })
  await cities.getByRole('searchbox').fill(location.city)
  await button(cities, location.city).click()
  await district.fill(location.district)
  await updateProfile()
  await attendance.getByText('Presencial', { exact: true }).waitFor()
  assert.ok((await attendance.innerText()).includes(location.district))
  assert.equal(await attendance.getByText('Online', { exact: true }).count(), 0)
  await district.clear()
  await button(editor, 'Retirar da busca').click()
  await editor.getByText('Privado', { exact: true }).waitFor()
  const hidden = await me()
  assert.equal(hidden.authorized, false)
  assert.equal(hidden.draft.district, location.district)
  await visitor.reload()
  await visitor.getByRole('heading', { name: 'Perfil indisponível' }).waitFor()
  await visitor.goto(origin + '/psicologos')
  await visitor.getByRole('heading', { name: 'Nenhum perfil disponível' }).waitFor()
  assert.deepEqual(errors, [])
})

test('Voltar da segunda página de resultados revalida os perfis retirados na primeira', async (t) => {
  const { app, db, edit, verify, otherToken } = await directoryFixture(t, true)
  const first = await edit('publish')
  await edit('publish', sample, otherToken)
  for (const [n, name] of ['Natália', 'Otávio', 'Patrícia', 'Rafael', 'Sofia'].entries()) {
    const user = await seedOffice(
      db,
      'perfil' + n + '@example.test',
      '12/5010' + n,
      name + ' Almeida',
    )
    const session = randomUUID()
    await verify(user.id, session)
    await edit('publish', sample, session)
  }
  const origin = await app.listen({ host: '127.0.0.1', port: 0 })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const visitor = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  visitor.setDefaultTimeout(6000)
  await visitor.goto(origin + '/psicologos')
  const link = visitor.getByRole('link', { name: 'Ver perfil de ' + first.preview.name })
  await link.waitFor()
  await button(visitor, 'Ver mais profissionais').click()
  await visitor.getByRole('link', { name: 'Ver perfil de Sofia Almeida' }).click()
  await visitor.getByRole('heading', { name: 'Sofia Almeida' }).waitFor()
  await edit('hide')
  await button(visitor, 'Voltar à busca').click()
  await visitor.getByRole('heading', { name: '6 psicólogos' }).waitFor()
  assert.equal(await link.count(), 0)
  assert.equal(await visitor.getByRole('link', { name: /Ver perfil de / }).count(), 6)
})
