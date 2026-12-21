import { mkdtemp, rm } from 'node:fs/promises'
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
    simulation?: string
    delivery?: (local: Delivery) => Delivery
    minutes?: number
  } = {},
) {
  const schema = 'test_' + randomBytes(10).toString('hex')
  const db = database('-c search_path=' + schema)
  const outbox = await mkdtemp(join(tmpdir(), 'psique-test-'))
  t.after(() => rm(outbox, { recursive: true, force: true }))
  const localSecret = randomBytes(32).toString('hex')
  const app = await createApp(
    db,
    serveWeb,
    {
      key: randomBytes(32),
      delivery: settings.delivery?.(localDelivery(outbox)) ?? localDelivery(outbox),
      minutes: settings.minutes ?? 1440,
    },
    clock,
    clock ? 'America/Sao_Paulo' : undefined,
    google,
    platform,
    chargeSetup?.(db),
    localSecret,
    settings.simulation ?? 'false',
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
  await initialize(db)
  const admin = { email: 'admin@example.test', password: randomBytes(20).toString('hex') }
  await bootstrap(db, admin.email, admin.password)
  return { app, db, admin, outbox, localSecret, mail: app.getDecorator<Mail>('mail') }
}
