import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { fixture, seedOffice, seedSession } from './fixture.ts'

test('Portal troca de consultório com nova autenticação e mantém convites e sessões separados', async (t) => {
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
    const password = randomUUID()
    const activate = async () => {
      await send(
        'portal/activate',
        {
          token: letter.path.split('#')[1],
          password,
          confirmation: password,
        },
        200,
      )
      await send(
        'appointments',
        {
          patient_id: patient,
          date: '2032-03-01',
          time,
          mode: 'online',
        },
        201,
      )
      await db.query(
        `INSERT INTO patient_charges(psychologist_id,patient_id,appointment_id,source,method,cents,due,state,reference)
         SELECT $1,$2,id,'manual','pix',$3,'2032-03-10','open','manual-b-'||gen_random_uuid()::text
         FROM appointments WHERE psychologist_id=$1 AND patient_id=$2`,
        [office, patient, 10000 * n],
      )
    }
    return { name, professional, office, password, time, activate }
  }
  const a = await prepare(1, 'Clínica Horizonte', 'Clara Exemplo', '09:00')
  const b = await prepare(2, 'Clínica Ipê', 'Ana Exemplo', '11:00')
  await a.activate()
  const origin = await app.listen({ host: '127.0.0.1', port: 0 })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const context = await browser.newContext({ locale: 'pt-BR', viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const selector = page.getByLabel('Consultório', { exact: true })
  const username = page.getByLabel('E-mail de acesso')
  const secret = page.getByLabel('Senha', { exact: true })
  const dialog = page.getByRole('dialog', { name: 'Trocar consultório', exact: true })
  async function login(office: typeof a, password = office.password, allowed = true) {
    await selector.selectOption(office.office)
    await username.fill(email)
    await secret.fill(password)
    const response = page.waitForResponse((r) => r.url() === origin + '/api/portal/login')
    await button('Entrar').click()
    assert.equal((await response).status(), allowed ? 200 : 401)
    if (!allowed) {
      await page.getByRole('alert').waitFor()
      assert.equal(await page.locator('.currentOffice').count(), 0)
      return
    }
    await page.waitForURL(origin + '/portal')
    await page.getByRole('heading', { name: new RegExp(office.time) }).waitFor()
    const content = await page.locator('main').innerText()
    const other = office === a ? b : a
    assert.ok(content.includes(office.professional))
    assert.ok(!content.includes(other.professional))
    assert.ok(!content.includes(other.time))
    assert.ok(!content.includes('Marca privada'))
    const amount = await page.locator('.portalBalance .balanceStatus strong').innerText()
    assert.equal(amount.replace(/\s/g, ''), office === a ? 'R$100,00' : 'R$200,00')
  }
  async function sessions() {
    return (await db.query('SELECT psychologist_id FROM patient_sessions')).rows.map(
      (r) => r.psychologist_id,
    )
  }
  async function switchFrom(office: typeof a) {
    if (await button('Abrir menu').isVisible()) await button('Abrir menu').click()
    await page.locator('.currentOffice:visible').filter({ hasText: office.name }).first().waitFor()
    await button('Trocar consultório').click()
    await dialog.waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  }
  async function finishSwitch(remainingOffices: string[] = []) {
    await button('Sair e trocar').click()
    await page.waitForURL(origin + '/portal/entrar?trocar')
    assert.equal(await selector.inputValue(), '')
    assert.equal(await username.inputValue(), '')
    assert.equal(await secret.inputValue(), '')
    assert.deepEqual(await sessions(), remainingOffices)
  }
  await page.goto(origin + '/')
  await page.getByRole('heading', { name: /Sua agenda em dia/ }).waitFor()
  for (const path of ['/cadastro', '/portal/entrar', '/psicologos']) {
    await page
      .locator('a[href="' + path + '"]:visible')
      .first()
      .waitFor()
  }
  await page.getByRole('link', { name: 'Área do paciente', exact: true }).click()
  await login(a)
  const otherTab = await context.newPage()
  otherTab.setDefaultTimeout(6000)
  await otherTab.goto(origin + '/portal/financeiro')
  await otherTab.locator('.currentOffice').filter({ hasText: a.name }).waitFor()
  await page.bringToFront()
  await switchFrom(a)
  await button('Cancelar').click()
  await dialog.waitFor({ state: 'hidden' })
  const change = button('Trocar consultório')
  await change.focus()
  await page.keyboard.press('Enter')
  await dialog.waitFor()
  assert.ok(await dialog.evaluate((el) => el.contains(document.activeElement)))
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.ok(await change.evaluate((el) => el === document.activeElement))
  assert.deepEqual(await sessions(), [a.office])
  await switchFrom(a)
  await page.route(
    '**/api/portal/logout',
    (route) =>
      route.fulfill({
        status: 503,
        json: { message: 'Sessão ainda ativa.' },
      }),
    { times: 1 },
  )
  await button('Sair e trocar').click()
  await page.getByText('Sessão ainda ativa.', { exact: true }).first().waitFor()
  assert.deepEqual(await sessions(), [a.office])
  assert.equal(page.url(), origin + '/portal')
  assert.ok(await dialog.isVisible())
  assert.equal(otherTab.url(), origin + '/portal/financeiro')
  await finishSwitch()
  await otherTab.waitForURL(origin + '/portal/entrar?trocar')
  assert.equal(await otherTab.locator('.currentOffice').count(), 0)
  // A volta no histórico não pode reabrir o portal após encerrar o acesso.
  await page.goBack()
  await page.waitForURL(origin + '/')
  assert.equal(await page.locator('.currentOffice').count(), 0)
  await page.goForward()
  await page.waitForURL(origin + '/portal/entrar?trocar')
  // Mesmo e-mail, convite do segundo consultório ainda não aceito.
  await login(b, a.password, false)
  assert.deepEqual(await sessions(), [])
  await b.activate()
  await login(b, a.password, false)
  assert.deepEqual(await sessions(), [])
  await login(b)
  assert.deepEqual(await sessions(), [b.office])
  assert.equal(otherTab.url(), origin + '/portal/entrar?trocar')
  await otherTab.close()
  // Outra sessão do mesmo paciente em um perfil de navegador independente.
  const independent = await browser.newContext()
  const second = await independent.newPage()
  second.setDefaultTimeout(6000)
  await second.goto(origin + '/portal/entrar')
  await second.getByLabel('Consultório', { exact: true }).selectOption(b.office)
  await second.getByLabel('E-mail de acesso').fill(email)
  await second.getByLabel('Senha', { exact: true }).fill(b.password)
  await second.getByRole('button', { name: 'Entrar', exact: true }).click()
  await second.locator('.currentOffice').filter({ hasText: b.name }).waitFor()
  assert.deepEqual(await sessions(), [b.office, b.office])
  await page.bringToFront()
  await page.setViewportSize({ width: 320, height: 700 })
  await switchFrom(b)
  await finishSwitch([b.office])
  await login(a)
  assert.deepEqual((await sessions()).sort(), [a.office, b.office].sort())
  assert.equal(second.url(), origin + '/portal')
  await second.reload()
  await second.locator('.currentOffice').filter({ hasText: b.name }).waitFor()
  await independent.close()
})
