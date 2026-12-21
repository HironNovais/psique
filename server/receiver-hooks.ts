import { z } from 'zod'
import type { Pool, PoolClient } from 'pg'
import type { FastifyInstance } from 'fastify'
import { requireOwner, ownerWrite, transaction } from './owner-access.ts'
import type { Owner } from './portal-access.ts'
import { authenticHook, receiverClient, type Receiving, type ReceiverClient } from './receiver.ts'
import { paymentId } from './asaas.ts'
import { list } from './receiver-invoice.ts'

const prefix = '/api/webhooks/asaas/receiver/'
export const receiverHook = prefix + ':route'
const events = [
  'CREATED',
  'UPDATED',
  'RECEIVED',
  'CONFIRMED',
  'OVERDUE',
  'DELETED',
  'RESTORED',
  'REFUNDED',
  'REFUND_IN_PROGRESS',
  'PARTIALLY_REFUNDED',
  'REFUND_DENIED',
  'CHARGEBACK_REQUESTED',
  'CHARGEBACK_DISPUTE',
  'AWAITING_CHARGEBACK_REVERSAL',
  'CREDIT_CARD_CAPTURE_REFUSED',
  'AWAITING_RISK_ANALYSIS',
  'REPROVED_BY_RISK_ANALYSIS',
  'RECEIVED_IN_CASH_UNDONE',
  'BANK_SLIP_CANCELLED',
].map((s) => 'PAYMENT_' + s)
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const incoming = z.object({
  id: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[!-~]+$/),
  event: z.enum(events),
  payment: z.object({ id: paymentId, externalReference: z.string().nullish() }),
})
const hook = z.object({ id, name: z.string(), url: z.string() })
const active = hook.extend({
  hasAuthToken: z.literal(true),
  enabled: z.literal(true),
  interrupted: z.literal(false),
  apiVersion: z.literal(3),
  events: z.array(z.string()),
  sendType: z.literal('SEQUENTIALLY'),
})

