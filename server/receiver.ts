import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { taxId } from '../contracts.ts'
import type { Platform } from './asaas.ts'
import { ownerWrite, requireOwner } from './owner-access.ts'
import type { Owner } from './portal-access.ts'

type Mode = Platform['mode']
export type ReceiverConfig = {
  mode: Mode
  master: Buffer
  http: typeof fetch
  webhook?: { origin: string; email: string }
}
export function receiverFromEnv(): ReceiverConfig | null {
  const { ASAAS_RECEIVER_ENV: mode, ASAAS_RECEIVER_ENCRYPTION_KEY: key } = process.env
  if (!mode && !key) return null
  if (
    (mode !== 'sandbox' && mode !== 'production') ||
    !key ||
    !/^[a-f0-9]{64}$/i.test(key) ||
    [
      process.env.GOOGLE_TOKEN_KEY,
      process.env.SIGNUP_HMAC_KEY,
      process.env.ASAAS_PLATFORM_KEY,
      process.env.ASAAS_PLATFORM_WEBHOOK_TOKEN,
      process.env.LOCAL_CHARGE_WEBHOOK_TOKEN,
    ].some((k) => k?.toLowerCase() === key.toLowerCase())
  )
    throw new Error('Revise o ambiente e a chave de proteção exclusiva dos recebimentos.')
  const { ASAAS_RECEIVER_ORIGIN: origin, ASAAS_RECEIVER_ALERT_EMAIL: email } = process.env
  if (!origin && !email) return { mode, master: Buffer.from(key, 'hex'), http: fetch }
  if (
    !origin ||
    !/^https:\/\/[a-z0-9.-]+$/.test(origin) ||
    new URL(origin).origin !== origin ||
    !email ||
    !z.email().safeParse(email).success
  )
    throw new Error('Revise a origem e o e-mail de alertas do Asaas B.')
  return { mode, master: Buffer.from(key, 'hex'), http: fetch, webhook: { origin, email } }
}

// A carteira autenticada identifica a conta. Nunca escolher o primeiro de vários resultados.
const wallets = z.object({
  hasMore: z.literal(false),
  totalCount: z.literal(1),
  offset: z.literal(0).optional(),
  data: z.tuple([
    z.object({
      id: z
        .string()
        .regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{18,78}[a-zA-Z0-9]$/)
        .transform((s) => s.toLowerCase()),
    }),
  ]),
})
const commercial = z.object({ cpfCnpj: taxId })
const apiKey = z
  .string()
  .min(32, 'Confira a chave de API.')
  .max(1024, 'Confira a chave de API.')
  .regex(/^[!-~]+$/, 'Confira a chave de API.')
const bundle = z.strictObject({ key: apiKey, hook: z.string().regex(/^[0-9a-f]{64}$/) })
const identity = z.strictObject({
  version: z.int().nonnegative(),
  mode: z.enum(['sandbox', 'production']),
})
const connect = identity.extend({ key: apiKey, document: taxId, consent: z.literal('dedicated') })
type Account = {
  wallet: string
  state: 'connected' | 'review' | 'revoked'
  holder_tag: string
  sealed: Buffer
  version: number
  checked_at: Date
}
const tag = (master: Buffer, value: string) =>
  createHmac('sha256', createHmac('sha256', master).update('psique/receiver/tag').digest())
    .update('psique/receiver/v1/' + value)
    .digest('hex')
const encryptionKey = (master: Buffer) =>
  createHmac('sha256', master).update('psique/receiver/seal').digest()
const context = (org: string, mode: Mode, wallet: string, version: number) =>
  Buffer.from(JSON.stringify(['receiver-v1', org, mode, wallet, version]))

function seal(master: Buffer, aad: Buffer, data: z.infer<typeof bundle>) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(master), iv)
  cipher.setAAD(aad)
  const content = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), content])
}
function unseal(master: Buffer, aad: Buffer, data: Buffer) {
  const cipher = createDecipheriv('aes-256-gcm', encryptionKey(master), data.subarray(0, 12))
  cipher.setAAD(aad)
  cipher.setAuthTag(data.subarray(12, 28))
  return bundle.parse(
    JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8')),
  )
}

