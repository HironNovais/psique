import { subscriptionsPage, invoicesPage, officeMatch } from './admin-paging.ts'
import { pageCursor, readCursor } from './paging.ts'
import type { PayerTag } from './platform-payer.ts'
import type { Permission } from './organizations.ts'
import { timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { type Profile, type Membership } from '../contracts.ts'
import {
  customerId,
  paymentId,
  subscriptionId,
  safeInvoice,
  invoiceMethodMatches,
  type Platform,
} from './asaas.ts'
import { tokenHash } from './auth.ts'
import { lifecycleRoutes, stopJoin, renewable, paidUntil, balance } from './lifecycle.ts'
import { enrollmentRoutes, checkoutEvent } from './enrollment.ts'
import { price, pricingRoutes, notices, deliverNotices } from './pricing.ts'
import { reconcile } from './billing.ts'
import { renewalRoutes } from './renewal.ts'
import { terminalInvoice, remoteInvoiceState } from './platform-invoice-policy.ts'

export const webhookPath = '/api/webhooks/asaas/platform'
const param = z.strictObject({ id: z.uuid() })
const empty = z.strictObject({})
const limits = { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } }
const unavailable = (reply: FastifyReply) =>
  reply.code(503).send({ message: 'Integração da plataforma indisponível.' })
const settled = "('RECEIVED','CONFIRMED','RECEIVED_IN_CASH')"
const payable = "('PENDING','OVERDUE')"
const paidOnline = "('CONFIRMED','RECEIVED')"
const invoiceState = `CASE WHEN i.integrity_review IS NOT NULL OR NOT i.financial_verified THEN 'review' WHEN i.status='DELETED' THEN 'removed'
 WHEN po.reference IS NOT NULL AND i.status IN ('PENDING','OVERDUE','CONFIRMED','RECEIVED') AND i.cents<>contract_cents(past.reference,i.due,i.payment_id) THEN 'review'
 WHEN px.kind='subscription' AND i.due>px.cutoff AND i.status IN ${payable} THEN 'review' WHEN i.status IN ${settled} THEN 'paid' WHEN i.status='OVERDUE' THEN 'late'
 WHEN i.status='PENDING' THEN 'open' ELSE 'other' END`
const invoiceJson = `json_build_object('id',i.id,'cents',i.cents,'due',i.due::text,
 'initial',(EXISTS(SELECT FROM platform_initial_invoices f WHERE f.reference=past.reference AND f.payment_id=i.payment_id)
 OR (i.due=past.first_due AND i.financial_verified AND i.integrity_review IS NULL AND po.method IN ('PIX','BOLETO') AND i.status IN ('PENDING','OVERDUE','RECEIVED','CONFIRMED'))),
 'viewable',NOT $1 AND i.financial_verified AND i.integrity_review IS NULL AND i.status IN ${paidOnline} AND i.invoice_url IS NOT NULL AND coalesce(past.environment=$3,false)
 AND po.reference IS NOT NULL AND po.method IN ('PIX','BOLETO') AND i.cents=contract_cents(past.reference,i.due,i.payment_id),
 'contracted_method',po.method,'settlement_method',i.settlement_method,'previous',past.retired_at IS NOT NULL,
 'review_reason',i.integrity_review,'refunded_cents',i.refunded_cents,'refund_pending',i.refund_pending,
 'refund_state',CASE WHEN i.status='REFUNDED' THEN 'full' WHEN i.status='PARTIALLY_REFUNDED' OR i.refunded_cents>0 THEN 'partial' WHEN i.refund_pending OR i.status IN ('REFUND_REQUESTED','REFUND_IN_PROGRESS') THEN 'pending' END,
 'recorded_state',CASE WHEN i.integrity_review IS NOT NULL AND i.financial_verified THEN CASE
 WHEN i.status IN ${settled} THEN 'paid' WHEN i.status='DELETED' THEN 'removed' WHEN i.status='OVERDUE' THEN 'late' WHEN i.status='PENDING' THEN 'open' ELSE 'other' END END,'state',${invoiceState},
 'payable',i.financial_verified AND i.integrity_review IS NULL AND po.method IS DISTINCT FROM 'CREDIT_CARD' AND i.invoice_url IS NOT NULL
 AND (po.reference IS NULL OR i.cents=contract_cents(past.reference,i.due,i.payment_id)) AND i.status IN ${payable} AND coalesce(past.environment=$3,false)
 AND (px.kind IS DISTINCT FROM 'subscription' OR i.due<=px.cutoff))`
