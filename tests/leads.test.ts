import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { initialize } from '../server/db.ts'
import { fixture, seedOffice, seedSession } from './fixture.ts'

async function office(db: Pool, code: number) {
  const account = await seedOffice(db, code + '@example.test', '11/' + code)
  const token = randomUUID()
  await seedSession(db, token, account.id)
  return { token, id: account.psychologist_id as string }
}
const email = 'contato@example.test'
const phone = '+5511999990001'
const first = '2032-05-01T15:00:00.000Z'
const last = '2032-05-02T18:00:00.000Z'
async function setup(t: TestContext) {
  let date = first
  const { db, app } = await fixture(t, false, () => new Date(date))
  const a = await office(db, 100)
  const b = await office(db, 101)
  const call = (path: string, token = '', payload?: object) =>
    app.inject({
      url: '/api/' + path,
      method: payload ? 'POST' : 'GET',
      headers: { 'x-psique': '1' },
      cookies: { psique: token },
      payload,
    })
  const send = (data: object, owner = a.id) =>
    call('leads', '', { name: 'Nome de teste', psychologist_id: owner, ...data })
  const received = async (data: object, owner = a.id) => {
    const result = await send(data, owner)
    assert.equal(result.statusCode, 201, result.body)
    assert.deepEqual(result.json(), { received: true })
  }
  return {
    a,
    b,
    db,
    call,
    send,
    received,
    advance: () => {
      date = last
    },
    rewind: () => { date = '2032-04-30T15:00:00.000Z' },
  }
}

test('Conversão preserva o contato, exige escopo e cria um único paciente sem ativar o portal', async (t) => {
  const { db, call, received, a, b, advance } = await setup(t)
  await received({ phone })
  const [lead] = (await call('leads', a.token)).json()
  const input = {
    name: lead.name,
    email,
    mobile: phone,
    frequency: 'weekly',
    fee: '',
    source_contact: { id: lead.id, revision: lead.revision },
  }
  assert.equal((await call('patients', b.token, input)).statusCode, 409)
  advance()
  await received({ phone, email })
  assert.equal((await call('patients', a.token, input)).statusCode, 409)
  input.source_contact.revision = (await call('leads', a.token)).json()[0].revision
  const attempts = await Promise.all(
    [email, 'alternativo@example.test'].map((address) =>
      call('patients', a.token, { ...input, email: address }),
    ),
  )
  assert.deepEqual(attempts.map((r) => r.statusCode).sort(), [201, 409])
  const patients = await db.query(
    'SELECT name,registration,link_hash,portal_password FROM patients',
  )
  assert.deepEqual(patients.rows, [
    { name: lead.name, registration: { mobile: phone }, link_hash: null, portal_password: null },
  ])
  await received({ phone, name: 'Novo envio' })
  const [converted] = (await call('leads', a.token)).json()
  assert.equal(converted.id, lead.id)
  assert.equal(converted.converted, true)
  assert.equal((await call('patients', a.token)).json()[0].name, lead.name)
  assert.equal((await call('summary', a.token)).json().contacts, 1)
  await initialize(db)
  assert.equal((await call('leads', a.token)).json()[0].converted, true)
})

test('Captação valida todos os canais informados, sem preencher DDI ou DDD', async (t) => {
  const { a, send, received, call } = await setup(t)
  for (const payload of [
    {},
    { phone: '  ', email: ' ' },
    { email: 'inválido', phone },
    ...[
      '11999990001',
      '+55 99999-0001',
      '+55 011 99999-0001',
      '+99999999999',
      '+55 11 99999-0001x3',
      '+55 11 99999-0001/',
    ].map((phone) => ({ phone, email })),
  ]) {
    assert.equal((await send(payload)).statusCode, 400, JSON.stringify(payload))
  }
  await received({ phone: '+44 20 7946 0123', email: '  ' })
  await received({ email: ' Outro@EXAMPLE.test ', phone: ' ' })
  const rows = (await call('leads', a.token)).json()
  assert.equal(rows.length, 2)
  assert.ok(
    rows.some(
      (row: { email: string; phone: string }) =>
        row.email === null && row.phone === '+442079460123',
    ),
  )
  assert.ok(
    rows.some(
      (row: { email: string; phone: string }) =>
        row.email === 'outro@example.test' && row.phone === null,
    ),
  )
})

