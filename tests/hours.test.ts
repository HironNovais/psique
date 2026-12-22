import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, seedOffice, seedSession, seedMember } from './fixture.ts'
import { initialize } from '../server/db.ts'
import { tokenHash } from '../server/auth.ts'
import { manual } from './google-fake.ts'
import { randomBytes } from 'node:crypto'

const zone = 'America/Sao_Paulo',
  ny = 'America/New_York'
const monday = [
  { start: '08:00', end: '12:00' },
  { start: '14:00', end: '18:00' },
]
const rules = {
  weekly: { 1: monday },
  exceptions: [],
  duration: 50,
  gap: 10,
  fee: '110',
  zone,
  expected_zone: zone,
  rules_version: 0,
}
async function setup(t: TestContext) {
  let now = new Date('2032-02-27T11:00Z')
  const { app, db, mail, outbox } = await fixture(t, false, () => now, null, null, undefined, {
    simulation: 'true',
  })
  async function office(n: number) {
    const owner = await seedOffice(db, 'office' + n + '@example.test', '10/100' + n)
    const token = 'office-' + n,
      portal = 'portal-' + n,
      org = owner.psychologist_id
    await seedSession(db, token, owner.id)
    const patient_id = (
      await db.query(
        "INSERT INTO patients(psychologist_id,name,email,frequency,portal_password) VALUES($1,'Pessoa','p@example.test','Semanal','x') RETURNING id",
        [org],
      )
    ).rows[0].id
    await db.query("INSERT INTO patient_sessions VALUES($1,$2,$3,0,0,now()+interval '1 hour')", [
      tokenHash(portal),
      org,
      patient_id,
    ])
    const call = (
      path: string,
      payload?: object,
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' = payload ? 'POST' : 'GET',
      session = token,
    ) =>
      app.inject({
        url: '/api/' + path,
        method,
        payload,
        headers: { 'x-psique': '1' },
        cookies: path.startsWith('portal/') ? { psique_patient: portal } : { psique: session },
      })
    const save = (change: object = {}) => call('availability', { ...rules, ...change }, 'PUT')
    const book = (change: object = {}) =>
      call('appointments', {
        patient_id,
        mode: 'Online',
        date: '2032-03-01',
        time: '09:00',
        ...change,
      })
    const list = async () => (await call('appointments')).json()
    return { call, save, book, list, owner, org, patient_id, token }
  }
  return { db, mail, outbox, office, change: (value: string) => (now = new Date(value)) }
}
test('Horários livres por semana, duração, pausas, exceções, série e reagendamento', async (t) => {
  const { office, change } = await setup(t)
  const a = await office(1)
  const b = await office(2)
  const date = '2032-03-01'
  const special = { from: '2032-03-03', to: '2032-03-03', windows: [monday[0]] }
  const closed = { from: '2032-03-08', to: '2032-03-08', windows: [] }
  const settings = await a.save({ exceptions: [special, closed] })
  const query = {
    date,
    duration: 50,
    expected_zone: zone,
    rules_version: settings.json().rules_version,
  }
  const slots = async (extra: object = {}) => {
    const result = await a.call('appointments/slots', { ...query, ...extra })
    assert.equal(result.statusCode, 200, result.body)
    return result.json() as { date: string; time: string }[]
  }
  const times = async (extra?: object) =>
    (await slots(extra)).filter((s) => s.date === date).map((s) => s.time)
  await b.save()
  const other = await b.book()
  assert.equal(
    (await a.call('appointments/slots', { ...query, appointment_id: other.json().id })).statusCode,
    409,
  )
  assert.deepEqual(await times(), [
    '08:00',
    '09:00',
    '10:00',
    '11:00',
    '14:00',
    '15:00',
    '16:00',
    '17:00',
  ])
  assert.equal((await slots()).filter((s) => s.date === special.from).length, 4)
  assert.deepEqual(await times({ repeat: { weeks: 1, count: 2 } }), [])
  assert.deepEqual(await slots({ date: closed.from }), [])
  const booking = await a.book({ time: '09:20' })
  assert.equal(booking.statusCode, 201)
  assert.deepEqual(await times(), ['08:00', '10:20', '11:00', '14:00', '15:00', '16:00', '17:00'])
  assert.ok((await times({ appointment_id: booking.json().id })).includes('09:00'))
  assert.ok(!(await times({ duration: 85 })).includes('08:00'))
  assert.equal((await a.book({ date: '2032-03-15', time: '14:20' })).statusCode, 201)
  const fortnight = await times({ repeat: { weeks: 2, count: 2 } })
  assert.ok(!fortnight.includes('15:00'))
  assert.ok(fortnight.includes('15:20'))
  change('2032-03-01T15:00Z')
  assert.deepEqual(await times(), ['14:00', '15:00', '16:00', '17:00'])
  assert.equal((await a.call('appointments/slots', { ...query, rules_version: 0 })).statusCode, 409)
})

