import { terminalInvoice, remoteInvoiceState } from './platform-invoice-policy.ts'
import type { PoolClient } from 'pg'
import { invoiceMethodMatches, type Invoice, type Platform, type Subscriber } from './asaas.ts'

export type Stop = {
  kind: 'checkout' | 'subscription'
  state: 'requested' | 'review' | 'stopped'
  cutoff: string
}
export const stopping = async (tx: PoolClient, ref: string): Promise<Stop | undefined> =>
  (
    await tx.query(
      'SELECT kind,state,cutoff::text FROM platform_stops WHERE reference=$1 FOR UPDATE',
      [ref],
    )
  ).rows[0]

export async function audit(tx: PoolClient, ref: string, action: string, payment?: string) {
  await tx.query('INSERT INTO platform_audit(reference,action,payment_id) VALUES($1,$2,$3)', [
    ref,
    action,
    payment ?? null,
  ])
}
export async function finishStop(tx: PoolClient, ref: string, done: boolean) {
  const state = done ? 'stopped' : 'review'
  const r = await tx.query(
    "UPDATE platform_stops SET state=$2,verified_at=CASE WHEN $2='stopped' THEN now() END WHERE reference=$1 AND state<>$2",
    [ref, state],
  )
  if (r.rowCount) await audit(tx, ref, state)
}

// Executar sob o lock da tentativa. O pedido do titular já está confirmado no banco.
export async function stopCheckout(
  tx: PoolClient,
  provider: Platform,
  ref: string,
  id: string,
  stop: Stop,
) {
  if (stop.state !== 'requested') return stop.state === 'stopped'
  const checkout = (
    await tx.query(
      'SELECT verified,state FROM platform_checkouts WHERE reference=$1 AND checkout_id=$2',
      [ref, id],
    )
  ).rows[0]
  if (!checkout?.verified || checkout.state === 'PAID')
    throw new Error('Checkout sem vínculo seguro')
  const terminal = await provider.cancelCheckout(id, ref)
  if (!['EXPIRED', 'CANCELED'].includes(terminal) || (await provider.checkoutPayments(id)).length)
    throw new Error('Pagamento em verificação')
  await tx.query('UPDATE platform_checkouts SET state=$2,link=NULL WHERE reference=$1', [
    ref,
    terminal,
  ])
  await finishStop(tx, ref, true)
  return true
}

const due = (i: Invoice) => i.originalDueDate ?? i.dueDate
const paid = (i: Invoice) => ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'].includes(remoteInvoiceState(i))
const removed = (i: Invoice) => remoteInvoiceState(i) === 'DELETED'
const invalid = () => new Error('Encerramento em revisão')

