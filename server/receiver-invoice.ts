import { z } from 'zod'
import type { Pool, PoolClient } from 'pg'
import { taxId, type ChargeMethod } from '../contracts.ts'
import { customerId, money, paymentId, safeInvoice } from './asaas.ts'
import {
  payerTag,
  payerIdentityTag,
  receiverClient,
  type Receiving,
  type ReceiverClient,
} from './receiver.ts'
import { holdActiveOffice } from './owner-access.ts'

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
  customer_binding_id: string
  binding_reference: string
  binding_customer_id: string | null
  binding_creator: string
  binding_poster: string | null
  binding_identity: string | null
  settlement_method: ChargeMethod | null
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
  conflicting_history: boolean
  bank_slip_cancelled: boolean
  event_count: string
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
  canBePaidAfterDueDate: z.boolean().nullish(),
  daysAfterDueDateToRegistrationCancellation: z.int().nonnegative().nullish(),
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
  const ref = row.binding_reference
  check(!row.customer_id || row.customer_id === row.binding_customer_id)
  const id =
    row.customer_id ??
    row.binding_customer_id ??
    (await identify(
      client,
      'customers',
      ref,
      input && row.binding_poster === row.id
        ? { name: input.payer, cpfCnpj: input.document, notificationDisabled: true }
        : undefined,
    ))
  if (!row.customer_id) await pin?.(id)
  const data = customer.parse(await client.request('customers/' + customerId.parse(id)))
  check(
    data.id === id &&
      data.externalReference === ref &&
      (!row.binding_identity ||
        payerIdentityTag(
          b.config.master,
          row.psychologist_id,
          row.environment,
          row.wallet,
          data.cpfCnpj,
        ) === row.binding_identity) &&
      payerTag(b.config.master, row.reference, data.name, data.cpfCnpj) === row.payer_tag,
  )
  return id
}