async function verifiedHook(client: ReceiverClient, target: string, url: string, name: string) {
  const verified = active.parse(await client.request('webhooks/' + id.parse(target)))
  return (
    verified.id === target &&
    verified.url === url &&
    verified.name === name &&
    events.length === verified.events.length &&
    events.every((e) => verified.events.includes(e))
  )
}
export async function requireHook(
  tx: PoolClient,
  b: Receiving,
  org: string,
  client: ReceiverClient,
) {
  const row = (
    await tx.query(
      'SELECT route,remote_id FROM receiver_hooks WHERE organization_id=$1 AND environment=$2 AND provisioned=$3',
      [org, b.config.mode, client.version],
    )
  ).rows[0]
  if (
    !row ||
    !b.config.webhook ||
    !(await verifiedHook(
      client,
      row.remote_id,
      b.config.webhook.origin + prefix + row.route,
      'Psique B ' + row.route,
    ))
  )
    throw new Error('Confira o webhook do consultório')
}
export function hookRoutes(
  app: FastifyInstance,
  db: Pool,
  owner: Owner,
  b: Receiving,
  clock: () => Date,
) {
  const { mode, webhook } = b.config
  app.post(
    '/api/receiver/webhook',
    { config: { rateLimit: { max: 8, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const org = await owner(req, reply)
      if (!org) return
      const input = z
        .strictObject({ version: z.int().positive(), mode: z.literal(mode) })
        .parse(req.body)
      const failed = () =>
        reply
          .code(409)
          .send({ message: 'Webhook não confirmado. Confira a conta e concilie a configuração.' })
      if (!webhook) return failed()
      const reservation = await ownerWrite(db, org, req, async (tx, actor) => {
        const active = (
          await tx.query(
            "SELECT wallet FROM receiver_accounts WHERE organization_id=$1 AND environment=$2 AND version=$3 AND state='connected'",
            [org, mode, input.version],
          )
        ).rows[0]
        if (!active) return null
        try {
          await receiverClient(tx, b, org, active.wallet, input.version)
        } catch {
          return null
        }
        const row = (
          await tx.query(
            `INSERT INTO receiver_hooks(organization_id,environment,wallet,actor,reserved_at)
 SELECT organization_id,environment,wallet,$4,$5 FROM receiver_accounts WHERE organization_id=$1 AND environment=$2 AND version=$3 AND state='connected'
 ON CONFLICT DO NOTHING RETURNING route`,
            [org, mode, input.version, actor.id, clock()],
          )
        ).rows[0]
        return !!row
      })
      if (reservation === null) return failed()
      try {
        const ok = await ownerWrite(db, org, req, async (tx) => {
          const r = (
            await tx.query(
              'SELECT * FROM receiver_hooks WHERE organization_id=$1 AND environment=$2 FOR UPDATE',
              [org, mode],
            )
          ).rows[0]
          if (!r) return false
          const client = await receiverClient(tx, b, org, r.wallet, input.version)
          const url = webhook.origin + prefix + r.route
          const name = 'Psique B ' + r.route
          const lookup = async () =>
            (await list(client, 'webhooks'))
              .map((h) => hook.parse(h))
              .filter((h) => h.url === url || h.name === name)
          let matches = await lookup()
          let remote = r.remote_id
          const settings = {
            name,
            url,
            email: webhook.email,
            enabled: true,
            interrupted: false,
            apiVersion: 3,
            sendType: 'SEQUENTIALLY',
            authToken: client.hook,
            events,
          }
          await requireOwner(tx, org, req)
          if (!matches.length && reservation && !remote) {
            const created = hook.parse(await client.request('webhooks', 'POST', settings))
            if (created.url !== url || created.name !== name) return false
            remote = created.id
            matches = await lookup()
          }
          if (
            matches.length !== 1 ||
            matches[0].url !== url ||
            matches[0].name !== name ||
            (remote && matches[0].id !== remote)
          )
            return false
          const target = matches[0].id
          // O GET nunca comprova o valor do segredo. Repor no mesmo destino
          // reservado após rotação ou resposta perdida, sem novo POST.
          if (!reservation && r.provisioned !== input.version) {
            await requireOwner(tx, org, req)
            await client.request('webhooks/' + target, 'PUT', settings)
          }
          if (!(await verifiedHook(client, target, url, name))) return false
          await tx.query(
            'UPDATE receiver_hooks SET remote_id=$3,provisioned=$4 WHERE organization_id=$1 AND environment=$2',
            [org, mode, target, input.version],
          )
          return true
        })
        return ok ? { saved: true } : failed()
      } catch {
        return failed()
      }
    },
  )

  // Persistir somente o sinal. A leitura autenticada pelo worker tem a
  // palavra final sobre o pagamento, inclusive para eventos fora de ordem.
  app.post(receiverHook, { bodyLimit: 65536 }, async (req, reply) => {
    const token = req.headers['asaas-access-token']
    const parsed = z.object({ route: z.uuid() }).safeParse(req.params)
    const unauthorized = () => reply.code(401).send({ message: 'Não autorizado.' })
    if (!parsed.success || typeof token !== 'string' || token.length !== 64) return unauthorized()
    const result = await transaction(db, async (tx) => {
      const row = (
        await tx.query(
          `SELECT a.* FROM receiver_hooks h JOIN receiver_accounts a USING(organization_id,environment,wallet)
 WHERE h.route=$1 AND h.environment=$2 AND a.state='connected' AND h.provisioned=a.version FOR SHARE OF a`,
          [parsed.data.route, mode],
        )
      ).rows[0]
      if (!row || !authenticHook(b.config, row.organization_id, row, token)) return false
      const event = incoming.safeParse(req.body)
      if (!event.success) return true
      const { id, event: kind, payment } = event.data
      const keys = [row.organization_id, mode, row.wallet]
      const item = (
        await tx.query(
          `SELECT o.charge_id FROM receiver_orders o JOIN patient_charges c ON c.id=o.charge_id AND c.psychologist_id=o.organization_id
 WHERE o.organization_id=$1 AND o.environment=$2 AND o.wallet=$3 AND o.issuing_at IS NOT NULL
 AND (o.payment_id=$4 OR (o.payment_id IS NULL AND c.reference=$5)) FOR UPDATE OF o`,
          [...keys, payment.id, payment.externalReference],
        )
      ).rows[0]
      if (item) {
        const saved = await tx.query(
          'INSERT INTO receiver_events VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING',
          [...keys, id, item.charge_id, kind, clock()],
        )
        if (saved.rowCount)
          await tx.query(
            "UPDATE receiver_orders SET retry_at='-infinity' WHERE organization_id=$1 AND charge_id=$2",
            [row.organization_id, item.charge_id],
          )
      }
      return true
    })
    return result ? { received: true } : unauthorized()
  })
}
