import assert from 'node:assert/strict'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { registerPractice } from '../server/organizations.ts'
import { tokenHash, hashPassword } from '../server/auth.ts'
import { readFile, readdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { TestContext } from 'node:test'
import { database, initialize, bootstrap } from '../server/db.ts'
import type { Platform } from '../server/asaas.ts'
import type { GoogleConfig } from '../server/google.ts'
import type { ChargeProvider } from '../server/charge-provider.ts'
import { localDelivery, type Mail, type Delivery } from '../server/mail.ts'
import { createApp } from '../server/app.ts'
import { platformPayerTag } from '../server/platform-payer.ts'

export async function fixture(
  t: TestContext,
  serveWeb = false,
  clock?: () => Date,
  google: GoogleConfig | null = null,
  platform: Platform | null = null,
  chargeSetup?: (db: ReturnType<typeof database>) => ChargeProvider,
  settings: {
    receiver?: import('../server/receiver.ts').ReceiverConfig
    simulation?: string
    delivery?: (local: Delivery) => Delivery
    minutes?: number
    beforeOrganizations?: boolean
    enforceVerification?: boolean
    signup?: import('../server/signup.ts').SignupSettings
  } = {},
) {
  const schema = 'test_' + randomBytes(10).toString('hex')
  const outbox = await mkdtemp(join(tmpdir(), 'psique-test-'))
  const delivery = settings.delivery?.(localDelivery(outbox)) ?? localDelivery(outbox)
  const db = database('-c search_path=' + schema, delivery.route)
  t.after(() => rm(outbox, { recursive: true, force: true }))
  const localSecret = randomBytes(32).toString('hex')
  const key = randomBytes(32)
  const app = await createApp(
    db,
    serveWeb,
    {
      key,
      delivery,
      minutes: settings.minutes ?? 1440,
    },
    clock,
    clock ? 'America/Sao_Paulo' : undefined,
    google,
    platform,
    chargeSetup?.(db),
    localSecret,
    settings.simulation ?? 'false',
    settings.signup ?? {},
    settings.receiver ?? null,
    !settings.enforceVerification,
  )
  await db.query('CREATE SCHEMA ' + schema)
  t.after(async () => {
    await app.close()
    try {
      await db.query('DROP SCHEMA ' + schema + ' CASCADE')
    } finally {
      await db.end()
    }
  })
  const current = await db.query('SELECT current_schema() AS name')
  if (current.rows[0].name !== schema) throw new Error('Esquema de teste indisponível.')
  if (settings.beforeOrganizations) {
    const sql = await readFile(new URL('../server/schema.sql', import.meta.url), 'utf8')
    await db.query(sql.split('-- Organizações e vínculos.')[0])
  } else await initialize(db)
  const admin = { email: 'admin@example.test', password: randomBytes(20).toString('hex') }
  await bootstrap(db, admin.email, admin.password)
  return { app, db, admin, outbox, localSecret, payerTag: platformPayerTag(key), mail: app.getDecorator<Mail>('mail') }
}

// Atalhos dos testes de serviço. A aplicação e as fixtures criam os mesmos
// vínculos; testes de autenticação exercitam /api/login com senha derivada.
export async function seedOffice(db: Pool, email: string, crp: string, name = 'Teste') {
  const practice = await registerPractice(
    db,
    { name, email, crp, active: true, plan: 'monthly' },
    'x',
  )
  return { id: practice.account_id, psychologist_id: practice.psychologist_id }
}
export async function seedSession(db: Pool, token: string, accountId: string) {
  await db.query(
    `INSERT INTO sessions(token_hash,account_id,version,expires_at,organization_id)
  SELECT $1,id,session_version,now()+interval '1 hour',organization_id FROM account_access WHERE id=$2`,
    [tokenHash(token), accountId],
  )
}

export async function seedMember(
  db: Pool,
  organization: string,
  role: 'secretary' | 'manager' | 'professional',
  email: string,
  password: string,
) {
  const {
    rows: [account],
  } = await db.query(
    `INSERT INTO accounts(role,name,email,password_hash,active)
   VALUES('member','Equipe de teste',$1,$2,true) RETURNING id`,
    [email, await hashPassword(password)],
  )
  await db.query('INSERT INTO memberships(organization_id,account_id,role) VALUES($1,$2,$3)', [
    organization,
    account.id,
    role,
  ])
  if (role === 'professional')
    await db.query(
      `INSERT INTO professional_profiles(organization_id,account_id,display_name,activity)
  VALUES($1,$2,'Equipe de teste','other')`,
      [organization, account.id],
    )
  return { id: account.id as string, email, password }
}

export async function adminActivationLetter(db:Pool,outbox:string,email:string){
 const {rows:[account]}=await db.query('SELECT reset_hash,activation_pending FROM accounts WHERE email=$1',[email])
 assert.ok(account?.activation_pending&&account?.reset_hash)
 const letters=await Promise.all((await readdir(outbox)).filter(f=>f.endsWith('.json')).map(async file=>({file,...JSON.parse(await readFile(join(outbox,file),'utf8'))})))
 const letter=letters.find(m=>m.type==='account_reset'&&m.email===email&&typeof m.path==='string'&&tokenHash(m.path.split('#')[1]??'')===account.reset_hash)
 assert.ok(letter,'Link de primeiro acesso local não encontrado')
 assert.match(letter.subject,/Ative sua conta/)
 assert.match(letter.path,/^\/redefinir#[0-9a-f]{64}$/)
 return letter as {file:string;email:string;path:string;subject:string;expires_at:string}
}
export async function activateAdminOffice(app:FastifyInstance,db:Pool,outbox:string,user:{email:string;password:string}){
 const letter=await adminActivationLetter(db,outbox,user.email)
 const response=await app.inject({method:'POST',url:'/api/password/reset',headers:{'x-psique':'1'},payload:{token:letter.path.split('#')[1],password:user.password}})
 assert.equal(response.statusCode,200,response.body)
 return letter
}
