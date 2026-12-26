import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { fixture, seedOffice, seedSession } from './fixture.ts'
import { hashPassword } from '../server/auth.ts'
import { directoryFixture, sample } from './directory-fixture.ts'
import sharp from 'sharp'

test('Portal pessoal reúne só convites aceitos e preserva o escopo das fichas e das sessões', async (t) => {
  const { app, db, outbox } = await fixture(
    t,
    true,
    () => new Date('2032-03-01T11:00:00Z'),
    null,
    null,
    undefined,
    {
      enforceVerification: true,
    },
  )
  const email = 'eva@example.test'
  async function prepare(n: number, name: string, professional: string, time: string) {
    const { id, psychologist_id: office } = await seedOffice(
      db,
      'profissional' + n + '@example.test',
      '12/3470' + n,
      professional,
    )
    await db.query('UPDATE organizations SET name=$2 WHERE id=$1', [office, name])
    await db.query('UPDATE accounts SET email_verified_at=now() WHERE id=$1', [id])
    await db.query(
      `INSERT INTO professional_verifications(organization_id,professional_id,identity_revision,
        membership_revision,requested_at,registry,identity,source_state,state,reviewed_at,reviewed_by,reason)
       SELECT m.organization_id,m.account_id,a.identity_revision,m.revision,now(),'active','confirmed',
         'available','decided',now(),(SELECT id FROM accounts WHERE role='admin'),'matched'
       FROM memberships m JOIN accounts a ON a.id=m.account_id WHERE m.account_id=$1`,
      [id],
    )
    await db.query(
      `INSERT INTO office_preferences(organization_id, title, palette, portal_brand, reminders)
        VALUES ($1,'Marca privada','ocean',false,true)`,
      [office],
    )
    const staff = randomUUID()
    await seedSession(db, staff, id)
    async function send(path: string, payload: object, status: number) {
      const res = await app.inject({
        method: path === 'availability' ? 'PUT' : 'POST',
        url: '/api/' + path,
        cookies: { psique: staff },
        headers: { 'x-psique': '1' },
        payload,
      })
      assert.equal(res.statusCode, status, path + ' · ' + res.body)
      return res
    }
    await send(
      'availability',
      {
        days: [1, 3],
        starts_at: '09:00',
        ends_at: '18:00',
        duration: '50',
        fee: '100',
      },
      200,
    )
    const patient = (
      await send(
        'patients',
        {
          name: 'Eva Exemplo',
          email,
          frequency: 'weekly',
          fee: '',
        },
        201,
      )
    ).json().id
    const previous = new Set(await readdir(outbox))
    await send('patients/' + patient + '/invite', { expected_email: email }, 202)
    const letters = (await readdir(outbox)).filter((f) => !previous.has(f))
    assert.equal(letters.length, 1)
    const letter = JSON.parse(await readFile(join(outbox, letters[0]), 'utf8'))
    assert.equal(letter.type, 'patient_invite')
    await send(
      'appointments',
      { patient_id: patient, date: '2032-03-01', time, mode: 'online' },
      201,
    )
    await db.query(
      `INSERT INTO patient_charges(psychologist_id,patient_id,appointment_id,source,method,cents,due,state,reference)
       SELECT $1,$2,id,'manual','pix',$3,'2032-03-10','open','manual-b-'||gen_random_uuid()::text
       FROM appointments WHERE psychologist_id=$1 AND patient_id=$2`,
      [office, patient, 10000 * n],
    )
    if (n === 1) {
      await db.query(
        `INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,status)
         VALUES ($1,$2,'2032-02-23 12:00Z','2032-02-23 12:50Z','in_person','completed')`,
        [office, patient],
      )
    }
    return { name, professional, office, time, path: letter.path }
  }
  const a = await prepare(1, 'Clínica Horizonte', 'Clara Exemplo', '09:00')
  const b = await prepare(2, 'Clínica Ipê', 'Ana Exemplo', '11:00')
  const origin = await app.listen({ host: '127.0.0.1', port: 0 })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const context = await browser.newContext({
    locale: 'pt-BR',
    viewport: { width: 1440, height: 900 },
  })
  const page = await context.newPage()
  page.setDefaultTimeout(7500)
  const password = randomUUID()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const main = page.locator('main')
  const checkWidth = async (name?: string) => {
    await page.evaluate(async () => {
      await document.fonts.ready
    })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    if (name)
      await page.screenshot({
        path: 'private/evidence/' + name + '-' + page.viewportSize()?.width + '.png',
        fullPage: true,
      })
  }
  async function login() {
    await page.getByLabel('E-mail de acesso').fill(email)
    assert.equal(await page.getByLabel('Consultório', { exact: true }).count(), 0)
    await page.getByLabel('Senha', { exact: true }).fill(password)
    const response = page.waitForResponse((r) => r.url() === origin + '/api/portal/login')
    await button('Entrar').click()
    const result = await response
    assert.equal(result.status(), 200)
    assert.deepEqual(Object.keys(result.request().postDataJSON()).sort(), ['email', 'password'])
    await page.waitForURL(origin + '/portal')
    await main.getByRole('heading', { name: /09:00/ }).waitFor()
  }
  await page.goto(origin + '/')
  await page.getByRole('heading', { name: /Sua agenda em dia/ }).waitFor()
  for (const path of ['/cadastro', '/portal/entrar', '/psicologos']) {
    await page
      .locator('a[href="' + path + '"]:visible')
      .first()
      .waitFor()
  }
  await page.goto(origin + a.path)
  await page.getByLabel('Nova senha').fill(password)
  await page.getByLabel('Confirmar senha').fill(password)
  await button('Ativar minha conta').click()
  await page.getByText('Entrar no portal').click()
  await login()
  const balance = page.locator('.portalBalance .balanceStatus strong')
  assert.equal((await balance.innerText()).replace(/\s/g, ''), 'R$100,00')
  assert.ok((await main.innerText()).includes(a.professional))
  assert.ok(!(await main.innerText()).includes(b.professional))
  await page.goto(origin + '/portal/consultorios')
  await main.getByText(a.name, { exact: true }).first().waitFor()
  assert.ok(!(await main.innerText()).includes('Marca privada'))
  assert.ok(!(await main.innerText()).includes(b.name))
  // O convite não é uma autenticação. Exigir a senha da conta existente, sem criar uma segunda.
  const independent = await browser.newContext()
  const second = await independent.newPage()
  second.setDefaultTimeout(7500)
  await second.goto(origin + b.path)
  await second.getByLabel('Senha da sua conta').fill(randomUUID())
  assert.equal(await second.getByLabel('Nova senha').count(), 0)
  assert.ok((await second.locator('main').innerText()).includes(b.name))
  const accept = second.getByRole('button', { name: 'Aceitar convite', exact: true })
  await accept.click()
  await second.getByRole('alert').waitFor()
  await page.reload()
  await main.getByText(a.name, { exact: true }).first().waitFor()
  assert.ok(!(await main.innerText()).includes(b.name))
  await second.getByLabel('Senha da sua conta').fill(password)
  await accept.click()
  await second.getByText('Entrar no portal').waitFor()
  await second.goto(origin + b.path)
  await second.getByText(/Link inválido/).waitFor()
  // Um login anterior ao aceite não adquire permissões em outra clínica.
  await page.reload()
  await main.getByText(a.name, { exact: true }).first().waitFor()
  assert.ok(!(await main.innerText()).includes(b.name))
  await button('Sair').click()
  await page.waitForURL(origin + '/portal/entrar')
  await login()
  assert.equal((await balance.innerText()).replace(/\s/g, ''), 'R$300,00')
  await page.goto(origin + '/portal/sessoes')
  const cards = main.locator('article.session')
  await cards.nth(1).waitFor()
  for (const o of [a, b]) {
    const item = cards.filter({ hasText: o.name })
    assert.equal(await item.count(), 1)
    const text = await item.innerText()
    assert.ok(text.includes(o.time) && text.includes(o.professional))
  }
  await page.goto(origin + '/portal/financeiro')
  const rows = page.getByRole('table', { name: 'Extrato de cobranças' }).locator('tbody tr')
  await rows.nth(1).waitFor()
  for (const o of [a, b]) {
    const row = rows.filter({ hasText: o.name })
    assert.equal(await row.count(), 1)
    const text = (await row.innerText()).replace(/\s/g, '')
    assert.ok(text.includes(o.professional.replace(/\s/g, '')))
    assert.ok(text.includes(o === a ? 'R$100,00' : 'R$200,00'))
  }
  await page.goto(origin + '/portal/consultorios')
  const openOffice = (o: typeof a) => main.getByRole('button', { name: 'Abrir ' + o.name })
  await openOffice(a).waitFor()
  await openOffice(b).waitFor()
  await checkWidth('portal-consultorios')
  await page.setViewportSize({ width: 390, height: 844 })
  await checkWidth('portal-consultorios')
  await page.setViewportSize({ width: 320, height: 700 })
  await checkWidth('portal-consultorios')
  await openOffice(a).press('Enter')
  await main.getByRole('heading', { name: 'Quem já me atendeu' }).waitFor()
  assert.ok((await main.innerText()).includes(a.professional))
  assert.ok(!(await main.innerText()).includes(b.professional))
  await checkWidth()
  const history = page.waitForResponse((r) => r.url() === origin + '/api/portal/sessions/page')
  await button('Ver sessões').click()
  const historyResponse = await history
  assert.equal(historyResponse.status(), 200)
  const query = historyResponse.request().postDataJSON()
  assert.equal(query.office_id, a.office)
  assert.equal(query.filter, 'completed')
  assert.ok(query.professional_id)
  await main
    .locator('.providerSessions')
    .getByText(/23\/02\/2032/)
    .waitFor()
  await checkWidth('portal-atendimentos')
  await button('Meus consultórios').click()
  await openOffice(a).waitFor()
  assert.ok(await openOffice(a).evaluate((element) => element === document.activeElement))
  await page.goto(origin + '/portal/profissionais')
  await main.getByText(a.professional, { exact: true }).first().waitFor()
  assert.ok(!(await main.innerText()).includes(b.professional))
  await checkWidth()
  await page.goto(origin + '/portal/perfil')
  const profile = page.getByLabel('Ficha do consultório')
  await profile.waitFor()
  const other = (await profile.inputValue()) === a.office ? b : a
  const loaded = page.waitForResponse(
    (r) =>
      r.url() === origin + '/api/portal/profile' &&
      r.request().headers()['x-psique-office'] === other.office,
  )
  await profile.selectOption(other.office)
  assert.equal((await loaded).status(), 200)
  await page.getByLabel('E-mail de acesso').waitFor()
  await checkWidth()
  await second.goto(origin + '/portal/entrar')
  await second.getByLabel('E-mail de acesso').fill(email)
  await second.getByLabel('Senha', { exact: true }).fill(password)
  await second.getByRole('button', { name: 'Entrar', exact: true }).click()
  await second.locator('.portalHome').waitFor()
  const otherTab = await context.newPage()
  otherTab.setDefaultTimeout(7500)
  await otherTab.goto(origin + '/portal/financeiro')
  await otherTab.locator('table').waitFor()
  await page.bringToFront()
  await button('Abrir menu').click()
  await page.route(
    '**/api/portal/logout',
    (route) =>
      route.fulfill({
        status: 503,
        json: { message: 'Sessão ainda ativa.' },
      }),
    { times: 1 },
  )
  await button('Sair').click()
  await page
    .getByText('Sessão ainda ativa.', { exact: true })
    .filter({ visible: true })
    .first()
    .waitFor()
  assert.equal(otherTab.url(), origin + '/portal/financeiro')
  await button('Sair').click()
  await page.waitForURL(origin + '/portal/entrar')
  await otherTab.waitForURL(origin + '/portal/entrar')
  await page.goBack()
  await page.waitForURL(origin + '/portal/entrar?expirada')
  assert.equal(await page.locator('.portalHome').count(), 0)
  await second.reload()
  await second.locator('.portalHome').waitFor()
  await independent.close()
})