test('Contato mostra só a última mensagem preenchida e mantém os envios no consultório correto', async (t) => {
  const { call, send, received, a, b, advance } = await setup(t)
  const inbox = async (token: string) => (await call('leads', token)).json()
  for (const message of [42, 'x'.repeat(501), 'texto\0inválido'])
    assert.equal((await send({ email, message })).statusCode, 400)
  assert.equal((await send({ message: 'Sem canal' })).statusCode, 400)
  const initial = 'a'.repeat(500)
  await received({ email, message: initial })
  assert.equal((await inbox(a.token))[0].message, initial)
  await received({ email, message: 'Outro consultório' }, b.id)
  await received({ email, message: '  Boa tarde!\nHá horários?  ' })
  advance()
  await received({ email, message: '   ' })
  const rows = await inbox(a.token)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].message, 'Boa tarde!\nHá horários?')
  assert.equal(rows[0].last_contact_at, last)
  assert.equal((await inbox(b.token))[0].message, 'Outro consultório')
  assert.deepEqual((await call('leads?count=1', a.token)).json(), { contacts: 1 })
})

test('Envios simultâneos por e-mail ou telefone mantêm identidade, datas e isolamento dos pacientes e consultórios', async (t) => {
  const { db, call, received, a, b, advance } = await setup(t)
  await db.query(
    "INSERT INTO patients(psychologist_id,name,email,frequency) VALUES($1,'Paciente', $2,'weekly')",
    [a.id, email],
  )
  const before = (await db.query('SELECT * FROM patients')).rows
  await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      received({
        email: i % 2 ? ' CONTATO@Example.Test ' : email,
        ...(i < 3 ? { phone: '+55 (11) 99999-0001' } : {}),
      }),
    ),
  )
  const [original] = (await call('leads', a.token)).json()
  assert.equal(original.phone, phone)
  assert.equal(original.email, email)
  advance()
  const next = 'novo@example.test'
  await Promise.all([
    received({ email, phone }, b.id),
    ...Array.from({ length: 5 }, (_, i) => received({ phone, ...(i % 2 ? { email: next } : {}) })),
  ])
  await received({ email: next, name: 'Último nome' })
  assert.deepEqual((await call('leads', a.token)).json(), [
    {
      id: original.id,
      converted: false,
      name: 'Último nome',
      message: null,
      email: next,
      phone,
      created_at: first,
      last_contact_at: last,
      legacy_review: false,
      revision: original.revision + 6,
    },
  ])
  const others = (await call('leads', b.token)).json()
  assert.equal(others.length, 1)
  assert.notEqual(others[0].id, original.id)
  assert.equal(others[0].email, email)
  assert.equal(others[0].phone, phone)
  assert.equal((await call('summary', a.token)).json().contacts, 1)
  assert.deepEqual((await db.query('SELECT * FROM patients')).rows, before)
  assert.deepEqual(
    (
      await db.query(
        `SELECT kind,count(*)::int AS n FROM lead_events WHERE psychologist_id=$1 GROUP BY kind ORDER BY kind`,
        [a.id],
      )
    ).rows,
    [
      { kind: 'created', n: 1 },
      { kind: 'updated', n: 11 },
    ],
  )
  for (const channels of [
    [next, null],
    [null, phone],
  ])
    await assert.rejects(
      db.query("INSERT INTO leads(psychologist_id,name,email,phone) VALUES($1,'Duplo',$2,$3)", [
        a.id,
        ...channels,
      ]),
      { code: '23505' },
    )
})

