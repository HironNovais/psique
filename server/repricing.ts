import { remoteInvoiceState } from './platform-invoice-policy.ts'
import type { PoolClient } from 'pg'
import { invoiceMethodMatches, Refused, type Platform, type Subscriber, type Invoice } from './asaas.ts'

const due = (i: Invoice) => i.originalDueDate ?? i.dueDate
const paid = (i: Invoice) => ['CONFIRMED', 'RECEIVED', 'RECEIVED_IN_CASH'].includes(remoteInvoiceState(i))
const pending = (i: Invoice, day: string) =>
  remoteInvoiceState(i) === 'PENDING' &&
  !i.deleted &&
  !i.paymentDate &&
  !i.clientPaymentDate &&
  i.dueDate === due(i) &&
  due(i) > day
const invalid = () => new Error('Conferir reajuste')
type Job = {
  version: number
  first_due: string
  cents: number
  old_cents: number
  stage: string
  targets: Record<string, string> | null
  checkout_id: string | null
  protected: Record<string, string>
  next_due: string
  method: string
  anchor: string
  active: boolean
}

export async function recordRate(tx: PoolClient, ref: string, version: number, state: string) {
  await tx.query(
    `INSERT INTO platform_rate_log(reference,version,state)
 SELECT $1,$2,$3 WHERE (SELECT state FROM platform_rate_log WHERE reference=$1 AND version=$2 ORDER BY id DESC LIMIT 1) IS DISTINCT FROM $3::text`,
    [ref, version, state],
  )
}
export async function rateJob(tx: PoolClient, ref: string, day: string): Promise<Job | undefined> {
  return (
    await tx.query(
      `SELECT a.version,a.cents,a.old_cents,g.state AS stage,r.targets,r.protected,r.next_due::text,o.method,c.checkout_id,
 s.first_due::text AS anchor,t.active,
 coalesce(r.first_due,greatest(a.first_due,next_anchor(s.first_due,$2)))::text AS first_due
 FROM platform_acceptances a JOIN platform_schedules d USING(version)
 JOIN platform_subscriptions s USING(reference) JOIN platform_orders o USING(reference)
 JOIN organizations t ON t.id=s.psychologist_id
 LEFT JOIN platform_checkouts c USING(reference) LEFT JOIN platform_rate_runs r ON r.reference=a.reference AND r.version=a.version
 JOIN LATERAL(SELECT state FROM platform_rate_log h WHERE h.reference=a.reference AND h.version=a.version ORDER BY id DESC LIMIT 1) g ON true
 WHERE a.reference=$1 AND d.starts<=$2 AND g.state<>'processed' AND s.retired_at IS NULL AND s.environment=o.environment AND s.psychologist_id=o.psychologist_id
 AND NOT EXISTS(SELECT FROM platform_withdrawals w WHERE w.version=d.version)
 ORDER BY a.version LIMIT 1`,
      [ref, day],
    )
  ).rows[0]
}

// Capturar a lista sob o lock do consultório. A reserva deve ser confirmada
// antes de qualquer PUT, mesmo se houver falha do processo ou do banco.
export async function reserveRate(
  tx: PoolClient,
  ref: string,
  j: Job,
  s: Subscriber,
  items: Invoice[],
  day: string,
) {
  if (
    !j.active ||
    s.deleted ||
    s.status !== 'ACTIVE' ||
    s.value !== j.old_cents ||
    !s.nextDueDate ||
    s.nextDueDate < j.first_due
  )
    return false
  const known = (
    await tx.query(
      `SELECT payment_id,due::text,status,cents,seen_overdue FROM platform_invoices
 WHERE subscription_id=$1 AND due>=$2 AND status<>'DELETED'`,
      [s.id, j.first_due],
    )
  ).rows
  if (
    known.some(
      (k) => !items.some((i) => i.id === k.payment_id && due(i) === k.due && i.value === k.cents),
    )
  )
    throw invalid()
  const protectedItems: Record<string, string> = {}
  const targets: Record<string, string> = {}
  if (new Set(items.map((i) => i.id)).size !== items.length) throw invalid()
  if (
    (
      await tx.query(
        `SELECT FROM platform_invoices WHERE payment_id=ANY($1::text[]) AND subscription_id<>$2`,
        [items.map((i) => i.id), s.id],
      )
    ).rowCount
  )
    throw invalid()
  if (
    j.method === 'CREDIT_CARD' &&
    (!j.checkout_id ||
      !(
        await tx.query(
          `SELECT FROM platform_checkouts WHERE reference=$1 AND first_payment=ANY($2::text[])`,
          [ref, items.filter((i) => i.checkoutSession === j.checkout_id).map((i) => i.id)],
        )
      ).rowCount)
  )
    throw invalid()
  const dates = new Set<string>()
  for (const i of items) {
    if (
      i.subscription !== s.id ||
      i.customer !== s.customer ||
      !invoiceMethodMatches(j.method, i) ||
      (i.checkoutSession && i.checkoutSession !== j.checkout_id)
    )
      throw invalid()
    if (
      !i.deleted &&
      remoteInvoiceState(i) === 'PENDING' &&
      i.dueDate !== due(i) &&
      (due(i) >= j.first_due || i.dueDate >= j.first_due)
    )
      throw invalid()
    if (due(i) < j.first_due || i.deleted || i.status === 'DELETED') continue
    if (dates.has(due(i)) || i.dueDate !== due(i) || i.value !== j.old_cents) throw invalid()
    dates.add(due(i))
    const prev = known.find((k) => k.payment_id === i.id)
    if (paid(i) || ['REFUNDED', 'CHARGEBACK_REQUESTED', 'CHARGEBACK_DISPUTE'].includes(remoteInvoiceState(i))) {
      protectedItems[i.id] = due(i)
      continue
    }
    if (!pending(i, day) || (prev && (prev.status !== 'PENDING' || prev.seen_overdue)))
      throw invalid()
    targets[i.id] = due(i)
  }
  if (
    (
      await tx.query(`SELECT FROM unnest($2::date[]) d WHERE monthly_anchor($1,d,0)<>d`, [
        j.anchor,
        [...dates, s.nextDueDate],
      ])
    ).rowCount
  )
    throw invalid()
  await tx.query(
    'INSERT INTO platform_rate_runs(reference,version,first_due,targets,protected,next_due) VALUES($1,$2,$3,$4,$5,$6)',
    [ref, j.version, j.first_due, targets, protectedItems, s.nextDueDate],
  )
  await recordRate(tx, ref, j.version, 'reserved')
  return true
}

