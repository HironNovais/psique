import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Pool, PoolClient } from 'pg'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { hostedOrder } from '../contracts.ts'
import { holdActiveOffice, ownerWrite, requireOwner, transaction } from './owner-access.ts'
import { viewer, portalToken, type Owner } from './portal-access.ts'
import { queueCharge, type Mail } from './mail.ts'
import { payerTag, payerIdentityTag, receiverClient, type Receiving } from './receiver.ts'
import {
  applyInvoiceProbe,
  CreationRefused,
  confirmPayer,
  inspectInvoice,
  readOrder,
  readInvoiceWithoutLocks,
  retiredInvoiceProof,
  sameRetiredProof,
  type InvoiceProbe,
  type Payer,
} from './receiver-invoice.ts'
import { hookRoutes, requireHook } from './receiver-hooks.ts'

type Context = { db: Pool; b: Receiving; clock: () => Date; zone: string }
type Step = 'resume' | 'customer' | 'issue' | 'remove' | 'read' | 'resend'
type Outcome = {
  next?: Step
  message?: string
  state?: string
  pending?: boolean
  missing?: boolean
  refused?: boolean
}

export const readyReceiver = `SELECT a.version,a.environment,a.wallet FROM receiver_accounts a
 JOIN receiver_hooks h USING(organization_id,environment,wallet)
 WHERE a.organization_id=$1 AND a.environment=$2 AND a.state='connected' AND h.provisioned=a.version`

async function audit(
  tx: PoolClient,
  id: string,
  action: string,
  state: string,
  now: Date,
  actor?: string,
  refundedCents?: number,
  refundPending?: boolean,
) {
  await tx.query(
    'INSERT INTO receiver_history(charge_id,action,state,recorded_at,actor,refunded_cents,refund_pending) VALUES($1,$2,$3,$4,$5,$6,$7)',
    [id, action, state, now, actor, refundedCents, refundPending],
  )
}

async function share(tx: PoolClient, id: string, revision: number, actor: string, now: Date) {
  await tx.query(
    `INSERT INTO receiver_sharing(charge_id,contact_revision,actor,recorded_at,consent)
 VALUES($1,$2,$3,$4,'share-v1') ON CONFLICT DO NOTHING`,
    [id, revision, actor, now],
  )
}