test('Colisão preserva as pessoas, agrupa repetições e exige revisão do próprio consultório', async (t) => {
  const { received, call, a, b, advance } = await setup(t)
  await received({ name: 'Origem e-mail', email })
  await received({ name: 'Origem telefone', phone })
  const before = (await call('leads', a.token)).json()
  advance()
  await Promise.all([received({ email, phone }), received({ email, phone })])
  const path = 'leads/reviews'
  const reviews = (await call(path, a.token)).json()
  assert.equal(reviews.length, 1)
  assert.deepEqual(
    reviews[0].candidates.map((person: { id: string }) => person.id).sort(),
    before.map((person: { id: string }) => person.id).sort(),
  )
  const target = path + '/' + reviews[0].id
  assert.equal((await call(path)).statusCode, 401)
  assert.deepEqual((await call(path, b.token)).json(), [])
  assert.equal((await call(path + '?psychologist_id=' + a.id, b.token)).statusCode, 400)
  assert.equal((await call(target, b.token, {})).statusCode, 404)
  assert.equal((await call(target, a.token, { psychologist_id: b.id })).statusCode, 400)
  await received({ email, phone })
  assert.equal((await call(target, a.token, {})).statusCode, 200)
  assert.equal((await call(target, a.token, {})).statusCode, 404)
  const remaining = (await call(path, a.token)).json()
  assert.equal(remaining.length, 1)
  assert.notEqual(remaining[0].id, reviews[0].id)
  assert.equal((await call(path + '/' + remaining[0].id, a.token, {})).statusCode, 200)
  assert.deepEqual((await call(path, a.token)).json(), [])
  await received({ email, phone, message: 'Primeira dúvida' })
  await received({ email, phone, message: 'Segunda dúvida' })
  const distinct = (await call(path, a.token)).json()
  assert.equal(distinct.length, 2)
  assert.equal(distinct[0].message, 'Segunda dúvida')
  assert.equal((await call(path + '/' + distinct[0].id, a.token, {})).statusCode, 200)
  assert.deepEqual((await call(path, a.token)).json(), [distinct[1]])
  assert.deepEqual((await call('leads', a.token)).json(), before)
})

test('Migração preserva origem, datas, consultórios e casos ambíguos ao reaplicar o esquema', async (t) => {
  const { db, app } = await fixture(t,false,undefined,null,null,undefined,{beforeOrganizations:true})
  // Montar o legado no esquema descartável, antes de existir qualquer ledger.
  await db.query(`DROP TABLE lead_events,leads;
 CREATE TABLE leads(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),psychologist_id uuid NOT NULL REFERENCES accounts(psychologist_id),name text NOT NULL,email text NOT NULL,created_at timestamptz NOT NULL DEFAULT now())`)
  const legacy=async(code:number)=>{
    const {rows:[row]}=await db.query("INSERT INTO accounts(role,email,name,password_hash,active,psychologist_id,crp,plan) VALUES('psychologist',$1,'Legado','x',true,gen_random_uuid(),$2,'Legado') RETURNING id,psychologist_id",[code+'@example.test','11/'+code])
    return {account:row.id,id:row.psychologist_id,token:randomUUID()}
  }
  const a = await legacy(100)
  const b = await legacy(101)
  const raw = '\t CONTATO@Example.test \n'
  const { rows: old } = await db.query(
    `INSERT INTO leads(psychologist_id,name,email,created_at) VALUES
 ($1,'Primeiro',$3,$4),($1,'PRIMEIRO',$5,$6),($1,'Um','grupo@example.test',$4),
 ($1,'Dois','GRUPO@example.test',$6),($2,'Primeiro',$3,$4) RETURNING id`,
    [a.id, b.id, raw, first, email, last],
  )
  await initialize(db)
  await seedSession(db,a.token,a.account)
  await seedSession(db,b.token,b.account)
  const history = async () => (await db.query('SELECT * FROM lead_events ORDER BY sequence')).rows
  const snapshot = await history()
  assert.equal(snapshot.length, 5)
  assert.equal(snapshot.find((e) => e.lead_id === old[0].id).email, raw)
  assert.equal(snapshot.find((e) => e.lead_id === old[0].id).name, 'Primeiro')
  const stored = async () => (await db.query('SELECT * FROM leads ORDER BY id')).rows
  const original = await stored()
  assert.equal(original.length, 5)
  assert.equal(original.find((r) => r.id === old[1].id).merged_into, old[0].id)
  assert.equal(original.find((r) => r.id === old[4].id).merged_into, null)
  await initialize(db)
  assert.deepEqual(await history(), snapshot)
  assert.deepEqual(await stored(), original)
  const get = async (path: string) =>
    (await app.inject({ url: '/api/' + path, cookies: { psique: a.token } })).json()
  const inbox = await get('leads')
  assert.equal(inbox.length, 3)
  assert.equal((await get('summary')).contacts, 3)
  assert.deepEqual(
    inbox.find((c: { id: string }) => c.id === old[0].id),
    {
      id: old[0].id,
      converted: false,
      name: 'PRIMEIRO',
      message: null,
      email,
      phone: null,
      legacy_review: false,
      created_at: first,
      last_contact_at: last,
      revision: 1,
    },
  )
  assert.equal(inbox.filter((c: { legacy_review: boolean }) => c.legacy_review).length, 2)
  assert.equal(
    (
      await app.inject({
        url: '/api/leads',
        method: 'POST',
        headers: { 'x-psique': '1' },
        payload: { psychologist_id: a.id, name: 'Visitante', email: 'grupo@example.test', phone },
      })
    ).statusCode,
    201,
  )
  assert.deepEqual(await stored(), original)
  assert.equal((await get('leads/reviews'))[0].candidates.length, 2)
})