async function verify(config: ReceiverConfig, platform: Platform, key: string) {
  const { mode, master, http } = config
  if (
    mode !== platform.mode ||
    !platform.walletForSeparation ||
    !key.startsWith(mode === 'production' ? '$aact_prod_' : '$aact_hmlg_')
  )
    throw new Error('Ambiente inválido')
  const base =
    mode === 'production' ? 'https://api.asaas.com/v3/' : 'https://api-sandbox.asaas.com/v3/'
  const read = async (path: string) => {
    const res = await http(base + path, {
      method: 'GET',
      headers: { access_token: key, 'User-Agent': 'Psique/1.0' },
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
    })
    if (!res.ok) throw new Error('Leitura indisponível')
    return res.json()
  }
  const platformWallet = wallets.parse(await platform.walletForSeparation(key)).data[0].id
  const wallet = wallets.parse(await read('wallets/')).data[0].id
  if (wallet === platformWallet) throw new Error('Conta não permitida')
  const holder = tag(
    master,
    'holder/' + commercial.parse(await read('myAccount/commercialInfo/')).cpfCnpj,
  )
  return { platformWallet, wallet, holder }
}

export function receiverRoutes(
  app: FastifyInstance,
  db: Pool,
  owner: Owner,
  clock: () => Date,
  config: ReceiverConfig | null,
  platform: Platform | null,
  simulation: boolean,
) {
  const path = '/api/receiver'
  const enabled = !!(
    config &&
    !simulation &&
    platform?.mode === config.mode &&
    platform.walletForSeparation
  )
  const mode = config?.mode ?? platform?.mode
  const current = 'SELECT * FROM receiver_accounts WHERE organization_id=$1 AND environment=$2'
  app.get(path, async (req, reply) => {
    const org = await owner(req, reply)
    if (!org) return
    z.strictObject({}).parse(req.query)
    return ownerWrite(db, org, req, async (tx) => {
      const row = mode ? (await tx.query<Account>(current, [org, mode])).rows[0] : undefined
      return {
        enabled,
        automation:
          enabled && config?.webhook && row?.state === 'connected'
            ? (
                await tx.query(
                  'SELECT FROM receiver_hooks WHERE organization_id=$1 AND environment=$2 AND provisioned=$3',
                  [org, mode, row.version],
                )
              ).rowCount
              ? 'ready'
              : 'setup'
            : null,
        mode: mode ?? null,
        version: row?.version ?? 0,
        state: row?.state ?? 'absent',
        suffix: row?.wallet.slice(-6),
        checked: row?.checked_at,
      }
    })
  })
  const limits = { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }
  for (const action of ['connect', 'rotate', 'verify', 'revoke'] as const) {
    app.post(path + '/' + action, limits, async (req, reply) => {
      const org = await owner(req, reply)
      if (!org) return
      z.strictObject({}).parse(req.query)
      if (!mode || (!enabled && action !== 'revoke'))
        return reply.code(503).send({ message: 'Conexão Asaas indisponível.' })
      const input = (action === 'connect' || action === 'rotate' ? connect : identity).parse(
        req.body,
      )
      try {
        const outcome = await ownerWrite(db, org, req, async (tx, actor) => {
          const row = (await tx.query<Account>(current + ' FOR UPDATE', [org, mode])).rows[0]
          const active = row && row.state !== 'revoked'
          if (
            input.mode !== mode ||
            input.version !== (row?.version ?? 0) ||
            (action === 'connect' ? active : !active)
          )
            return 'conflict'
          const version = input.version + 1
          const audit = async (ok: boolean, keys?: z.infer<typeof bundle>) => {
            await tx.query(
              `INSERT INTO receiver_log(organization_id,environment,actor,recorded_at,action,outcome,version,credential_tag,hook_tag)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
              [
                org,
                mode,
                actor.id,
                clock(),
                action,
                ok ? 'accepted' : 'refused',
                ok && action !== 'verify' ? version : input.version,
                keys ? tag(config!.master, 'secret/' + keys.key) : null,
                keys ? tag(config!.master, 'secret/' + keys.hook) : null,
              ],
            )
          }
          if (action === 'revoke') {
            await tx.query(
              "UPDATE receiver_accounts SET state='revoked',sealed=NULL,version=$3,checked_at=$4 WHERE organization_id=$1 AND environment=$2",
              [org, mode, version, clock()],
            )
            await audit(true)
            return 'ok'
          }
          const refuse = async () => {
            if (action === 'verify')
              await tx.query(
                "UPDATE receiver_accounts SET state='review',checked_at=$3 WHERE organization_id=$1 AND environment=$2",
                [org, mode, clock()],
              )
            await audit(false)
            return 'refused'
          }
          if (!config || !platform) return refuse()
          const master = config.master
          let keys: z.infer<typeof bundle>, proof: Awaited<ReturnType<typeof verify>>
          try {
            keys =
              'key' in input
                ? { key: apiKey.parse(input.key), hook: randomBytes(32).toString('hex') }
                : unseal(master, context(org, mode, row.wallet, row.version), row.sealed)
            proof = await verify(config, platform, keys.key)
          } catch {
            return refuse()
          }
          if (
            ('document' in input && tag(master, 'holder/' + input.document) !== proof.holder) ||
            (row && (row.wallet !== proof.wallet || row.holder_tag !== proof.holder))
          )
            return refuse()
          // Serializar somente o registro da identidade remota, após as leituras.
          await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('psique/receivers',0))")
          // O prazo da sessão pode vencer durante a consulta remota.
          await requireOwner(tx, org, req)
          const check = tag(master, 'master/' + mode)
          const pinned = (
            await tx.query('SELECT * FROM receiver_platforms WHERE environment=$1', [mode])
          ).rows[0]
          if (pinned && (pinned.wallet !== proof.platformWallet || pinned.key_check !== check))
            return refuse()
          if (
            (
              await tx.query(
                'SELECT FROM receiver_accounts WHERE environment=$1 AND (wallet=$2 OR (wallet=$3 AND organization_id<>$4))',
                [mode, proof.platformWallet, proof.wallet, org],
              )
            ).rowCount
          )
            return refuse()
          if (action === 'verify') {
            await tx.query(
              "UPDATE receiver_accounts SET state='connected',checked_at=$3 WHERE organization_id=$1 AND environment=$2",
              [org, mode, clock()],
            )
            await audit(true)
            return 'ok'
          }
          if (
            (
              await tx.query('SELECT FROM receiver_log WHERE credential_tag=$1', [
                tag(master, 'secret/' + keys.key),
              ])
            ).rowCount
          )
            return refuse()
          if (!pinned)
            await tx.query('INSERT INTO receiver_platforms VALUES($1,$2,$3)', [
              mode,
              proof.platformWallet,
              check,
            ])
          const sealed = seal(master, context(org, mode, proof.wallet, version), keys)
          await tx.query(
            `INSERT INTO receiver_accounts(organization_id,environment,wallet,holder_tag,version,state,sealed,checked_at)
      VALUES($1,$2,$3,$4,$5,'connected',$6,$7)
      ON CONFLICT(organization_id,environment) DO UPDATE SET version=excluded.version,state='connected',sealed=excluded.sealed,checked_at=excluded.checked_at`,
            [org, mode, proof.wallet, proof.holder, version, sealed, clock()],
          )
          await audit(true, keys)
          return 'ok'
        })
        if (outcome === 'conflict')
          return reply
            .code(409)
            .send({ message: 'A conexão mudou. Atualize a página antes de continuar.' })
        if (outcome === 'refused')
          return reply
            .code(422)
            .send({
              message:
                'Não foi possível verificar a conta. Confira documento, ambiente, chave dedicada e permissões.',
            })
        return { saved: true }
      } catch (e) {
        if ((e as { statusCode?: number }).statusCode === 403)
          return reply.code(403).send({ message: 'Acesso revogado.' })
        return reply
          .code(503)
          .send({ message: 'Conexão indisponível. Confira a situação antes de repetir.' })
      }
    })
  }
}

export type Receiving = { config: ReceiverConfig; platform: Platform }

// Recusa inequívoca de criação, não uma autorização para repetir POST.
// A referência ainda precisa ser consultada de forma completa pelo chamador.
export class ReceiverValidationRefusal extends Error {}
const validationRefusal = z.object({
  errors: z
    .array(
      z.object({
        code: z.enum([
          'invalid_value',
          'invalid_dueDate',
          'invalid_billingType',
          'invalid_cpfCnpj',
          'invalid_name',
        ]),
      }),
    )
    .nonempty(),
})
export function payerTag(master: Buffer, reference: string, name: string, document: string) {
  return tag(
    master,
    'payer/' + JSON.stringify([reference, name.trim().normalize('NFC').toUpperCase(), document]),
  )
}

// O documento normalizado só existe durante a autorização; a tag não é publicada.
export function payerIdentityTag(
  master: Buffer,
  org: string,
  environment: Mode,
  wallet: string,
  document: string,
) {
  return tag(master, 'payer-identity/v1/' + JSON.stringify([org, environment, wallet, document]))
}

// Autenticação da fila não usa a credencial da plataforma nem faz chamadas externas.
export function authenticHook(config: ReceiverConfig, org: string, row: Account, token: string) {
  try {
    const secret = unseal(
      config.master,
      context(org, config.mode, row.wallet, row.version),
      row.sealed,
    ).hook
    return timingSafeEqual(
      Buffer.from(tag(config.master, secret)),
      Buffer.from(tag(config.master, token)),
    )
  } catch {
    return false
  }
}

export async function receiverClient(
  tx: Pool | PoolClient,
  { config, platform }: Receiving,
  org: string,
  wallet: string,
  version?: number,
  lock = true,
) {
  const { mode, master } = config
  const account = (
    await tx.query<Account>(
      `SELECT * FROM receiver_accounts WHERE organization_id=$1 AND environment=$2 AND wallet=$3 AND state='connected'` +
        (lock ? ' FOR SHARE' : ''),
      [org, mode, wallet],
    )
  ).rows[0]
  if (!account || (version !== undefined && version !== account.version))
    throw new Error('Conta indisponível')
  const keys = unseal(master, context(org, mode, wallet, account.version), account.sealed)
  const proof = await verify(config, platform, keys.key)
  if (
    proof.wallet !== wallet ||
    proof.holder !== account.holder_tag ||
    !(
      await tx.query(
        `SELECT FROM receiver_platforms WHERE environment=$1 AND wallet=$2 AND key_check=$3`,
        [mode, proof.platformWallet, tag(master, 'master/' + mode)],
      )
    ).rowCount
  )
    throw new Error('Identidade não confirmada')
  const base =
    mode === 'production' ? 'https://api.asaas.com/v3/' : 'https://api-sandbox.asaas.com/v3/'
  const request = async (path: string, method = 'GET', body?: object): Promise<unknown> => {
    if (!/^(customers|payments|webhooks)([/?]|$)/.test(path) || path.includes('..'))
      throw new Error('Recurso indisponível')
    const res = await config.http(base + path, {
      method,
      headers: {
        access_token: keys.key,
        'User-Agent': 'Psique/1.0',
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
    if (res.status === 400 && method === 'POST' && (path === 'customers' || path === 'payments')) {
      const data = await res.json().catch(() => null)
      if (validationRefusal.safeParse(data).success) throw new ReceiverValidationRefusal()
    }
    if (!res.ok) throw new Error('Operação não confirmada')
    return res.json()
  }
  return { request, hook: keys.hook, version: account.version }
}
export type ReceiverClient = Awaited<ReturnType<typeof receiverClient>>
