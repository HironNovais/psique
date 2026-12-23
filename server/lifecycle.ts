import {ownerFinancialWrite,lockFinancial} from './platform-lock.ts'
import type { PayerTag } from './platform-payer.ts'
import { z } from 'zod'
import type { Pool, PoolClient } from 'pg'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Profile } from '../contracts.ts'
import { transaction } from './owner-access.ts'
import { tokenHash } from './auth.ts'
import { invoiceMethodMatches, type Platform } from './asaas.ts'
import { reconcile } from './billing.ts'
import { finishStop } from './termination.ts'
import { refundObservation } from './platform-invoice-policy.ts'

export const paidUntil =
  '(SELECT max(until_day) FROM platform_periods p WHERE p.reference=s.reference)'
export const balance = `(SELECT coalesce(sum(cents),0)::bigint FROM platform_invoices i WHERE i.subscription_id=s.subscription_id AND i.financial_verified AND i.status IN ('PENDING','OVERDUE') AND i.due<=coalesce(x.cutoff,$4::date))`
export const renewable = `(s.environment=$3 AND (s.phase='rejected' OR
 (x.state='stopped' AND NOT s.failed AND
 ((x.kind='checkout' AND s.phase='confirming' AND c.state IN ('CANCELED','EXPIRED')) OR
  (x.kind='subscription' AND s.status IN ('INACTIVE','EXPIRED') AND coalesce(${paidUntil},'-infinity')<=
    least($4::date,($5::timestamptz AT TIME ZONE s.billing_zone)::date))))))`
export const stopJoin =
  ' LEFT JOIN platform_stops x ON x.reference=s.reference LEFT JOIN platform_checkouts c ON c.reference=s.reference '
const limits = { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }
const input = z.strictObject({
  ticket: z.uuid(),
  kind: z.enum(['checkout', 'subscription']),
  cutoff: z.iso.date(),
  until: z.iso.date().nullable(),
  balance: z.int().nonnegative(),
  consent: z.literal('stop-v1'),
})
const review = z.strictObject({
  ticket: z.uuid(),
  reason: z.string().trim().min(8, 'Descreva a conferência.').max(240),
  decision: z.enum(['recheck', 'verified_terminal']),
})
const conflict = (reply: FastifyReply) =>
  reply
    .code(409)
    .send({ message: 'Confira a situação atual, as faturas e a data de encerramento.' })

// O reenvio do aceite original nunca substitui uma contratação anterior.
// O lock financeiro precede esta prova. Só a assinatura antiga fica
// bloqueada durante o GET; a agenda usa outro domínio de sincronização.
type RetirementProof = { reference: string | null }
export async function inspectRetirement(
  tx: PoolClient,
  org: string,
  provider: Platform,
  day: string,
  previous: string | undefined,
  now: Date,
): Promise<RetirementProof | false | 'unavailable'> {
  const current = (
    await tx.query(
      'SELECT reference FROM platform_subscriptions WHERE psychologist_id=$1 AND retired_at IS NULL FOR UPDATE',
      [org],
    )
  ).rows[0]
  if (!current) return previous ? false : { reference: null }
  if (!previous) return false
  const old = (
    await tx.query(
      `SELECT s.reference,s.phase,s.ticket,s.customer_id,s.subscription_id,c.checkout_id,o.method,s.cents
 FROM platform_subscriptions s ${stopJoin} LEFT JOIN platform_orders o ON o.reference=s.reference
 WHERE s.psychologist_id=$1 AND s.ticket=$2 AND s.retired_at IS NULL AND ${renewable}`,
      [org, previous, provider.mode, day, now],
    )
  ).rows[0]
  if (!old) return false
  if (old.phase === 'confirming') {
    if (!old.checkout_id) return false
    const payments = await provider.checkoutPayments(old.checkout_id).catch(() => undefined)
    if (!payments) return 'unavailable'
    if (payments.length) return false
  }
  if (old.phase === 'linked') {
    const remote = await provider.get(old.subscription_id).catch(() => undefined)
    if (!remote) return 'unavailable'
    if (
      remote.value !== old.cents ||
      remote.cycle !== 'MONTHLY' ||
      (old.method && remote.billingType !== old.method) ||
      ((old.method !== 'CREDIT_CARD' || remote.externalReference != null) &&
        remote.externalReference !== old.reference) ||
      remote.id !== old.subscription_id ||
      remote.customer !== old.customer_id ||
      !['INACTIVE', 'EXPIRED'].includes(remote.status) ||
      remote.deleted
    )
      return false
    // Se o extrato mudou, atualizar antes de solicitar outro aceite.
    const known = (
      await tx.query(
        'SELECT payment_id,status,cents,due::text,refunded_cents,refund_pending FROM platform_invoices WHERE subscription_id=$1 AND psychologist_id=$2',
        [old.subscription_id, org],
      )
    ).rows
    const items = await provider.invoices(old.subscription_id).catch(() => undefined)
    if (!items) return 'unavailable'
    if (
      new Set(items.map(i=>i.id)).size !== items.length ||
      items.some(
        (i) =>
          i.subscription !== old.subscription_id ||
          i.customer !== old.customer_id ||
          (old.method && !invoiceMethodMatches(old.method, i)) ||
          (i.checkoutSession && i.checkoutSession !== old.checkout_id) ||
          !known.some(
            (k) => {
              if (k.payment_id !== i.id) return false
              const observation = refundObservation(i,k)
              return !observation.invalid &&
              k.due === (i.originalDueDate ?? i.dueDate) &&
              k.cents === i.value &&
              k.status === observation.state && k.refunded_cents === observation.done &&
              k.refund_pending === observation.pending
            },
          ),
      ) ||
      known.some((k) => k.status !== 'DELETED' && !items.some((i) => i.id === k.payment_id))
    )
      return false
  }
  return { reference: old.reference }
}

