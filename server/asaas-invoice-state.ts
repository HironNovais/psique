// Estados do provedor usados por A e B. Autorizar baixa ou pagamento
// exige adicionalmente o vínculo e as regras do respectivo fluxo.
export const settledInvoice = (state: string) =>
  ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'].includes(state)
export const payableInvoice = (state: string) => ['PENDING', 'OVERDUE'].includes(state)
export const terminalInvoice = (state: string) => ['REFUNDED', 'DELETED'].includes(state)
export const reversingInvoice = (state: string) =>
  [
    'REFUND_REQUESTED',
    'REFUND_IN_PROGRESS',
    'PARTIALLY_REFUNDED',
    'CHARGEBACK_REQUESTED',
    'CHARGEBACK_DISPUTE',
    'AWAITING_CHARGEBACK_REVERSAL',
  ].includes(state)
export function stateConflict(old: string, next: string) {
  if (old === next) return false
  // Exclusão/estorno completo não reabre automaticamente um instrumento.
  if (terminalInvoice(old)) return true
  if (settledInvoice(old) && payableInvoice(next)) return true
  if (reversingInvoice(old)) {
    if (payableInvoice(next)) return true
    // A única recuperação automática documentada sem voltar a cobrar:
    // disputa ganha já observada aguardando crédito e releitura canônica da baixa.
    if (settledInvoice(next) && old !== 'AWAITING_CHARGEBACK_REVERSAL') return true
  }
  return false
}
