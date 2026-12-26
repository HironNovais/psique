import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, seedOffice, seedSession } from './fixture.ts'
import { localCharges } from '../server/charge-provider.ts'
import { chargeHook } from '../server/charges.ts'
import { fakePlatform } from './platform-fake.ts'
import { tokenHash } from '../server/auth.ts'

test('Fluxo B local: reserva, isolamento, extrato, webhook, segunda via e recuperação', async (t) => {
  let now = new Date('2032-03-01T12:00Z')
  let lose = false,
    posts = 0
  const platform = fakePlatform()
  const { app, db, admin, outbox, localSecret } = await fixture(
    t,
    false,
    () => now,
    null,
    platform.provider,
    (pool) => {
      const real = localCharges(pool)
      return {
        ...real,
        async create(row) {
          posts++
          await real.create(row)
          if (lose) throw new Error('resposta perdida')
        },
      }
    },
    { simulation: 'true' },
  )
  const call = (url: string, token: string, payload?: object) =>
    app.inject({
      url: '/api/' + url,
      method: payload ? 'POST' : 'GET',
      headers: { 'x-psique': '1' },
      cookies: url.startsWith('portal/') ? { psique_patient: token } : { psique: token },
      payload,
    })
  const root = (await call('login', '', admin)).cookies[0].value
  async function clinic(n: number) {
    const staff = 'staff' + n
    const owner = await seedOffice(db, 'tester' + n + '@example.test', '12/' + n)
    await seedSession(db, staff, owner.id)
    const patients = []
    // Distinct synthetic sessions within the same professional.
    let visitIndex = 0
    for (const m of [1, 2]) {
      const patient_id = (
        await db.query(
          `INSERT INTO patients(psychologist_id,name,email,frequency,fee_cents,portal_password) VALUES($1,'Pessoa',$2,'weekly',12030,'x') RETURNING id`,
          [owner.psychologist_id, 'person' + m + '@example.test'],
        )
      ).rows[0].id
      const token = 'patient' + n + m
      await db.query("INSERT INTO patient_sessions VALUES($1,$2,$3,0,0,now()+interval '1 hour')", [
        tokenHash(token),
        owner.psychologist_id,
        patient_id,
      ])
      const appointment = async () => {
        const appointment_id = (
          await db.query(
            `INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode) VALUES($1,$2,now()-$3::int*interval '2 hours',now()-$3::int*interval '2 hours'+interval '1 hour','online') RETURNING id`,
            [owner.psychologist_id, patient_id, visitIndex++],
          )
        ).rows[0].id
        return {
          appointment_id,
          patient_id,
          amount: '120,30',
          method: 'pix',
          revision: 1,
          due: '2032-03-01',
        }
      }
      patients.push({ token, patient_id, appointment })
    }
    return { id: owner.psychologist_id, staff, patients }
  }
  const a = await clinic(1),
    b = await clinic(2)
  const [p, q] = a.patients
  const directory = (await call('charges/patients', a.staff)).json().items
  assert.deepEqual(
    directory.map((row: { id: string }) => row.id).sort(),
    [p.patient_id, q.patient_id].sort(),
  )
  assert.deepEqual(Object.keys(directory[0]).sort(), ['email', 'id', 'name'])
  assert.equal((await call('charges/patients', root)).statusCode, 403)
  assert.equal((await call('charges/patients?psychologist_id=' + b.id, a.staff)).statusCode, 400)
  const preview = async (token = p.token) => (await call('portal/me', token)).json().charges
  const list = async (token = a.staff) => (await call('charges', token)).json()
  assert.equal((await call('me', a.staff)).json().billing_blocked, false)
  await db.query('UPDATE clinics SET billing_blocked=true WHERE psychologist_id=$1', [a.id])
  const input = await p.appointment()
  const create = (order: object, who = a.staff) => call('charges', who, order)
  assert.equal((await create(input, root)).statusCode, 403)
  assert.equal((await create(input, b.staff)).statusCode, 409)
  assert.equal((await create({ ...input, patient_id: q.patient_id })).statusCode, 409)
  assert.equal((await create({ ...input, amount: '0' })).statusCode, 400)
  assert.equal((await create({ ...input, cardNumber: 'never' })).statusCode, 400)
  assert.equal((await create({ ...input, due: '2032-02-28' })).statusCode, 400)
  assert.equal((await list()).choices[0].fee_cents, 12030)
  const race = await Promise.all([create(input), create(input)])
  assert.deepEqual(
    race.map((r) => r.statusCode).sort(),
    [201, 409],
    race.map((r) => r.body).join(','),
  )
  assert.equal(posts, 1)
  const outstanding = async (token: string) => (await call('summary', token)).json().outstanding
  assert.equal(await outstanding(a.staff), 1)
  assert.equal(await outstanding(b.staff), 0)
  const [charge] = (await list()).items
  assert.equal(charge.patient_id, p.patient_id)
  const path = 'charges/' + charge.id
  const patientPath = 'portal/' + path
  assert.equal((await list(b.staff)).items.length, 0)
  assert.equal((await call('charges?psychologist_id=' + a.id, b.staff)).statusCode, 400)
  assert.equal((await call(path + '/resend', b.staff, {})).statusCode, 404)
  assert.equal((await call(path + '/resend', a.staff, {})).statusCode, 200)
  assert.equal((await list()).items[0].sent, 2)
  const files = await readdir(outbox)
  assert.equal(files.length, 2)
  for (const file of files) {
    const receipt = JSON.parse(await readFile(join(outbox, file), 'utf8'))
    assert.equal(receipt.path, '/portal/financeiro#simulacao-' + charge.id)
    assert.equal(receipt.email, 'person1@example.test')
    assert.ok(receipt.simulation)
    assert.equal((await stat(join(outbox, file))).mode & 0o777, 0o600)
  }
  for (const other of [q.token, b.patients[0].token]) {
    assert.deepEqual(await preview(other), [])
    assert.equal((await call(patientPath, other)).statusCode, 404)
    assert.equal((await call(patientPath + '/simulate', other, {})).statusCode, 404)
  }
  const second = await call(patientPath, p.token)
  assert.equal(second.statusCode, 200, second.body)
  assert.equal(second.json().office_name, 'Teste')
  assert.equal(second.json().professional, 'Teste')
  assert.equal(second.json().zone, 'America/Sao_Paulo')
  assert.doesNotMatch(second.body, /sim_b_|reference|patient_id|psychologist_id|https:/)
  assert.equal((await call(patientPath + '/simulate', p.token, { amount: 1 })).statusCode, 400)
  const { payment_id, reference } = (await db.query('SELECT * FROM simulated_payments')).rows[0]
  const event = {
    id: 'local-b-evt-1',
    event: 'PAYMENT_RECEIVED',
    payment_id,
    reference,
    cents: 12030,
    psychologist_id: a.id,
  }
  const notify = (extra: object = {}, token = localSecret) =>
    app.inject({
      method: 'POST',
      url: chargeHook,
      headers: { 'x-local-charge-token': token },
      payload: { ...event, ...extra },
    })
  assert.equal((await notify({}, platform.provider.webhook)).statusCode, 401)
  for (const invalid of [
    { cents: 3 },
    { psychologist_id: b.id },
    { reference: 'local-b-' + p.patient_id },
    { payment_id: 'sim_b_' + p.patient_id },
  ])
    assert.equal((await notify(invalid)).statusCode, 409)
  assert.equal((await notify({ subscription: 'sub_one' })).statusCode, 400)
  assert.equal((await db.query('SELECT * FROM patient_charge_events')).rowCount, 0)
  const pair = await Promise.all([notify(), notify()])
  assert.deepEqual(
    pair.map((r) => r.statusCode),
    [200, 200],
  )
  assert.equal((await db.query('SELECT * FROM patient_charge_events')).rowCount, 1)
  assert.equal((await preview())[0].state, 'open')
  now = new Date('2032-03-02T12:00Z')
  assert.equal((await preview())[0].state, 'late')
  assert.equal((await list()).items[0].state, 'late')
  await db.query("UPDATE simulated_payments SET state='paid'")
  await notify()
  assert.equal((await preview())[0].state, 'late')
  await notify({ id: 'local-b-evt-2' })
  await notify({ id: 'local-b-evt-3', event: 'PAYMENT_OVERDUE' })
  assert.equal((await preview())[0].state, 'paid')
  assert.equal((await call(path + '/resend', a.staff, {})).statusCode, 404)
  assert.equal((await call(patientPath, p.token)).statusCode, 404)
  lose = true
  const boleto = { ...(await p.appointment()), method: 'boleto', due: '2032-03-03' }
  assert.equal((await create(boleto)).statusCode, 202)
  assert.equal((await create(boleto)).statusCode, 409)
  const recovery = 'charges/' + (await list()).items[1].id + '/reconcile'
  assert.equal((await preview()).length, 1)
  await db.query('UPDATE simulated_payments SET cents=1 WHERE appointment_id=$1', [
    boleto.appointment_id,
  ])
  assert.equal((await call(recovery, a.staff, {})).statusCode, 202)
  await db.query('UPDATE simulated_payments SET cents=12030 WHERE appointment_id=$1', [
    boleto.appointment_id,
  ])
  assert.equal((await call(recovery, a.staff, {})).statusCode, 200)
  assert.equal(posts, 2)
  const recovered = (await preview())[0]
  assert.equal(recovered.method, 'boleto')
  const settle = () => call('portal/charges/' + recovered.id + '/simulate', p.token, {})
  assert.deepEqual(
    (await Promise.all([settle(), settle()])).map((r) => r.statusCode).sort(),
    [200, 404],
  )
  lose = false
  const card = { ...(await p.appointment()), method: 'card', due: '2032-03-04' }
  assert.equal((await create(card)).statusCode, 201)
  const hosted = 'portal/charges/' + (await preview())[0].id
  assert.equal((await call(hosted, p.token)).json().simulation, true)
  await db.query("UPDATE appointments SET status='cancelled' WHERE id=$1", [card.appointment_id])
  assert.equal((await call(hosted + '/simulate', p.token, {})).statusCode, 404)
  assert.equal((await preview())[0].state, 'cancelled')
  assert.equal(await outstanding(a.staff), 0)
  assert.equal((await call('subscription', root)).json().mrr, 0)
  assert.equal((await db.query('SELECT * FROM platform_events')).rowCount, 0)
  assert.equal((await db.query('SELECT * FROM platform_invoices')).rowCount, 0)
  assert.equal((await call('me', a.staff)).json().billing_blocked, true)
  assert.equal((await call('charges', a.staff)).statusCode, 200)
  assert.equal((await call('portal/me', p.token)).statusCode, 200)
})