// Só apos revalidar a sessão, o consultório, o preço e o dia. A prova e a
// mudança estão na mesma transação com exclusão financeira e da assinatura.
export async function retire(tx: PoolClient, org: string, proof: RetirementProof, actor: string) {
  if (!proof.reference) return true
  const result = await tx.query(
    'UPDATE platform_subscriptions SET retired_at=now() WHERE reference=$1 AND psychologist_id=$2 AND retired_at IS NULL',
    [proof.reference, org],
  )
  if (!result.rowCount) return false
  await tx.query("INSERT INTO platform_audit(reference,actor,action) VALUES($1,$2,'replaced')", [
    proof.reference, actor,
  ])
  return true
}

export function lifecycleRoutes(
  app: FastifyInstance,
  db: Pool,
  provider: Platform | null,
  authorize: (
    req: FastifyRequest,
    reply: FastifyReply,
    permission: 'admin' | 'owner',
  ) => Promise<Profile | undefined>,
  clock: () => Date,
  today: () => string,
  payerTag?: PayerTag,
) {
  app.post('/api/subscription/cancel', limits, async (req, reply) => {
    const user = await authorize(req, reply, 'owner')
    if (!user?.organization_id) return
    if (!provider) return reply.code(503).send({ message: 'Integração indisponível.' })
    const org = user.organization_id
    const data = input.parse(req.body)
    z.strictObject({}).parse(req.query)
    const saved = await ownerFinancialWrite(db, org, req, async (tx, actor) => {
      await tx.query(
        'SELECT reference FROM platform_subscriptions WHERE psychologist_id=$1 AND retired_at IS NULL FOR UPDATE',
        [org],
      )
      const row = (
        await tx.query(
          `SELECT s.reference,s.phase,s.subscription_id,x.state,x.kind,c.checkout_id,c.state AS checkout,
    ${paidUntil}::text AS until,${balance} AS balance
    FROM platform_subscriptions s ${stopJoin}
    WHERE s.psychologist_id=$1 AND s.ticket=$2 AND s.environment=$3 AND s.retired_at IS NULL`,
          [org, data.ticket, provider.mode, today()],
        )
      ).rows[0]
      if (!row) return
      if (row.kind === data.kind) return { existing: true, done: row.state === 'stopped' }
      if (
        data.cutoff !== today() ||
        Number(row.balance) !== data.balance ||
        row.until !== data.until
      )
        return
      if (
        data.kind === 'checkout'
          ? row.phase !== 'confirming' || !row.checkout_id || row.checkout === 'PAID'
          : !row.subscription_id
      )
        return
      await tx.query(
        `INSERT INTO platform_stops(reference,kind,state,cutoff,requested_at,requested_by)
     VALUES($1,$2,'requested',$3,$4,$5) ON CONFLICT(reference) DO UPDATE SET
     kind=excluded.kind,state='requested',cutoff=excluded.cutoff,requested_at=excluded.requested_at,requested_by=excluded.requested_by,verified_at=NULL`,
        [row.reference, data.kind, data.cutoff, clock(), actor.id],
      )
      await tx.query(
        "INSERT INTO platform_audit(reference,actor,action,note) VALUES($1,$2,'stop-v1',$3)",
        [row.reference, actor.id, JSON.stringify(data)],
      )
      await tx.query('UPDATE platform_checkouts SET link=NULL WHERE reference=$1', [row.reference])
      await tx.query('UPDATE platform_subscriptions SET retry_at=now() WHERE reference=$1', [
        row.reference,
      ])
      return { existing: false, ref: row.reference }
    })
    if (!saved) return conflict(reply)
    const done = saved.existing
      ? saved.done
      : await reconcile(db, provider, org, 'manual', today, saved.ref, clock, payerTag)
    return reply.code(done ? 200 : 202).send({ confirmed: !!done })
  })

  app.post('/api/admin/subscriptions/:id/review', limits, async (req, reply) => {
    if (!(await authorize(req, reply, 'admin'))) return
    if (!provider) return reply.code(503).send({ message: 'Integração indisponível.' })
    z.strictObject({}).parse(req.query)
    const org = z.strictObject({ id: z.uuid() }).parse(req.params).id
    const data = review.parse(req.body)
    const result = await transaction(db, async (tx) => {
      await lockFinancial(tx,org)
      const row = (
        await tx.query(
          `SELECT s.reference,s.phase,c.checkout_id,c.state,x.kind,x.state AS stop
    FROM platform_subscriptions s ${stopJoin}
    WHERE s.psychologist_id=$1 AND s.ticket=$2 AND s.environment=$3 AND s.retired_at IS NULL FOR UPDATE OF s`,
          [org, data.ticket, provider.mode],
        )
      ).rows[0]
      if (!row) return
      const actor = (
        await tx.query(
          `SELECT a.id FROM sessions t JOIN accounts a ON a.id=t.account_id WHERE t.token_hash=$1 AND t.version=a.session_version AND t.expires_at>clock_timestamp() AND a.active AND a.role='admin' FOR SHARE OF t,a`,
          [tokenHash(req.cookies.psique ?? '')],
        )
      ).rows[0]
      if (!actor) return
      if (data.decision === 'verified_terminal') {
        // Conferência humana independente no provedor, com notificação autenticada
        // correspondente e segunda consulta financeira obrigatória no novo aceite.
        if (
          row.phase !== 'confirming' ||
          row.kind !== 'checkout' ||
          row.stop !== 'review' ||
          !['EXPIRED', 'CANCELED'].includes(row.state) ||
          !row.checkout_id
        )
          return
        const evidence = await tx.query(
          'SELECT FROM checkout_events WHERE reference=$1 AND checkout_id=$2 AND kind=$3',
          [row.reference, row.checkout_id, 'CHECKOUT_' + row.state],
        )
        if (!evidence.rowCount || (await provider.checkoutPayments(row.checkout_id)).length) return
        await finishStop(tx, row.reference, true)
        await tx.query('UPDATE platform_subscriptions SET failed=false WHERE reference=$1', [
          row.reference,
        ])
      }
      await tx.query(
        'INSERT INTO platform_audit(reference,actor,action,note) VALUES($1,$2,$3,$4)',
        [row.reference, actor.id, data.decision, data.reason],
      )
      return row.reference
    })
    if (!result) return conflict(reply)
    return {
      confirmed:
        data.decision === 'verified_terminal' ||
        (await reconcile(db, provider, org, 'manual', today, result, clock, payerTag)),
    }
  })
}
