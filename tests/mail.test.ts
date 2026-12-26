import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile, stat, chmod, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, seedOffice, seedSession } from './fixture.ts'
import { fakePlatform } from './platform-fake.ts'
import { tokenHash } from '../server/auth.ts'
import { localSetup, createMail, queueCharge } from '../server/mail.ts'
import type { Pool } from 'pg'

async function office(db: Pool, n: number) {
  const owner = await seedOffice(db, 'clinic' + n + '@example.test', '11/' + n, 'Teste ' + n)
  const staff = 'staff' + n
  await seedSession(db, staff, owner.id)
  const {
    rows: [patient],
  } = await db.query(
    `INSERT INTO patients(psychologist_id,name,email,frequency) VALUES($1,'Nome privado','same@example.test','weekly') RETURNING id`,
    [owner.psychologist_id],
  )
  const book = async (start: string) =>
    (
      await db.query(
        `INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,request_note,manual_meet_url)
 VALUES($1,$2,$3,$3::timestamptz+interval '50 minutes','online','conteúdo privado','https://meet.google.com/abc-defg-hij') RETURNING id`,
        [owner.psychologist_id, patient.id, start],
      )
    ).rows[0].id as string
  return { book, staff, id: owner.psychologist_id, patient: patient.id }
}
async function letters(dir: string) {
  const names = (await readdir(dir)).filter((n) => n.endsWith('.json'))
  return Promise.all(
    names.map(async (name) => {
      const file = join(dir, name)
      assert.equal((await stat(file)).mode & 0o777, 0o600)
      const data = await readFile(file, 'utf8')
      assert.doesNotMatch(
        data,
        /conteúdo privado|Nome privado|meet.google.com|request_note|portal_password|psychologist_id/,
      )
      return JSON.parse(data)
    }),
  )
}
const due = (db: Pool) =>
  db.query("UPDATE mail_outbox SET retry_at='-infinity' WHERE state IN ('pending','uncertain')")

test('Lembretes por horário, revalidação, duas clínicas e concorrência', async (t) => {
  let now = new Date('2032-02-29T12:00Z')
  const { db, mail, outbox } = await fixture(t, false, () => now, null, null, undefined, {
    minutes: 60,
  })
  const a = await office(db, 1),
    b = await office(db, 2)
  await db.query(`WITH person AS (
    INSERT INTO portal_accounts(email,password_hash) VALUES('same@example.test','fixture') RETURNING id,email
  ) UPDATE patients p SET portal_password='linked',portal_account_id=person.id FROM person WHERE p.email=person.email`)
  await db.query('UPDATE clinics SET billing_blocked=true WHERE psychologist_id=$1', [a.id])
  const cancelled = await a.book('2032-02-29T13:00Z')
  const changed = await b.book('2032-02-29T13:00Z')
  await b.book('2032-02-29T11:00Z')
  assert.equal(await mail.reminders(), 2)
  await db.query("UPDATE appointments SET status='cancelled' WHERE id=$1", [cancelled])
  await db.query(
    "UPDATE appointments SET starts_at=starts_at+interval '1 hour', ends_at=ends_at+interval '1 hour' WHERE id=$1",
    [changed],
  )
  await Promise.all([mail.run(), mail.run()])
  assert.deepEqual(await letters(outbox), [])
  await a.book('2032-02-29T14:00Z')
  now = new Date('2032-02-29T13:00Z')
  await Promise.all([mail.reminders(), mail.reminders(), mail.reminders()])
  assert.equal((await db.query("SELECT * FROM mail_outbox WHERE state='pending'")).rowCount, 2)
  await db.query("UPDATE patients SET email='atual@example.test' WHERE psychologist_id=$1", [a.id])
  const workers = await Promise.all(Array.from({ length: 5 }, () => mail.run()))
  assert.equal(workers.filter(Boolean).length, 2)
  const receipts = await letters(outbox)
  assert.equal(receipts.length, 1)
  assert.deepEqual(receipts.map((m) => [m.professional, m.email]).sort(), [
    ['Teste 2', 'same@example.test'],
  ])
  for (const r of receipts) {
    assert.equal(r.starts_at, '2032-02-29T14:00:00.000Z')
    assert.equal(r.path, '/portal/sessoes')
    assert.match(r.text, /11:00/)
  }
  await db.query('UPDATE appointments SET revision=revision+1')
  assert.equal(await mail.reminders(), 0)
  assert.equal(await mail.run(), false)
  // A troca do endereço retirou o acesso. Só uma nova ativação permite avisos.
  await db.query("UPDATE patients SET portal_password='fixture' WHERE psychologist_id=$1", [a.id])
  await a.book('2032-02-29T15:00Z')
  await b.book('2032-02-29T15:00Z')
  now = new Date('2032-02-29T14:00Z')
  assert.equal(await mail.reminders(), 2)
  await db.query('UPDATE clinics SET active=false WHERE psychologist_id=$1', [a.id])
  now = new Date('2032-02-29T14:05Z')
  await Promise.all([mail.run(), mail.run()])
  assert.equal((await letters(outbox)).length, 1)
  assert.equal(await mail.reminders(), 0)
})

