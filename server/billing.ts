import type { WorkerCycle } from './runtime-health.ts'
import { orderPayer, resolvePayer, bindPayer, type PayerTag } from './platform-payer.ts'
import { billingNotices } from './notifications.ts'
import { applyRate, reserveRate, rateJob, recordRate } from './repricing.ts'
import { deliverNotices } from './pricing.ts'
import { dueRenewals } from './renewal.ts'
import { stopping, stopRenewal, stopCheckout, finishStop, audit } from './termination.ts'
import type { Pool, PoolClient } from 'pg'
import { platformSyncKey } from './platform-lock.ts'
import { activeCompetences, anchored, invoiceCompetence, knownState, payableInvoice, refundObservation, remoteInvoiceState, reversingInvoice, settledInvoice, stateConflict, terminalInvoice, type InvoiceReview, type KnownInvoice } from './platform-invoice-policy.ts'
import {
  Refused,
  invoiceMethodMatches,
  safeCheckout,
  safeInvoice,
  type Platform,
  type Invoice,
  type Plan,
} from './asaas.ts'

type Row = Plan & {
  checkout_id?: string
  first_payment?: string
  converted?: boolean
  phase: string
  subscription_id: string | null
  psychologist_id: string
  snapshot?: string
}
const fields = `psychologist_id,phase,reference,customer_id AS customer,subscription_id,cents,first_due::text AS due,
  (SELECT method FROM platform_orders o WHERE o.reference=platform_subscriptions.reference AND o.psychologist_id=platform_subscriptions.psychologist_id
   AND o.environment=platform_subscriptions.environment) AS method,
  (SELECT checkout_id FROM platform_checkouts c WHERE c.reference=platform_subscriptions.reference) AS checkout_id,
  (SELECT first_payment FROM platform_checkouts c WHERE c.reference=platform_subscriptions.reference) AS first_payment,
  EXISTS(SELECT FROM platform_conversions cv WHERE cv.psychologist_id=platform_subscriptions.psychologist_id AND cv.subscription_id=platform_subscriptions.subscription_id) AS converted`
const invalid = () => new Error('A conciliação requer revisão.')

function firstCheckoutPayment(row: Row, payments: Invoice[]) {
  const item = payments[0]
  if (payments.length !== 1 || !item ||
      item.checkoutSession !== row.checkout_id || item.customer !== row.customer ||
      item.billingType !== row.method || item.value !== row.cents ||
      (item.originalDueDate ?? item.dueDate) !== row.due) return
  return item
}

// O estado anterior ao POST fica confirmado no banco mesmo se o processo cair.
// Só a transição prepared -> confirming permite um POST de assinatura.
async function createOnce(db: PoolClient, provider: Platform, owner: string, today: string, ref: string, now: Date) {
  const {
    rows: [plan],
  } = await db.query<Row>(
    `UPDATE platform_subscriptions SET phase='confirming',
 retry_at=now()+interval '1 minute' WHERE psychologist_id=$1 AND environment=$2 AND phase='prepared' AND retired_at IS NULL
 AND reference=$4 AND first_due=CASE WHEN EXISTS(SELECT FROM platform_renewals r WHERE r.submitted=$4)
   THEN ($5::timestamptz AT TIME ZONE billing_zone)::date ELSE $3::date END
 AND EXISTS(SELECT FROM platform_orders o JOIN memberships m ON m.organization_id=o.psychologist_id AND m.account_id=o.owner_id
 JOIN organizations g ON g.id=m.organization_id JOIN accounts a ON a.id=m.account_id
 WHERE o.reference=platform_subscriptions.reference AND m.role='owner' AND m.active AND a.active AND g.active
 AND o.psychologist_id=$1 AND o.environment=$2 AND o.cents=platform_subscriptions.cents AND o.due=first_due)
 RETURNING ${fields}`,
    [owner, provider.mode, today, ref, now],
  )
  if (!plan || !plan.method) throw invalid()
  let remote: string
  try {
    if (plan.method === 'CREDIT_CARD') {
      if (!provider.checkout) throw invalid()
      const result = await provider.checkout(plan)
      const url = safeCheckout(provider.mode, result.id, result.link)
      if (!url) throw invalid()
      const saved = await db.query(
        `UPDATE platform_checkouts SET checkout_id=$2,verified=true,
       link=CASE WHEN state='WAITING' THEN $3 ELSE link END,
       state=CASE WHEN state='WAITING' THEN 'ACTIVE' ELSE state END
       WHERE reference=$1 AND (checkout_id IS NULL OR checkout_id=$2)`,
        [plan.reference, result.id, url],
      )
      if (!saved.rowCount) throw invalid()
      return
    }
    remote = await provider.subscribe(plan)
  } catch (e) {
    if (e instanceof Refused) {
      await db.query(
        "UPDATE platform_subscriptions SET phase='rejected',failed=true WHERE psychologist_id=$1 AND retired_at IS NULL AND phase='confirming'",
        [owner],
      )
    }
    throw e
  }
  await db.query(
    `UPDATE platform_subscriptions SET subscription_id=$2,phase='linked',retry_at=now()
 WHERE psychologist_id=$1 AND retired_at IS NULL AND phase='confirming'`,
    [owner, remote],
  )
}

