import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import type { Profile } from '../contracts.ts'
import type { Method, Platform } from './asaas.ts'
import { inspectRetirement, paidUntil, retire } from './lifecycle.ts'
import { requireOwner, transaction } from './owner-access.ts'
import { lockFinancial, ownerFinancialWrite } from './platform-lock.ts'
import { orderPayer, resolvePayer, type PayerTag } from './platform-payer.ts'
import { price } from './pricing.ts'

const selection = z.strictObject({
  id: z.uuid(),
  ticket: z.uuid(),
  version: z.int().positive(),
  cents: z.int().positive(),
  due: z.iso.date(),
  method: z.enum(['BOLETO', 'PIX', 'CREDIT_CARD']),
  consent: z.literal('renew-monthly-v1'),
})
const key = selection.pick({ id: true })
const limits = { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }
const conflict = (reply: FastifyReply) =>
  reply.code(409).send({
    message: 'A assinatura ou a proposta mudou. Atualize a página antes de continuar.',
  })
function supported(p: Platform, method: Method) {
  return method === 'BOLETO' || (method === 'PIX' ? p.directPix : !!p.checkout)
}

export function renewalRoutes(
  app: FastifyInstance,
  db: Pool,
  provider: Platform | null,
  authorize: (r: FastifyRequest, s: FastifyReply, p: 'owner') => Promise<Profile | undefined>,
  clock: () => Date,
  payerTag: PayerTag | undefined,
  sync: (org: string, reference: string) => Promise<boolean>,
) {
  app.post('/api/subscription/renewal', limits, async (req, reply) => {
    const org = (await authorize(req, reply, 'owner'))?.organization_id
    if (!org) return
    z.strictObject({}).parse(req.query)
    const d = selection.parse(req.body)
    if (!provider || !supported(provider, d.method))
      return reply.code(503).send({ message: 'Meio de pagamento indisponível.' })
    const ok = await ownerFinancialWrite(db, org, req, async (tx, actor) => {
      const existing = (
        await tx.query(
          `SELECT 1 FROM platform_renewals r JOIN platform_subscriptions s ON s.reference=r.previous
        WHERE r.id=$1 AND r.psychologist_id=$2 AND r.owner_id=$3 AND r.environment=$4 AND r.method=$5
        AND r.version=$6 AND r.cents=$7 AND r.due=$8 AND s.ticket=$9 AND r.state='scheduled'`,
          [d.id, org, actor.id, provider.mode, d.method, d.version, d.cents, d.due, d.ticket],
        )
      ).rowCount
      if (existing) return true
      await tx.query('LOCK TABLE platform_prices IN SHARE MODE')
      const now = clock(),
        offer = await price(tx, now)
      if (!offer || offer.version !== d.version || offer.cents !== d.cents) return false
      const saved = await tx.query(
        `INSERT INTO platform_renewals
        (id,psychologist_id,owner_id,environment,previous,method,due,cents,version,terms,accepted_at)
        SELECT $1,s.psychologist_id,$2,s.environment,s.reference,$3,$4,$5,$6,$7,$8
        FROM platform_subscriptions s JOIN platform_stops x USING(reference)
        WHERE s.psychologist_id=$9 AND s.ticket=$10 AND s.environment=$11 AND s.retired_at IS NULL
          AND x.state='stopped' AND x.kind='subscription' AND NOT s.failed AND s.status IN ('INACTIVE','EXPIRED')
          AND ${paidUntil}=$4::date AND $4::date>($8::timestamptz AT TIME ZONE s.billing_zone)::date
        ON CONFLICT DO NOTHING RETURNING previous`,
        [
          d.id,
          actor.id,
          d.method,
          d.due,
          d.cents,
          d.version,
          d.consent,
          now,
          org,
          d.ticket,
          provider.mode,
        ],
      )
      if (!saved.rowCount) return false
      await tx.query(
        "INSERT INTO platform_audit(reference,actor,action,note) VALUES($1,$2,'renew-monthly-v1',$3)",
        [saved.rows[0].previous, actor.id, d.id],
      )
      return true
    })
    return ok ? { scheduled: true } : conflict(reply)
  })
  app.post('/api/subscription/renewal/cancel', limits, async (req, reply) => {
    const org = (await authorize(req, reply, 'owner'))?.organization_id
    if (!org) return
    z.strictObject({}).parse(req.query)
    const { id } = key.parse(req.body)
    const ok = await ownerFinancialWrite(db, org, req, async (tx, actor) => {
      const changed = await tx.query(
        `UPDATE platform_renewals SET state='cancelled'
        WHERE id=$1 AND psychologist_id=$2 AND state='scheduled' RETURNING previous`,
        [id, org],
      )
      if (!changed.rowCount) return false
      await tx.query(
        "INSERT INTO platform_audit(reference,actor,action,note) VALUES($1,$2,'renewal-cancelled',$3)",
        [changed.rows[0].previous, actor.id, id],
      )
      return true
    })
    return ok ? { cancelled: true } : conflict(reply)
  })
  // O checkout de cartão dura uma hora. Só abrir quando o titular estiver presente.
  app.post('/api/subscription/renewal/start', limits, async (req, reply) => {
    const org = (await authorize(req, reply, 'owner'))?.organization_id
    if (!org) return
    z.strictObject({}).parse(req.query)
    const { id } = key.parse(req.body)
    if (!provider) return reply.code(503).send({ message: 'Integração indisponível.' })
    const ref = await startRenewal(db, provider, org, id, clock, payerTag, req)
    if (!ref)
      return reply
        .code(409)
        .send({
          message:
            'Não foi possível confirmar a reativação. Atualize a situação e confira a vigência.',
        })
    return { confirmed: await sync(org, ref) }
  })
}