test('Conversão rejeita revisão desatualizada mesmo com eventos no mesmo instante ou relógio regressivo', async (t)=>{
  const {db,call,received,a,b,rewind}=await setup(t)
  await received({phone,email})
  const [old]=(await call('leads',a.token)).json()
  const updatedEmail='novo@example.test'
  await received({phone,email:updatedEmail,name:'Nome atual'})
  const [same]=(await call('leads',a.token)).json()
  assert.equal(same.last_contact_at,old.last_contact_at)
  assert.equal(same.revision,old.revision+1)
  rewind()
  await received({phone,email:updatedEmail,name:'Nome após regressão do relógio'})
  const [current]=(await call('leads',a.token)).json()
  assert.equal(current.last_contact_at,old.last_contact_at)
  assert.equal(current.revision,same.revision+1)
  // A revisão é monotônica mesmo se o relógio do processo repetir ou retroceder.
  const input={name:old.name,email:old.email,frequency:'weekly',fee:'',source_contact:{id:old.id,revision:old.revision}}
  assert.equal((await call('patients',a.token,input)).statusCode,409)
  assert.equal((await call('patients',b.token,{...input,source_contact:{id:old.id,revision:current.revision}})).statusCode,409)
  assert.equal((await db.query('SELECT FROM patients')).rowCount,0)
  assert.equal((await db.query('SELECT FROM mail_outbox WHERE patient_id IS NOT NULL')).rowCount,0)
  assert.equal((await db.query('SELECT FROM lead_events WHERE lead_id=$1',[old.id])).rowCount,3)
  // Legado sem revisão deve reabrir a tela, não sobrescrever o destinatário.
  assert.equal((await call('patients',a.token,{...input,source_contact:{id:old.id,last_contact_at:old.last_contact_at}})).statusCode,400)
  const created=await call('patients',a.token,{...input,name:current.name,email:updatedEmail,source_contact:{id:old.id,revision:current.revision}})
  assert.equal(created.statusCode,201,created.body)
  assert.equal((await db.query('SELECT FROM patients WHERE source_lead_id=$1 AND email=$2',[old.id,updatedEmail])).rowCount,1)
})

