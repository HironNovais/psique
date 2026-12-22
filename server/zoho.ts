import { createHmac } from 'node:crypto'
import { createTransport } from 'nodemailer'
import type { SMTPTransportOptions } from 'nodemailer/lib/smtp-transport'
import { z } from 'zod'
import { NotPublished, type Delivery, type Letter } from './mail.ts'

// Hosts publicados para POST /v1.1/email. Não derivar destino de Host ou de URL informada.
const regions = new Map(
  Object.entries({
    us: 'zoho.com',
    eu: 'zoho.eu',
    au: 'zoho.com.au',
    in: 'zoho.in',
    jp: 'zoho.jp',
    ca: 'zohocloud.ca',
    ae: 'zoho.ae',
    sg: 'zoho.sg',
    uk: 'zoho.uk',
    sa: 'zoho.sa',
  }),
)
const paths = {
  account_notice: '/painel/assinatura',
  session_reminder: '/portal/sessoes',
  patient_charge: '/portal/financeiro',
  signup: '/cadastro/confirmar#',
  team_invite: '/equipe/aceitar#',
  account_reset: '/redefinir#',
  account_email_change: '/confirmar-email#',
  patient_invite: '/portal/ativar#',
  patient_reset: '/portal/redefinir#',
}
const address = (s: string) =>
  s.length <= 254 && /^[!-~]+$/.test(s) && z.email().safeParse(s).success
