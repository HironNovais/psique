import { z } from 'zod'
import type { PoolClient } from 'pg'
import { taxId, type ChargeMethod } from '../contracts.ts'
import { customerId, money, paymentId, safeInvoice } from './asaas.ts'
import { payerTag, receiverClient, type Receiving, type ReceiverClient } from './receiver.ts'
import { lockOffice } from './owner-access.ts'

export type Order = {
  id: string
  psychologist_id: string
  patient_id: string
  reference: string
  cents: number
  method: ChargeMethod
  due: string
  state: string
  environment: 'sandbox' | 'production'
  wallet: string
  version: number
  customer_id: string | null
  payment_id: string | null
  payer_tag: string
  remote_state: string | null
  stop_at: Date | null
  issuing_at: Date | null
  delete_at: Date | null
  today: string
  timezone: string
  shared: boolean
  contact_revision: number
}
export type Payer = { payer: string; document: string }
const types = { Pix: 'PIX', Boleto: 'BOLETO', Cartão: 'CREDIT_CARD' }
const page = z.object({
  offset: z.int(),
  hasMore: z.boolean(),
  data: z.array(z.unknown()),
  totalCount: z.int().optional(),
})
export async function list(client: ReceiverClient, path: string) {
  const items: unknown[] = []
  for (let i = 0; i < 20; i++) {
    const result = page.parse(
      await client.request(
        path + (path.includes('?') ? '&' : '?') + 'offset=' + items.length + '&limit=100',
      ),
    )
    if (result.offset !== items.length) break
    items.push(...result.data)
    if (!result.hasMore && (result.totalCount == null || result.totalCount === items.length))
      return items
    if (!result.data.length) break
  }
  throw new Error('Lista inconclusiva')
}
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Vínculo não confirmado')
}
const customer = z.object({
  id: customerId,
  externalReference: z.string(),
  name: z.string(),
  cpfCnpj: taxId,
  deleted: z.literal(false),
  notificationDisabled: z.literal(true),
})
const invoice = z.object({
  id: paymentId,
  externalReference: z.string(),
  customer: customerId,
  value: money,
  billingType: z.string(),
  dueDate: z.iso.date(),
  originalDueDate: z.iso.date().nullish(),
  status: z.string().regex(/^[A-Z_]{1,60}$/),
  deleted: z.boolean(),
  invoiceUrl: z.string().nullish(),
  subscription: z.null().optional(),
  installment: z.null().optional(),
  paymentLink: z.null().optional(),
  checkoutSession: z.null().optional(),
  paymentDate: z.string().nullish(),
  clientPaymentDate: z.string().nullish(),
  refunds: z.array(z.unknown()).nullish(),
  split: z.array(z.unknown()).max(0).nullish(),
})
async function identify(
  client: ReceiverClient,
  kind: 'customers' | 'payments',
  reference: string,
  create?: object,
) {
  const shape = z.object({
    id: kind === 'customers' ? customerId : paymentId,
    externalReference: z.literal(reference),
  })
  if (create) {
    let response
    try {
      response = await client.request(kind, 'POST', { ...create, externalReference: reference })
    } catch {
      /* Somente procura pela referência exata após falha. */
    }
    if (response != null) return shape.parse(response).id
  }
  const hits = await list(client, kind + '?externalReference=' + encodeURIComponent(reference))
  check(hits.length === 1)
  return shape.parse(hits[0]).id
}

export async function confirmPayer(
  client: ReceiverClient,
  b: Receiving,
  row: Order,
  input?: Payer,
  pin?: (id: string) => Promise<unknown>,
) {
  const ref = row.reference + '-payer'
  const id =
    row.customer_id ??
    (await identify(
      client,
      'customers',
      ref,
      input
        ? { name: input.payer, cpfCnpj: input.document, notificationDisabled: true }
        : undefined,
    ))
  if (!row.customer_id) await pin?.(id)
  const data = customer.parse(await client.request('customers/' + customerId.parse(id)))
  check(
    data.id === id &&
      data.externalReference === ref &&
      payerTag(b.config.master, row.reference, data.name, data.cpfCnpj) === row.payer_tag,
  )
  return id
}