async function reserve({ db, b, clock, zone }: Context, org: string, req: FastifyRequest) {
  const input = hostedOrder.parse(req.body)
  if (input.environment !== b.config.mode || !b.config.webhook) return
  const proof = await transaction(db, async (tx) => {
    if (!(await holdActiveOffice(tx, org))) return
    await requireOwner(tx, org, req)
    const account = (await tx.query(readyReceiver, [org, input.environment])).rows[0]
    if (!account || account.version !== input.version) return
    try {
      const verified = await receiverClient(tx, b, org, account.wallet, input.version)
      await requireHook(tx, b, org, verified)
      const history = await retiredInvoiceProof(
        tx,
        b,
        org,
        input.patient_id,
        input.appointment_id,
        clock,
        zone,
        { wallet: account.wallet, client: verified },
      )
      return history === undefined ? undefined : { wallet: account.wallet as string, history }
    } catch {
      return
    }
  })
  if (!proof) return
  return ownerWrite(db, org, req, async (tx, actor) => {
    const account = (await tx.query(readyReceiver + ' FOR SHARE OF a,h', [org, input.environment]))
      .rows[0]
    if (!account || account.version !== input.version || account.wallet !== proof.wallet) return
    await requireOwner(tx, org, req)
    if (!(await sameRetiredProof(tx, org, input.patient_id, input.appointment_id, proof.history)))
      return
    const ref = 'psique-b-' + randomUUID()
    const chargeId = randomUUID()
    const identity = payerIdentityTag(
      b.config.master,
      org,
      input.environment,
      account.wallet,
      input.document,
    )
    const args = [org, input.environment, account.wallet, identity]
    const fresh = (
      await tx.query<{ id: string }>(
        'INSERT INTO receiver_customers(organization_id,environment,wallet,identity_tag,reference,creator_charge_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(organization_id,environment,wallet,identity_tag) WHERE refused_at IS NULL DO NOTHING RETURNING id',
        [...args, 'psique-b-payer-' + randomUUID(), chargeId, clock()],
      )
    ).rows[0]
    const binding =
      fresh ??
      (
        await tx.query<{ id: string }>(
          'SELECT id FROM receiver_customers WHERE organization_id=$1 AND environment=$2 AND wallet=$3 AND identity_tag=$4 AND refused_at IS NULL',
          args,
        )
      ).rows[0]
    if (!binding) return

    const row = (
      await tx.query(
        `WITH visit AS (
 SELECT ap.* FROM appointments ap JOIN organizations a ON a.id=ap.psychologist_id JOIN patients p ON p.id=ap.patient_id AND p.psychologist_id=ap.psychologist_id WHERE ap.psychologist_id=$1 AND p.contact_revision=$16
 AND ap.patient_id=$2 AND ap.id=$3 AND ap.revision=$4 AND ap.status<>'cancelled'
 AND NOT EXISTS (SELECT FROM patient_charges prior WHERE prior.psychologist_id=$1
 AND prior.appointment_id=ap.id AND prior.retired_at IS NOT NULL
 AND prior.state<>'cancelled')
 AND $7::date>=($9::timestamptz AT TIME ZONE coalesce(a.calendar_zone,$10))::date FOR SHARE OF ap,p),
 saved AS (INSERT INTO patient_charges(id,psychologist_id,patient_id,appointment_id,cents,method,due,reference,source)
 SELECT $17,psychologist_id,patient_id,id,$5,$6,$7,$8,'asaas' FROM visit
 ON CONFLICT(psychologist_id,appointment_id) WHERE retired_at IS NULL DO NOTHING RETURNING id)
 INSERT INTO receiver_orders(organization_id,patient_id,charge_id,environment,wallet,version,reserved_at,retry_at,payer_tag,actor,starts_at,mode,customer_binding_id)
 SELECT $1,$2,saved.id,$11,$12,$13,$9,$9::timestamptz+interval '3 minutes',$14,$15,visit.starts_at,visit.mode,$18 FROM visit,saved RETURNING charge_id`,
        [
          org,
          input.patient_id,
          input.appointment_id,
          input.revision,
          input.amount,
          input.method,
          input.due,
          ref,
          clock(),
          zone,
          input.environment,
          account.wallet,
          input.version,
          payerTag(b.config.master, ref, input.payer, input.document),
          actor.id,
          input.contact_revision,
          chargeId,
          binding.id,
        ],
      )
    ).rows[0]
    if (!row) {
      if (fresh) await tx.query('DELETE FROM receiver_customers WHERE id=$1', [fresh.id])
      return
    }
    await share(tx, row.charge_id, input.contact_revision, actor.id, clock())
    await audit(tx, row.charge_id, 'reserve', 'confirming', clock(), actor.id)
    return { id: row.charge_id as string, input }
  })
}

