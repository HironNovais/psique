import { timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { subscriptionOrder, type Profile, type Membership } from '../contracts.ts'
import {
  customerId,
  paymentId,
  subscriptionId,
  Refused,
  safeInvoice,
  type Platform,
} from './asaas.ts'
import { tokenHash } from './auth.ts'
import { linkCustomer, reconcile } from './billing.ts'

export const webhookPath = '/api/webhooks/asaas/platform'
const param = z.strictObject({ id: z.uuid() })
const empty = z.strictObject({})
const retryOrder = subscriptionOrder.omit({ document: true }).extend({ retry: z.literal(true) })
const limits = { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } }
const unavailable = (reply: FastifyReply) =>
  reply.code(503).send({ message: 'Integração da plataforma indisponível.' })
const settled = "('RECEIVED','CONFIRMED','RECEIVED_IN_CASH')"
const payable = "('PENDING','OVERDUE')"
const envelope = z.object({
  id: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[!-~]+$/),
  event: z.string().regex(/^[A-Z_]{1,90}$/),
})
const subscriptionEvent = z.object({
  subscription: z.object({ id: subscriptionId, customer: customerId }),
})
const paymentEvent = z.object({
  payment: z.object({
    id: paymentId,
    subscription: subscriptionId.nullish(),
    customer: customerId,
  }),
})

async function receive(db: Pool, provider: Platform, body: unknown) {
  const { id, event } = envelope.parse(body)
  let resource
  if (event.startsWith('SUBSCRIPTION_')) {
    resource = subscriptionEvent.parse(body).subscription
  } else if (event.startsWith('PAYMENT_')) {
    const { payment } = paymentEvent.parse(body)
    if (!payment.subscription) return
    resource = { id: payment.subscription, customer: payment.customer }
  } else return
  // Um evento desconhecido não vincula assinaturas nem cria clientes.
  await db.query(
    `INSERT INTO platform_events(event_id,kind,psychologist_id,subscription_id)
 SELECT $1,$2,psychologist_id,subscription_id FROM platform_subscriptions
 WHERE environment=$3 AND subscription_id=$4 AND customer_id=$5 ON CONFLICT(event_id) DO NOTHING`,
    [id, event, provider.mode, resource.id, resource.customer],
  )
}