const opaque = z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/)
const receipt = z.object({
  data: z.tuple([
    z.object({
      code: z.literal('EM_104'),
      message: z.literal('OK'),
      additional_info: z
        .array(
          z.object({
            to: z.object({ email_address: z.object({ address: z.string().optional() }) }),
          }),
        )
        .optional(),
    }),
  ]),
  message: z.literal('OK'),
  request_id: opaque.optional(),
})
const duplicate = z.object({
  code: z.literal('TM_7001'),
  details: z.tuple([z.object({ code: z.literal('SM_158') })]),
  request_id: opaque.optional(),
})
function content(id: string, l: Letter, origin: string, from: string) {
  const path = paths[l.type]
  if (
    !z.uuid().safeParse(id).success ||
    !address(l.email) ||
    l.simulation ||
    !/^[^\p{Cc}\p{Zl}\p{Zp}]{1,140}$/u.test(l.subject) ||
    /(\p{Cc}|https?:|www\.)/iu.test(l.text) ||
    !(path.endsWith('#')
      ? l.path.startsWith(path) && /^[a-f0-9]{64}$/.test(l.path.slice(path.length))
      : l.path === path)
  )
    throw new NotPublished(false)
  return { from, to: l.email, subject: l.subject, text: l.text + '\n\n' + origin + l.path }
}
type Message = ReturnType<typeof content> & {
  date: Date
  messageId: string
  headers?: Record<string, string>
}
export async function sendSmtp(
  options: SMTPTransportOptions,
  message: Message,
): Promise<{ accepted: string[]; rejected: string[]; response: string }> {
  const client = createTransport(options)
  try {
    return await client.sendMail({ ...message, signal: AbortSignal.timeout(15000) })
  } finally {
    client.close()
  }
}
type Clients = { request?: typeof fetch; smtp?: typeof sendSmtp }
function invalid(): never {
  throw new Error(
    'Configuração de e-mail incompleta ou incompatível. Confira o transporte e as variáveis do servidor.',
  )
}
function smtpRefusal(e: unknown) {
  // Um erro CONN/ESOCKET também pode ocorrer após DATA. Só repetir negativas comprovadas.
  const { code, command, responseCode, timeoutType: reason } = (e ?? {}) as Record<string, unknown>
  if (
    typeof responseCode === 'number' &&
    responseCode >= 400 &&
    responseCode < 600 &&
    typeof command === 'string' &&
    /^(?:DATA|MAIL FROM|RCPT TO|AUTH(?: .*)?)$/.test(command)
  )
    throw new NotPublished(responseCode < 500)
  if (
    code === 'EDNS' ||
    code === 'ETLS' ||
    code === 'EAUTH' ||
    reason === 'CONNECT_TIMEOUT' ||
    reason === 'GREETING_TIMEOUT' ||
    reason === 'UPGRADE_TIMEOUT'
  )
    throw new NotPublished()
  throw new Error('Resultado SMTP incerto.')
}
export function remoteDelivery(
  env: NodeJS.ProcessEnv,
  clients: Clients = {},
): Delivery | undefined {
  const mode = env.MAIL_TRANSPORT || 'local'
  const {
    MAIL_FROM: from,
    MAIL_ORIGIN: origin,
    ZOHO_REGION: region,
    ZOHO_SEND_KEY: key,
    ZOHO_SMTP_HOST: host,
    ZOHO_SMTP_PORT: port,
    ZOHO_SMTP_PASSWORD: password,
  } = env
  if (mode === 'local') {
    if ([from, origin, region, key, host, port, password].some(Boolean)) invalid()
    return
  }
  if (
    !from ||
    !address(from) ||
    !origin ||
    !/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(origin) ||
    env.LOCAL_CHARGE_SIMULATION === 'true' ||
    env.NODE_TLS_REJECT_UNAUTHORIZED === '0'
  )
    invalid()
  // A rotação de credenciais também separa as filas. Nunca migrar uma tentativa para outro agente.
  function route(secret: string) {
    if (!/^[!-~]{12,1024}$/.test(secret)) invalid()
    return createHmac('sha256', secret)
      .update(JSON.stringify(['psique/mail/v1', mode, origin, from, region, host, port]))
      .digest('hex')
  }
  if (mode === 'zeptomail') {
    const domain = regions.get(region ?? '')
    if (!domain || !key || host || port || password || key.startsWith('Zoho-enczapikey')) invalid()
    const request = clients.request ?? fetch
    return {
      channel: mode,
      route: route(key),
      idempotent: true,
      async publish(id, letter) {
        const m = content(id, letter, origin, from)
        try {
          const result = await request('https://cpaas.' + domain + '/v1.1/email', {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(12000),
            headers: {
              Authorization: 'Zoho-enczapikey ' + key,
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({
              from: { address: from },
              to: [{ email_address: { address: m.to } }],
              subject: m.subject,
              textbody: m.text,
              track_opens: false,
              track_clicks: false,
              idempotency_key: id,
              client_reference: id,
            }),
          })
          if (result.redirected) throw new Error()
          if (result.status === 401 || result.status === 403) throw new NotPublished(false)
          if (result.status === 429) {
            const raw = result.headers.get('retry-after') ?? ''
            const after = /^[0-9]+$/.test(raw)
              ? Number(raw)
              : Math.ceil((Date.parse(raw) - Date.now()) / 1000)
            throw new NotPublished(true, after > 0 ? after : 60)
          }
          const data: unknown = await result.json()
          if (result.status === 201) {
            const r = receipt.parse(data)
            if (
              'error' in (data as object) ||
              r.data[0].additional_info?.some(
                (item) =>
                  item.to.email_address.address !== undefined &&
                  item.to.email_address.address !== m.to,
              )
            )
              throw new Error()
            return { requestId: r.request_id }
          }
          if (result.status >= 400 && result.status < 500) {
            const r = duplicate.safeParse(data)
            if (r.success) return { requestId: r.data.request_id, duplicate: true }
          }
          throw new Error()
        } catch (e) {
          if (e instanceof NotPublished) throw e
          throw new Error('Resultado REST incerto.')
        }
      },
    }
  }
  const cpaas = mode === 'zeptomail-smtp'
  if (
    (!cpaas && mode !== 'zoho-smtp') ||
    region ||
    key ||
    !host ||
    !password ||
    !(cpaas
      ? host === 'smtp.zeptomail.com'
      : ['smtp.zoho.com', 'smtppro.zoho.com'].includes(host)) ||
    (port !== '465' && port !== '587')
  )
    invalid()
  const smtp = clients.smtp ?? sendSmtp
  const options: SMTPTransportOptions = {
    host,
    port: Number(port),
    secure: port === '465',
    requireTLS: port === '587',
    tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true, servername: host },
    name: new URL(origin).hostname,
    auth: { user: cpaas ? 'emailapikey' : from, pass: password },
    forceAuth: true,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    dnsTimeout: 4000,
    socketTimeout: 10000,
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
    debug: false,
  }
  return {
    channel: mode,
    route: route(password),
    idempotent: cpaas ? true : undefined,
    async publish(id, letter) {
      const m = content(id, letter, origin, from)
      try {
        const result = await smtp(options, {
          ...m,
          date: letter.created_at,
          messageId: '<' + id + '@' + from.split('@')[1] + '>',
          headers: cpaas ? { 'x-tm-idempotency-key': id } : undefined,
        })
        if (
          result.accepted.length !== 1 ||
          result.accepted[0] !== m.to ||
          result.rejected.length ||
          !/^250[ -]/.test(result.response)
        )
          throw new Error()
      } catch (e) {
        smtpRefusal(e)
      }
    },
  }
}
