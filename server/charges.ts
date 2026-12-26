import { patientPageInput, pageCursor, readCursor, patientMatch } from './paging.ts'
import { readyReceiver } from './receiver-orders.ts'
import { transaction, ownerWrite, holdActiveOffice, requireOwner } from './owner-access.ts'
import { timingSafeEqual, randomUUID } from 'node:crypto'
import { queueCharge, type Mail } from './mail.ts'
import { z } from 'zod'
import type { Pool, PoolClient } from 'pg'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { chargeOrder, manualCharge, type Charge, type ChargeChoice, type ClinicCharge, type ChargeDashboard } from '../contracts.ts'
import { tokenHash } from './auth.ts'
import { portalToken, viewer, type Owner } from './portal-access.ts'
import { retiredInvoiceProof, sameRetiredProof } from './receiver-invoice.ts'
import type { Receiving } from './receiver.ts'
import type { ChargeProvider, ChargeRequest } from './charge-provider.ts'

export const chargeHook = '/api/webhooks/local/charges'
const param = z.strictObject({ id: z.uuid() })
const empty = z.strictObject({})
const changes = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }
const eventBody = z.strictObject({
  id: z.string().regex(/^local-b-evt-[a-zA-Z0-9_-]{1,100}$/),
  event: z.enum(['PAYMENT_CREATED', 'PAYMENT_RECEIVED', 'PAYMENT_OVERDUE']),
  psychologist_id: z.uuid(),
  reference: z.string().regex(/^local-b-[a-f0-9-]{36}$/),
  payment_id: z.string().regex(/^sim_b_[a-f0-9-]{36}$/),
  cents: z.int().positive(),
})
type Event = z.infer<typeof eventBody>
type Stored = ChargeRequest & {
  id: string
  payment_id: string | null
  state: Charge['state']
  messageId?: string
}
export const chargeJoins = `JOIN appointments ap ON ap.psychologist_id=c.psychologist_id AND ap.patient_id=c.patient_id AND ap.id=c.appointment_id
 LEFT JOIN receiver_orders ro ON ro.organization_id=c.psychologist_id AND ro.charge_id=c.id
 LEFT JOIN receiver_accounts ra ON ra.organization_id=ro.organization_id AND ra.environment=ro.environment AND ra.wallet=ro.wallet`
const session = `to_char(ap.starts_at AT TIME ZONE coalesce((SELECT calendar_zone FROM organizations WHERE id=ap.psychologist_id),$2),'YYYY-MM-DD HH24:MI')`
export const chargeState = ` CASE WHEN c.source='asaas' AND c.state IN ('open','late') AND (ra.state IS DISTINCT FROM 'connected' OR ro.environment IS DISTINCT FROM $4::text) THEN 'review'
 WHEN c.source='asaas' AND c.state NOT IN ('open','late') THEN c.state
 WHEN c.state='paid' THEN 'paid' WHEN ap.status='cancelled' THEN 'cancelled'
 WHEN c.state='open' AND c.due<($3::timestamptz AT TIME ZONE coalesce((SELECT calendar_zone FROM organizations WHERE id=c.psychologist_id),$2))::date THEN 'late' ELSE c.state END`
const projection = `c.id,c.source,CASE WHEN c.source='asaas' THEN invoice_shared(c.id) END AS shared,c.due::text,c.cents,c.method,ro.settlement_method,ro.refunded_cents,ro.refund_pending,coalesce(ro.mode,ap.mode) AS mode,ro.environment,
 ${session.replace('ap.starts_at', 'coalesce(ro.starts_at,ap.starts_at)')} AS session,
 ${chargeState} AS state`
export const portalChargeFields=(mode:'sandbox'|'production'|null)=>
 projection.replace('$4::text',mode==null?'NULL':mode==='production'?"'production'":"'sandbox'")
export const portalChargeState=(mode:'sandbox'|'production'|null)=>
 chargeState.replace('$4::text',mode==null?'NULL':mode==='production'?"'production'":"'sandbox'")
export const portalChargeWhere=(simulation:boolean)=>
 `c.source${simulation?"='simulation'":"<>'simulation'"} AND c.psychologist_id=v.psychologist_id AND c.patient_id=v.id AND c.state<>'confirming'`