// Não há DELETE de assinatura. Releia toda cobrança candidata por ID antes
// e depois da operação e reconcilie o extrato final, inclusive itens omitidos.
export async function stopRenewal(
  tx: PoolClient,
  provider: Platform,
  ref: string,
  source: Subscriber,
  stop: Stop,
  today: () => string,
) {
  const { id, customer } = source
  const read = async () => {
    const s = await provider.get(id)
    if (
      s.id !== id ||
      s.customer !== customer ||
      s.cycle !== 'MONTHLY' ||
      s.billingType !== source.billingType ||
      s.externalReference !== source.externalReference ||
      s.value !== source.value ||
      s.deleted ||
      !['INACTIVE', 'EXPIRED'].includes(s.status)
    )
      throw invalid()
    return s
  }
  if (source.status === 'ACTIVE' && !source.deleted) {
    if (stop.state === 'stopped') throw invalid()
    try {
      await provider.deactivate(id)
    } catch {
      /* resposta perdida exige GET */
    }
  }
  await read()
  const prior = (
    await tx.query(
      `SELECT payment_id AS id,cents AS value,due::text,status,seen_overdue FROM platform_invoices
  WHERE subscription_id=$1`,
      [id],
    )
  ).rows
  const known = new Map<
    string,
    { value: number; due: string; status: string; seen_overdue: boolean }
  >(prior.map((r) => [r.id, r]))
  const expected = (
    await tx.query('SELECT checkout_id FROM platform_checkouts WHERE reference=$1', [ref])
  ).rows[0]
  const check = (item: Invoice, target: string) => {
    const prev = known.get(target)
    if (
      (item.checkoutSession && item.checkoutSession !== expected?.checkout_id) ||
      (removed(item) && paid(item)) ||
      item.id !== target ||
      item.subscription !== id ||
      item.customer !== customer ||
      (source.billingType && !invoiceMethodMatches(source.billingType, item)) ||
      (prev &&
        (prev.due !== due(item) ||
          (prev.value !== item.value &&
            !['REFUNDED', 'CHARGEBACK_REQUESTED', 'CHARGEBACK_DISPUTE'].includes(item.status))))
    )
      throw invalid()
    return item
  }
  const readAll = async () => {
    const list = await provider.invoices(id)
    const ids = new Set<string>()
    for (const i of list) {
      if (ids.has(i.id)) throw invalid()
      ids.add(i.id)
      check(i, i.id)
    }
    for (const [key, p] of known)
      if (!ids.has(key) && p.status !== 'DELETED')
        list.push(check(await provider.payment(key), key))
    return list
  }
  const list = await readAll()
  const targets = new Map<string, Invoice>()
  const {
    rows: [policy],
  } = await tx.query(
    'SELECT first_due::text AS anchor,cents FROM platform_subscriptions WHERE reference=$1',
    [ref],
  )
  // Mesmo durante o encerramento, uma competência com dois instrumentos
  // não autoriza retirada automática de um deles nem nova assinatura.
  const live = new Map<string,number>()
  for(const i of list) if(!terminalInvoice(remoteInvoiceState(i))) live.set(due(i),(live.get(due(i))??0)+1)
  let clear = ![...live.values()].some(n=>n>1)
  for (const i of list) {
    const prev = known.get(i.id)
    if (!prev)
      known.set(i.id, { due: due(i), value: i.value, status: i.status, seen_overdue: false })
    if (due(i) <= stop.cutoff || removed(i) || paid(i) || (live.get(due(i))??0)>1) continue
    const match = await tx.query(
      'SELECT contract_cents($5,$2,$3) AS expected WHERE $2::date=monthly_anchor($1,$2,0) AND $2::date>=$1::date AND NOT EXISTS(SELECT FROM platform_invoices WHERE payment_id=$3 AND subscription_id<>$4)',
      [policy.anchor, due(i), i.id, id, ref],
    )
    if (!match.rowCount || policy.cents !== source.value) {
      clear = false
      continue
    }
    const eligible = (b: Invoice) =>
      remoteInvoiceState(b) === 'PENDING' &&
      !b.paymentDate &&
      !b.clientPaymentDate &&
      !removed(b) &&
      b.value === (match.rows[0].expected ?? source.value) &&
      b.dueDate === due(i) &&
      due(b) === due(i) &&
      due(b) > today()
    if (!eligible(i) || (prev && (prev.status !== 'PENDING' || prev.seen_overdue))) {
      clear = false
      continue
    }
    const fresh = check(await provider.payment(i.id), i.id)
    if (eligible(fresh)) {
      // Apenas a cobrança indicada pode mudar. Rechecar a assinatura no
      // último instante possível antes da requisição individual.
      await read()
      const latest = check(await provider.payment(i.id), i.id)
      if (eligible(latest)) {
        try {
          await provider.removePayment(i.id)
        } catch {
          /* conferir novamente até em timeout */
        }
      }
    }
    const after = check(await provider.payment(i.id), i.id)
    targets.set(i.id, after)
    await audit(tx, ref, removed(after) ? 'removed' : paid(after) ? 'settled' : 'outstanding', i.id)
    if (!removed(after) && !paid(after)) clear = false
  }
  const items = await readAll()
  for (const i of items) {
    const after = targets.get(i.id)
    if (after && (!!removed(after) !== !!removed(i) || paid(after) !== paid(i))) throw invalid()
    if (due(i) > stop.cutoff && !removed(i) && !paid(i)) clear = false
    const prev = known.get(i.id)
    if (
      removed(i) &&
      prev &&
      (['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH', 'OVERDUE'].includes(prev.status) ||
        prev.seen_overdue ||
        (prev.status === 'PENDING' && prev.due <= stop.cutoff))
    )
      throw invalid()
  }
  const state = await read()
  return { items, state, clear }
}