const invoiceJoins = `FROM platform_invoices i JOIN platform_subscriptions past USING(psychologist_id,subscription_id)
 LEFT JOIN platform_orders po ON po.reference=past.reference LEFT JOIN platform_stops px ON px.reference=past.reference
`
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
    checkoutSession: z.uuid().nullish(),
    subscription: subscriptionId.nullish(),
    customer: customerId,
  }),
})

async function receive(db: Pool, provider: Platform, body: unknown) {
  const { id, event } = envelope.parse(body)
  if (
    ['CHECKOUT_CREATED', 'CHECKOUT_PAID', 'CHECKOUT_EXPIRED', 'CHECKOUT_CANCELED'].includes(event)
  ) {
    await checkoutEvent(
      db,
      provider,
      id,
      event,
      z.object({ checkout: z.unknown() }).parse(body).checkout,
    )
    return
  }
  let resource
  if (event.startsWith('SUBSCRIPTION_')) {
    resource = subscriptionEvent.parse(body).subscription
  } else if (event.startsWith('PAYMENT_')) {
    const { payment } = paymentEvent.parse(body)
    if (!payment.subscription) return
    if (payment.checkoutSession)
      await checkoutEvent(db, provider, id, event, {
        id: payment.checkoutSession,
        customer: payment.customer,
      })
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
    permission: Permission,
  ) => Promise<Profile | undefined>,
  clock: () => Date,
  zone: string,
  payerTag?: PayerTag,
) {
  const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(clock())
  const days = z
    .string()
    .regex(/^\d{1,3}$/, 'Informe um número inteiro.')
    .transform(Number)
  const rule = z
    .strictObject({
      version: z.int().positive(),
      grace_days: days.pipe(z.int().max(365, 'Use até 365 dias.')),
      cycles: days.pipe(
        z.int().min(1, 'Informe ao menos um ciclo.').max(120, 'Use até 120 ciclos.'),
      ),
      threshold: days.pipe(z.int().min(1, 'Informe ao menos um atraso.')),
      reduced_days: z.union([z.literal('').transform(() => null), days]),
    })
    .refine((v) => v.threshold <= v.cycles, {
      path: ['threshold'],
      message: 'Use no máximo a quantidade de ciclos.',
    })
    .refine((v) => v.reduced_days === null || v.reduced_days < v.grace_days, {
      path: ['reduced_days'],
      message: 'Use menos dias que a carência normal ou deixe em branco.',
    })
  app.put('/api/admin/billing-policy', limits, async (req, reply) => {
    if (!(await authorize(req, reply, 'admin'))) return
    empty.parse(req.query)
    const p = rule.parse(req.body)
    const result = await db.query(
      `INSERT INTO billing_policies(version,starts_on,grace_days,cycles,threshold,reduced_days,changed_by)
       SELECT $1::int+1,$2::date+1,$3,$4,$5,$6,a.id FROM sessions s JOIN accounts a ON a.id=s.account_id
       WHERE s.token_hash=$7 AND a.active AND a.role='admin' AND s.version=a.session_version AND s.expires_at>now()
       AND (SELECT max(version) FROM billing_policies)=$1 ON CONFLICT DO NOTHING`,
      [
        p.version,
        today(),
        p.grace_days,
        p.cycles,
        p.threshold,
        p.reduced_days,
        tokenHash(req.cookies.psique ?? ''),
      ],
    )
    if (!result.rowCount)
      return reply
        .code(409)
        .send({ message: 'A regra mudou. Atualize a página e confira os valores.' })
    return { saved: true }
  })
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
    return reply
      .code(409)
      .send({ message: 'A contratação deve ser confirmada pelo titular em Minha Assinatura.' })
  })
  enrollmentRoutes(app, db, provider, authorize, clock, today, zone, payerTag)
  renewalRoutes(app, db, provider, authorize, clock, payerTag, (org, ref) =>
    reconcile(db, provider!, org, 'manual', today, ref, clock, payerTag),
  )
  pricingRoutes(app, db, provider, authorize, clock, today, zone)
  lifecycleRoutes(app, db, provider, authorize, clock, today, payerTag)
  app.post('/api/admin/subscriptions/:id/sync', limits, async (req, reply) => {
    if (!(await authorize(req, reply, 'admin'))) return
    if (!provider) return unavailable(reply)
    empty.parse(req.query)
    empty.parse(req.body)
    const { id } = param.parse(req.params)
    return {
      confirmed: await reconcile(db, provider, id, 'manual', today, undefined, clock, payerTag),
    }
  })
  app.get('/api/subscription', async (req, reply) => {
    const user = await authorize(req, reply, 'billing')
    if (!user) return
    const admin = user.role === 'admin'
    const input=admin?subscriptionsPage.parse(req.query):(empty.parse(req.query),null)
    const session=req.cookies.psique??'', context={area:'admin-subscriptions',search:input?.search,filter:input?.filter}
    const cursor=readCursor(session,context,input?.cursor)
    const page=admin?(await db.query(`WITH directory AS MATERIALIZED (
      SELECT a.psychologist_id,a.name,a.email,a.crp,a.active,
      billing_restricted(a.billing_blocked,a.billing_grace_until,$1,trial_expired(a.psychologist_id,$2)) AS restricted,
      coalesce(s.status='ACTIVE' AND x.kind IS DISTINCT FROM 'subscription' AND (o.method IS NULL OR EXISTS(SELECT FROM platform_conversions v WHERE v.reference=s.reference AND v.subscription_id=s.subscription_id)),false) AS subscribed,
      s.cents
      FROM office_directory a LEFT JOIN platform_subscriptions s ON s.psychologist_id=a.psychologist_id AND s.retired_at IS NULL
      LEFT JOIN platform_orders o ON o.reference=s.reference AND o.psychologist_id=a.psychologist_id ${stopJoin}
    ), chosen AS (
      SELECT psychologist_id,name FROM directory a
      WHERE ($3='' OR ${officeMatch('a','$3')}) AND ($4='all' OR $4='active' AND subscribed OR $4='inactive' AND NOT subscribed OR $4='restricted' AND restricted)
      AND ($5::text IS NULL OR (name,psychologist_id)>($5::text,$6::uuid))
      ORDER BY name,psychologist_id LIMIT $7
    )
    SELECT (SELECT coalesce(jsonb_agg(to_jsonb(chosen) ORDER BY name,psychologist_id),'[]') FROM chosen) AS items,
      coalesce(sum(cents) FILTER(WHERE subscribed),0)::float8 AS mrr,
      jsonb_build_object('all',count(*),'active',count(*) FILTER(WHERE subscribed),'inactive',count(*) FILTER(WHERE NOT subscribed),'restricted',count(*) FILTER(WHERE restricted)) AS totals
    FROM directory`,[today(),clock(),input!.search,input!.filter,cursor?.order??null,cursor?.id??null,input!.limit+1])).rows[0]:null
    const selected=page?.items.slice(0,input!.limit)??[], last=selected.at(-1)
    const accounts_cursor=page&&page.items.length>input!.limit&&last?pageCursor(session,context,{id:last.psychologist_id,order:last.name}):null
    if (!admin && provider)
      await deliverNotices(db, today(), clock(), provider.mode, user.organization_id!)
    const { rows } = await db.query<Membership & {conversion_proven:boolean}>(
      `SELECT a.psychologist_id,a.name,a.crp,a.plan,a.active,
 billing_restricted(a.billing_blocked,a.billing_grace_until,$4,trial_expired(a.psychologist_id,$5)) AS billing_blocked,trial_status(a.psychologist_id,$5) AS trial,a.billing_grace_until::text AS grace_until,
 (SELECT json_build_object('version',f.version,'old_cents',f.old_cents,'cents',f.cents,'starts',f.starts::text,
 'first_due',f.first_due::text,'stage',f.stage,'accepted_at',f.accepted_at,
 'can_accept',f.stage='offered' AND NOT s.failed AND EXISTS(SELECT FROM platform_conversions v WHERE v.reference=s.reference)
 AND s.cents=contract_cents(s.reference,f.first_due))
 FROM price_offers($4) f WHERE f.reference=s.reference AND s.environment=$3 AND ($1 OR f.starts-f.notice<=$4)
 ORDER BY f.version DESC LIMIT 1) AS adjustment,
 o.method, CASE WHEN NOT $1 THEN o.payer_name END AS payer_name, CASE WHEN NOT $1 THEN o.payer_type END AS payer_type, has_plan_access(a.psychologist_id,$5) AS converted,
 EXISTS(SELECT FROM platform_conversions v WHERE v.reference=s.reference AND v.subscription_id=s.subscription_id) AS conversion_proven,
 s.ticket,coalesce(${renewable},false) AND r.id IS NULL AS renewable,
 CASE WHEN r.id IS NOT NULL THEN json_build_object('id',r.id,'due',r.due,'method',r.method,
   'cents',r.cents,'retrying',r.retry_at IS NOT NULL) END AS renewal,
 ($5::timestamptz AT TIME ZONE s.billing_zone)::date::text AS billing_today,
 coalesce(r.id IS NULL AND s.environment=$3 AND x.state='stopped' AND x.kind='subscription'
   AND s.status IN ('INACTIVE','EXPIRED') AND NOT s.failed AND ${paidUntil}>($5::timestamptz AT TIME ZONE s.billing_zone)::date,false) AS can_schedule,
 ${paidUntil}::text AS paid_until, ${balance}::float8 AS balance,
 x.cutoff::text AS cutoff,x.state AS stopping,x.kind AS stop_kind,
 CASE WHEN s.environment=$3 AND s.phase='linked' AND (x.reference IS NULL OR x.kind='checkout') THEN 'subscription'
 WHEN s.environment=$3 AND s.phase='confirming' AND x.reference IS NULL AND c.checkout_id IS NOT NULL AND c.state<>'PAID' THEN 'checkout' END AS cancellable,
 CASE WHEN $1 AND s.environment=$3 THEN c.checkout_id END AS review_checkout,
  CASE WHEN $1 AND s.environment=$3 THEN s.reference END AS review_reference,
 CASE WHEN $1 THEN (SELECT json_build_object('action',h.action,'note',h.note,'date',h.recorded_at) FROM platform_audit h WHERE h.reference=s.reference AND h.actor IS NOT NULL AND h.action IN ('recheck','verified_terminal') ORDER BY h.id DESC LIMIT 1) END AS review,
 CASE WHEN s.phase='confirming' AND c.state='ACTIVE' AND c.expires_at<=$5 THEN 'EXPIRED' ELSE c.state END AS checkout_state,
 CASE WHEN NOT $1 AND $6 AND x.reference IS NULL AND s.environment=$3 AND s.phase='confirming' AND c.state='ACTIVE' AND c.expires_at>$5 AND c.link IS NOT NULL THEN c.checkout_id END AS checkout,
 c.expires_at AS checkout_expires,
 s.first_due::text AS anchor, hist.late_count,hist.late_count>=policy.threshold AS recurring,
 s.phase,s.status,s.cents,coalesce(s.next_due,CASE WHEN s.status IS NULL THEN s.first_due END)::text AS next_due,
 coalesce(s.failed,false) AS failed,s.synced_at,
 ARRAY(SELECT ${invoiceJson}
 ${invoiceJoins}
 WHERE i.psychologist_id=a.psychologist_id ORDER BY i.due DESC,i.id LIMIT CASE WHEN $1 THEN 10 ELSE 50 END) AS invoices,
 (SELECT count(*) FROM platform_invoices i WHERE i.psychologist_id=a.psychologist_id) > CASE WHEN $1 THEN 10 ELSE 50 END AS invoices_truncated,
 CASE WHEN NOT $1 THEN (SELECT ${invoiceJson} ${invoiceJoins}
 WHERE i.psychologist_id=a.psychologist_id AND past.retired_at IS NULL
 AND ((EXISTS(SELECT FROM platform_initial_invoices f WHERE f.reference=past.reference AND f.payment_id=i.payment_id))
 OR (i.due=past.first_due AND i.financial_verified AND i.integrity_review IS NULL AND po.method IN ('PIX','BOLETO') AND i.status IN ('PENDING','OVERDUE','RECEIVED','CONFIRMED')))
 ORDER BY i.due DESC,i.id LIMIT 1) END AS initial_invoice,
 CASE WHEN NOT $1 THEN EXISTS (SELECT FROM (SELECT ${invoiceJson} AS bill ${invoiceJoins}
 WHERE i.psychologist_id=a.psychologist_id AND past.retired_at IS NULL) candidates WHERE bill->>'state'='other') END AS current_has_other

 FROM office_directory a LEFT JOIN platform_subscriptions s ON s.psychologist_id=a.psychologist_id AND s.retired_at IS NULL
 LEFT JOIN platform_orders o ON o.reference=s.reference AND o.psychologist_id=a.psychologist_id
 ${stopJoin}
 LEFT JOIN platform_renewals r ON r.previous=s.reference AND r.state='scheduled'
 CROSS JOIN (SELECT threshold,cycles FROM billing_policies WHERE starts_on<=$4 ORDER BY version DESC LIMIT 1) policy
 CROSS JOIN LATERAL (SELECT late_cycles(a.psychologist_id,$4::date,policy.cycles) AS late_count) hist
 WHERE (NOT $1::boolean AND a.psychologist_id=$2 OR $1 AND a.psychologist_id=ANY($7::uuid[])) ORDER BY a.name,a.psychologist_id`,
      [admin, user.organization_id, provider?.mode ?? null, today(), clock(), !!provider?.checkout, selected.map((r:{psychologist_id:string})=>r.psychologist_id)],
    )
    const policy = admin
      ? (
          await db.query(`SELECT version,nullif(starts_on,'-infinity'::date)::text AS starts_on,
    grace_days,threshold,cycles,reduced_days FROM billing_policies ORDER BY version DESC LIMIT 1`)
        ).rows[0]
      : undefined
    const history = admin
      ? (
          await db.query(`SELECT p.version,p.cents,p.reason,p.effective_at,a.name AS author,d.starts::text,d.notice,d.cadence,d.created_at,
      w.recorded_at AS withdrawn,w.reason AS cancel_reason,actor.name AS cancelled_by
      FROM platform_prices p JOIN accounts a ON a.id=p.changed_by LEFT JOIN platform_schedules d USING(version) LEFT JOIN platform_withdrawals w USING(version) LEFT JOIN accounts actor ON actor.id=w.actor ORDER BY p.version DESC`)
        ).rows
      : undefined
    const payerDefaults = !admin
      ? (
          await db.query(
            `SELECT a.name,a.email FROM sessions s JOIN accounts a ON a.id=s.account_id
       WHERE s.token_hash=$1 AND s.version=a.session_version AND a.active AND s.expires_at>now()`,
            [tokenHash(req.cookies.psique ?? '')],
          )
        ).rows[0]
      : undefined
    return {
      payerDefaults,
      accounts: rows.map(({conversion_proven: _proof, ...account})=>account),
      mrr:page?.mrr, accounts_cursor, totals:page?.totals,
      today: today(),
      enabled: !!provider,
      sandbox: provider?.mode === 'sandbox',
      policy,
      price: await price(db, clock()),
      notices:
        !admin && provider ? await notices(db, user.organization_id!, req, provider.mode) : [],
      history,
      card: !!provider?.checkout,
      directPix: !!provider?.directPix,
    }
  })
  app.get('/api/subscription/history', async (req,reply)=>{
    const user=await authorize(req,reply,'billing')
    if(!user)return
    const input=invoicesPage.parse(req.query), admin=user.role==='admin', session=req.cookies.psique??''
    if(!admin&&input.search) return reply.code(400).send({message:'Busca por consultório restrita à administração.'})
    const context={area:'subscription-history',org:admin?null:user.organization_id,search:input.search,filter:input.filter}
    const cursor=readCursor(session,context,input.cursor)
    if(cursor&&!z.iso.date().safeParse(cursor.order).success)return reply.code(400).send({message:'Cursor inválido. Atualize a lista.'})
    const {rows:[row]}=await db.query(`WITH classified AS MATERIALIZED (
      SELECT i.id,i.due,i.cents,a.name person,a.crp,a.email,
      ${invoiceState} AS state
      ${invoiceJoins} JOIN office_directory a ON a.psychologist_id=i.psychologist_id
      WHERE ($1::boolean OR i.psychologist_id=$2)
    ), chosen AS (
      SELECT id,due,person,crp
      FROM classified a WHERE ($4='' OR ${officeMatch('a','$4').replace('a.name','a.person')})
      AND ($5='all' OR state=$5)
      AND ($6::date IS NULL OR due<$6 OR due=$6 AND id>$7::uuid)
      ORDER BY due DESC,id LIMIT $8
    ), states AS (
      SELECT state, sum(cents)::float8 total, count(*) AS n FROM classified GROUP BY 1
    ), projected AS (
      SELECT i.id,i.due,${invoiceJson}::jsonb || jsonb_build_object('person',ch.person,'crp',ch.crp) AS item
      ${invoiceJoins} JOIN chosen ch ON ch.id=i.id
    )
    SELECT (SELECT coalesce(jsonb_agg(item ORDER BY due DESC,id),'[]') FROM projected) items,
      (SELECT coalesce(jsonb_object_agg(state,total),'{}') FROM states) totals,
      (SELECT coalesce(jsonb_object_agg(state,n),'{}') FROM states) counts`,
      [admin,user.organization_id,provider?.mode??null,input.search,input.filter,cursor?.order??null,cursor?.id??null,input.limit+1])
    const items=row.items.slice(0,input.limit), last=items.at(-1)
    const zero={paid:0,open:0,late:0,other:0,removed:0,review:0}
    return {items,totals:{...zero,...row.totals},counts:{...zero,...row.counts},
      next_cursor:row.items.length>input.limit&&last?pageCursor(session,context,{id:last.id,order:last.due}):null}
  })
  function openInvoice(paid: boolean) {
    return async (req: FastifyRequest, reply: FastifyReply) => {
      const user = await authorize(req, reply, 'owner')
      if (!user) return
      if (!provider) return unavailable(reply)
      empty.parse(req.query)
      const { id } = param.parse(req.params)
      const load = async () =>
        (
          await db.query(
            `SELECT i.invoice_url,i.payment_id,i.subscription_id,s.customer_id,i.cents,i.due::text,o.method, i.xmin::text AS revision FROM platform_invoices i
 JOIN platform_subscriptions s USING(psychologist_id,subscription_id)
 LEFT JOIN platform_orders o ON o.reference=s.reference
 LEFT JOIN platform_stops x ON x.reference=s.reference
 WHERE i.psychologist_id=$1 AND i.id=$2 AND s.environment=$3
 AND i.financial_verified AND i.integrity_review IS NULL
 AND (o.reference IS NULL OR i.cents=contract_cents(s.reference,i.due,i.payment_id))
 AND CASE WHEN $4::boolean THEN o.method IN ('PIX','BOLETO') AND i.status IN ${paidOnline}
      ELSE o.method IS DISTINCT FROM 'CREDIT_CARD' AND i.status IN ${payable}
       AND (x.kind IS DISTINCT FROM 'subscription' OR i.due<=x.cutoff) END`,
            [user.organization_id, id, provider.mode, paid],
          )
        ).rows[0]
      const row = await load()
      const unavailableInvoice = () =>
        reply.code(404).send({ message: 'Fatura indisponível. Atualize a assinatura.' })
      if (!row || !safeInvoice(provider.mode, row.invoice_url)) return unavailableInvoice()
      let remote
      try {
        remote = await provider.payment(row.payment_id)
      } catch {
        return reply
          .code(503)
          .send({ message: 'O Asaas não confirmou a fatura. Tente atualizar a assinatura.' })
      }
      const url = safeInvoice(provider.mode, remote.invoiceUrl)
      if (
        !url ||
        remote.deleted ||
        remote.id !== row.payment_id ||
        remote.subscription !== row.subscription_id ||
        remote.customer !== row.customer_id ||
        remote.value !== row.cents ||
        (remote.originalDueDate ?? remote.dueDate) !== row.due ||
        (row.method && !invoiceMethodMatches(row.method, remote)) ||
        !(paid ? ['RECEIVED', 'CONFIRMED'] : ['PENDING', 'OVERDUE']).includes(remoteInvoiceState(remote))
      )
        return unavailableInvoice()
      // O recurso individual não demonstra que não exista outra cobrança
      // ativa da mesma competência. Releia a lista antes de liberar pagamento.
      if (!paid) {
        try {
          const list = await provider.invoices(row.subscription_id)
          const matches = list.filter(i => (i.originalDueDate??i.dueDate)===row.due && !terminalInvoice(remoteInvoiceState(i)))
          if (list.filter(i=>i.id===row.payment_id).length!==1 || matches.length!==1 || matches[0].id!==row.payment_id || matches[0].customer!==row.customer_id ||
              matches[0].subscription!==row.subscription_id || matches[0].value!==row.cents ||
              (row.method && !invoiceMethodMatches(row.method,matches[0])) ||
              !['PENDING','OVERDUE'].includes(remoteInvoiceState(matches[0]))) return unavailableInvoice()
        } catch {
          return reply.code(503).send({message:'O Asaas não confirmou a competência. Atualize a assinatura.'})
        }
      }
      // Não manter locks enquanto o provedor responde. Reautorizar e conferir
      // o mesmo snapshot antes de liberar o endereço hospedado.
      const current = await authorize(req, reply, 'owner')
      if (!current || current.organization_id !== user.organization_id) return
      const fresh = await load()
      if (!fresh || fresh.revision !== row.revision || fresh.invoice_url !== row.invoice_url)
        return unavailableInvoice()
      return reply.redirect(url, 302)
    }
  }
  app.get('/api/subscription/invoices/:id', openInvoice(false))
  app.get('/api/subscription/invoices/:id/paid', openInvoice(true))
}