export const statement=(simulation:boolean, mode:'sandbox'|'production'|null)=>
 `ARRAY(SELECT row_to_json(item) FROM (
 SELECT ${portalChargeFields(mode)} FROM patient_charges c ${chargeJoins}
 WHERE ${portalChargeWhere(simulation)}
 ORDER BY c.due DESC,c.id LIMIT 101) item) AS charges`

async function locked(tx: PoolClient, owner: string, key: string, byReference = false) {
  // Match ownerWrite's lock order: lock organization before touching charge.
  // Otherwise a concurrent duplicate request can hold the organization while
  // waiting on the charge this reconciliation has already locked.
  const active = await tx.query('SELECT id FROM organizations WHERE id=$1 AND active FOR SHARE', [owner])
  if (!active.rowCount) return
  return (
    await tx.query<Stored>(
      `SELECT c.*,c.due::text FROM patient_charges c
 ${chargeJoins} JOIN patients p ON p.psychologist_id=c.psychologist_id AND p.id=c.patient_id
 JOIN clinics a ON a.psychologist_id=c.psychologist_id
 WHERE c.source='simulation' AND c.psychologist_id=$1 AND c.${byReference ? 'reference' : 'id'}=$2 AND ap.status<>'cancelled'
 AND a.active FOR UPDATE OF c FOR SHARE OF ap,a,p`,
      [owner, key],
    )
  ).rows[0]
}

// O evento apenas provoca a leitura. As chaves, a referência e o valor devem coincidir
// com a reserva local antes de registrar o evento ou liberar uma segunda via.
async function reconcile(tx: PoolClient, provider: ChargeProvider, row: Stored, event?: Event) {
  const result = await provider.read(tx, row.psychologist_id, row.reference)
  if (
    !result ||
    result.psychologist_id !== row.psychologist_id ||
    result.patient_id !== row.patient_id ||
    result.appointment_id !== row.appointment_id ||
    result.reference !== row.reference ||
    result.cents !== row.cents ||
    result.method !== row.method ||
    result.due !== row.due ||
    (row.payment_id && result.payment_id !== row.payment_id) ||
    (event &&
      (event.payment_id !== result.payment_id ||
        event.cents !== row.cents ||
        event.reference !== row.reference ||
        event.psychologist_id !== row.psychologist_id))
  )
    return false
  if (event) {
    const inserted = await tx.query(
      `INSERT INTO patient_charge_events(event_id,psychologist_id,patient_id,charge_id,kind)
 VALUES($1,$2,$3,$4,$5) ON CONFLICT(event_id) DO NOTHING`,
      [event.id, row.psychologist_id, row.patient_id, row.id, event.event],
    )
    if (!inserted.rowCount) {
      return !!(
        await tx.query(
          `SELECT 1 FROM patient_charge_events WHERE event_id=$1 AND psychologist_id=$2 AND patient_id=$3 AND charge_id=$4 AND kind=$5`,
          [event.id, row.psychologist_id, row.patient_id, row.id, event.event],
        )
      ).rowCount
    }
  }
  const state = row.state === 'paid' ? 'paid' : result.state
  await tx.query(
    'UPDATE patient_charges SET state=$3,payment_id=$4 WHERE psychologist_id=$1 AND id=$2',
    [row.psychologist_id, row.id, state, result.payment_id],
  )
  if (row.state === 'confirming' && state !== 'paid')
    row.messageId = await queueCharge(tx, row, false)
  row.state = state
  return true
}