// Uma autorização de POST ou DELETE só circula na pilha do vencedor da
// reserva, depois do COMMIT. Reinício e concorrentes sempre entram por GET.
async function drive(
  ctx: Context,
  org: string,
  id: string,
  first: Step,
  req?: FastifyRequest,
  input?: Payer,
) {
  const { db, b, zone, clock } = ctx
  const allowCustomerPost =
    first === 'customer' && req && input
      ? await transaction(db, async (tx) => {
          if (!(await holdActiveOffice(tx, org))) return false
          await requireOwner(tx, org, req)
          const row = await readOrder(tx, org, id, b, clock, zone)
          if (
            !row ||
            !row.shared ||
            row.stop_at ||
            row.customer_id ||
            row.binding_customer_id ||
            row.binding_refused_at ||
            row.today > row.due
          )
            return false
          const account = (await tx.query(readyReceiver, [org, row.environment])).rows[0]
          if (!account || account.version !== row.version || account.wallet !== row.wallet)
            return false
          const claimed = await tx.query(
            'UPDATE receiver_customers SET post_reserved_at=$5,poster_charge_id=$6 WHERE organization_id=$1 AND environment=$2 AND wallet=$3 AND id=$4 AND customer_id IS NULL AND post_reserved_at IS NULL AND refused_at IS NULL RETURNING id',
            [org, row.environment, row.wallet, row.customer_binding_id, clock(), row.id],
          )
          return !!claimed.rowCount
        })
      : false
  const advance = async (step: Step, probe?: InvoiceProbe): Promise<Outcome> =>
    transaction(db, async (tx) => {
      if (!(await holdActiveOffice(tx, org))) return { missing: true }
      const actor = req ? await requireOwner(tx, org, req) : undefined
      const row = await readOrder(tx, org, id, b, clock, zone)
      if (!row) return { missing: true }
      if (!row.shared && ['resend', 'resume'].includes(step)) return { missing: true }
      if (!row.shared && ['customer', 'issue'].includes(step)) return { pending: true }
      const inTime = () =>
        new Intl.DateTimeFormat('sv-SE', { timeZone: row.timezone }).format(clock()) <= row.due
      const keys = [org, id]
      if (step === 'resume' && row.issuing_at) return { missing: true }
      if (step === 'resend' && (!['open', 'late'].includes(row.state) || row.stop_at))
        return { missing: true }
      const save = async (
        state: string,
        action: string,
        remote?: string,
        settlement?: string,
        refundedCents?: number,
        refundPending?: boolean,
      ) => {
        await tx.query(
          `UPDATE receiver_orders SET retry_at=$3::timestamptz+CASE WHEN $4 IN ('paid','cancelled','refunded') THEN interval '1 day'
 WHEN $4 IN ('open','late','confirmed') THEN interval '2 hours' ELSE interval '15 minutes' END,remote_state=coalesce($5,remote_state),settlement_method=coalesce(settlement_method,$6),refunded_cents=greatest(refunded_cents,coalesce($7,0)),refund_pending=coalesce($8,refund_pending) WHERE organization_id=$1 AND charge_id=$2`,
          [...keys, clock(), state, remote, settlement, refundedCents, refundPending],
        )
        if (row.state !== state || (state === 'cancelled' && action !== 'unverified'))
          await tx.query(
            `UPDATE patient_charges SET state=$3,retired_at=CASE WHEN $4 THEN coalesce(retired_at,$5) ELSE retired_at END
 WHERE psychologist_id=$1 AND id=$2`,
            [...keys, state, state === 'cancelled' && action !== 'unverified', clock()],
          )
        if (
          actor ||
          row.state !== state ||
          action === 'reserve-delete' ||
          (refundedCents ?? 0) > row.refunded_cents ||
          (refundPending !== undefined && refundPending !== row.refund_pending)
        )
          await audit(tx, id, action, state, clock(), actor?.id, refundedCents, refundPending)
      }
      const retireRefused = async (action: string) => {
        await tx.query(
          'UPDATE receiver_orders SET stop_at=coalesce(stop_at,$3) WHERE organization_id=$1 AND charge_id=$2',
          [...keys, clock()],
        )
        await save('cancelled', action)
        // Não existe pagamento remoto a conciliar nesta tentativa. Um webhook
        // posterior ainda pode disparar nova conferência da referência antiga.
        await tx.query(
          "UPDATE receiver_orders SET retry_at='infinity' WHERE organization_id=$1 AND charge_id=$2",
          keys,
        )
        return { state: 'cancelled', refused: true } as const
      }
      if (row.binding_refused_at && !row.issuing_at && !row.customer_id)
        return retireRefused('customer-refused')
      if (row.stop_at && !row.issuing_at) {
        await save('cancelled', 'stop-before-issue')
        return { state: 'cancelled' }
      }
      const failure = async () => {
        const state = ['paid', 'confirmed', 'cancelled', 'refunded', 'dispute'].includes(row.state)
          ? row.state
          : row.stop_at
            ? 'stopping'
            : 'review'
        await save(state, 'unverified')
        return { pending: true, state }
      }
      // Um ID recebido com a referência exata restringe as releituras,
      // ainda que o primeiro GET falhe. Não comprova pagamento.
      const pin = (column: 'customer_id' | 'payment_id') => async (value: string) => {
        if (column === 'customer_id') {
          const pinned = await tx.query(
            'UPDATE receiver_customers SET customer_id=$5 WHERE organization_id=$1 AND environment=$2 AND wallet=$3 AND id=$4 AND refused_at IS NULL AND (customer_id IS NULL OR customer_id=$5)',
            [org, row.environment, row.wallet, row.customer_binding_id, value],
          )
          if (!pinned.rowCount) throw new Error('Cliente remoto divergente')
        }
        return tx.query(
          'UPDATE receiver_orders SET ' + column + '=$3 WHERE organization_id=$1 AND charge_id=$2',
          [...keys, value],
        )
      }
      let client, customer
      if (!probe)
        try {
          client = await receiverClient(
            tx,
            b,
            org,
            row.wallet,
            step === 'customer' || step === 'issue' ? row.version : undefined,
          )
          if (req) await requireOwner(tx, org, req)
          if (step === 'customer' && !row.customer_id) await requireHook(tx, b, org, client)
          customer = await confirmPayer(
            client,
            b,
            row,
            step === 'customer' && allowCustomerPost && !row.customer_id && !row.binding_customer_id
              ? input
              : undefined,
            pin('customer_id'),
          )
        } catch (error) {
          if (
            error instanceof CreationRefused &&
            error.kind === 'customers' &&
            step === 'customer' &&
            allowCustomerPost &&
            row.binding_poster === row.id &&
            !row.customer_id &&
            !row.issuing_at
          ) {
            const refusal = await tx.query(
              'UPDATE receiver_customers SET refused_at=$5 WHERE organization_id=$1 AND environment=$2 AND wallet=$3 AND id=$4 AND customer_id IS NULL AND refused_at IS NULL AND poster_charge_id=$6',
              [org, row.environment, row.wallet, row.customer_binding_id, clock(), row.id],
            )
            if (refusal.rowCount) return retireRefused('customer-refused')
          }
          return failure()
        }
      if (!row.issuing_at && client && customer) {
        // Se a resposta do cadastro se perdeu, só o titular pode continuar a
        // emissão após recuperar o cliente e conferir o vencimento e a versão.
        if (
          !req ||
          !['resume', 'customer'].includes(step) ||
          !inTime() ||
          row.version !== client.version
        )
          return failure()
        await requireOwner(tx, org, req)
        await tx.query(
          'UPDATE receiver_orders SET customer_id=$3,issuing_at=$4 WHERE organization_id=$1 AND charge_id=$2',
          [...keys, customer, clock()],
        )
        await save('confirming', 'reserve-payment')
        return { next: 'issue' }
      }
      let result
      try {
        if (probe) {
          if (!probe.result) return { pending: true, state: row.state }
          result = await applyInvoiceProbe(tx, org, row, probe)
          if (!result) return { pending: true, state: row.state }
        } else {
          if (!client) return failure()
          const issue = step === 'issue' && !row.stop_at && !row.payment_id && row.today <= row.due
          if (issue && req) {
            await requireHook(tx, b, org, client)
            await requireOwner(tx, org, req)
            if (!inTime()) return failure()
          }
          result = await inspectInvoice(client, row, issue, pin('payment_id'), clock)
          if (step === 'remove' && row.delete_at && result.state === 'stopping') {
            // O estado foi relido sob lock. Se o provedor recusar a remoção
            // por pagamento simultâneo, prevalece a nova consulta pelo ID.
            try {
              await client.request('payments/' + result.id, 'DELETE')
            } catch {
              /* reconsultar inclusive após timeout */
            }
            result = await inspectInvoice(client, row, false, undefined, clock)
          }
        }
      } catch (error) {
        if (
          error instanceof CreationRefused &&
          error.kind === 'payments' &&
          step === 'issue' &&
          row.issuing_at &&
          !row.payment_id &&
          !row.stop_at &&
          !row.payment_refused_at
        ) {
          const refusal = await tx.query(
            'UPDATE receiver_orders SET payment_refused_at=$3,stop_at=$3 WHERE organization_id=$1 AND charge_id=$2 AND payment_id IS NULL AND issuing_at IS NOT NULL AND payment_refused_at IS NULL AND stop_at IS NULL',
            [...keys, clock()],
          )
          if (refusal.rowCount) return retireRefused('payment-refused')
        }
        return failure()
      }
      const { state, remove, url, remote, settlement, refundedCents, refundPending } = result
      if (remove)
        await tx.query(
          'UPDATE receiver_orders SET delete_at=$3 WHERE organization_id=$1 AND charge_id=$2',
          [...keys, clock()],
        )
      await save(
        state,
        remove ? 'reserve-delete' : step,
        state === 'review' ? undefined : remote,
        settlement,
        refundedCents,
        refundPending,
      )
      const message =
        url &&
        row.shared &&
        (step === 'resend' || !['open', 'late'].includes(row.state)) &&
        (
          await tx.query(
            'SELECT FROM patients WHERE psychologist_id=$1 AND id=$2 AND portal_password IS NOT NULL FOR SHARE',
            [org, row.patient_id],
          )
        ).rowCount
          ? await queueCharge(tx, row, step === 'resend')
          : undefined
      return {
        state,
        message,
        next: remove ? 'remove' : undefined,
        pending: ['stopping', 'review'].includes(state),
      }
    })
  // A rota já autenticou o titular, mas a permissão é relida antes de gravar.
  const probe =
    first === 'read' || first === 'resend'
      ? await readInvoiceWithoutLocks(db, b, org, id, clock, zone)
      : undefined
  let outcome = await advance(first, probe)
  if (outcome.next) outcome = await advance(outcome.next)
  return outcome
}

