import { lockFinancial } from './platform-lock.ts'
import { reservePayer, resolvePayer, bindPayer, type PayerTag } from './platform-payer.ts'
import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { z } from 'zod'
import { subscriptionOrder, subscriptionPayer, type Profile } from '../contracts.ts'
import { tokenHash } from './auth.ts'
import { lockOffice, requireOwner, transaction } from './owner-access.ts'
import { Refused, safeCheckout, customerId, type Platform } from './asaas.ts'
import { inspectRetirement, retire } from './lifecycle.ts'
import { linkCustomer, reconcile } from './billing.ts'

const change = z.strictObject({
  version: z.int().nonnegative(),
  amount: subscriptionOrder.shape.amount,
  reason: z.string().trim().min(3, 'Informe o motivo.').max(200),
})
const confirm = subscriptionPayer.extend({
  version: z.int().positive(),
  cents: z.int().positive(),
  due: z.iso.date(),
  method: z.enum(['PIX', 'BOLETO', 'CREDIT_CARD']),
  document: subscriptionOrder.shape.document,
  consent: z.literal('monthly-v1'),
  previous: z.uuid().optional(),
})
const empty = z.strictObject({})
const limits = { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }

import { price } from './pricing.ts'

export function enrollmentRoutes(
  app: FastifyInstance,
  db: Pool,
  provider: Platform | null,
  authorize: (
    r: FastifyRequest,
    s: FastifyReply,
    p: 'admin' | 'owner',
  ) => Promise<Profile | undefined>,
  clock: () => Date,
  today: () => string,
  zone: string,
  payerTag?: PayerTag,
) {
  app.put('/api/admin/price', limits, async (req, reply) => {
    if (!(await authorize(req, reply, 'admin'))) return
    empty.parse(req.query)
    const p = change.parse(req.body)
    const updated = await transaction(db, async (tx) => {
      await tx.query('LOCK TABLE platform_prices IN SHARE ROW EXCLUSIVE MODE')
      const result = await tx.query(
        `INSERT INTO platform_prices(version,cents,changed_by,reason,effective_at)
       SELECT $1::int+1,$2,a.id,$3,$4 FROM sessions s JOIN accounts a ON a.id=s.account_id
       WHERE s.token_hash=$5 AND a.active AND a.role='admin' AND s.version=a.session_version AND s.expires_at>clock_timestamp()
       AND $1=0 AND NOT EXISTS(SELECT FROM platform_prices)
       AND NOT EXISTS(SELECT FROM platform_prices WHERE version=$1 AND cents=$2)
       FOR SHARE OF s,a RETURNING version,cents`,
        [p.version, p.amount, p.reason, clock(), tokenHash(req.cookies.psique ?? '')],
      )
      return result.rows[0]
    })
    if (!updated)
      return reply
        .code(409)
        .send({ message: 'Preço repetido ou versão desatualizada. Confira o preço vigente.' })
    return updated
  })

  app.post('/api/subscription/order', limits, async (req, reply) => {
    const user = await authorize(req, reply, 'owner')
    if (!user?.organization_id) return
    empty.parse(req.query)
    const data = confirm.parse(req.body),
      org = user.organization_id
    if (!provider || !payerTag || (data.method === 'CREDIT_CARD' && !provider.checkout))
      return reply.code(503).send({ message: 'Meio de pagamento indisponível.' })
    if (data.method === 'PIX' && !provider.directPix)
      return reply
        .code(400)
        .send({
          message:
            'Pix direto não está habilitado nesta conta. Atualize a página e escolha outro meio explicitamente.',
        })
    const reference = 'psique-a-' + randomUUID()
    const reserved = await transaction(db, async (tx) => {
      await lockFinancial(tx, org)
      // Readquirir autorização sem travar a organização antes da leitura
      // externa; a escrita revalida com seus locks logo abaixo.
      if (!(await tx.query('SELECT FROM organizations WHERE id=$1 AND active', [org])).rowCount)
        throw Object.assign(new Error('Consultório indisponível'), { statusCode: 403 })
      await requireOwner(tx, org, req, false)
      if ((await tx.query(
        "SELECT FROM platform_renewals WHERE psychologist_id=$1 AND state='scheduled'", [org],
      )).rowCount) return false
      if (data.due !== today()) return false
      const observed = await price(tx, clock())
      if (!observed || observed.version !== data.version || observed.cents !== data.cents)
        return false
      const proof = await inspectRetirement(tx, org, provider, data.due, data.previous, clock())
      if (!proof || proof === 'unavailable') return proof
      // Nenhuma chamada externa após adquirir os locks de agenda/preço.
      if (!(await lockOffice(tx, org)))
        throw Object.assign(new Error('Consultório indisponível'), { statusCode: 403 })
      const actor = await requireOwner(tx, org, req)
      await tx.query('LOCK TABLE platform_prices IN SHARE MODE')
      const now = clock()
      if (data.due !== today()) return false
      const offer = await price(tx, now)
      if (!offer || offer.version !== data.version || offer.cents !== data.cents) return false
      if (!(await retire(tx, org, proof, actor.id))) return false
      const binding = await reservePayer(tx, org, provider.mode, payerTag, data)
      const result = await tx.query(
        `INSERT INTO platform_subscriptions(psychologist_id,environment,reference,cents,first_due,phase,retry_at,billing_zone)
       VALUES($1,$2,$3,$4,$5,'customer',now()+interval '1 minute',$6) RETURNING ticket`,
        [org, provider.mode, reference, offer.cents, data.due, zone],
      )
      if (!result.rowCount) throw new Error('Reserva da assinatura não confirmada')
      await tx.query(
        `INSERT INTO platform_orders(reference,psychologist_id,owner_id,environment,method,version,cents,due,accepted_at,terms,payer_name,payer_type,payer_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          reference,
          org,
          actor.id,
          provider.mode,
          data.method,
          offer.version,
          offer.cents,
          data.due,
          now,
          data.consent,
          data.payer_name,
          data.document.length === 11 ? 'CPF' : 'CNPJ',
          binding.payer.id,
        ],
      )
      if (data.method === 'CREDIT_CARD')
        await tx.query(
          `INSERT INTO platform_checkouts(reference,state,expires_at) VALUES($1,'WAITING',$2::timestamptz+interval '60 minutes')`,
          [reference, now],
        )
      return { ticket: result.rows[0].ticket as string, ...binding }
    })
    if (reserved === 'unavailable')
      return reply.code(503).send({ message: 'O Asaas não confirmou a retirada anterior. Atualize a assinatura antes de contratar novamente.' })
    if (!reserved)
      return reply
        .code(409)
        .send({ message: 'Confira a proposta vigente e se já há uma assinatura em andamento.' })
    let posted: string | undefined
    try {
      if (reserved.create)
        posted = await provider.customer(
          reserved.payer.remote_reference,
          data.payer_name,
          data.document,
          data.payer_email,
          data.payer_phone,
        )
      const customer = await resolvePayer(db, provider, payerTag, reserved.payer, posted)
      await transaction(db, async (tx) => {
        await tx.query('SELECT id FROM organizations WHERE id=$1 FOR NO KEY UPDATE', [org])
        const {
          rows: [s],
        } = await tx.query(
          'SELECT phase,customer_id,retired_at FROM platform_subscriptions WHERE reference=$1 AND psychologist_id=$2 AND environment=$3 FOR NO KEY UPDATE',
          [reference, org, provider.mode],
        )
        if (!s || s.retired_at) throw new Error('Pedido alterado')
        if (s.phase !== 'customer') {
          if (s.customer_id !== customer) throw new Error('Cliente divergente')
          return
        }
        await bindPayer(tx, org, provider.mode, reference, reserved.payer, customer)
        await linkCustomer(tx, org, customer, reference)
      })
    } catch (e) {
      if (e instanceof Refused && reserved.create && !posted) {
        const refused = await transaction(db, async (tx) => {
          await tx.query('SELECT id FROM organizations WHERE id=$1 FOR NO KEY UPDATE', [org])
          const s = await tx.query(
            "SELECT FROM platform_subscriptions WHERE reference=$1 AND psychologist_id=$2 AND environment=$3 AND phase='customer' AND retired_at IS NULL FOR NO KEY UPDATE",
            [reference, org, provider.mode],
          )
          if (!s.rowCount) return false
          const updated = await tx.query(
            "UPDATE platform_payers SET state='refused' WHERE id=$1 AND state='creating' AND customer_id IS NULL",
            [reserved.payer.id],
          )
          if (!updated.rowCount) return false
          await tx.query(
            "UPDATE platform_subscriptions SET retired_at=now(),failed=true WHERE reference=$1 AND phase='customer'",
            [reference],
          )
          return true
        })
        if (refused)
          return reply
            .code(400)
            .send({
              message:
                'Cadastro recusado pelo Asaas. Confira o nome legal, documento e contatos do pagador.',
            })
      }
      await db.query(
        "UPDATE platform_subscriptions SET failed=true WHERE reference=$1 AND phase='customer' AND retired_at IS NULL",
        [reference],
      )
      return reply.code(202).send({ confirmed: false })
    }
    const confirmed = await reconcile(
      db,
      provider,
      org,
      'manual',
      today,
      reference,
      clock,
      payerTag,
    )
    if (confirmed) return reply.code(201).send({ confirmed, ticket: reserved.ticket })
    // Uma recusa definitiva não é uma conciliação pendente. Consulte só este pedido.
    const rejected = await db.query(
      `SELECT 1 FROM platform_subscriptions
       WHERE reference=$1 AND psychologist_id=$2 AND environment=$3 AND phase='rejected'`,
      [reference, org, provider.mode],
    )
    if (rejected.rowCount) return { confirmed: false, rejected: true }
    return reply.code(202).send({ confirmed })
  })
  app.post('/api/subscription/sync', limits, async (req, reply) => {
    const user = await authorize(req, reply, 'owner')
    if (!user?.organization_id) return
    empty.parse(req.query)
    empty.parse(req.body)
    if (!provider) return reply.code(503).send({ message: 'Integração indisponível.' })
    const past = await db.query(
      "SELECT reference FROM platform_subscriptions WHERE psychologist_id=$1 AND retired_at IS NOT NULL AND environment=$2 AND phase='linked' AND EXISTS(SELECT FROM platform_invoices i WHERE i.subscription_id=platform_subscriptions.subscription_id AND i.status IN ('PENDING','OVERDUE'))",
      [user.organization_id, provider.mode],
    )
    for (const p of past.rows)
      await reconcile(
        db,
        provider,
        user.organization_id,
        'manual',
        today,
        p.reference,
        clock,
        payerTag,
      )
    return {
      confirmed: await reconcile(
        db,
        provider,
        user.organization_id,
        'manual',
        today,
        undefined,
        clock,
        payerTag,
      ),
    }
  })
  app.get('/api/subscription/checkout/:id', async (req, reply) => {
    const user = await authorize(req, reply, 'owner')
    if (!user?.organization_id) return
    empty.parse(req.query)
    const { id } = z.strictObject({ id: z.uuid() }).parse(req.params)
    const {
      rows: [row],
    } = await db.query(
      `SELECT c.link FROM platform_checkouts c JOIN platform_subscriptions s USING(reference)
    WHERE s.psychologist_id=$1 AND s.environment=$2 AND s.retired_at IS NULL AND NOT EXISTS(SELECT FROM platform_stops x WHERE x.reference=s.reference) AND s.phase='confirming' AND c.checkout_id=$3 AND c.state='ACTIVE' AND c.expires_at>$4`,
      [user.organization_id, provider?.mode ?? null, id, clock()],
    )
    const link = provider?.checkout && safeCheckout(provider.mode, id, row?.link)
    if (!link)
      return reply.code(404).send({ message: 'Checkout indisponível. Atualize a assinatura.' })
    return reply.redirect(link, 302)
  })
}

// O webhook nunca fornece o link, o estado financeiro nem a assinatura.
// Após timeout só aceitamos localizar um checkout pela referência e cliente exatos.
export async function checkoutEvent(
  db: Pool,
  provider: Platform,
  eventId: string,
  kind: string,
  payload: unknown,
) {
  const notice = z
    .object({
      id: z.uuid(),
      externalReference: z.string().nullish(),
      customer: customerId.nullish(),
    })
    .parse(payload)
  await transaction(db, async (tx) => {
    const {
      rows: [s],
    } = await tx.query(
      `SELECT s.reference,s.customer_id,c.checkout_id,c.state
     FROM platform_subscriptions s JOIN platform_checkouts c USING(reference)
     WHERE s.environment=$1 AND (
       (c.checkout_id=$2 AND (s.phase='confirming' OR ($5 AND s.phase='linked'))) OR
       (s.phase='confirming' AND c.checkout_id IS NULL AND s.reference=$3 AND s.customer_id=$4))
     FOR NO KEY UPDATE OF s,c`,
      [
        provider.mode,
        notice.id,
        notice.externalReference ?? null,
        notice.customer ?? null,
        kind.startsWith('CHECKOUT_'),
      ],
    )
    if (
      !s ||
      (notice.externalReference != null && notice.externalReference !== s.reference) ||
      (notice.customer != null && notice.customer !== s.customer_id)
    )
      return
    const result = await tx.query(
      'INSERT INTO checkout_events(event_id,kind,reference,checkout_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [eventId, kind, s.reference, notice.id],
    )
    if (!result.rowCount) return
    const state =
      kind === 'CHECKOUT_PAID'
        ? 'PAID'
        : kind === 'CHECKOUT_EXPIRED'
          ? 'EXPIRED'
          : kind === 'CHECKOUT_CANCELED'
            ? 'CANCELED'
            : null
    await tx.query(
      `UPDATE platform_checkouts SET checkout_id=$2,
    state=CASE WHEN state='PAID' THEN state ELSE coalesce($3,state) END,
    link=CASE WHEN $3::text IS NULL THEN link END WHERE reference=$1`,
      [s.reference, notice.id, state],
    )
    await tx.query('UPDATE platform_subscriptions SET retry_at=now() WHERE reference=$1', [
      s.reference,
    ])
  })
}