// O agendamento não é uma fatura. Só no dia aceito substituímos o contrato
// encerrado, após reler o extrato e antes do único POST permitido por createOnce.
async function startRenewal(
  db: Pool,
  provider: Platform,
  org: string,
  id: string,
  clock: () => Date,
  tag?: PayerTag,
  req?: FastifyRequest,
) {
  return transaction(db, async (tx) => {
    await lockFinancial(tx, org)
    const row = (
      await tx.query(
        `SELECT r.previous,r.method,r.owner_id,r.due::text,s.ticket,s.customer_id,
      s.billing_zone,o.payer_id,o.payer_name,o.payer_type
      FROM platform_renewals r JOIN platform_subscriptions s ON s.reference=r.previous
      LEFT JOIN platform_orders o ON o.reference=s.reference AND o.psychologist_id=s.psychologist_id AND o.environment=s.environment
      WHERE r.id=$1 AND r.psychologist_id=$2 AND r.environment=$3 AND r.state='scheduled'
        AND s.retired_at IS NULL AND r.due=${paidUntil}
        AND r.due=($4::timestamptz AT TIME ZONE s.billing_zone)::date
      FOR UPDATE OF r`,
        [id, org, provider.mode, clock()],
      )
    ).rows[0]
    if (!row || !supported(provider, row.method) || (!req && row.method === 'CREDIT_CARD')) return
    const proof = await inspectRetirement(tx, org, provider, row.due, row.ticket, clock())
    if (!proof || proof === 'unavailable' || proof.reference !== row.previous) return
    if (row.payer_id) {
      const payer = await orderPayer(tx, org, provider.mode, row.previous)
      if (
        !payer ||
        payer.state !== 'linked' ||
        (await resolvePayer(tx, provider, tag, payer).catch(() => null)) !== row.customer_id
      )
        return
    }
    const now = clock()
    if (req && (await requireOwner(tx, org, req)).id !== row.owner_id) return
    const active = await tx.query(
      `SELECT FROM account_access a JOIN accounts u ON u.id=a.id
      JOIN memberships m ON m.organization_id=a.organization_id AND m.account_id=a.id
      JOIN organizations g ON g.id=m.organization_id
      WHERE a.organization_id=$1 AND a.id=$2 AND a.membership_role='owner'
        AND ($3::timestamptz AT TIME ZONE $4)::date=$5::date FOR SHARE OF m,u,g`,
      [org, row.owner_id, now, row.billing_zone, row.due],
    )
    if (!active.rowCount || !(await retire(tx, org, proof, row.owner_id))) return
    const ref = 'psique-a-' + randomUUID()
    await tx.query(
      `INSERT INTO platform_orders(reference,psychologist_id,owner_id,environment,method,version,cents,due,accepted_at,terms,payer_name,payer_type,payer_id)
      SELECT $2,psychologist_id,owner_id,environment,method,version,cents,due,accepted_at,'monthly-v1',$3,$4,$5
      FROM platform_renewals WHERE id=$1`,
      [id, ref, row.payer_name, row.payer_type, row.payer_id],
    )
    await tx.query(
      `INSERT INTO platform_subscriptions(reference,psychologist_id,environment,customer_id,cents,first_due,phase,billing_zone)
      SELECT $2,psychologist_id,environment,$3,cents,due,'prepared',$4 FROM platform_renewals WHERE id=$1`,
      [id, ref, row.customer_id, row.billing_zone],
    )
    if (row.method === 'CREDIT_CARD')
      await tx.query(
        `INSERT INTO platform_checkouts(reference,state,expires_at)
      VALUES($1,'WAITING',$2::timestamptz+interval '60 minutes')`,
        [ref, now],
      )
    await tx.query("UPDATE platform_renewals SET state='submitted',submitted=$2 WHERE id=$1", [
      id,
      ref,
    ])
    return ref
  })
}

export async function dueRenewals(db: Pool, provider: Platform, clock: () => Date, tag?: PayerTag) {
  const jobs = await db.query(
    `SELECT r.id,r.psychologist_id FROM platform_renewals r
    JOIN platform_subscriptions s ON s.reference=r.previous
    WHERE r.environment=$1 AND r.state='scheduled' AND r.method<>'CREDIT_CARD'
      AND r.due=($2::timestamptz AT TIME ZONE s.billing_zone)::date
      AND (r.retry_at IS NULL OR r.retry_at<=$2) ORDER BY r.retry_at NULLS FIRST LIMIT 5`,
    [provider.mode, clock()],
  )
  for (const job of jobs.rows) {
    const ref = await startRenewal(db, provider, job.psychologist_id, job.id, clock, tag).catch(
      () => {
        console.error('Falha ao preparar uma reativação. O agendamento será conferido novamente.')
        return undefined
      },
    )
    if (!ref)
      await db.query(
        `UPDATE platform_renewals SET retry_at=$2::timestamptz+interval '5 minutes'
      WHERE id=$1 AND state='scheduled'`,
        [job.id, clock()],
      )
  }
}