test('Acesso antigo exige as duas senhas e a conta continua disponível sem consultório', async (t) => {
  const { app, db } = await fixture(t, true)
  const a = await seedOffice(db, 'a@example.test', '09/3211', 'Clínica Horizonte')
  const b = await seedOffice(db, 'b@example.test', '09/3212', 'Clínica Ipê')
  const email = 'eva@example.test'
  const oldPassword = randomUUID()
  const otherPassword = randomUUID()
  const personal = randomUUID()
  await db.query(
    `INSERT INTO patients(psychologist_id,name,email,frequency,portal_password) VALUES
     ($1,'Eva Exemplo',$3,'weekly',$4),($2,'Eva Exemplo',$3,'weekly',$5)`,
    [
      a.psychologist_id,
      b.psychologist_id,
      email,
      await hashPassword(oldPassword),
      await hashPassword(otherPassword),
    ],
  )
  const origin = await app.listen({ host: '127.0.0.1', port: 0 })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ locale: 'pt-BR', viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(7500)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const link = (name: string) => page.getByRole('link', { name, exact: true })
  const field = (name: string) => page.getByLabel(name, { exact: true })
  async function login() {
    await field('E-mail de acesso').fill(email)
    await field('Senha').fill(personal)
    await button('Entrar').click()
    await page.locator('.portalHome').waitFor()
  }
  await page.goto(origin + '/portal/entrar')
  await link('Integrar acesso antigo').click()
  await field('Consultório').selectOption(a.psychologist_id)
  await page.screenshot({ path: 'private/evidence/portal-integracao-390.png', fullPage: true })
  await field('E-mail de acesso').fill(email)
  await field('Senha antiga do consultório').fill(randomUUID())
  await field('Senha da conta pessoal').fill(personal)
  await field('Confirmar senha pessoal').fill(randomUUID())
  await button('Confirmar integração').click()
  await page.getByText('As senhas precisam ser iguais.').waitFor()
  await field('Confirmar senha pessoal').fill(personal)
  await button('Confirmar integração').click()
  await page.getByRole('alert').waitFor()
  assert.equal((await db.query('SELECT FROM portal_accounts')).rowCount, 0)
  await field('Senha antiga do consultório').fill(oldPassword)
  await button('Confirmar integração').click()
  await page.getByText(/Acesso integrado/).waitFor()
  await link('Integrar outro consultório').click()
  await field('Consultório').selectOption(b.psychologist_id)
  await field('E-mail de acesso').fill(email)
  await field('Senha antiga do consultório').fill(otherPassword)
  const wrong = randomUUID()
  await field('Senha da conta pessoal').fill(wrong)
  await field('Confirmar senha pessoal').fill(wrong)
  await button('Confirmar integração').click()
  await page.getByRole('alert').waitFor()
  assert.equal(
    (await db.query('SELECT FROM patients WHERE portal_account_id IS NOT NULL')).rowCount,
    1,
  )
  await field('Senha da conta pessoal').fill(personal)
  await field('Confirmar senha pessoal').fill(personal)
  await button('Confirmar integração').click()
  await page.getByText(/Acesso integrado/).waitFor()
  await link('Voltar ao login').click()
  await login()
  await page.goto(origin + '/portal/consultorios')
  await button('Abrir Clínica Horizonte').waitFor()
  await button('Abrir Clínica Ipê').waitFor()
  await db.query(
    `UPDATE patients SET portal_account_id=NULL, portal_password=NULL, portal_version=portal_version+1
     WHERE email=$1`,
    [email],
  )
  await page.reload()
  await page.waitForURL(origin + '/portal/entrar?expirada')
  await login()
  await page.getByText('Aceite um convite de um consultório para acompanhar sua agenda.').waitFor()
  await page.goto(origin + '/portal/consultorios')
  await page.getByText(/Nenhum consultório disponível/).waitFor()
  assert.equal(await link('Encontrar psicólogos').getAttribute('href'), '/psicologos')
  assert.equal(await page.locator('.officeCard').count(), 0)
  await page.goto(origin + '/portal/perfil')
  await page.getByRole('heading', { name: 'Segurança da conta' }).waitFor()
  assert.equal(await field('CPF').count(), 0)
  assert.equal(await button('Baixar meus dados').count(), 0)
  assert.equal(await field('Senha atual').isVisible(), true)
})