export async function linkCustomer(
  db: Pool | PoolClient,
  owner: string,
  id: string,
  reference: string,
) {
  const updated = await db.query(
    `UPDATE platform_subscriptions SET customer_id=$2,phase='prepared',retry_at=now()
 WHERE psychologist_id=$1 AND retired_at IS NULL AND phase='customer' AND reference=$3`,
    [owner, id, reference],
  )
  if (
    !updated.rowCount &&
    !(
      await db.query(
        "SELECT FROM platform_subscriptions WHERE psychologist_id=$1 AND customer_id=$2 AND reference=$3 AND phase IN ('prepared','confirming','linked')",
        [owner, id, reference],
      )
    ).rowCount
  )
    throw invalid()
}

async function applyInvoices(tx: PoolClient, provider: Platform, row: Row, items: Invoice[], legacyCents: number) {
  const ids = new Set<string>(), eligible = new Set<string>()
  const owner = row.psychologist_id
  // Não associar observação de outro contrato/cliente, nem IDs duplicados.
  for (const item of items) {
    if (item.customer !== row.customer || item.subscription !== row.subscription_id ||
        (row.method && !invoiceMethodMatches(row.method, item)) || ids.has(item.id))
      throw invalid()
    ids.add(item.id)
  }
  const previous = (await tx.query<KnownInvoice>(
    'SELECT payment_id,due::text,status,cents,paid_on::text,financial_verified,integrity_review,observed_status,settlement_method,refunded_cents,refund_pending FROM platform_invoices WHERE psychologist_id=$1 AND subscription_id=$2',
    [owner,row.subscription_id],
  )).rows
  const old = new Map(previous.map(i=>[i.payment_id,i]))
  const counts = activeCompetences(items,previous)
  const first = row.method && !row.converted ? (await tx.query(
    'SELECT payment_id FROM platform_initial_invoices WHERE reference=$1',[row.reference],
  )).rows[0]?.payment_id : null
  // Um primeiro instrumento jamais é substituído por mera ausência. Para
  // Pix/boleto, uma retirada/estorno integral comprovado na leitura completa
  // permite reconhecer outro instrumento único do MESMO contrato/competência.
  // O identificador inicial fica no histórico; checkout de cartão é imutável.
  const retiredFirst = !!first && row.method!=='CREDIT_CARD' && items.some(i=>i.id===first &&
    invoiceCompetence(i,old.get(i.id))===row.due && terminalInvoice(remoteInvoiceState(i,old.get(i.id))) &&
    !refundObservation(i,old.get(i.id)).invalid &&
    !stateConflict(old.get(first)?.status??remoteInvoiceState(i),remoteInvoiceState(i,old.get(i.id))))
  const dueById = new Map(items.map(i=>[i.id,invoiceCompetence(i,old.get(i.id))]))
  const amounts = row.method ? new Map<string,number>((await tx.query(
    'SELECT x.id,contract_cents($1,x.due,x.id) AS cents FROM unnest($2::text[],$3::date[]) x(id,due)',
    [row.reference,[...dueById.keys()],[...dueById.values()]],
  )).rows.map(r=>[r.id,r.cents])) : new Map<string,number>()
  let problem = false
  // Aplicar desfechos terminais antes de novas obrigações da mesma competência,
  // independente da ordem paginada devolvida pelo provedor.
  const ordered = [...items].sort((a,b)=>Number(terminalInvoice(remoteInvoiceState(b,old.get(b.id))))-Number(terminalInvoice(remoteInvoiceState(a,old.get(a.id)))))
  for (const item of ordered) {
    const prior = old.get(item.id)
    const refund=refundObservation(item,prior)
    const observed = refund.state, due = dueById.get(item.id)!
    const verifiedMethod = !item.deleted && ['RECEIVED','CONFIRMED'].includes(observed) &&
      ['PIX','BOLETO','CREDIT_CARD'].includes(item.billingType??'') ? item.billingType! : null
    // Contrato legado não possui aceite versionado. Nova competência usa a
    // mensalidade da assinatura canônica; a parcela já comprovada mantém o
    // valor histórico mesmo após mudança legítima da recorrência.
    const expected = row.method ? amounts.get(item.id) ?? null
      : prior?.financial_verified && prior.integrity_review!=='amount' ? prior.cents : legacyCents
    const refundRecovered=!!prior?.refund_pending && prior.refunded_cents===0 && refund.cancelled && settledInvoice(observed)
    const contradiction = prior && ((!refundRecovered && stateConflict(prior.status,observed)) ||
      (prior.settlement_method && verifiedMethod && prior.settlement_method!==verifiedMethod))
    let review: InvoiceReview | null = null
    if (contradiction || refund.invalid) review='state_conflict'
    else if (!anchored(row.due,due) || (prior && prior.due!==due) ||
      (first && !retiredFirst && due===row.due && item.id!==first && !terminalInvoice(observed))) review='competence'
    else if (!knownState(observed)) review='unknown_status'
    else if (!terminalInvoice(observed) && (counts.get(due)??0)>1) review='duplicate'
    else if (expected!=null && (settledInvoice(observed)||payableInvoice(observed)) && item.value!==expected) review='amount'
    if (review) problem=true
    // Reversão canônica da mesma fatura sempre retira a prova de baixa, ainda
    // que haja outra inconsistência; nunca converte estorno em nova dívida.
    const adverse = !!prior && !contradiction && (terminalInvoice(observed)||reversingInvoice(observed) ||
      (review==='duplicate' && payableInvoice(prior.status) && observed==='OVERDUE' && item.value===prior.cents && due===prior.due))
    const preserve = !!prior && (!!contradiction || (!!review && prior.financial_verified && !adverse))
    const status = preserve || (prior?.financial_verified && prior.status==='OVERDUE' && observed==='PENDING')
      ? prior!.status : observed
    const cents = prior && (preserve || prior.refunded_cents>0 || refund.done>0 || (prior.financial_verified && settledInvoice(prior.status))) ? prior.cents : item.value
    const verified = !review || !!prior?.financial_verified
    const paidOn = !review && settledInvoice(observed) ? (item.clientPaymentDate??item.paymentDate??prior?.paid_on??null) : prior?.paid_on??null
    const settlement = prior?.settlement_method ?? (!review ? verifiedMethod : null)
    const visible = !review && (payableInvoice(status)||settledInvoice(status)) && !terminalInvoice(observed)
    const notice = !review && !(prior?.status==='OVERDUE'&&observed==='PENDING')
    const saved = await tx.query(
      `INSERT INTO platform_invoices AS old
       (payment_id,psychologist_id,subscription_id,cents,due,status,invoice_url,paid_on,seen_overdue,notice_verified,settlement_method,financial_verified,integrity_review,observed_status,refunded_cents,refund_pending)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       ON CONFLICT(payment_id) DO UPDATE SET cents=excluded.cents,status=excluded.status,
        invoice_url=excluded.invoice_url,paid_on=excluded.paid_on,seen_overdue=old.seen_overdue OR excluded.seen_overdue,
        notice_verified=excluded.notice_verified,settlement_method=excluded.settlement_method,
        financial_verified=excluded.financial_verified,integrity_review=excluded.integrity_review,observed_status=excluded.observed_status,refunded_cents=excluded.refunded_cents,refund_pending=excluded.refund_pending
       WHERE old.psychologist_id=excluded.psychologist_id AND old.subscription_id=excluded.subscription_id`,
      [item.id,owner,row.subscription_id,cents,prior?.due??due,status,
        visible?safeInvoice(provider.mode,item.invoiceUrl):null,paidOn,(!review||adverse)&&status==='OVERDUE',
        notice,settlement,verified,review,review?refund.raw:null,refund.done,refund.pending],
    )
    if (!saved.rowCount) throw invalid()
    if (!review) eligible.add(item.id)
  }
  // Ausência não comprova retirada. Preservar fatos antes verificados, mas
  // não publicar o instrumento nem uma notificação sem leitura recente.
  const missing = await tx.query(
    `UPDATE platform_invoices SET invoice_url=NULL,notice_verified=false,
       integrity_review=CASE WHEN status NOT IN ('REFUNDED','DELETED') THEN coalesce(integrity_review,'missing') ELSE integrity_review END
       WHERE psychologist_id=$1 AND subscription_id=$3 AND NOT(payment_id=ANY($2::text[]))
       RETURNING status,integrity_review`,
    [owner,[...ids],row.subscription_id],
  )
  if (missing.rows.some(i=>i.integrity_review)) problem=true
  // Calcule após importar o lote inteiro. A ordem dos retornos não altera os ciclos.
  // A carência fica fixada na primeira conciliação do atraso, sem redução retroativa.
  await tx.query(
    `UPDATE platform_invoices i SET grace_days=(
       SELECT CASE WHEN p.reduced_days IS NOT NULL AND
         late_cycles(i.psychologist_id,date_trunc('month',i.due::timestamp)::date,p.cycles)>=p.threshold
         THEN p.reduced_days ELSE p.grace_days END
       FROM billing_policies p WHERE p.starts_on<=i.due ORDER BY p.version DESC LIMIT 1)
     WHERE psychologist_id=$1 AND status='OVERDUE' AND financial_verified AND grace_days IS NULL`,
    [owner],
  )
  await tx.query(
    `UPDATE clinics SET billing_blocked=d.deadline IS NOT NULL,billing_grace_until=d.deadline
    FROM (SELECT min(due+grace_days) AS deadline FROM platform_invoices
    WHERE psychologist_id=$1 AND status='OVERDUE' AND financial_verified
    AND NOT EXISTS(SELECT FROM platform_subscriptions sub JOIN platform_stops x USING(reference)
       WHERE sub.subscription_id=platform_invoices.subscription_id AND x.kind='subscription' AND platform_invoices.due>x.cutoff)) d WHERE psychologist_id=$1`,
    [owner],
  )
  return {problem,eligible}
}

