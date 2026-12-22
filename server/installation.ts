import { platformPayerTag } from './platform-payer.ts'
import { createHmac } from 'node:crypto'
import type { Pool } from 'pg'
import { localSetup } from './mail.ts'
import { signupTag } from './signup.ts'

export function checkEnvironment(env: NodeJS.ProcessEnv) {
  const complete = (...keys: string[]) => keys.every((k) => !env[k]) || keys.every((k) => env[k])
  if (
    !complete(
      'GOOGLE_CLIENT_ID',
      'GOOGLE_CLIENT_SECRET',
      'GOOGLE_REDIRECT_URI',
      'GOOGLE_TOKEN_KEY',
    ) ||
    !complete('ASAAS_PLATFORM_ENV', 'ASAAS_PLATFORM_KEY', 'ASAAS_PLATFORM_WEBHOOK_TOKEN') ||
    ((env.ASAAS_PLATFORM_CHECKOUT_RETURN || env.ASAAS_PLATFORM_DIRECT_PIX) &&
      !env.ASAAS_PLATFORM_ENV) ||
    !['true', 'false'].includes(env.ASAAS_PLATFORM_DIRECT_PIX || 'false') ||
    ((env.ASAAS_RECEIVER_ORIGIN || env.ASAAS_RECEIVER_ALERT_EMAIL) && !env.ASAAS_RECEIVER_ENV) ||
    (env.ASAAS_RECEIVER_ENV && env.ASAAS_PLATFORM_ENV !== env.ASAAS_RECEIVER_ENV) ||
    (env.LOCAL_CHARGE_SIMULATION === 'true' &&
      (env.ASAAS_PLATFORM_ENV === 'production' || env.ASAAS_RECEIVER_ENV)) ||
    (env.SIGNUP_HMAC_KEY &&
      env.GOOGLE_TOKEN_KEY?.toLowerCase() === env.SIGNUP_HMAC_KEY.toLowerCase())
  )
    throw new Error('Configuração de integração incompleta ou incompatível.')
  if (
    !['true', 'false'].includes(env.COOKIE_SECURE ?? 'false') ||
    (env.COOKIE_SECURE !== 'true' &&
      (env.ASAAS_PLATFORM_ENV === 'production' ||
        env.GOOGLE_REDIRECT_URI?.startsWith('https:') ||
        env.MAIL_ORIGIN ||
        env.ASAAS_PLATFORM_CHECKOUT_RETURN ||
        env.ASAAS_RECEIVER_ORIGIN))
  )
    throw new Error('Use COOKIE_SECURE=true com HTTPS.')
}

// Uma restauração nunca deve produzir uma nova identidade para uma fila existente.
export async function installation(db: Pool, dir: string, configured?: string, checkOnly = false) {
  const {
    rows: [saved],
  } =
    await db.query(`SELECT (SELECT fingerprint FROM signup_key) AS signup, (SELECT fingerprint FROM platform_payer_key) AS payer,
   EXISTS(SELECT FROM mail_identity) OR EXISTS(SELECT FROM mail_outbox) AS existing`)
  try {
    const setup = await localSetup(
      dir,
      !checkOnly && !saved.existing && !saved.signup && !saved.payer,
    )
    const signup = signupTag(setup.key, configured)('psique/signup/version/1')
    if (saved.signup && saved.signup !== signup) throw new Error()
    if (saved.payer && saved.payer !== platformPayerTag(setup.key)('installation-v1'))
      throw new Error()
    const fingerprint = createHmac('sha256', setup.key)
      .update('psique/mail/installation/v1')
      .digest('hex')
    if (!checkOnly)
      await db.query('INSERT INTO mail_identity(fingerprint) VALUES($1) ON CONFLICT DO NOTHING', [
        fingerprint,
      ])
    if (!(await db.query('SELECT FROM mail_identity WHERE fingerprint=$1', [fingerprint])).rowCount)
      throw new Error()
    return setup
  } catch {
    throw new Error(
      'Identidade da instalação não confirmada. Confira backup do banco, .mail-key, permissões e SIGNUP_HMAC_KEY.',
    )
  }
}
