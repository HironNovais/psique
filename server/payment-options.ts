// Identificadores de domínio do recebimento B, distintos dos códigos externos Asaas.
export const hostedMethods = ['pix','boleto','card'] as const
export const receiptMethods = [...hostedMethods,'cash','bank_transfer'] as const
export type ReceiptMethod = (typeof receiptMethods)[number]
export const receiptLabels = {
  pix:'Pix', boleto:'Boleto', card:'Cartão', cash:'Dinheiro', bank_transfer:'Transferência',
} satisfies Record<ReceiptMethod,string>