// Se o processo original perdeu a resposta, somente GETs podem comprovar
// o resultado. Uma execução posterior nunca herda a autorização para PUT.
export async function applyRate(
  tx: PoolClient,
  p: Platform,
  ref: string,
  j: Job,
  source: Subscriber,
  write: boolean,
  today: () => string,
) {
  const targets = j.targets!
  const read = async () => {
    const s = await p.get(source.id)
    if (
      s.id !== source.id ||
      s.customer !== source.customer ||
      s.billingType !== j.method ||
      s.externalReference !== source.externalReference ||
      s.cycle !== 'MONTHLY' ||
      (write && s.nextDueDate !== j.next_due) ||
      s.status !== 'ACTIVE' ||
      s.deleted ||
      ![j.old_cents, j.cents].includes(s.value)
    )
      throw invalid()
    return s
  }
  let refused = j.stage === 'failed' && !!j.targets
  async function put(fn: () => Promise<void>) {
    try {
      await fn()
    } catch (e) {
      if (e instanceof Refused) refused = true
    }
  }
  let state = await read()
  if (
    write &&
    j.active &&
    state.value === j.old_cents &&
    state.nextDueDate === source.nextDueDate &&
    state.nextDueDate &&
    state.nextDueDate >= j.first_due &&
    j.first_due > today()
  ) {
    await put(() => p.updateSubscription(state.id, j.cents))
    state = await read()
  }
  const check = (i: Invoice, key: string) => {
    if (
      !i ||
      i.id !== key ||
      i.customer !== source.customer ||
      i.subscription !== source.id ||
      !invoiceMethodMatches(j.method, i) ||
      (i.checkoutSession && i.checkoutSession !== j.checkout_id) ||
      due(i) !== targets[key] ||
      i.dueDate !== targets[key] ||
      ![j.old_cents, j.cents].includes(i.value)
    )
      throw invalid()
    return i
  }
  const after = new Map<string, Invoice>()
  if (state.value === j.cents) {
    for (const id of Object.keys(targets)) {
      const fresh = check(await p.payment(id), id)
      if (write && j.active && pending(fresh, today()) && fresh.value === j.old_cents) {
        if ((await read()).value !== j.cents) throw invalid()
        const current = check(await p.payment(id), id)
        if (pending(current, today()) && current.value === j.old_cents)
          await put(() => p.updatePayment(current, j.cents))
      }
      after.set(id, check(await p.payment(id), id))
    }
  }
  const items = await p.invoices(source.id)
  state = await read()
  let done = state.value === j.cents
  if (done) {
    for (const [key, date] of Object.entries(j.protected)) {
      if (
        !items.some(
          (i) =>
            i.id === key &&
            due(i) === date &&
            i.value === j.old_cents &&
            !i.deleted &&
            !pending(i, today()),
        )
      )
        throw invalid()
    }
    await tx.query(
      'INSERT INTO platform_rates(reference,version) VALUES($1,$2) ON CONFLICT DO NOTHING',
      [ref, j.version],
    )
    for (const [key, seen] of after) {
      const i = items.find((i) => i.id === key)
      if (
        !i ||
        check(i, key).value !== seen.value ||
        i.status !== seen.status ||
        !!i.deleted !== !!seen.deleted
      )
        throw invalid()
    }
    for (const i of items) {
      if (
        !i.deleted &&
        remoteInvoiceState(i) === 'PENDING' &&
        i.dueDate !== due(i) &&
        (due(i) >= j.first_due || i.dueDate >= j.first_due)
      )
        throw invalid()
      if (due(i) < j.first_due || i.deleted || i.status === 'DELETED') continue
      if (
        i.customer !== state.customer ||
        i.subscription !== state.id ||
        !invoiceMethodMatches(j.method, i) ||
        due(i) !== i.dueDate
      )
        throw invalid()
      if (
        i.value === j.old_cents &&
        (targets[i.id] === due(i) || j.protected[i.id] === due(i)) &&
        (paid(i) || ['REFUNDED', 'CHARGEBACK_REQUESTED', 'CHARGEBACK_DISPUTE'].includes(remoteInvoiceState(i)))
      ) {
        await tx.query(
          'INSERT INTO platform_rate_exceptions VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
          [ref, j.version, i.id, due(i)],
        )
      } else if (i.value !== j.cents) done = false
    }
  }
  await recordRate(tx, ref, j.version, done ? 'processed' : refused ? 'failed' : 'review')
  return { state, items, done }
}