test('Fila transacional, link substituído e vencido, falha de disco e retomada sem duplicação', async (t) => {
  let interrupted = false
  const { app, db, outbox, mail, admin } = await fixture(
    t,
    false,
    undefined,
    null,
    null,
    undefined,
    {
      delivery: (local) => ({
        ...local,
        async publish(id, data) {
          await local.publish(id, data)
          if (interrupted) throw new Error('interrupção após publicação')
        },
      }),
    },
  )
  const a = await office(db, 1)
  const invite = () =>
    app.inject({
      method: 'POST',
      url: '/api/patients/' + a.patient + '/invite',
      cookies: { psique: a.staff },
      headers: { 'x-psique': '1' },
      payload: { expected_email: 'same@example.test' },
    })
  const reset = () =>
    app.inject({
      method: 'POST',
      url: '/api/password/request',
      headers: { 'x-psique': '1' },
      payload: { email: admin.email },
    })
  await db.query(
    "ALTER TABLE mail_outbox ADD CONSTRAINT refuse_invite CHECK (kind<>'patient_invite')",
  )
  assert.equal((await invite()).statusCode, 500)
  assert.equal((await db.query('SELECT link_hash FROM patients')).rows[0].link_hash, null)
  await db.query('ALTER TABLE mail_outbox DROP CONSTRAINT refuse_invite')
  await chmod(outbox, 0o755)
  assert.equal((await invite()).statusCode, 202)
  assert.equal((await reset()).statusCode, 202)
  assert.equal(
    (await db.query("SELECT * FROM mail_outbox WHERE state='pending' AND attempts=1")).rowCount,
    2,
  )
  await db.query(
    "UPDATE accounts SET reset_expires_at=now()-interval '1 second' WHERE role='admin'",
  )
  await chmod(outbox, 0o700)
  assert.equal((await invite()).statusCode, 202)
  await due(db)
  await Promise.all([mail.run(), mail.run()])
  assert.equal((await db.query("SELECT * FROM mail_outbox WHERE state='discarded'")).rowCount, 2)
  const [record] = await letters(outbox)
  assert.equal(record.type, 'patient_invite')
  assert.equal(
    (await db.query('SELECT link_hash FROM patients')).rows[0].link_hash,
    tokenHash(record.path.split('#')[1]),
  )
  assert.ok(
    !JSON.stringify((await db.query('SELECT * FROM mail_outbox')).rows).includes(
      record.path.split('#')[1],
    ),
  )
  interrupted = true
  await reset()
  const files = await readdir(outbox)
  assert.equal(files.length, 2)
  interrupted = false
  await due(db)
  await Promise.all([mail.run(), mail.run()])
  assert.deepEqual(await readdir(outbox), files)
  assert.equal(
    (await db.query("SELECT * FROM mail_outbox WHERE state='sent' AND attempts=2")).rowCount,
    1,
  )
  const dir = join(outbox, 'restart')
  await mkdir(dir, { mode: 0o700 })
  const configs = await Promise.all([localSetup(dir), localSetup(dir)])
  assert.deepEqual(configs[0].key, configs[1].key)
  assert.equal((await stat(join(dir, '.mail-key'))).mode & 0o777, 0o600)
  const { id, hash } = createMail(db, configs[0], () => new Date(), 'UTC', false).issue()
  await db.query(
    `WITH recipient AS (UPDATE accounts SET reset_hash=$1,reset_expires_at=now()+interval '30 minutes' WHERE role='admin' RETURNING id)
 INSERT INTO mail_outbox(id,kind,account_id) SELECT $2,'account_reset',id FROM recipient`,
    [hash, id],
  )
  await createMail(db, await localSetup(dir), () => new Date(), 'UTC', false).run()
  assert.equal(tokenHash((await letters(dir))[0].path.split('#')[1]), hash)
})