test('Períodos, pausas, exceções, revisão e concorrência de configuração e de séries', async (t) => {
  const { db, office } = await setup(t)
  const a = await office(1),
    b = await office(2)
  const holiday = { from: '2032-03-08', to: '2032-03-15', windows: [] }
  const special = {
    from: '2032-03-02',
    to: '2032-03-02',
    windows: [{ start: '17:00', end: '18:30' }],
  }
  for (const bad of [
    { zone: 'PST' },
    { zone: 'Europe/Invalid' },
    { weekly: { 8: monday } },
    { weekly: { 2: [...monday, monday[0]] } },
    { exceptions: [holiday, holiday] },
    { exceptions: [{ ...holiday, to: '2032-03-07' }] },
    { gap: -1 },
    { duration: 0 },
    { gap: 200 },
  ])
    assert.equal((await a.save(bad)).statusCode, 400)
  const settings = { exceptions: [holiday, special] }
  const race = await Promise.all([a.save(settings), a.save(settings)])
  assert.deepEqual(race.map((x) => x.statusCode).sort(), [200, 409])
  assert.equal((await b.save()).statusCode, 200)
  assert.equal((await b.book({ date: '2032-03-08' })).statusCode, 201)
  const repeat = { weeks: 1, count: 4 }
  const conflict = await a.book({ repeat })
  assert.equal(conflict.statusCode, 409)
  assert.match(conflict.body, /08\/03\/2032.*15\/03\/2032/)
  assert.equal((await a.list()).items.length, 0)
  for (const bad of [
    { date: '2032-03-02' },
    { date: '2032-03-03' },
    { time: '11:01' },
    { time: '13:50' },
    { time: '23:30' },
    { duration: 0 },
    { repeat: { weeks: 1, count: 53 } },
  ])
    assert.equal((await a.book(bad)).statusCode, 400)
  assert.equal((await a.book({ date: special.from, time: '17:30' })).statusCode, 201)
  assert.equal((await a.book({ time: '11:00' })).statusCode, 201)
  for (const time of ['10:01', '10:59']) assert.equal((await a.book({ time })).statusCode, 409)
  assert.equal((await a.book({ time: '10:00' })).statusCode, 201)
  const series = { date: '2032-03-22', duration: 35, repeat }
  const pair = await Promise.all([a.book(series), a.book(series)])
  assert.deepEqual(pair.map((r) => r.statusCode).sort(), [201, 409])
  assert.equal(pair.find((r) => r.statusCode === 201)!.json().occurrences.length, 4)
  assert.equal((await a.list()).items.length, 7)
  const member = await seedMember(
    db,
    a.org,
    'professional',
    'pro@example.test',
    randomBytes(18).toString('hex'),
  )
  await seedSession(db, 'team', member.id)
  assert.equal(
    (await a.call('availability?professional_id=self', rules, 'PUT', 'team')).statusCode,
    400,
  )
  assert.equal(
    (
      await a.call(
        'availability?professional_id=self',
        { ...rules, zone: undefined, fee: undefined, weekly: {} },
        'PUT',
        'team',
      )
    ).statusCode,
    200,
  )
  const before = await db.query(
    'SELECT id,revision,starts_at,ends_at FROM appointments ORDER BY id',
  )
  assert.equal((await a.save({ rules_version: 1, gap: 20 })).statusCode, 200)
  assert.equal((await a.book({ rules_version: 1, time: '15:00' })).statusCode, 409)
  const reviewed = (await a.list()).items.filter((x: { review: string }) => x.review)
  assert.equal(reviewed.length, 3)
  assert.ok(reviewed.some((x: { review: string }) => x.review.includes('insuficiente')))
  await initialize(db)
  assert.deepEqual(
    (await db.query('SELECT id,revision,starts_at,ends_at FROM appointments ORDER BY id')).rows,
    before.rows,
  )
  assert.equal((await a.call('summary')).json().availability.rules_version, 2)
  assert.equal((await b.list()).items[0].review, null)
})
test('Fuso local, transições DST, cobrança registrada, portal, Meet manual e bloqueio de série', async (t) => {
  const { db, office, mail, change, outbox } = await setup(t)
  const a = await office(1),
    b = await office(2)
  const periods = [{ start: '00:00', end: '23:59' }]
  const local = { weekly: { 7: periods, 1: periods }, zone: ny }
  assert.equal((await a.save(local)).statusCode, 200)
  assert.equal((await b.list()).zone, zone)
  assert.equal((await a.book({ expected_zone: zone })).statusCode, 409)
  const book = (date: string, time: string, duration = 30) =>
    a.book({ expected_zone: ny, date, time, duration })
  for (const [d, h] of [
    ['2032-03-14', '02:10'],
    ['2032-03-14', '01:25'],
    ['2032-11-07', '01:15'],
    ['2032-11-07', '00:35'],
    ['2032-03-07', '23:30'],
  ])
    assert.equal((await book(d, h)).statusCode, 400)
  const booked = await a.book({
    date: '2032-03-07',
    duration: 35,
    repeat: { weeks: 1, count: 2 },
    expected_zone: ny,
  })
  assert.equal(booked.statusCode, 201, booked.body)
  const id = booked.json().id,
    path = 'appointments/' + id
  const rows = async () =>
    (
      await db.query(
        'SELECT starts_at,ends_at,manual_meet_url FROM appointments ORDER BY starts_at',
      )
    ).rows
  assert.deepEqual(
    (await rows()).map((r) => r.starts_at.toISOString()),
    ['2032-03-07T14:00:00.000Z', '2032-03-14T13:00:00.000Z'],
  )
  assert.equal(
    (await a.call(path + '/call', { action: 'manual', revision: 1, url: manual }, 'PUT'))
      .statusCode,
    200,
  )
  assert.equal(
    (
      await a.call('charges', {
        appointment_id: id,
        patient_id: a.patient_id,
        revision: 2,
        method: 'Pix',
        amount: '125',
        due: '2032-03-08',
      })
    ).statusCode,
    201,
  )
  const request = { date: '2032-11-07', time: '01:15', revision: 2, expected_zone: ny }
  assert.equal((await a.call('portal/' + path + '/request', request)).statusCode, 400)
  const snapshot = await rows()
  const saved = await a.save({
    ...local,
    rules_version: 1,
    expected_zone: ny,
    zone: 'UTC',
    duration: 60,
    fee: '200',
  })
  assert.equal(saved.statusCode, 200, saved.body)
  assert.deepEqual(await rows(), snapshot)
  const portal = (await a.call('portal/me')).json()
  assert.equal(portal.zone, 'UTC')
  assert.equal(portal.items[0].time, '14:00')
  assert.equal(portal.charges[0].session, '2032-03-07 14:00')
  assert.equal(portal.charges[0].cents, 12500)
  assert.equal((await a.list()).items[0].duration, 35)
  assert.equal(
    (await a.call('portal/' + path + '/request', { ...request, time: '16:00' })).statusCode,
    400,
  )
  await db.query(
    "UPDATE organizations SET billing_blocked=true,billing_grace_until='2032-02-01' WHERE id=$1",
    [a.org],
  )
  assert.equal(
    (await a.book({ repeat: { weeks: 2, count: 4 }, expected_zone: 'UTC' })).statusCode,
    403,
  )
  assert.equal((await rows()).length, 2)
  assert.equal(
    (
      await a.call(
        path,
        { date: '2032-03-07', time: '16:00', revision: 2, mode: 'Online', expected_zone: 'UTC' },
        'PUT',
      )
    ).statusCode,
    200,
  )
  assert.equal((await rows())[0].manual_meet_url, manual)
  assert.equal((await a.list()).items[0].duration, 35)
  change('2032-03-06T16:00Z')
  assert.equal(await mail.reminders(), 1)
  await mail.run()
  const files = await Promise.all(
    (await readdir(outbox)).map(async (f) => JSON.parse(await readFile(join(outbox, f), 'utf8'))),
  )
  assert.equal(files.find((f) => f.type === 'session_reminder').zone, 'UTC')
  assert.equal((await a.call('charges')).json().items[0].cents, 12500)
})