test('Simulador libera organização durante criação e reconcilia em ordem organização → cobrança',async t=>{
  let entered!:()=>void, release!:()=>void
  const posting=new Promise<void>(r=>{entered=r})
  const allow=new Promise<void>(r=>{release=r})
  const {app,db}=await fixture(t,false,()=>new Date('2032-03-01T12:00Z'),null,null,pool=>{
    const local=localCharges(pool)
    return {...local,async create(order){await local.create(order);entered();await allow}}
  },{simulation:'true'})
  const owner=await seedOffice(db,'ordered-sim@example.test','11/111')
  await seedSession(db,'ordered-simulator',owner.id)
  const {rows:[{patient_id,appointment_id}]}=await db.query(
    "WITH p AS (INSERT INTO patients(psychologist_id,name,email,frequency) VALUES($1,'Paciente','ordered-p@example.test','weekly') RETURNING id), a AS (INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode) SELECT $1,id,'2032-02-25T12:00Z','2032-02-25T13:00Z','online' FROM p RETURNING id,patient_id) SELECT id AS appointment_id,patient_id FROM a",
    [owner.psychologist_id]
  )
  const client=await db.connect()
  const response=app.inject({
    url:'/api/charges',method:'POST',headers:{'x-psique':'1'},cookies:{psique:'ordered-simulator'},
    payload:{patient_id,appointment_id,amount:'100',method:'pix',due:'2032-03-01',revision:1},
  })
  try{
    await Promise.race([posting,new Promise((_,reject)=>setTimeout(()=>reject(new Error('simulated create not reached')),3000).unref())])
    // Provider callback remains paused. An independent office operation still
    // gets the lock before any attempt to reconcile it.
    await client.query("BEGIN; SET LOCAL statement_timeout='2s'")
    const pid=(await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    await client.query('SELECT id FROM organizations WHERE id=$1 FOR NO KEY UPDATE',[owner.psychologist_id])
    release()
    const start=Date.now()
    let blocked=false
    while(Date.now()-start<3000){
      blocked=(await db.query("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))) AS blocked",[pid])).rows[0].blocked
      if(blocked)break
      await new Promise(r=>setTimeout(r,10))
    }
    assert.equal(blocked,true)
    // The duplicate-reservation path must remain able to share-lock the
    // existing charge while reconciliation is waiting on the organization.
    const held=await client.query('SELECT id FROM patient_charges WHERE appointment_id=$1 FOR SHARE',[appointment_id])
    assert.equal(held.rowCount,1)
    await client.query('COMMIT')
    const result=await response
    assert.equal(result.statusCode,201,result.body)
  }finally{
    release()
    await client.query('ROLLBACK').catch(()=>{})
    client.release()
    await response.catch(()=>{})
  }
})

test('B: histórico, sugestões e consultas paginados preservam totais exatos de 1205 cobranças e isolamento', async (t) => {
  const { db, app } = await fixture(t, false, () => new Date('2032-03-01T12:00Z'))
  const a = await seedOffice(db, 'charge-list-a@example.test', '12/7777'),
    b = await seedOffice(db, 'charge-list-b@example.test', '12/7778')
  await seedSession(db, 'paging-a', a.id)
  await seedSession(db, 'paging-b', b.id)
  const patient = async (org: string, name: string, email: string) =>
    (
      await db.query(
        "INSERT INTO patients(psychologist_id,name,email,frequency) VALUES($1,$2,$3,'single') RETURNING id",
        [org, name, email],
      )
    ).rows[0].id
  const p = await patient(a.psychologist_id, 'Álvaro Exemplo', 'alvaro@example.test'),
    q = await patient(a.psychologist_id, 'Outra Pessoa', 'outra@example.test'),
    foreign = await patient(b.psychologist_id, 'Álvaro Exemplo', 'foreign@example.test')
  async function seed(org: string, first: string, second: string, count: number) {
    await db.query(
      `WITH visits AS (
    INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,status)
    SELECT $1,CASE WHEN n%2=0 THEN $2::uuid ELSE $3 END,'2020-01-01 12:00Z'::timestamptz+n*interval '1 day','2020-01-01 12:50Z'::timestamptz+n*interval '1 day','online','completed'
    FROM generate_series(1,$4::int)n RETURNING id,patient_id,starts_at
   ) INSERT INTO patient_charges(psychologist_id,patient_id,appointment_id,cents,method,due,state,source,reference)
   SELECT $1,patient_id,id,1000,'cash',CASE WHEN row_number() OVER(ORDER BY starts_at)%3=0 THEN '2032-02-01'::date ELSE '2032-04-01'::date END,
   CASE WHEN row_number() OVER(ORDER BY starts_at)%3=1 THEN 'paid' ELSE 'open' END,'manual','manual-b-'||gen_random_uuid() FROM visits`,
      [org, first, second, count],
    )
  }
  await seed(a.psychologist_id, p, q, 1205)
  await seed(b.psychologist_id, foreign, foreign, 5)
  await db.query(
    `INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,status)
 SELECT $1,$2,'2032-04-01 12:00Z'::timestamptz+n*interval '1 day','2032-04-01 12:50Z'::timestamptz+n*interval '1 day','online','scheduled' FROM generate_series(1,102)n`,
    [a.psychologist_id, p],
  )
  await db.query(
    `INSERT INTO patients(psychologist_id,name,email,frequency)
 SELECT $1,'Álvaro '||n,'alvaro'||n||'@example.test','single' FROM generate_series(1,52)n`,
    [a.psychologist_id],
  )
  const request = (path: string, payload?: object, token = 'paging-a') =>
    app.inject({
      url: '/api/' + path,
      method: payload ? 'POST' : 'GET',
      payload,
      headers: { 'x-psique': '1' },
      cookies: { psique: token },
    })
  const start = performance.now(),
    all: string[] = []
  let cursor: string | undefined,
    first: any,
    steps = 0
  do {
    const res = await request('charges/page', { limit: 100, cursor })
    assert.equal(res.statusCode, 200, res.body)
    const page = res.json()
    if (!first) first = page
    assert.equal(page.items.length <= 100, true)
    assert.deepEqual(page.totals, first.totals)
    all.push(...page.items.map((i: { id: string }) => i.id))
    cursor = page.next_cursor ?? undefined
    steps++
    assert.ok(steps < 20)
  } while (cursor)
  assert.equal(all.length, 1205)
  assert.equal(new Set(all).size, 1205)
  const exact = {
    paid: { count: 402, cents: 402000 },
    open: { count: 402, cents: 402000 },
    late: { count: 401, cents: 401000 },
  }
  assert.deepEqual(first.totals, exact)
  const summary = (await request('charges/summary')).json()
  assert.deepEqual(summary.totals, exact)
  assert.equal(summary.preview.length, 4)
  assert.ok(summary.preview.every((i: any) => i.state === 'late'))
  assert.deepEqual(
    summary.preview.map((i: any) => i.id),
    first.items.slice(0, 4).map((i: any) => i.id),
  )
  const filtered = (
    await request('charges/page', { filter: 'late', search: 'alvaro', limit: 30 })
  ).json()
  assert.ok(
    filtered.items.length === 30 &&
      filtered.items.every((i: any) => i.patient_id === p && i.state === 'late'),
  )
  assert.equal(
    Object.values(filtered.totals).reduce((n: number, v: any) => n + v.count, 0),
    602,
  )
  assert.equal(
    (
      await request('charges/page', {
        filter: 'open',
        search: 'alvaro',
        limit: 30,
        cursor: filtered.next_cursor,
      })
    ).statusCode,
    400,
  )
  assert.equal(
    (
      await request(
        'charges/page',
        { filter: 'late', search: 'alvaro', limit: 30, cursor: filtered.next_cursor },
        'paging-b',
      )
    ).statusCode,
    400,
  )
  assert.equal((await request('charges/page', { limit: 101 })).statusCode, 400)
  const other = (await request('charges/page', {}, 'paging-b')).json()
  assert.equal(other.items.length, 5)
  assert.equal((await request('charges/page', { patient_id: foreign })).json().items.length, 0)
  for (const [path, query, expected] of [
    ['charges/patients/page', { search: 'alvaro', limit: 13 }, 53],
    ['charges/choices/page', { search: 'alvaro', limit: 13 }, 102],
  ] as const) {
    let cursor: string | undefined,
      ids: string[] = []
    do {
      const res = await request(path, { ...query, cursor })
      assert.equal(res.statusCode, 200, res.body)
      const page = res.json()
      assert.ok(page.items.length <= 13)
      ids.push(...page.items.map((i: { id: string }) => i.id))
      cursor = page.next_cursor ?? undefined
      assert.ok(ids.length <= expected)
    } while (cursor)
    assert.equal(ids.length, expected)
    assert.equal(new Set(ids).size, expected)
  }
  console.log(
    'B 1205 cobranças em ' +
      steps +
      ' páginas: ' +
      Math.round(performance.now() - start) +
      'ms; primeira página ' +
      JSON.stringify(first).length +
      ' bytes',
  )
})
