import type { Pool } from 'pg'
import { registerPractice } from '../server/organizations.ts'
import { tokenHash, hashPassword } from '../server/auth.ts'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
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
  const app = await createApp(
    db,
    serveWeb,
    {
      key: randomBytes(32),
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
  return { app, db, admin, outbox, localSecret, mail: app.getDecorator<Mail>('mail') }
}

// Atalhos dos testes de serviço. A aplicação e as fixtures criam os mesmos
// vínculos; testes de autenticação exercitam /api/login com senha derivada.
export async function seedOffice(db: Pool, email: string, crp: string, name = 'Teste') {
  const practice = await registerPractice(
    db,
    { name, email, crp, active: true, plan: 'Teste' },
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
  VALUES($1,$2,'Equipe de teste','consulting')`,
      [organization, account.id],
    )
  return { id: account.id as string, email, password }
}