export async function runReceiverJob(ctx: Context) {
  const { db, b, clock } = ctx
  // Arrendamento curto. A decisão financeira é sempre refeita sob lock.
  const job = (
    await db.query(
      `WITH candidate AS (
 SELECT o.charge_id FROM receiver_orders o JOIN receiver_accounts a USING(organization_id,environment,wallet)
 JOIN organizations g ON g.id=o.organization_id
 WHERE a.state='connected' AND o.environment=$1 AND o.retry_at<=$2 AND g.active
 ORDER BY retry_at,charge_id LIMIT 1 FOR UPDATE OF o SKIP LOCKED)
 UPDATE receiver_orders o SET retry_at=$2::timestamptz+interval '3 minutes' FROM candidate c
 WHERE o.charge_id=c.charge_id RETURNING o.organization_id,o.charge_id`,
      [b.config.mode, clock()],
    )
  ).rows[0]
  if (!job) return false
  await drive(ctx, job.organization_id, job.charge_id, 'read')
  return true
}

export function receivingRoutes(app: FastifyInstance, ctx: Context, owner: Owner, mail: Mail) {
  const { db, b, clock, zone } = ctx
  hookRoutes(app, db, owner, b, clock)
  const limits = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }
  const path = '/api/receiver/charges'
  const param = z.strictObject({ id: z.uuid() })
  app.post(path, limits, async (req, reply) => {
    const org = await owner(req, reply)
    if (!org) return
    z.strictObject({}).parse(req.query)
    const reservation = await reserve(ctx, org, req)
    if (!reservation)
      return reply
        .code(409)
        .send({
          message:
            'Confira a conta, a consulta e o vencimento. Atualize a lista antes de continuar.',
        })
    const result = await drive(ctx, org, reservation.id, 'customer', req, reservation.input)
    await mail.flush(result.message)
    if (result.refused)
      return reply
        .code(422)
        .send({
          message:
            'O Asaas recusou os dados informados e não criou pagamento. Confira os campos e confirme outra emissão. A tentativa anterior foi preservada.',
        })
    return reply
      .code(result.pending ? 202 : 201)
      .send({
        hosted: true,
        pending: result.pending,
        state: result.state,
        queued: !!result.message,
      })
  })
  app.post(path + '/:id/share', limits, async (req, reply) => {
    const org = await owner(req, reply)
    if (!org) return
    z.strictObject({}).parse(req.query)
    const { id } = param.parse(req.params)
    const input = z
      .strictObject({ contact_revision: z.int().positive(), consent: z.literal('share-v1') })
      .parse(req.body)
    const granted = await ownerWrite(db, org, req, async (tx, actor) => {
      const row = await readOrder(tx, org, id, b, clock, zone)
      if (
        !row ||
        row.stop_at ||
        row.contact_revision !== input.contact_revision ||
        !(
          ['open', 'late'].includes(row.state) ||
          (row.today <= row.due && !row.issuing_at && ['confirming', 'review'].includes(row.state))
        )
      )
        return false
      await share(tx, id, input.contact_revision, actor.id, clock())
      return true
    })
    if (!granted)
      return reply.code(409).send({ message: 'Confira a cobrança e o cadastro atual do paciente.' })
    return { shared: true }
  })
  app.post(path + '/:id/withdraw', limits, async (req, reply) => {
    const org = await owner(req, reply)
    if (!org) return
    z.strictObject({}).parse(req.query)
    z.strictObject({ confirm: z.literal('withdraw') }).parse(req.body)
    const { id } = param.parse(req.params)
    const reserved = await ownerWrite(db, org, req, async (tx, actor) => {
      const row = await readOrder(tx, org, id, b, clock, zone)
      if (!row || row.stop_at || !['late', 'open', 'review'].includes(row.state)) return false
      await tx.query(
        "UPDATE receiver_orders SET stop_at=$3,retry_at='-infinity' WHERE organization_id=$1 AND charge_id=$2",
        [org, id, clock()],
      )
      await tx.query(
        "UPDATE patient_charges SET state='stopping' WHERE psychologist_id=$1 AND id=$2",
        [org, id],
      )
      await audit(tx, id, 'request-withdrawal', 'stopping', clock(), actor.id)
      return true
    })
    if (!reserved)
      return reply.code(409).send({ message: 'A cobrança não pode ser retirada nesse estado.' })
    const result = await drive(ctx, org, id, 'read', req)
    return reply
      .code(result.pending || result.missing ? 202 : 200)
      .send({ hosted: true, pending: !!(result.pending || result.missing), state: result.state })
  })
  for (const action of ['resend', 'reconcile', 'resume'] as const) {
    app.post(path + '/:id/' + action, limits, async (req, reply) => {
      const org = await owner(req, reply)
      if (!org) return
      z.strictObject({}).parse(req.query)
      z.strictObject({}).parse(req.body)
      const { id } = param.parse(req.params)
      const result = await drive(ctx, org, id, action === 'reconcile' ? 'read' : action, req)
      if (result.missing) return reply.code(404).send({ message: 'Cobrança indisponível.' })
      await mail.flush(result.message)
      return reply
        .code(result.pending ? 202 : 200)
        .send({
          hosted: true,
          pending: result.pending,
          state: result.state,
          queued: !!result.message,
        })
    })
  }
  app.get('/api/portal/invoices/:id', { ...limits, exposeHeadRoute: false }, async (req, reply) => {
    const { id } = param.parse(req.params)
    z.strictObject({}).parse(req.query)
    const token = portalToken(req)
    const invoiceViewer=viewer+' AND EXISTS(SELECT 1 FROM patient_charges c WHERE c.id=$2 AND c.psychologist_id=p.psychologist_id AND c.patient_id=p.id)'
    const who = (await db.query(invoiceViewer, [token,id])).rows[0]
    const probe =
      who && (await readInvoiceWithoutLocks(db, b, who.psychologist_id, id, clock, zone, who.id))
    const url =
      probe?.result?.url &&
      (await transaction(db, async (tx) => {
        if (!(await holdActiveOffice(tx, who.psychologist_id))) return
        const row = await readOrder(tx, who.psychologist_id, id, b, clock, zone)
        if (!row) return
        const person = (await tx.query(invoiceViewer + ' FOR SHARE OF p,s', [token,id])).rows[0]
        if (!person || person.id !== who.id || person.psychologist_id !== who.psychologist_id)
          return
        return (await applyInvoiceProbe(tx, who.psychologist_id, row, probe))?.url
      }))
    if (!url)
      return reply
        .code(404)
        .type('text/plain')
        .send(
          'Fatura indisponível. Volte ao extrato para rever o status. Se continuar indisponível, fale com o consultório.',
        )
    return reply.redirect(url, 302)
  })
  let running = false
  app.decorate('runReceiver', async () => {
    if (running) return
    running = true
    try {
      for (let n = 0; n < 10 && (await runReceiverJob(ctx)); n++) {}
    } finally {
      running = false
    }
  })
}