test('Reserva espera a edição concorrente e uma falha no segundo evento desfaz toda a série', async (t) => {
  const { db, office } = await setup(t)
  const a = await office(1)
  assert.equal((await a.save()).statusCode, 200)
  const repeat = { weeks: 1, count: 3 }
  const tx = await db.connect()
  try {
    await tx.query('BEGIN')
    await tx.query('SELECT id FROM organizations WHERE id=$1 FOR UPDATE', [a.org])
    const pending = a.book({ repeat, rules_version: 1 }).then((r) => r.statusCode)
    let waiting = false
    for (let i = 0; i < 200 && !waiting; i++) {
      waiting = !!(
        await tx.query(
          'SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))',
        )
      ).rowCount
      if (!waiting) await new Promise((done) => setTimeout(done, 10))
    }
    assert.ok(waiting)
    await tx.query("UPDATE availability SET weekly='{}',rules_version=2 WHERE psychologist_id=$1", [
      a.org,
    ])
    await tx.query('COMMIT')
    assert.equal(await pending, 409)
  } finally {
    await tx.query('ROLLBACK')
    tx.release()
  }
  assert.equal((await a.save({ rules_version: 2 })).statusCode, 200)
  await db.query(
    "INSERT INTO google_connections(psychologist_id,refresh_cipher) VALUES($1,'fixture')",
    [a.org],
  )
  await db.query(`CREATE FUNCTION refuse_second() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
     IF EXISTS(SELECT FROM calendar_events) THEN RAISE EXCEPTION 'fixture'; END IF;
     RETURN NEW;
    END $$;
    CREATE TRIGGER refuse_second BEFORE INSERT ON calendar_events FOR EACH ROW EXECUTE FUNCTION refuse_second()`)
  assert.equal((await a.book({ repeat })).statusCode, 500)
  for (const table of ['calendar_events', 'appointments'])
    assert.equal((await db.query('SELECT FROM ' + table)).rowCount, 0)
  await db.query('DROP TRIGGER refuse_second ON calendar_events')
  assert.equal((await a.book({ repeat })).statusCode, 201)
  for (const table of ['calendar_events', 'appointments'])
    assert.equal((await db.query('SELECT FROM ' + table)).rowCount, 3)
})