export async function billingRoutes(
  app: FastifyInstance,
  db: Pool,
  provider: Platform | null,
  authorize: (
    req: FastifyRequest,
    reply: FastifyReply,
    role?: Profile['role'],
    billing?: boolean,
  ) => Promise<Profile | undefined>,
  clock: () => Date,
  zone: string,
) {
  const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(clock())
  app.post(
    webhookPath,
    {
      bodyLimit: 131072,
      onRequest: async (req, reply) => {
        if (!provider) return unavailable(reply)
        const secret = req.headers['asaas-access-token']
        if (
          typeof secret !== 'string' ||
          !timingSafeEqual(Buffer.from(tokenHash(secret)), Buffer.from(tokenHash(provider.webhook)))
        )
          return reply.code(401).send({ message: 'Não autorizado.' })
      },
    },
    async (req, reply) => {
      if (!provider) return unavailable(reply)
      empty.parse(req.query)
      await receive(db, provider, req.body)
      return { received: true }
    },
  )
  app.post('/api/admin/subscriptions/:id', limits, async (req, reply) => {
    if (!(await authorize(req, reply, 'admin'))) return
    if (!provider) return unavailable(reply)
    empty.parse(req.query)
    const { id } = param.parse(req.params)
    const retry = retryOrder.safeParse(req.body)
    const input = retry.success ? retry.data : subscriptionOrder.parse(req.body)
    if (input.due < today())
      return reply.code(400).send({
        message: 'Revise os campos.',
        fields: { due: ['Escolha hoje ou uma data futura.'] },
      })
    // O documento só vai ao Asaas. Um único solicitante ganha a reserva, inclusive entre processos.
    const {
      rows: [row],
    } = await db.query(
      'retry' in input
        ? `UPDATE platform_subscriptions s SET cents=$3,first_due=$4,phase='prepared',failed=false,retry_at=now()
 FROM accounts a WHERE a.psychologist_id=s.psychologist_id AND s.psychologist_id=$1 AND a.active
 AND s.phase='rejected' AND s.environment=$2 RETURNING s.reference,s.phase,a.name`
        : `INSERT INTO platform_subscriptions(psychologist_id,environment,cents,first_due,phase,retry_at)
 SELECT psychologist_id,$2,$3,$4,'customer',now()+interval '1 minute' FROM accounts WHERE psychologist_id=$1 AND active
 ON CONFLICT(psychologist_id) DO NOTHING
 RETURNING reference,phase,(SELECT name FROM accounts WHERE psychologist_id=$1) AS name`,
      [id, provider.mode, input.amount, input.due],
    )
    if (!row)
      return reply.code(409).send({
        message: 'Confira a situação da conta. Já pode existir uma assinatura em andamento.',
      })
    if ('document' in input) {
      try {
        const customer = await provider.customer(row.reference, row.name, input.document)
        await linkCustomer(db, id, customer)
      } catch (error) {
        if (error instanceof Refused) {
          await db.query(
            "DELETE FROM platform_subscriptions WHERE psychologist_id=$1 AND phase='customer' AND reference=$2",
            [id, row.reference],
          )
          return reply
            .code(400)
            .send({ message: 'O Asaas recusou o cadastro. Confira os dados do titular.' })
        }
        await db.query('UPDATE platform_subscriptions SET failed=true WHERE psychologist_id=$1', [
          id,
        ])
      }
    }
    const confirmed = await reconcile(db, provider, id)
    return reply.code(confirmed ? 201 : 202).send({ confirmed })
  })
  app.post('/api/admin/subscriptions/:id/sync', limits, async (req, reply) => {
    if (!(await authorize(req, reply, 'admin'))) return
    if (!provider) return unavailable(reply)
    empty.parse(req.query)
    empty.parse(req.body)
    const { id } = param.parse(req.params)
    return { confirmed: await reconcile(db, provider, id) }
  })
  app.get('/api/subscription', async (req, reply) => {
    const user = await authorize(req, reply, undefined, true)
    if (!user) return
    empty.parse(req.query)
    const admin = user.role === 'admin'
    const { rows } = await db.query<Membership>(
      `SELECT a.psychologist_id,a.name,a.crp,a.plan,a.active,a.billing_blocked,
 s.phase,s.status,s.cents,coalesce(s.next_due,CASE WHEN s.status IS NULL THEN s.first_due END)::text AS next_due,
 coalesce(s.failed,false) AS failed,s.synced_at,
 ARRAY(SELECT json_build_object('id',i.id,'cents',i.cents,'due',i.due::text,
 'state',CASE WHEN i.status IN ${settled} THEN 'paid' WHEN i.status='OVERDUE' THEN 'late'
 WHEN i.status='PENDING' THEN 'open' ELSE 'other' END,
 'payable',i.invoice_url IS NOT NULL AND i.status IN ${payable} AND coalesce(s.environment=$3,false))
 FROM platform_invoices i WHERE i.psychologist_id=a.psychologist_id AND i.subscription_id=s.subscription_id ORDER BY i.due DESC,i.id) AS invoices
 FROM accounts a LEFT JOIN platform_subscriptions s USING(psychologist_id)
 WHERE a.role='psychologist' AND ($1::boolean OR a.psychologist_id=$2) ORDER BY a.name,a.crp`,
      [admin, user.psychologist_id, provider?.mode ?? null],
    )
    const mrr = admin
      ? rows.reduce((sum, row) => sum + (row.status === 'ACTIVE' ? (row.cents ?? 0) : 0), 0)
      : undefined
    return { accounts: rows, mrr, today: today(), enabled: !!provider }
  })
  app.get('/api/subscription/invoices/:id', async (req, reply) => {
    const user = await authorize(req, reply, 'psychologist', true)
    if (!user) return
    if (!provider) return unavailable(reply)
    empty.parse(req.query)
    const { id } = param.parse(req.params)
    const {
      rows: [row],
    } = await db.query(
      `SELECT invoice_url FROM platform_invoices i
 JOIN platform_subscriptions s USING(psychologist_id,subscription_id)
 WHERE i.psychologist_id=$1 AND i.id=$2 AND i.status IN ${payable} AND s.environment=$3`,
      [user.psychologist_id, id, provider.mode],
    )
    const url = safeInvoice(provider.mode, row?.invoice_url)
    if (!url) return reply.code(404).send({ message: 'Fatura indisponível.' })
    return reply.redirect(url, 302)
  })
}
