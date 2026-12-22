import type { Invoice } from './asaas.ts'
import type { InvoiceReview } from '../contracts.ts'
export type { InvoiceReview } from '../contracts.ts'

// O status remoto é informação externa, não um estado de autorização local.
import {
  settledInvoice, payableInvoice, terminalInvoice, reversingInvoice,
} from './asaas-invoice-state.ts'
export {
  settledInvoice, payableInvoice, terminalInvoice, reversingInvoice, stateConflict,
} from './asaas-invoice-state.ts'
export const remoteInvoiceState = (item: Invoice) => item.deleted ? 'DELETED' : item.status
export type KnownInvoice = {
  payment_id: string
  due: string
  status: string
  cents: number
  paid_on: string | null
  financial_verified: boolean
  integrity_review: InvoiceReview | null
  observed_status: string | null
  settlement_method: string | null
}

// Se o provedor alterou a data ao receber, a competência previamente conhecida
// continua fixa; originalDueDate explícita divergente nunca é silenciosamente aceita.
export function invoiceCompetence(item: Invoice, prior?: KnownInvoice) {
  const state = remoteInvoiceState(item)
  if (prior && !item.originalDueDate &&
      (settledInvoice(state) || settledInvoice(prior.status) || prior.paid_on ||
       reversingInvoice(state) || terminalInvoice(state))) return prior.due
  return item.originalDueDate ?? item.dueDate
}
export function anchored(first: string, due: string) {
  if (due < first) return false
  const [year, month] = due.split('-').map(Number)
  const leap = year%4===0 && (year%100!==0 || year%400===0)
  const last = month===2 ? (leap?29:28) : [4,6,9,11].includes(month)?30:31
  const expected = Math.min(Number(first.slice(8, 10)), last)
  return Number(due.slice(8, 10)) === expected
}

export function knownState(state: string) {
  return payableInvoice(state) || settledInvoice(state) || terminalInvoice(state) || reversingInvoice(state) ||
    ['AWAITING_RISK_ANALYSIS','DUNNING_REQUESTED','DUNNING_RECEIVED'].includes(state)
}

// Itens ausentes, inclusive os anteriormente em revisão, não provam retirada.
export function activeCompetences(items: Invoice[], previous: KnownInvoice[]) {
  const old = new Map(previous.map(i => [i.payment_id, i]))
  const counts = new Map<string, number>()
  function count(due: string, state: string) {
    if (!terminalInvoice(state)) counts.set(due, (counts.get(due) ?? 0) + 1)
  }
  for (const item of items) {
    const prior = old.get(item.id), due = invoiceCompetence(item,prior), state = remoteInvoiceState(item)
    count(due,state)
    // Uma referência com competência divergente não libera automaticamente
    // a competência original, enquanto a situação remota não for terminal.
    if(prior && prior.due!==due) count(prior.due,state)
    old.delete(item.id)
  }
  for (const item of old.values()) count(item.due, item.observed_status ?? item.status)
  return counts
}