export async function inspectInvoice(
  client: ReceiverClient,
  row: Order,
  issue = false,
  pin?: (id: string) => Promise<unknown>,
  clock: () => Date = () => new Date(),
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
  const status = p.status
  const settled = ['RECEIVED', 'DUNNING_RECEIVED', 'CONFIRMED'].includes(status)
  const reversing =
    status === 'REFUNDED' ||
    status.startsWith('REFUND_') ||
    status.includes('CHARGEBACK') ||
    !!p.refunds?.length
  const crossPix = row.method === 'Boleto' && p.billingType === 'PIX'
  const paymentDate = [p.paymentDate, p.clientPaymentDate].some(
    (v) =>
      typeof v === 'string' &&
      (z.iso.date().safeParse(v).success || z.iso.datetime({ offset: true }).safeParse(v).success),
  )
  const crossVerified =
    crossPix && (settled || reversing) && (paymentDate || row.settlement_method === 'Pix')
  const matches =
    p.id === id &&
    p.customer === row.customer_id &&
    p.externalReference === row.reference &&
    (p.billingType === types[row.method] || crossVerified) &&
    p.value === row.cents &&
    p.dueDate === row.due &&
    (!p.originalDueDate || p.originalDueDate === row.due)
  const observed: ChargeMethod | undefined = crossVerified
    ? 'Pix'
    : settled && row.method !== 'Boleto'
      ? row.method
      : undefined
  const result = (state: string, url?: string, remove = false) => ({
    settlement:
      !p.deleted && ['confirmed', 'paid', 'refunded', 'dispute'].includes(state)
        ? observed
        : undefined,
    state,
    url,
    remove,
    id,
    remote: status,
  })
  if (!matches) {
    // A leitura respondeu, mas não confirmou esta obrigação. Não reabre
    // fatura nem altera um recebimento/estorno já comprovado.
    if (['paid', 'confirmed', 'cancelled', 'refunded', 'dispute'].includes(row.state))
      throw new Error('Vínculo não confirmado')
    return result('review')
  }
  if (status === 'REFUNDED') return result('refunded')
  if (row.remote_state === 'REFUNDED') return result('review')
  if (status.includes('CHARGEBACK') || status.startsWith('REFUND_') || p.refunds?.length)
    return result('dispute')
  if (['RECEIVED', 'RECEIVED_IN_CASH', 'DUNNING_RECEIVED'].includes(status))
    return result(p.deleted ? 'review' : 'paid')
  if (status === 'CONFIRMED') return result(p.deleted ? 'review' : 'confirmed')
  if (
    !['PENDING', 'OVERDUE'].includes(status) ||
    p.paymentDate ||
    p.clientPaymentDate ||
    (row.remote_state &&
      !['PENDING', 'OVERDUE'].includes(row.remote_state) &&
      !(p.deleted && row.remote_state === 'DELETED'))
  )
    return result('review')
  if (p.deleted) return { ...result('cancelled'), remote: 'DELETED' }
  if (row.state === 'cancelled' || row.remote_state === 'DELETED') return result('review')
  if (row.stop_at) return result('stopping', undefined, !row.delete_at)
  if (row.conflicting_history) return result('review')
  const url = safeInvoice(row.environment, p.invoiceUrl)
  const now = clock()
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: row.timezone }).format(now)
  if (status === 'OVERDUE' || today > row.due) {
    if (!url) return result('late')
    // invoiceUrl por si só não comprova que o instrumento ainda recebe pagamentos.
    if (row.method === 'Boleto' && !row.bank_slip_cancelled && p.canBePaidAfterDueDate === true) {
      const cutoff = p.daysAfterDueDateToRegistrationCancellation
      const elapsed = (Date.parse(today) - Date.parse(row.due)) / 86400000
      if (cutoff == null || elapsed < cutoff) return result('late', url)
    }
    if (row.method === 'Pix') {
      try {
        const qr = z
          .object({
            expirationDate: z.string().regex(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d$/),
            payload: z.string().min(1),
          })
          .parse(await client.request('payments/' + id + '/pixQrCode'))
        const providerTime = new Intl.DateTimeFormat('sv-SE', {
          timeZone: 'America/Sao_Paulo',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hourCycle: 'h23',
        }).format(clock())
        if (qr.expirationDate.replace('T', ' ') > providerTime) return result('late', url)
      } catch {
        // Indisponibilidade ou formato desconhecido não autorizam o redirecionamento.
      }
    }
    return result('late')
  }
  return url ? result('open', url) : result('review')
}

export async function readOrder(
  tx: Pool | PoolClient,
  org: string,
  id: string,
  b: Receiving,
  clock: () => Date,
  zone: string,
  lock = true,
) {
  // Agenda e alteração de contato bloqueiam consulta/paciente antes de retirar
  // cobranças. Obter os vínculos nessa mesma ordem antes da ordem financeira.
  if (
    lock &&
    !(
      await tx.query(
        `SELECT 1 FROM patient_charges c JOIN appointments ap
 ON ap.psychologist_id=c.psychologist_id AND ap.id=c.appointment_id AND ap.patient_id=c.patient_id
 JOIN patients p ON p.psychologist_id=c.psychologist_id AND p.id=c.patient_id
 WHERE c.psychologist_id=$1 AND c.id=$2 AND c.source='asaas' FOR SHARE OF ap,p`,
        [org, id],
      )
    ).rowCount
  )
    return
  return (
    await tx.query<Order>(
      `SELECT o.*,r.reference AS binding_reference,r.customer_id AS binding_customer_id,r.creator_charge_id AS binding_creator,r.poster_charge_id AS binding_poster,r.identity_tag AS binding_identity,invoice_shared(c.id) AS shared,
 EXISTS(SELECT FROM patient_charges old WHERE old.psychologist_id=c.psychologist_id
 AND old.appointment_id=c.appointment_id AND old.id<>c.id AND old.retired_at IS NOT NULL
 AND old.state<>'cancelled') AS conflicting_history,
 (SELECT count(*) FROM receiver_events ev WHERE ev.charge_id=c.id AND ev.organization_id=c.psychologist_id) AS event_count,
 EXISTS(SELECT FROM receiver_events ev WHERE ev.charge_id=c.id AND ev.organization_id=c.psychologist_id
 AND ev.kind='PAYMENT_BANK_SLIP_CANCELLED') AS bank_slip_cancelled,p.contact_revision,coalesce(a.calendar_zone,$5) AS timezone,c.id,c.psychologist_id,c.reference,c.cents,c.method,c.due::text,c.state,
 to_char($4::timestamptz AT TIME ZONE coalesce(a.calendar_zone,$5),'YYYY-MM-DD') AS today
 FROM receiver_orders o JOIN receiver_customers r ON r.organization_id=o.organization_id AND r.environment=o.environment AND r.wallet=o.wallet AND r.id=o.customer_binding_id JOIN patient_charges c ON c.id=o.charge_id AND c.psychologist_id=o.organization_id AND c.patient_id=o.patient_id
 JOIN patients p ON p.id=o.patient_id AND p.psychologist_id=o.organization_id JOIN organizations a ON a.id=o.organization_id JOIN appointments ap ON ap.psychologist_id=o.organization_id AND ap.id=c.appointment_id AND ap.patient_id=o.patient_id
 WHERE o.organization_id=$1 AND o.charge_id=$2 AND o.environment=$3 AND c.source='asaas' AND a.active
 AND (o.stop_at IS NOT NULL OR ap.status<>'cancelled')` + (lock ? ' FOR UPDATE OF o,c' : ''),
      [org, id, b.config.mode, clock(), zone],
    )
  ).rows[0]
}