const dueWork = `(s.retry_at<=clock_timestamp() OR (NOT s.failed AND EXISTS (SELECT FROM platform_events e WHERE e.psychologist_id=s.psychologist_id AND e.subscription_id=s.subscription_id AND processed_at IS NULL)))`

// As notificações só solicitam uma releitura. Nunca atribuem valor, URL ou estado.
// Serializa por consultório e confirma a leitura junto com a baixa do lote de eventos.
export async function reconcile(
  db: Pool,
  provider: Platform,
  owner: string,
  trigger: 'manual' | 'timer' = 'manual',
  today = () =>
    new Intl.DateTimeFormat('sv-SE', {
      timeZone: process.env.CLINIC_TIMEZONE ?? 'America/Sao_Paulo',
    }).format(new Date()),
  reference?: string,
  clock = () => new Date(),
  payerTag?: PayerTag,
) {
  const tx = await db.connect()
  let target = reference
  let inactive = false
  let held = false
  let advisory = false
  let writeVersion: number | undefined, jobVersion: number | undefined
  const mutex = platformSyncKey
  try {
    if (trigger === 'timer') {
      const result = await tx.query<{ ok: boolean }>(
        `SELECT pg_try_advisory_lock(${mutex}) AS ok`,
        [owner],
      )
      if (!result.rows[0].ok) return false
    } else await tx.query(`SELECT pg_advisory_lock(${mutex})`, [owner])
    advisory = true
    const {
      rows: [pendingCustomer],
    } = await tx.query<{ reference: string }>(
      `SELECT reference FROM platform_subscriptions s WHERE psychologist_id=$1 AND environment=$2 AND phase='customer' AND retired_at IS NULL AND ($3::text IS NULL OR reference=$3) AND ($4::boolean IS FALSE OR ${dueWork})`,
      [owner, provider.mode, reference ?? null, trigger === 'timer'],
    )
    const pendingPayer = pendingCustomer
      ? await orderPayer(tx, owner, provider.mode, pendingCustomer.reference)
      : undefined
    const customerSnapshot = pendingPayer
      ? await resolvePayer(tx, provider, payerTag, pendingPayer).then(
          (value) => ({ value }),
          () => undefined,
        )
      : undefined
    for (let step = 0; step < 3; step++) {
      // Repetir a pré-leitura em cada etapa: createOnce pode ter vinculado
      // a assinatura há poucos instantes. A agenda não espera o extrato inicial.
      // Apenas a aplicação do extrato e dos eventos usa o lock da organização.
      const candidate = (
        await tx.query<Row>(
          `SELECT ${fields},xmin::text AS snapshot FROM platform_subscriptions
   WHERE platform_subscriptions.psychologist_id=$1 AND platform_subscriptions.environment=$2 AND platform_subscriptions.phase IN ('linked','confirming')
   AND CASE WHEN $3::text IS NULL THEN platform_subscriptions.retired_at IS NULL
       ELSE platform_subscriptions.reference=$3 AND (platform_subscriptions.retired_at IS NULL OR platform_subscriptions.phase='linked') END
   AND ($4::boolean IS FALSE OR ${dueWork.replaceAll('s.', 'platform_subscriptions.')})
   AND NOT EXISTS(SELECT FROM platform_stops x WHERE x.reference=platform_subscriptions.reference)
   AND NOT EXISTS(SELECT FROM platform_acceptances a JOIN platform_schedules d USING(version)
   WHERE a.reference=platform_subscriptions.reference AND d.starts<=$5)`,
          [owner, provider.mode, target ?? null, trigger === 'timer' && step === 0, today()],
        )
      ).rows[0]
      const prefetched = candidate
        ? await (async () => {
            let id = candidate.subscription_id ?? undefined
            let checkoutPayments: Invoice[] | undefined
            // A mesma pré-leitura protege a recuperação de POST incerto e
            // retorno de checkout. Só consultar assinatura após vínculo exato.
            if (candidate.phase === 'confirming') {
              if (candidate.method === 'CREDIT_CARD') {
                if (candidate.checkout_id)
                  checkoutPayments=await provider.checkoutPayments(candidate.checkout_id).catch(()=>undefined)
                const payment=checkoutPayments && firstCheckoutPayment(candidate,checkoutPayments)
                id=payment?.subscription
              } else id=await provider.find(candidate).catch(()=>undefined)
            }
            const events = id
              ? (
                await tx.query<{ event_id: string }>(
                  'SELECT event_id FROM platform_events WHERE psychologist_id=$1 AND subscription_id=$2 AND processed_at IS NULL',
                  [owner, id],
                )
              ).rows
              : []
            const status = id && await provider.get(id).then(
              (value) => ({ value }),
              () => undefined,
            )
            const invoices =
              id && status &&
              (await provider.invoices(id).then(
                (value) => ({ value }),
                () => undefined,
              ))
            return { candidate, events, status: status || undefined, invoices: invoices || undefined, checkoutPayments, linked: id }
          })()
        : undefined
      await tx.query('BEGIN ISOLATION LEVEL READ COMMITTED')
      // FOR KEY SHARE protege contra suspensão (FOR UPDATE) sem impedir agenda.
      // A trava de escrita da organização só será necessária ao aplicar o extrato.
      if (
        !(
          await tx.query(
            'SELECT id FROM organizations WHERE id=$1 FOR KEY SHARE' +
              (trigger === 'timer' && !writeVersion ? ' SKIP LOCKED' : ''),
            [owner],
          )
        ).rowCount
      ) {
        await tx.query('ROLLBACK')
        return false
      }
      const {
        rows: [row],
      } = await tx.query<Row>(
        `SELECT ${fields},xmin::text AS snapshot FROM platform_subscriptions
 WHERE psychologist_id=$1 AND environment=$2 AND
 CASE WHEN $3::text IS NULL THEN retired_at IS NULL ELSE reference=$3 AND (retired_at IS NULL OR phase='linked') END FOR NO KEY UPDATE ${trigger === 'timer' && !writeVersion ? 'SKIP LOCKED' : ''}`,
        [owner, provider.mode, target ?? null],
      )
      if (!row || row.phase === 'rejected') {
        await tx.query('ROLLBACK')
        return false
      }
      target = row.reference
      await tx.query('SAVEPOINT before_remote')
      held = true
      const stop = await stopping(tx, target)
      let rateProblem = false
      const job =
        !stop && row.method && row.converted ? await rateJob(tx, target, today()) : undefined
      jobVersion = job?.version
      // A lista do temporizador é apenas uma sugestão. Confira novamente o
      // vencimento e os eventos pendentes após obter o bloqueio da assinatura.
      if (trigger === 'timer' && step === 0) {
        const due = await tx.query(
          `SELECT 1 FROM platform_subscriptions s
          WHERE s.psychologist_id=$1 AND s.environment=$2 AND s.reference=$3 AND ${dueWork}`,
          [owner, provider.mode, target],
        )
        if (!due.rowCount) {
          await tx.query('ROLLBACK')
          return false
        }
      }
      const prepared = prefetched
      if (prepared && (stop || job || JSON.stringify(row) !== JSON.stringify(prepared.candidate))) {
        await tx.query('ROLLBACK')
        return false
      }
      const card = row.method === 'CREDIT_CARD'
      let checkoutPayment: Invoice | undefined
      // Se o serviço caiu entre a reserva e o POST, não cobrar retroativamente.
      // Apenas prepared garante que não houve envio. confirming exige conciliação.
      if (row.phase === 'prepared') {
        const expired = await tx.query(
          `UPDATE platform_subscriptions s SET retired_at=clock_timestamp()
           WHERE s.reference=$1 AND s.phase='prepared' AND s.retired_at IS NULL
             AND s.first_due<($2::timestamptz AT TIME ZONE s.billing_zone)::date
             AND EXISTS(SELECT FROM platform_renewals r WHERE r.submitted=s.reference)`,
          [target, clock()],
        )
        if (expired.rowCount) {
          await audit(tx, target, 'renewal-expired-before-send')
          await tx.query('COMMIT')
          return false
        }
      }
      if (row.phase === 'customer') {
        const payer = await orderPayer(tx, owner, provider.mode, row.reference)
        if (payer) {
          if (
            !pendingPayer ||
            pendingCustomer?.reference !== row.reference ||
            pendingPayer.id !== payer.id ||
            !customerSnapshot
          )
            throw invalid()
          await bindPayer(
            tx,
            owner,
            provider.mode,
            row.reference,
            pendingPayer,
            customerSnapshot.value,
          )
          await linkCustomer(tx, owner, customerSnapshot.value, row.reference)
        } else {
          const legacy = await provider.customer(row.reference)
          await linkCustomer(tx, owner, legacy, row.reference)
        }
      } else if (row.phase === 'confirming') {
        let id: string
        if (card) {
          if (!row.checkout_id) throw invalid()
          const payments = prepared ? prepared.checkoutPayments : await provider.checkoutPayments(row.checkout_id)
          if (!payments) throw invalid()
          if (!payments.length) {
            const done = stop
              ? await stopCheckout(tx, provider, target, row.checkout_id, stop)
              : false
            await tx.query(
              "UPDATE platform_subscriptions SET failed=$2,retry_at=now()+interval '15 minutes' WHERE reference=$1",
              [target, !!stop && !done],
            )
            await tx.query('COMMIT')
            return done
          }
          const item = firstCheckoutPayment(row,payments)
          if (!item) throw invalid()
          checkoutPayment = item
          id = item.subscription
          row.first_payment = item.id
          await tx.query(
            'UPDATE platform_checkouts SET first_payment=$2,link=NULL WHERE reference=$1',
            [row.reference, item.id],
          )
        } else {
          const found = prepared ? prepared.linked : await provider.find(row)
          if(!found) throw invalid()
          id=found
        }
        await tx.query(
          `UPDATE platform_subscriptions SET subscription_id=$2,phase='linked' WHERE reference=$1`,
          [target, id],
        )
        row.subscription_id = id
      }
      if (!row.subscription_id) {
        await tx.query('COMMIT')
        held = false
        await createOnce(tx, provider, owner, today(), row.reference, clock())
        continue
      }
      const id = row.subscription_id
      const pending =
        prepared?.events ??
        (
          await tx.query<{ event_id: string }>(
            'SELECT event_id FROM platform_events WHERE psychologist_id=$1 AND subscription_id=$2 AND processed_at IS NULL',
            [owner, id],
          )
        ).rows
      if (prepared && (prepared.linked !== id || !prepared.status)) throw invalid()
      let state = prepared?.status?.value ?? (await provider.get(id))
      if (
        state.id !== id ||
        state.customer !== row.customer ||
        ((!card || state.externalReference != null) && state.externalReference !== row.reference) ||
        (row.method && state.billingType !== row.method) ||
        (row.method && !row.converted && state.value !== row.cents) ||
        state.cycle !== 'MONTHLY'
      )
        throw invalid()
      let stopped: { items: Invoice[]; clear: boolean } | undefined
      if (stop?.kind === 'subscription') {
        const result = await stopRenewal(tx, provider, target, state, stop, today)
        state = result.state
        stopped = result
      }
      if (stop?.kind === 'checkout') {
        await finishStop(tx, target, false)
        if (checkoutPayment) await audit(tx, target, 'checkout_linked')
      }
      // Uma inativação verificada continua valendo mesmo se o extrato falhar.
      // Preserve parcelas e dívidas locais até a próxima leitura completa.
      if (state.deleted || state.status !== 'ACTIVE') {
        await tx.query('UPDATE platform_subscriptions SET status=$2 WHERE reference=$1', [
          target,
          state.deleted ? 'DELETED' : state.status,
        ])
        await tx.query('SAVEPOINT before_statement')
        inactive = true
      }
      if (prepared && !prepared.invoices) throw invalid()
      let items = stopped?.items ?? prepared?.invoices?.value ?? (await provider.invoices(id))
      if (job && state.status === 'ACTIVE' && !state.deleted) {
        if (!job.targets) {
          if (await reserveRate(tx, target, job, state, items, today())) {
            await tx.query(
              "UPDATE platform_invoices SET invoice_url=NULL WHERE subscription_id=$1 AND due>=$2 AND status='PENDING'",
              [id, job.first_due],
            )
            await tx.query('COMMIT')
            held = false
            writeVersion = job.version
            continue
          }
          if (
            !state.nextDueDate ||
            state.nextDueDate < job.first_due ||
            state.value !== job.old_cents ||
            !job.active
          ) {
            await recordRate(tx, target, job.version, 'review')
            rateProblem = true
          }
        } else {
          const result = await applyRate(
            tx,
            provider,
            target,
            job,
            state,
            writeVersion === job.version,
            today,
          )
          state = result.state
          items = result.items
          rateProblem = !result.done
        }
      }
      if (
        card &&
        !items.some((i) => i.id === row.first_payment && i.checkoutSession === row.checkout_id)
      )
        throw invalid()
      if (
        checkoutPayment &&
        !items.some(
          (i) =>
            i.id === checkoutPayment!.id &&
            i.status === checkoutPayment!.status &&
            !!i.deleted === !!checkoutPayment!.deleted,
        )
      )
        throw invalid()
      // Nenhum pagamento de outro checkout pode justificar um período.
      if (
        row.method &&
        items.some((i) => i.checkoutSession && i.checkoutSession !== row.checkout_id)
      )
        throw invalid()
      const initial = items.filter(
        (i) => (i.originalDueDate ?? i.dueDate) === row.due && !terminalInvoice(remoteInvoiceState(i)),
      )
      const previouslyLate = (
        await tx.query(
          "SELECT payment_id FROM platform_invoices WHERE subscription_id=$1 AND status='OVERDUE' AND financial_verified",
          [id],
        )
      ).rows.map((i) => i.payment_id)
      // Nenhuma chamada externa abaixo. Serializar a mudança local da
      // inadimplência com a agenda, preservando a decisão de acesso vigente.
      await tx.query('SELECT id FROM organizations WHERE id=$1 FOR NO KEY UPDATE', [owner])
      const imported = await applyInvoices(tx, provider, row, items, state.value)
      if(imported.problem) rateProblem=true
      if (row.method && !row.converted && initial.length === 1 && imported.eligible.has(initial[0].id))
        await tx.query(
          'INSERT INTO platform_initial_invoices(reference,payment_id) VALUES($1,$2) ON CONFLICT(reference) DO NOTHING',
          [row.reference, initial[0].id],
        )
      if (
        row.method &&
        !row.converted &&
        !state.deleted &&
        (state.status === 'ACTIVE' || (stopped && stop && row.due <= stop.cutoff))
      ) {
        const paid = initial[0]
        if (
          initial.length === 1 &&
          imported.eligible.has(paid.id) &&
          paid.value === row.cents &&
          invoiceMethodMatches(row.method, paid) &&
          ['RECEIVED', 'CONFIRMED'].includes(remoteInvoiceState(paid)) &&
          (card
            ? paid.id === row.first_payment && paid.checkoutSession === row.checkout_id
            : !paid.checkoutSession)
        ) {
          await tx.query(
            `INSERT INTO platform_conversions(psychologist_id,reference,subscription_id,payment_id,cents,recorded_at)
            SELECT psychologist_id,reference,$3,$4,cents,$9 FROM platform_orders
            WHERE psychologist_id=$1 AND reference=$2 AND cents=$5 AND due=$6 AND environment=$7 AND method=$8
            ON CONFLICT(psychologist_id,subscription_id) DO NOTHING`,
            [
              owner,
              row.reference,
              id,
              paid.id,
              paid.value,
              row.due,
              provider.mode,
              row.method,
              clock(),
            ],
          )
        }
      }

      const expected = row.method
        ? (
            await tx.query(
              `SELECT coalesce((SELECT a.cents FROM platform_rates r JOIN platform_acceptances a USING(reference,version) WHERE r.reference=$1 ORDER BY r.version DESC LIMIT 1),o.cents) AS cents
      FROM platform_orders o WHERE o.reference=$1`,
              [target],
            )
          ).rows[0].cents
        : state.value
      if (expected !== state.value) rateProblem = true
      if (row.method) {
        if (rateProblem && job?.targets)
          await tx.query(
            "UPDATE platform_invoices SET invoice_url=NULL WHERE subscription_id=$1 AND due>=$2 AND status='PENDING'",
            [id, job.first_due],
          )
        const mismatch = await tx.query(
          `UPDATE platform_invoices SET invoice_url=NULL WHERE subscription_id=$1
       AND status IN ('PENDING','OVERDUE','CONFIRMED','RECEIVED') AND cents<>contract_cents($2,due,payment_id)`,
          [id, target],
        )
        if (mismatch.rowCount) rateProblem = true
      }
      if (stopped) await finishStop(tx, target, stopped.clear && !rateProblem)
      await tx.query(
        `UPDATE platform_subscriptions SET cents=$2,status=$3,next_due=$4,synced_at=now(),
 failed=$5,retry_at=now()+interval '15 minutes' WHERE reference=$1`,
        [
          target,
          expected,
          state.deleted ? 'DELETED' : state.status,
          state.nextDueDate ?? null,
          rateProblem || stopped?.clear === false,
        ],
      )
      if (!rateProblem && stopped?.clear !== false)
        await billingNotices(
          tx,
          target,
          today(),
          clock(),
          items.map((i) => i.id),
          previouslyLate,
          !row.converted,
          !!stopped && stop?.state !== 'stopped',
        )
      await tx.query(
        `UPDATE platform_events SET processed_at=now() WHERE psychologist_id=$1 AND event_id=ANY($2::text[])`,
        [owner, pending.map((r) => r.event_id)],
      )
      await tx.query('COMMIT')
      return !rateProblem && stop?.kind !== 'checkout' && stopped?.clear !== false
    }
    return false
  } catch {
    await tx.query(
      inactive
        ? 'ROLLBACK TO SAVEPOINT before_statement'
        : held
          ? 'ROLLBACK TO SAVEPOINT before_remote'
          : 'ROLLBACK',
    )
    if (!held) await tx.query('BEGIN')
    try {
      const failure = await tx.query(
        `UPDATE platform_subscriptions SET failed=true,retry_at=now()+interval '2 minutes' WHERE psychologist_id=$1 AND environment=$2 AND reference=$3 RETURNING reference`,
        [owner, provider.mode, target],
      )
      if (failure.rowCount && target && jobVersion)
        await recordRate(tx, target, jobVersion, writeVersion ? 'review' : 'failed')
      if (failure.rowCount && target) await finishStop(tx, target, false)
      await tx.query('COMMIT')
    } catch {
      await tx.query('ROLLBACK')
    }
    return false
  } finally {
    try {
      if (advisory) await tx.query(`SELECT pg_advisory_unlock(${mutex})`, [owner])
    } finally {
      tx.release()
    }
  }
}