test('Contatos e revisões paginados preservam total, deduplicação, filtros de conversão e decisão concorrente',async(t)=>{
  const {db,call,a,b}=await setup(t)
  const {rows:leads}=await db.query(
    `INSERT INTO leads(psychologist_id,name,email,phone,last_contact_at,legacy_review)
     SELECT $1,'João Contato','l-'||n||'@example.test','+55479999'||lpad(n::text,5,'0'),'2032-01-01 12:00:00.123456Z',n%11=0 FROM generate_series(1,125)n RETURNING id,email`,[a.id],
  )
  await db.query("INSERT INTO leads(psychologist_id,name,email) VALUES($1,'Outro contato','outro@example.test')",[b.id])
  const converted=leads.slice(0,20).map(x=>x.id)
  await db.query("INSERT INTO patients(psychologist_id,source_lead_id,name,email,frequency) SELECT $1,id,'Convertido',email,'weekly' FROM leads WHERE id=ANY($2::uuid[])",[a.id,converted])
  let cursor:string|undefined,ids:string[]=[]
  for(let i=0;i<20;i++){
    const resp=await call('leads/page',a.token,{search:'joao',limit:13,cursor})
    assert.equal(resp.statusCode,200,resp.body)
    const result=resp.json()
    assert.equal(result.total,125);assert.equal(result.matching,125)
    assert.ok(result.items.length<=13)
    assert.ok(result.items.every((x:any)=>!('page_time' in x)&&x.email!=='outro@example.test'))
    ids.push(...result.items.map((x:any)=>x.id));cursor=result.next_cursor
    if(!cursor)break
  }
  assert.equal(ids.length,125);assert.equal(new Set(ids).size,125)
  assert.equal((await call('leads',a.token)).statusCode,409)
  const convertedPage=(await call('leads/page',a.token,{filter:'converted',limit:7})).json()
  assert.equal(convertedPage.matching,20);assert.ok(convertedPage.items.every((x:any)=>x.converted))
  const unconverted=(await call('leads/page',a.token,{filter:'unconverted',limit:7})).json()
  assert.equal(unconverted.matching,105)
  assert.equal((await call('leads/page',a.token,{filter:'legacy_review',limit:7})).json().matching,11)
  assert.equal((await call('leads/page',a.token,{search:'(47) 9999-00001',limit:7})).json().matching,1)
  assert.equal((await call('leads/page',a.token,{filter:'all',limit:7,cursor:convertedPage.next_cursor})).statusCode,400)
  assert.equal((await call('leads/page',b.token,{filter:'converted',limit:7,cursor:convertedPage.next_cursor})).statusCode,400)
  await db.query(
    `INSERT INTO lead_events(psychologist_id,name,email,kind,received_at,candidates,message)
     SELECT $1,'Revisão '||n,'revisao-'||n||'@example.test','conflict','2032-02-01 12:00:00Z',$2,'Dúvida' FROM generate_series(1,60)n CROSS JOIN generate_series(1,2) duplicate`,
    [a.id,JSON.stringify(leads.slice(0,2))],
  )
  let reviewCursor:string|undefined,reviewIds:string[]=[]
  for(let i=0;i<20;i++){
    const response=await call('leads/reviews/page',a.token,{limit:9,cursor:reviewCursor})
    assert.equal(response.statusCode,200,response.body)
    const data=response.json()
    assert.equal(data.total,60);assert.equal(data.matching,60)
    reviewIds.push(...data.items.map((x:any)=>x.id));reviewCursor=data.next_cursor
    if(!reviewCursor)break
  }
  assert.equal(reviewIds.length,60);assert.equal(new Set(reviewIds).size,60)
  const one=(await call('leads/reviews/page',a.token,{search:'revisao-60@example.test'})).json().items[0]
  await db.query("INSERT INTO lead_events(psychologist_id,name,email,kind,received_at,candidates,message) VALUES($1,$2,$3,'conflict',now(),$4,$5)",[a.id,one.name,one.email,JSON.stringify(one.candidates),one.message])
  assert.equal((await call('leads/reviews/'+one.id,a.token,{})).statusCode,200)
  const after=(await call('leads/reviews/page',a.token,{search:'revisao-60@example.test'})).json()
  assert.equal(after.total,60);assert.equal(after.matching,1);assert.notEqual(after.items[0].id,one.id)
  assert.equal((await call('leads/reviews/'+after.items[0].id,a.token,{})).statusCode,200)
  const final=(await call('leads/reviews/page',a.token,{search:'revisao-60@example.test'})).json()
  assert.equal(final.total,59);assert.equal(final.matching,0)
  assert.equal((await call('leads/reviews/page',b.token,{})).json().total,0)
  assert.equal((await db.query('SELECT FROM leads WHERE psychologist_id=$1',[a.id])).rowCount,125)
})