export function chargeRoutes(
  app: FastifyInstance,
  db: Pool,
  authorize: Owner,
  provider: ChargeProvider,
  mail: Mail,
  clock: () => Date,
  zone: string,
  secret?: string,
  receiving: Receiving | null = null,
) {
  const missing = (reply: FastifyReply) =>
    reply.code(404).send({ message: 'Cobrança indisponível.' })
  const pending = (reply: FastifyReply) => reply.code(202).send({ pending: true })
  // O financeiro do titular abrange todos os profissionais. Busca e cursores
  // ficam no corpo, sem nomes/e-mails em URL. Nenhum filtro depende da página.
  const choiceInput = patientPageInput
    .omit({ active_only: true })
    .extend({ patient_id: z.uuid().optional() })
  const pageInput = choiceInput.extend({
    limit: z.int().min(1).max(100).default(50),
    filter: z.enum(['all', 'paid', 'open', 'late']).default('all'),
  })
  type Query = z.infer<typeof pageInput>
  const eligible = `ap.psychologist_id=$1 AND ap.status<>'cancelled' AND NOT EXISTS
    (SELECT FROM patient_charges c WHERE c.psychologist_id=$1 AND c.appointment_id=ap.id AND (c.retired_at IS NULL OR c.state<>'cancelled'))`
  const source = mail.simulation ? "='simulation'" : "<>'simulation'"
  function criteria(query: Query) {
    return { search: query.search, patient: query.patient_id ?? null, limit: query.limit }
  }
  async function choices(
    tx: PoolClient,
    owner: string,
    token: string,
    input: z.infer<typeof choiceInput>,
  ) {
    const context = {
      purpose: 'charge-choices',
      org: owner,
      ...criteria({ ...input, filter: 'all' }),
    }
    const cursor = readCursor(token, context, input.cursor)
    if (cursor && !z.iso.datetime().safeParse(cursor.order).success)
      throw Object.assign(new Error('Cursor inválido.'), { statusCode: 400 })
    const { rows } = await tx.query<ChargeChoice & { page_time: string }>(
      `SELECT ap.id,ap.id AS appointment_id,ap.patient_id,ap.revision,p.name,p.contact_revision,${session} AS session,
       pr.display_name AS professional_name,
       coalesce(CASE WHEN p.professional_id=ap.professional_id THEN p.fee_cents END,av.fee_cents) AS fee_cents,to_char(ap.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS page_time
       FROM appointments ap JOIN patients p ON p.id=ap.patient_id AND p.psychologist_id=ap.psychologist_id
       JOIN professional_profiles pr ON pr.organization_id=ap.psychologist_id AND pr.account_id=ap.professional_id
       LEFT JOIN availability av ON av.psychologist_id=ap.psychologist_id AND av.professional_id=ap.professional_id
       WHERE ${eligible} AND ($3::uuid IS NULL OR ap.patient_id=$3)
       AND ($3::uuid IS NOT NULL OR $4::text='' OR ${patientMatch('$4::text')})
       AND ($5::timestamptz IS NULL OR (ap.starts_at,ap.id)<($5::timestamptz,$6::uuid))
       ORDER BY ap.starts_at DESC,ap.id DESC LIMIT $7`,
      [
        owner,
        zone,
        input.patient_id ?? null,
        input.search,
        cursor?.order ?? null,
        cursor?.id ?? null,
        input.limit + 1,
      ],
    )
    const items = rows.slice(0, input.limit),
      last = items.at(-1)
    return {
      items: items.map(({ page_time, ...item }) => item),
      next_cursor:
        last && rows.length > input.limit
          ? pageCursor(token, context, { order: last.page_time, id: last.id })
          : null,
    }
  }
  async function patients(
    tx: PoolClient,
    owner: string,
    token: string,
    input: z.infer<typeof patientPageInput>,
  ) {
    const context = {
      purpose: 'charge-patients',
      org: owner,
      search: input.search,
      active: input.active_only,
      limit: input.limit,
    }
    const cursor = readCursor(token, context, input.cursor)
    const { rows } = await tx.query<{ id: string; name: string; email: string }>(
      `SELECT p.id,p.name,p.email FROM patients p WHERE psychologist_id=$1
       AND (NOT $2::boolean OR p.portal_password IS NOT NULL)
       AND ($3::text='' OR ${patientMatch('$3::text')})
       AND ($4::text IS NULL OR (p.name COLLATE "C",p.id)>($4::text COLLATE "C",$5::uuid))
       ORDER BY p.name COLLATE "C",p.id LIMIT $6`,
      [
        owner,
        input.active_only,
        input.search,
        cursor?.order ?? null,
        cursor?.id ?? null,
        input.limit + 1,
      ],
    )
    const items = rows.slice(0, input.limit),
      last = items.at(-1)
    return {
      items,
      next_cursor:
        last && rows.length > input.limit
          ? pageCursor(token, context, { order: last.name, id: last.id })
          : null,
    }
  }
  for (const method of ['GET', 'POST'] as const)
    app.route({
      method,
      url: method === 'GET' ? '/api/charges/patients' : '/api/charges/patients/page',
      handler: async (req, reply) => {
        const owner = await authorize(req, reply)
        if (!owner) return
        empty.parse(req.query)
        const input = patientPageInput.parse(method === 'GET' ? {} : req.body)
        return ownerWrite(db, owner, req, (tx) => patients(tx, owner, req.cookies.psique!, input))
      },
    })
  app.post('/api/charges/choices/page', async (req, reply) => {
    const owner = await authorize(req, reply)
    if (!owner) return
    empty.parse(req.query)
    const input = choiceInput.parse(req.body)
    return ownerWrite(db, owner, req, (tx) => choices(tx, owner, req.cookies.psique!, input))
  })
  // O agregado precisa percorrer o conjunto filtrado, mas somente a página
  // calcula links, histórico e campos de ação. A visão geral não lê esses dados.
  const matched = `SELECT c.id,c.due,c.cents,p.name,${chargeState} AS state
    FROM patient_charges c ${chargeJoins} JOIN patients p
      ON p.id=c.patient_id AND p.psychologist_id=c.psychologist_id
    WHERE c.psychologist_id=$1 AND c.source${source}
      AND ($5::uuid IS NULL OR c.patient_id=$5)
      AND ($5::uuid IS NOT NULL OR $6::text='' OR ${patientMatch('$6::text')})`
  const totals = `(SELECT jsonb_object_agg(s.state,jsonb_build_object('count',s.n,'cents',s.cents))
    FROM (SELECT v.state,count(m.id) AS n,coalesce(sum(m.cents),0) AS cents
    FROM (VALUES ('paid'),('open'),('late')) v(state) LEFT JOIN matched m ON m.state=v.state GROUP BY v.state)s)`
  app.get('/api/charges/summary', async (req, reply) => {
    const owner = await authorize(req, reply)
    if (!owner) return
    empty.parse(req.query)
    return ownerWrite(db, owner, req, async (tx) => {
      const {
        rows: [result],
      } = await tx.query<Omit<ChargeDashboard, 'simulation'>>(
        `WITH matched AS MATERIALIZED (${matched})
         SELECT ${totals} AS totals,ARRAY(SELECT row_to_json(x) FROM
          (SELECT id,due::text,cents,name,state FROM matched WHERE state IN ('open','late') ORDER BY due,id LIMIT 4)x) AS preview`,
        [owner, zone, clock(), mail.receiverMode, null, ''],
      )
      return { ...result, simulation: mail.simulation }
    })
  })
  async function history(
    tx: PoolClient,
    owner: string,
    token: string,
    input: Query,
    includeChoices: boolean,
  ) {
    const ready = mail.receiverMode
      ? (await tx.query(readyReceiver, [owner, mail.receiverMode])).rows[0]
      : undefined
    const now = clock()
    const today = (
      await tx.query<{ today: string }>(
        `SELECT to_char($3::timestamptz AT TIME ZONE coalesce((SELECT calendar_zone FROM organizations WHERE id=$1),$2),'YYYY-MM-DD') AS today`,
        [owner, zone, now],
      )
    ).rows[0].today
    const context = {
      purpose: 'charge-history',
      org: owner,
      mode: mail.receiverMode,
      simulation: mail.simulation,
      day: today,
      filter: input.filter,
      ...criteria(input),
    }
    const cursor = readCursor(token, context, input.cursor)
    if (cursor && !z.iso.date().safeParse(cursor.order).success)
      throw Object.assign(new Error('Cursor inválido.'), { statusCode: 400 })
    const {
      rows: [data],
    } = await tx.query<{ items: ClinicCharge[]; totals: ChargeDashboard['totals'] }>(
      `WITH matched AS MATERIALIZED (${matched}),
      page AS (SELECT id,due FROM matched WHERE ($7::text='all' OR state=$7)
        AND ($8::date IS NULL OR (due,id)>($8::date,$9::uuid)) ORDER BY due,id LIMIT $10)
      SELECT ${totals} AS totals,ARRAY(SELECT row_to_json(item) FROM (
      SELECT ${projection},c.patient_id,p.name,p.contact_revision,c.sent,p.portal_password IS NOT NULL AS activated,
      (SELECT pr.display_name FROM professional_profiles pr WHERE pr.organization_id=ap.psychologist_id AND pr.account_id=ap.professional_id) AS professional_name,
      (ro.environment=$4::text AND ra.state='connected') AS connected,
      (c.source='asaas' AND ro.issuing_at IS NULL AND ro.stop_at IS NULL AND ro.version=ra.version AND ra.state='connected' AND ro.environment=$4::text AND c.due>=($3::timestamptz AT TIME ZONE coalesce((SELECT calendar_zone FROM organizations WHERE id=c.psychologist_id),$2))::date) AS resume,
      ARRAY(SELECT json_build_object('state',r.state,'author',a.name,'at',r.recorded_at)
       FROM manual_receipts r JOIN accounts a ON a.id=r.actor WHERE r.organization_id=c.psychologist_id AND r.patient_id=c.patient_id AND r.charge_id=c.id ORDER BY r.recorded_at,r.state) AS history
       FROM page JOIN patient_charges c ON c.id=page.id AND c.psychologist_id=$1 ${chargeJoins}
       JOIN patients p ON p.id=c.patient_id AND p.psychologist_id=c.psychologist_id ORDER BY page.due,page.id)item) AS items`,
      [
        owner,
        zone,
        now,
        mail.receiverMode,
        input.patient_id ?? null,
        input.search,
        input.filter,
        cursor?.order ?? null,
        cursor?.id ?? null,
        input.limit + 1,
      ],
    )
    const items = data.items.slice(0, input.limit),
      last = items.at(-1)
    const selection = includeChoices
      ? await choices(tx, owner, token, { search: '', limit: 25 })
      : { items: [], next_cursor: null }
    return {
      ...data,
      items,
      today,
      simulation: mail.simulation,
      receiver: ready ? { version: ready.version, environment: ready.environment } : undefined,
      next_cursor:
        last && data.items.length > input.limit
          ? pageCursor(token, context, { order: last.due, id: last.id })
          : null,
      choices: selection.items,
      choices_next_cursor: selection.next_cursor,
    }
  }
  for (const method of ['GET', 'POST'] as const)
    app.route({
      method,
      url: method === 'GET' ? '/api/charges' : '/api/charges/page',
      handler: async (req, reply) => {
        const owner = await authorize(req, reply)
        if (!owner) return
        empty.parse(req.query)
        const input = pageInput.parse(method === 'GET' ? {} : req.body)
        return ownerWrite(db, owner, req, (tx) =>
          history(tx, owner, req.cookies.psique!, input, method === 'GET'),
        )
      },
    })

  async function record(tx: PoolClient, org: string, actor: string, id: string) {
    await tx.query(
      `INSERT INTO manual_receipts(organization_id,patient_id,charge_id,state,actor,recorded_at,cents,method,due)
 SELECT psychologist_id,patient_id,id,state,$3,$4,cents,method,due FROM patient_charges WHERE psychologist_id=$1 AND id=$2 AND source='manual'`,
      [org, id, actor, clock()],
    )
  }
  const unavailable = (reply: FastifyReply) =>
    reply
      .code(409)
      .send({ message: 'Consulta indisponível, alterada ou já cobrada. Atualize a lista.' })
  if (!mail.simulation)
    app.post('/api/charges/:id/receive', changes, async (req, reply) => {
      const owner = await authorize(req, reply)
      if (!owner) return
      const { id } = param.parse(req.params)
      empty.parse(req.query)
      const input = z
        .strictObject({ cents: z.int().positive(), consent: z.literal('received') })
        .parse(req.body)
      const status = await ownerWrite(db, owner, req, async (tx, actor) => {
        const row = (
          await tx.query(
            `SELECT c.state,ap.status FROM patient_charges c ${chargeJoins}
 WHERE c.psychologist_id=$1 AND c.id=$2 AND c.source='manual' AND c.cents=$3
 FOR UPDATE OF c FOR SHARE OF ap`,
            [owner, id, input.cents],
          )
        ).rows[0]
        if (!row) return false
        if (row.state === 'paid') return true
        if (row.status === 'cancelled' || row.state !== 'open') return false
        await tx.query(
          "UPDATE patient_charges SET state='paid' WHERE psychologist_id=$1 AND id=$2 AND source='manual' AND state='open'",
          [owner, id],
        )
        await record(tx, owner, actor.id, id)
        return true
      })
      return status ? { paid: true, manual: true } : missing(reply)
    })

  // Todos os meios disputam a mesma reserva. Nunca transformar uma reserva em baixa manual.
  app.post(
    mail.simulation ? '/api/charges' : '/api/charges/manual',
    changes,
    async (req, reply) => {
      const owner = await authorize(req, reply)
      if (!owner) return
      empty.parse(req.query)
      const input = mail.simulation ? chargeOrder.parse(req.body) : manualCharge.parse(req.body)
      const manual = 'state' in input
      let proof: string | undefined
      try {
        proof = await transaction(db, async (tx) => {
          if (!(await holdActiveOffice(tx, owner))) return
          await requireOwner(tx, owner, req)
          return retiredInvoiceProof(
            tx,
            receiving,
            owner,
            input.patient_id,
            input.appointment_id,
            clock,
            zone,
          )
        })
      } catch (error) {
        if ((error as { statusCode?: number }).statusCode === 403) throw error
      }
      if (proof === undefined)
        return reply
          .code(409)
          .send({
            message: 'Confira a retirada anterior no Asaas antes de registrar outra cobrança.',
          })
      const row = await ownerWrite(db, owner, req, async (tx, actor) => {
        if (!manual) {
          const local = (
            await tx.query('SELECT calendar_zone FROM organizations WHERE id=$1', [owner])
          ).rows[0]
          const today = new Intl.DateTimeFormat('sv-SE', {
            timeZone: local.calendar_zone ?? zone,
          }).format(clock())
          if (input.due < today) return 'past'
        }
        if (!(await sameRetiredProof(tx, owner, input.patient_id, input.appointment_id, proof!)))
          return
        const {
          rows: [saved],
        } = await tx.query<ChargeRequest & { id: string }>(
          `INSERT INTO patient_charges(psychologist_id,patient_id,appointment_id,cents,method,due,source,state,reference)
 SELECT ap.psychologist_id,ap.patient_id,ap.id,$4,$5,$6,$8,$9,$10 FROM appointments ap
 WHERE ap.psychologist_id=$1 AND ap.patient_id=$2 AND ap.id=$3 AND ap.revision=$7 AND ap.status<>'cancelled'
 AND NOT EXISTS (SELECT FROM patient_charges prior WHERE prior.psychologist_id=$1
 AND prior.appointment_id=ap.id AND prior.retired_at IS NOT NULL AND prior.state<>'cancelled')
 FOR SHARE OF ap
 ON CONFLICT(psychologist_id,appointment_id) WHERE retired_at IS NULL DO NOTHING RETURNING id,psychologist_id,patient_id,appointment_id,reference,cents,method,due::text`,
          [
            owner,
            input.patient_id,
            input.appointment_id,
            input.amount,
            input.method,
            input.due,
            input.revision,
            manual ? 'manual' : 'simulation',
            manual ? input.state : 'confirming',
            (manual ? 'manual-b-' : 'local-b-') + randomUUID(),
          ],
        )
        if (saved && manual) await record(tx, owner, actor.id, saved.id)
        return saved
      })
      if (row === 'past')
        return reply
          .code(400)
          .send({
            message: 'Revise os campos.',
            fields: { due: ['Escolha hoje ou uma data futura.'] },
          })
      if (!row) return unavailable(reply)
      if (manual) return reply.code(201).send({ manual: true, paid: input.state === 'paid' })
      try {
        const { id, ...order } = row
        await provider.create(order)
        const ok = await transaction(db, async (tx) => {
          const charge = await locked(tx, owner, id)
          if (!charge || !(await reconcile(tx, provider, charge))) return false
          return { id: charge.messageId }
        })
        if (ok) {
          await mail.flush(ok.id)
          return reply.code(201).send({ pending: false, queued: !!ok.id })
        }
      } catch {
        /* A reserva persiste. Só permitimos conciliar a referência. */
      }
      return pending(reply)
    },
  )
  if (!mail.simulation) {
    const disabled = async (_req: unknown, reply: FastifyReply) =>
      reply.code(503).send({ message: 'Cobranças de pacientes indisponíveis.' })
    for (const path of [
      '/api/charges',
      '/api/charges/:id/resend',
      '/api/charges/:id/reconcile',
      chargeHook,
      '/api/portal/charges/:id/simulate',
    ])
      app.post(path, disabled)
    app.get('/api/portal/charges/:id', disabled)
    return
  }
  for (const action of ['resend', 'reconcile']) {
    app.post('/api/charges/:id/' + action, changes, async (req, reply) => {
      const owner = await authorize(req, reply)
      if (!owner) return
      empty.parse(req.query)
      empty.parse(req.body)
      const { id } = param.parse(req.params)
      const result = await ownerWrite(db, owner, req, async (tx) => {
        const row = await locked(tx, owner, id)
        if (!row || row.state === 'paid' || (action === 'resend' && row.state === 'confirming'))
          return 'missing'
        if (!(await reconcile(tx, provider, row))) return 'pending'
        const paid = (row.state as string) === 'paid'
        const messageId =
          action === 'resend' && !paid ? await queueCharge(tx, row, true) : row.messageId
        return { paid, messageId }
      })
      if (result === 'missing') return missing(reply)
      if (result === 'pending') return pending(reply)
      await mail.flush(result.messageId)
      return { pending: false, paid: result.paid, queued: !!result.messageId }
    })
  }

  app.post(
    chargeHook,
    {
      onRequest: async (req, reply) => {
        const token = req.headers['x-local-charge-token']
        if (
          !secret ||
          secret.length < 32 ||
          typeof token !== 'string' ||
          !timingSafeEqual(Buffer.from(tokenHash(secret)), Buffer.from(tokenHash(token)))
        )
          return reply.code(401).send({ message: 'Não autorizado.' })
      },
    },
    async (req, reply) => {
      empty.parse(req.query)
      const event = eventBody.parse(req.body)
      const ok = await transaction(db, async (tx) => {
        const row = await locked(tx, event.psychologist_id, event.reference, true)
        return row && (await reconcile(tx, provider, row, event))
      })
      if (!ok) return reply.code(409).send({ message: 'Evento incompatível.' })
      return { received: true }
    },
  )

  // A segunda via e o checkout são locais. O identificador do link não concede acesso.
  for (const method of ['GET', 'POST'] as const) {
    app.route({
      method,
      url: '/api/portal/charges/:id' + (method === 'POST' ? '/simulate' : ''),
      ...changes,
      handler: async (req, reply) => {
        empty.parse(req.query)
        if (method === 'POST') empty.parse(req.body)
        const { id } = param.parse(req.params)
        const result = await transaction(db, async (tx) => {
          const {
            rows: [item],
          } = await tx.query(
            `WITH viewer AS (${viewer} FOR SHARE OF a,p,s)
 SELECT ${projection.replace('$4::text', 'NULL')},c.psychologist_id,v.office_name,coalesce(v.calendar_zone,$2) AS zone,
   (SELECT pr.display_name FROM professional_profiles pr WHERE pr.organization_id=ap.psychologist_id AND pr.account_id=ap.professional_id) AS professional
 FROM viewer v JOIN patient_charges c ON c.psychologist_id=v.psychologist_id AND c.patient_id=v.id
 ${chargeJoins} WHERE c.source='simulation' AND c.id=$4 AND c.state IN ('open','late') AND ap.status<>'cancelled' FOR UPDATE OF c FOR SHARE OF ap`,
            [portalToken(req), zone, clock(), id],
          )
          if (!item) return
          const { psychologist_id, ...bill } = item
          if (method === 'GET') return { ...bill, simulation: true }
          const row = await locked(tx, psychologist_id, id)
          if (!row || !row.payment_id) return
          const confirmed = await tx.query(
            `UPDATE simulated_payments SET state='paid' WHERE psychologist_id=$1 AND reference=$2 AND payment_id=$3 AND patient_id=$4`,
            [psychologist_id, row.reference, row.payment_id, row.patient_id],
          )
          if (
            !confirmed.rowCount ||
            !(await reconcile(tx, provider, row, {
              id: 'local-b-evt-' + randomUUID(),
              event: 'PAYMENT_RECEIVED',
              psychologist_id,
              reference: row.reference,
              payment_id: row.payment_id,
              cents: row.cents,
            })) ||
            row.state !== 'paid'
          )
            throw new Error('Conciliação indisponível.')
          return { simulated: true }
        })
        return result ?? missing(reply)
      },
    })
  }
}