export async function syncBilling(
  db: Pool,
  provider: Platform,
  clock = () => new Date(),
  payerTag?: PayerTag,
) {
  const today = () =>
    new Intl.DateTimeFormat('sv-SE', {
      timeZone: process.env.CLINIC_TIMEZONE ?? 'America/Sao_Paulo',
    }).format(clock())
  await dueRenewals(db, provider, clock, payerTag)
  await deliverNotices(db, today(), clock(), provider.mode)
  const rows = await db.query(
    `SELECT psychologist_id,reference FROM platform_subscriptions s WHERE environment=$1 AND phase<>'rejected' AND (retired_at IS NULL OR phase='linked')
 AND ${dueWork}
 ORDER BY (phase='prepared') DESC, retry_at LIMIT 5`,
    [provider.mode],
  )
  for (const row of rows.rows)
    await reconcile(
      db,
      provider,
      row.psychologist_id,
      'timer',
      today,
      row.reference,
      clock,
      payerTag,
    )
}

export function startBilling(db: Pool, provider: Platform, payerTag?: PayerTag, cycle?: WorkerCycle) {
  let running = false
  const timer = setInterval(async () => {
    if (running) return
    running = true
    try {
      const work = () => syncBilling(db, provider, () => new Date(), payerTag)
      if (cycle) await cycle.run(work)
      else await work()
    } catch {
      console.error('Falha na conciliação das assinaturas.')
    } finally {
      running = false
    }
  }, 5000)
  timer.unref()
  return () => { cycle?.stop(); clearInterval(timer) }
}