test('Consultório aberto no portal distingue a equipe publicada de quem realizou as sessões', async (t) => {
  const { app, db, office, owner, token, edit, otherToken } = await directoryFixture(t, true)
  const settings = (path: string, payload: object) =>
    app.inject({
      method: 'PUT',
      url: '/api/settings' + path,
      headers: { 'x-psique': '1' },
      cookies: { psique: token },
      payload,
    })
  const brand = {
    title: 'Clínica Aurora',
    palette: 'ocean',
    portal_brand: true,
    reminders: true,
    minutes: null,
    revision: 0,
  }
  assert.equal((await settings('', brand)).statusCode, 200)
  const image = await sharp({
    create: { width: 128, height: 128, channels: 3, background: '#207063' },
  })
    .webp()
    .toBuffer()
  await db.query('UPDATE accounts SET photo=$1,profile_revision=profile_revision+1 WHERE id=$2', [
    'data:image/webp;base64,' + image.toString('base64'),
    owner.id,
  ])
  const attended = await edit('publish', { ...sample, show_clinic: true, show_photo: true })
  const teammate = await edit('publish', { ...sample, show_clinic: true }, otherToken)
  const published = await settings('/clinic', {
    action: 'publish',
    about: 'psychology',
    revision: 0,
    settings_revision: 1,
  })
  assert.equal(published.statusCode, 200, published.body)
  const email = 'eva@example.test'
  const password = randomUUID()
  await db.query(
    `WITH account AS (
      INSERT INTO portal_accounts(email,password_hash) VALUES($2,$3) RETURNING id
    ), patient AS (
      INSERT INTO patients(psychologist_id,name,email,frequency,portal_password,portal_account_id)
      SELECT $1,'Eva Exemplo',$2,'weekly','linked',id FROM account RETURNING id
    )
    INSERT INTO appointments(psychologist_id,patient_id,professional_id,starts_at,ends_at,mode,status)
    SELECT $1,id,$4,'2025-02-24 12:00Z','2025-02-24 12:50Z','in_person','completed' FROM patient`,
    [office, email, await hashPassword(password), owner.id],
  )
  const origin = await app.listen({ host: '127.0.0.1', port: 0 })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ locale: 'pt-BR', viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(7500)
  const login = await page.request.post(origin + '/api/portal/login', {
    headers: { 'x-psique': '1' },
    data: { email, password },
  })
  assert.equal(login.status(), 200)
  await page.goto(origin + '/portal/consultorios')
  await page.getByRole('button', { name: 'Abrir ' + brand.title, exact: true }).click()
  await page.locator('.clinicHero').getByText(brand.title).waitFor()
  const team = page.getByRole('region', { name: 'Equipe do consultório' })
  await team.locator('.clinicPerson').nth(1).waitFor()
  assert.equal(await team.locator('.clinicPerson').count(), 2)
  const history = page.getByRole('region', { name: 'Histórico de profissionais' })
  await history.getByText('Mariana Costa', { exact: true }).first().waitFor()
  assert.equal(await history.getByText('Beatriz Melo').count(), 0)
  const profile = history.getByRole('link', { name: 'Ver perfil' })
  assert.equal(await profile.getAttribute('href'), '/psicologos/' + attended.preview.slug)
  const avatar = history.locator('img.avatar')
  await avatar.waitFor()
  await avatar.evaluate((img: HTMLImageElement) => img.decode())
  assert.ok(await avatar.evaluate((img: HTMLImageElement) => img.naturalWidth > 0))
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    await page.screenshot({
      path: 'private/evidence/portal-equipe-' + width + '.png',
      fullPage: true,
    })
  }
  await team.getByRole('link', { name: 'Ver perfil de Beatriz Melo' }).click()
  await page.waitForURL(origin + '/psicologos/' + teammate.preview.slug)
  await page.getByRole('heading', { name: 'Beatriz Melo' }).first().waitFor()
})