const fingerprint = (r: Order) =>
  JSON.stringify([
    r.id,
    r.patient_id,
    r.reference,
    r.cents,
    r.method,
    r.due,
    r.state,
    r.wallet,
    r.version,
    r.customer_id,
    r.customer_binding_id,
    r.binding_reference,
    r.binding_customer_id,
    r.binding_creator,
    r.binding_poster,
    r.binding_identity,
    r.settlement_method,
    r.payment_id,
    r.payer_tag,
    r.remote_state,
    r.stop_at,
    r.issuing_at,
    r.delete_at,
    r.today,
    r.timezone,
    r.shared,
    r.contact_revision,
    r.conflicting_history,
    r.bank_slip_cancelled,
    r.event_count,
  ])
export type InvoiceProbe = {
  key: string
  version?: number
  result?: Awaited<ReturnType<typeof inspectInvoice>>
}
export async function readInvoiceWithoutLocks(
  tx: Pool | PoolClient,
  b: Receiving,
  org: string,
  id: string,
  clock: () => Date,
  zone: string,
  patient?: string,
): Promise<InvoiceProbe | undefined> {
  const row = await readOrder(tx, org, id, b, clock, zone, false)
  if (
    !row?.payment_id ||
    row.stop_at ||
    (patient &&
      (row.patient_id !== patient || !row.shared || !['open', 'late'].includes(row.state)))
  )
    return
  const key = fingerprint(row)
  try {
    const client = await receiverClient(tx, b, org, row.wallet, undefined, false)
    await confirmPayer(client, b, row)
    return {
      key,
      version: client.version,
      result: await inspectInvoice(client, row, false, undefined, clock),
    }
  } catch {
    return { key }
  }
}
export async function applyInvoiceProbe(
  tx: PoolClient,
  org: string,
  row: Order,
  probe: InvoiceProbe,
) {
  if (fingerprint(row) !== probe.key) return
  if (
    !(
      await tx.query(
        `SELECT 1 FROM receiver_accounts WHERE organization_id=$1 AND environment=$2
 AND wallet=$3 AND version=$4 AND state='connected' FOR SHARE`,
        [org, row.environment, row.wallet, probe.version],
      )
    ).rowCount
  )
    return
  return probe.result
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
  if (!(await holdActiveOffice(tx, org))) return
  const row = await readOrder(tx, org, id, b, clock, zone)
  if (
    !row ||
    !row.shared ||
    row.patient_id !== patient ||
    !['open', 'late'].includes(row.state) ||
    row.stop_at ||
    !row.payment_id
  )
    return
  const client = await receiverClient(tx, b, org, row.wallet)
  await confirmPayer(client, b, row)
  return (await inspectInvoice(client, row, false, undefined, clock)).url
}
