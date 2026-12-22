import { platformPayerTag } from './platform-payer.ts'
import { database, initialize, bootstrap } from './db.ts'
import { startCalendar } from './calendar.ts'
import { googleFromEnv } from './google.ts'
import { platformFromEnv } from './asaas.ts'
import { startBilling } from './billing.ts'
import { installation, checkEnvironment } from './installation.ts'
import { type Mail } from './mail.ts'
import { remoteDelivery } from './zoho.ts'
import { createApp } from './app.ts'

checkEnvironment(process.env)
const delivery = remoteDelivery(process.env)
const db = database(undefined, delivery?.route)
await initialize(db)
if (process.argv.includes('--bootstrap')) {
  try {
    await bootstrap(db, process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD)
    console.log('Super Admin criado.')
  } finally {
    await db.end()
  }
} else {
  const check = process.argv.includes('--check')
  const setup = await installation(db, 'private/outbox', process.env.SIGNUP_HMAC_KEY, check)
  if (delivery) setup.delivery = delivery
  const app = await createApp(db, true, setup)
  if (check) {
    await app.ready()
    await app.close()
    await db.end()
    console.log('Banco e identidade da instalação conferidos. Workers parados.')
  } else {
    const url = await app.listen({
      host: process.env.HOST ?? '127.0.0.1',
      port: Number(process.env.PORT ?? 3000),
    })
    const sync = app.hasDecorator('runReceiver')
      ? app.getDecorator<() => Promise<void>>('runReceiver')
      : null
    const timer = sync
      ? setInterval(() => {
          void sync().catch(() => console.error('Conciliação B pendente.'))
        }, 15000)
      : undefined
    const stopMail = app.getDecorator<Mail>('mail').start()
    const platform = platformFromEnv()
    const stopBilling = platform
      ? startBilling(db, platform, platformPayerTag(setup.key))
      : undefined
    const google = googleFromEnv()
    const stop = google ? startCalendar(db, google, () => new Date()) : undefined
    console.log('Psique em', url)
    async function close() {
      clearInterval(timer)
      stopMail()
      stopBilling?.()
      stop?.()
      await app.close()
      await db.end()
    }
    process.once('SIGINT', close)
    process.once('SIGTERM', close)
  }
}