export async function inspectInvoice(
  client: ReceiverClient,
  row: Order,
  issue = false,
  pin?: (id: string) => Promise<unknown>,
) {
  check(row.customer_id && row.issuing_at)
  const id =
    row.payment_id ??
    (await identify(
      client,
      'payments',
      row.reference,
      issue
        ? {
            customer: row.customer_id,
            billingType: types[row.method],
            value: row.cents / 100,
            dueDate: row.due,
            postalService: false,
            interest: { value: 0 },
            fine: { value: 0 },
          }
        : undefined,
    ))
  if (!row.payment_id) await pin?.(id)
  const p = invoice.parse(await client.request('payments/' + paymentId.parse(id)))
  check(
    p.id === id &&
      p.customer === row.customer_id &&
      p.externalReference === row.reference &&
      p.billingType === types[row.method] &&
      p.value === row.cents &&
      p.dueDate === row.due &&
      (!p.originalDueDate || p.originalDueDate === row.due),
  )
  const status = p.status
  const result = (state: string, url?: string, remove = false) => ({
    state,
    url,
    remove,
    id,
    remote: status,
  })
  if (status === 'REFUNDED') return result('refunded')
  if (row.remote_state === 'REFUNDED') return result('review')
  if (status.includes('CHARGEBACK') || status.startsWith('REFUND_') || p.refunds?.length)
    return result('dispute')
  if (['RECEIVED', 'RECEIVED_IN_CASH', 'DUNNING_RECEIVED'].includes(status))
    return result(p.deleted ? 'review' : 'paid')
  if (status === 'CONFIRMED') return result(p.deleted ? 'review' : 'confirmed')
  if (p.deleted && row.remote_state === 'DELETED')
    return { ...result('cancelled'), remote: 'DELETED' }
  if (
    !['PENDING', 'OVERDUE'].includes(status) ||
    p.paymentDate ||
    p.clientPaymentDate ||
    (row.remote_state && !['PENDING', 'OVERDUE'].includes(row.remote_state))
  )
    return result('review')
  if (p.deleted) return { ...result('cancelled'), remote: 'DELETED' }
  if (row.state === 'cancelled' || row.remote_state === 'DELETED') return result('review')
  if (row.stop_at) return result('stopping', undefined, !row.delete_at)
  // A fatura pode continuar pagável no provedor. O Psique só a
  // disponibiliza até o vencimento original no fuso do consultório.
  if (status === 'OVERDUE' || row.today > row.due) return result('late')
  const url = safeInvoice(row.environment, p.invoiceUrl)
  if (!url) return result('review')
  return result('open', url)
}

export async function readOrder(
  tx: PoolClient,
  org: string,
  id: string,
  b: Receiving,
  clock: () => Date,
  zone: string,
) {
  return (
    await tx.query<Order>(
      `SELECT o.*,invoice_shared(c.id) AS shared,p.contact_revision,coalesce(a.calendar_zone,$5) AS timezone,c.id,c.psychologist_id,c.reference,c.cents,c.method,c.due::text,c.state,
 to_char($4::timestamptz AT TIME ZONE coalesce(a.calendar_zone,$5),'YYYY-MM-DD') AS today
 FROM receiver_orders o JOIN patient_charges c ON c.id=o.charge_id AND c.psychologist_id=o.organization_id AND c.patient_id=o.patient_id
 JOIN patients p ON p.id=o.patient_id AND p.psychologist_id=o.organization_id JOIN organizations a ON a.id=o.organization_id JOIN appointments ap ON ap.psychologist_id=o.organization_id AND ap.id=c.appointment_id AND ap.patient_id=o.patient_id
 WHERE o.organization_id=$1 AND o.charge_id=$2 AND o.environment=$3 AND c.source='asaas' AND a.active
 AND (o.stop_at IS NOT NULL OR ap.status<>'cancelled') FOR UPDATE OF o,c FOR SHARE OF ap,p`,
      [org, id, b.config.mode, clock(), zone],
    )
  ).rows[0]
}

// Só a sessão do próprio paciente e a publicação do aviso usam esta leitura.
// Nunca persistir invoiceUrl ou incluí-la no conteúdo de uma mensagem.
export async function payable(
  tx: PoolClient,
  b: Receiving,
  org: string,
  patient: string,
  id: string,
  clock: () => Date,
  zone: string,
) {
  if (!(await lockOffice(tx, org))) return
  const row = await readOrder(tx, org, id, b, clock, zone)
  if (
    !row ||
    !row.shared ||
    row.patient_id !== patient ||
    row.state !== 'open' ||
    row.stop_at ||
    !row.payment_id
  )
    return
  const client = await receiverClient(tx, b, org, row.wallet)
  await confirmPayer(client, b, row)
  const { url } = await inspectInvoice(client, row)
  if (new Intl.DateTimeFormat('sv-SE', { timeZone: row.timezone }).format(clock()) <= row.due)
    return url
}