test('Agenda semanal usa os limites civis locais, incluindo a mudança de horário de verão, sem listar outro consultório', async(t)=>{
  const {db,office,change}=await setup(t)
  const a=await office(11), b=await office(12)
  await db.query('UPDATE organizations SET calendar_zone=$2 WHERE id=$1',[a.org,ny])
  const insert=async(org:string,patient:string,time:string)=>(await db.query(
    "INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,status) VALUES($1,$2,$3,$3::timestamptz+interval '1 minute','Presencial','completed') RETURNING id",
    [org,patient,time],
  )).rows[0].id as string
  const scenarios=[
    { now:'2024-03-10T16:00:00Z', before:'2024-03-04T04:59:00Z', first:'2024-03-04T05:00:00Z', middle:['2024-03-10T07:30:00Z'], last:'2024-03-11T03:59:00Z', after:'2024-03-11T04:00:00Z' },
    { now:'2024-11-03T17:00:00Z', before:'2024-10-28T03:59:00Z', first:'2024-10-28T04:00:00Z', middle:['2024-11-03T05:30:00Z','2024-11-03T06:30:00Z'], last:'2024-11-04T04:59:00Z', after:'2024-11-04T05:00:00Z' },
  ]
  for(const c of scenarios){
    change(c.now)
    const before=await insert(a.org,a.patient_id,c.before)
    const first=await insert(a.org,a.patient_id,c.first)
    const middle=await Promise.all(c.middle.map(value=>insert(a.org,a.patient_id,value)))
    const last=await insert(a.org,a.patient_id,c.last)
    const after=await insert(a.org,a.patient_id,c.after)
    const other=await insert(b.org,b.patient_id,c.first)
    const all=(await a.call('appointments')).json().items
    const weeklyResponse=await a.call('appointments/week')
    assert.equal(weeklyResponse.statusCode,200,weeklyResponse.body)
    const weekly=weeklyResponse.json().items
    assert.deepEqual(
      weekly.map((item:{id:string})=>item.id).sort(),
      [first,...middle,last].sort(),
    )
    assert.deepEqual(weekly,all.filter((item:{this_week:boolean})=>item.this_week))
    for(const id of [before,after,other])assert.ok(!weekly.some((item:{id:string})=>item.id===id))
  }
})