test('Cobranças ficam fechadas por padrão e com Asaas de produção', async (t) => {
  for (const production of [false, true]) {
    const platform = fakePlatform().provider
    if (production) platform.mode = 'production'
    const { app, db, mail, outbox, localSecret } = await fixture(
      t,
      false,
      () => new Date('2032-03-02T12:00Z'),
      null,
      platform,
      undefined,
      { simulation: production ? 'true' : undefined },
    )
    assert.equal(mail.simulation, false)
    const a = await office(db, 1)
    const appointment = await a.book('2032-03-01T12:00Z')
    const {
      rows: [row],
    } = await db.query(
      `INSERT INTO patient_charges(psychologist_id,patient_id,appointment_id,cents,method,due,state,payment_id)
 VALUES($1,$2,$3,1000,'pix',current_date,'open','sim_b_one') RETURNING *`,
      [a.id, a.patient, appointment],
    )
    const tx = await db.connect()
    try {
      await queueCharge(tx, row, false)
    } finally {
      tx.release()
    }
    await mail.run()
    assert.deepEqual(await letters(outbox), [])
    const get = (path: string) => app.inject({ url: '/api/' + path, cookies: { psique: a.staff } })
    assert.deepEqual((await get('charges')).json(), {
      simulation: false,
      items: [],
      choices: [],
      today: '2032-03-02',
      next_cursor:null,choices_next_cursor:null,
      totals:{paid:{count:0,cents:0},open:{count:0,cents:0},late:{count:0,cents:0}},
    })
    assert.equal((await get('summary')).json().outstanding, 0)
    for (const path of [
      'charges',
      'charges/' + row.id + '/resend',
      'charges/' + row.id + '/reconcile',
      'portal/charges/' + row.id + '/simulate',
      'webhooks/local/charges',
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/' + path,
        cookies: { psique: a.staff },
        headers: { 'x-psique': '1', 'x-local-charge-token': localSecret },
        payload: {},
      })
      assert.equal(response.statusCode, 503, path)
    }
    assert.equal((await get('portal/charges/' + row.id)).statusCode, 503)
    assert.equal((await db.query('SELECT state FROM patient_charges')).rows[0].state, 'open')
  }
})

test('Cobrança na fila só conta entregas confirmadas e descarta avisos após a baixa', async (t) => {
  const { db, app, mail, outbox } = await fixture(
    t,
    false,
    () => new Date('2032-03-01T11:00Z'),
    null,
    null,
    undefined,
    { simulation: 'true' },
  )
  const a = await office(db, 1)
  const appointment = await a.book('2032-03-01T12:00Z')
  await db.query(`WITH person AS (
    INSERT INTO portal_accounts(email,password_hash) VALUES('same@example.test','fixture') RETURNING id
  ) UPDATE patients p SET portal_password='linked',portal_account_id=person.id FROM person WHERE p.id=$1`, [a.patient])
  const post = (path: string, payload: object) =>
    app.inject({
      method: 'POST',
      url: '/api/charges' + path,
      cookies: { psique: a.staff },
      headers: { 'x-psique': '1' },
      payload,
    })
  await chmod(outbox, 0o755)
  const res = await post('', {
    appointment_id: appointment,
    patient_id: a.patient,
    revision: 1,
    method: 'pix',
    amount: '12,30',
    due: '2032-03-02',
  })
  assert.equal(res.statusCode, 201)
  const current = async () => (await db.query('SELECT id,sent FROM patient_charges')).rows[0]
  const charge = await current()
  assert.equal(charge.sent, 0)
  await db.query("UPDATE patients SET email='atual@example.test' WHERE id=$1", [a.patient])
  await chmod(outbox, 0o700)
  await due(db)
  await Promise.all([mail.run(), mail.run()])
  assert.equal((await current()).sent, 0)
  assert.deepEqual(await letters(outbox), [])
  await db.query("UPDATE patients SET portal_password='fixture' WHERE id=$1", [a.patient])
  assert.equal((await post('/' + charge.id + '/resend', {})).statusCode, 200)
  assert.equal((await current()).sent, 1)
  assert.equal((await letters(outbox))[0].email, 'atual@example.test')
  assert.equal((await post('/' + charge.id + '/resend', {})).statusCode, 200)
  assert.equal((await current()).sent, 2)
  await chmod(outbox, 0o755)
  await post('/' + charge.id + '/resend', {})
  await chmod(outbox, 0o700)
  await db.query("UPDATE patient_charges SET state='paid' WHERE id=$1", [charge.id])
  await due(db)
  await mail.run()
  assert.equal((await current()).sent, 2)
  assert.equal((await letters(outbox)).length, 2)
  assert.equal((await db.query("SELECT * FROM mail_outbox WHERE state='discarded'")).rowCount, 2)
})
