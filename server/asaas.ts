import sharp from 'sharp'
import { z } from 'zod'

export const customerId = z.string().regex(/^cus_[\w-]{1,120}$/)
export const subscriptionId = z.string().regex(/^sub_[\w-]{1,120}$/)
export const paymentId = z.string().regex(/^pay_[\w-]{1,120}$/)
export const money = z
  .number()
  .positive()
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 0.000001)
  .transform((v) => Math.round(v * 100))
  .pipe(z.int().max(2147483647))
// https://docs.asaas.com/docs/estornos — somente DONE comprova devolução.
// Não copiar descrição, comprovante ou identificadores privados. Valor bruto
// permanece imutável; item desconhecido/total inconsistente requer revisão.
const refundsShape = z.array(z.object({
  status: z.enum(['PENDING','CANCELLED','DONE']),
  value: money,
}))
export function refundEvidence(items: unknown[] | null | undefined, gross: number) {
  const present = !!items?.length
  const parsed = refundsShape.safeParse(items ?? [])
  if (!parsed.success) return { present, done:0, pending:false, cancelled:false, invalid:true }
  const done=parsed.data.filter(i=>i.status==='DONE').reduce((sum,i)=>sum+i.value,0)
  const pending=parsed.data.filter(i=>i.status==='PENDING')
  const cancelled=parsed.data.some(i=>i.status==='CANCELLED')
  const total=done+pending.reduce((sum,i)=>sum+i.value,0)
  if(!Number.isSafeInteger(total)||total>gross)
    return {present,done:0,pending:false,cancelled:false,invalid:true}
  return {present,done,pending:pending.length>0,cancelled,invalid:false}
}
const client = z.object({ id: customerId, externalReference: z.string() })
const subscription = z.object({
  id: subscriptionId,
  customer: customerId,
  externalReference: z.string().nullish(),
  billingType: z.string().optional(),
  cycle: z.literal('MONTHLY'),
  status: z.enum(['ACTIVE', 'INACTIVE', 'EXPIRED', 'DELETED']),
  nextDueDate: z.iso.date().nullish(),
  value: money,
  deleted: z.boolean().optional(),
})
const invoice = z.object({
  id: paymentId,
  customer: customerId,
  subscription: subscriptionId,
  checkoutSession: z.uuid().nullish(),
  billingType: z.string().optional(),
  value: money,
  status: z.string().regex(/^[A-Z_]{1,60}$/),
  dueDate: z.iso.date(),
  originalDueDate: z.iso.date().nullish(),
  clientPaymentDate: z.iso.date().nullish(),
  paymentDate: z.iso.date().nullish(),
  invoiceUrl: z.string().nullish(),
  refunds: z.array(z.unknown()).nullish(),
  deleted: z.boolean().optional(),
})
export type Method = 'PIX' | 'BOLETO' | 'CREDIT_CARD'
export type Plan = {
  method?: Method
  reference: string
  customer: string
  cents: number
  due: string
}
export type Subscriber = z.output<typeof subscription>
export type Invoice = z.output<typeof invoice>
// O Asaas pode liquidar por Pix uma fatura emitida como boleto. A assinatura
// continua sendo BOLETO e uma cobrança pendente deve manter o meio contratado.
export function invoiceMethodMatches(method: string, item: Invoice) {
  return (
    item.billingType === method ||
    (method === 'BOLETO' &&
      item.billingType === 'PIX' &&
      !item.checkoutSession &&
      ['RECEIVED', 'CONFIRMED', 'REFUNDED', 'REFUND_REQUESTED', 'REFUND_IN_PROGRESS', 'PARTIALLY_REFUNDED'].includes(
        item.status,
      ))
  )
}
export type CustomerIdentity = {
  id: string
  externalReference: string
  name: string
  cpfCnpj: string
  email: string
  phone?: string | null
  mobilePhone?: string | null
  deleted?: boolean
}
export type Platform = {
  customerIdentity: (ref: string, id?: string) => Promise<CustomerIdentity>
  directPix: boolean
  walletForSeparation?: (candidate: string) => Promise<unknown>
  updateSubscription: (id: string, cents: number) => Promise<void>
  updatePayment: (i: Invoice, cents: number) => Promise<void>
  deactivate: (id: string) => Promise<string>
  payment: (id: string) => Promise<Invoice>
  removePayment: (id: string) => Promise<void>
  cancelCheckout: (id: string, reference: string) => Promise<'CANCELED' | 'EXPIRED'>
  mode: 'sandbox' | 'production'
  webhook: string
  customer: (
    ref: string,
    name?: string,
    document?: string,
    email?: string,
    phone?: string,
  ) => Promise<string>
  checkout?: (plan: Plan) => Promise<{ id: string; link: string }>
  checkoutPayments: (id: string) => Promise<Invoice[]>
  subscribe: (plan: Plan) => Promise<string>
  find: (plan: Plan) => Promise<string>
  get: (id: string) => Promise<Subscriber>
  invoices: (id: string) => Promise<Invoice[]>
}
export class Refused extends Error {}

// Destinos fixos por ambiente. A API não recebe destino de redirecionamento do navegador.
export function safeInvoice(mode: Platform['mode'], url?: string | null) {
  const host = mode === 'sandbox' ? 'sandbox' : 'www'
  const prefix = 'https://' + host + '.asaas.com/i/'
  return url?.startsWith(prefix) && /^[A-Za-z0-9_-]{1,120}$/.test(url.slice(prefix.length))
    ? url
    : null
}
// O checkout recebe somente o item Psique, nunca a identidade visual do consultório.
async function planIcon() {
  const image = await sharp({
    create: { width: 96, height: 96, channels: 3, background: '#6543e8' },
  })
    .composite([
      {
        input: Buffer.from(
          '<svg width="96" height="96" xmlns="http://www.w3.org/2000/svg"><path d="M34 77V20H52C78 20 78 54 52 54H34" fill="none" stroke="white" stroke-width="10"/></svg>',
        ),
      },
    ])
    .png()
    .toBuffer()
  return image.toString('base64')
}
export function safeCheckout(mode: Platform['mode'], id: string, url?: string | null) {
  if (!z.uuid().safeParse(id).success) return null
  const hosts = mode === 'sandbox' ? ['sandbox.asaas.com'] : ['www.asaas.com', 'asaas.com']
  for (const host of hosts) {
    const prefix = 'https://' + host + '/checkoutSession/show'
    if (url === prefix + '/' + id || url === prefix + '?id=' + id) return url
  }
  return null
}
export function asaas(
  mode: Platform['mode'],
  key: string,
  webhook: string,
  http: typeof fetch = fetch,
  callback?: string,
  directPix = false,
): Platform {
  const base =
    (mode === 'sandbox' ? 'https://api-sandbox.asaas.com' : 'https://api.asaas.com') + '/v3/'
  async function request(path: string, body?: object, verb?: 'PUT' | 'DELETE') {
    const response = await http(base + path, {
      method: verb ?? (body ? 'POST' : 'GET'),
      headers: {
        access_token: key,
        'User-Agent': 'Psique/1.0',
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
    if (body && response.status === 400) {
      const refusal = z.object({
        errors: z.array(z.object({ code: z.string().min(1) })).nonempty(),
      })
      if (refusal.safeParse(await response.json()).success) throw new Refused()
    }
    if (!response.ok) throw new Error('Asaas indisponível')
    return response.json()
  }
  async function unique(path: string, ref: string) {
    const result = z
      .object({
        data: z.array(z.unknown()).length(1),
        hasMore: z.literal(false),
        totalCount: z.literal(1).optional(),
      })
      .parse(await request(path + '?' + new URLSearchParams({ externalReference: ref })))
    return result.data[0]
  }
  function match(data: unknown, plan: Plan) {
    const s = subscription.parse(data)
    if (
      s.externalReference !== plan.reference ||
      s.customer !== plan.customer ||
      s.value !== plan.cents
    )
      throw new Error('Assinatura divergente')
    return s.id
  }
  return {
    mode,
    webhook,
    // A capacidade é opt-in por conta/ambiente após homologação, nunca inferida do host.
    directPix,
    async walletForSeparation(candidate) {
      if (candidate === key || candidate === webhook) throw new Error('Credencial reservada')
      return request('wallets/')
    },
    async updateSubscription(id, cents) {
      const key = subscriptionId.parse(id)
      const result = subscription.parse(
        await request(
          'subscriptions/' + key,
          { value: cents / 100, updatePendingPayments: false },
          'PUT',
        ),
      )
      if (result.id !== key || result.value !== cents) throw new Error('Conferir recorrência')
    },
    async updatePayment(i, cents) {
      const key = paymentId.parse(i.id)
      const billingType = z.enum(['PIX', 'BOLETO', 'CREDIT_CARD']).parse(i.billingType)
      const result = invoice.parse(
        await request(
          'payments/' + key,
          { billingType, dueDate: i.dueDate, value: cents / 100 },
          'PUT',
        ),
      )
      if (result.id !== key || result.value !== cents) throw new Error('Conferir cobrança')
    },
    async deactivate(id) {
      const sub = subscriptionId.parse(id)
      const data = z
        .object({ id: z.literal(sub) })
        .parse(await request('subscriptions/' + sub, { status: 'INACTIVE' }, 'PUT'))
      return data.id
    },
    async payment(id) {
      return invoice.parse(await request('payments/' + paymentId.parse(id)))
    },
    async removePayment(id) {
      const target = paymentId.parse(id)
      z.object({ id: z.literal(target), deleted: z.literal(true) }).parse(
        await request('payments/' + target, undefined, 'DELETE'),
      )
    },
    async cancelCheckout(id, reference) {
      const target = z.uuid().parse(id)
      return z
        .object({
          id: z.literal(target),
          externalReference: z.literal(reference),
          status: z.enum(['CANCELED', 'EXPIRED']),
        })
        .parse(await request('checkouts/' + target + '/cancel', {})).status
    },
    async customer(ref, name, document, email, phone) {
      const row = client.parse(
        document && name
          ? await request('customers', {
              name,
              cpfCnpj: document,
              ...(email ? { email } : {}),
              ...(phone ? { [phone.length === 14 ? 'mobilePhone' : 'phone']: phone.slice(3) } : {}),
              externalReference: ref,
              notificationDisabled: true,
            })
          : await unique('customers', ref),
      )
      if (row.externalReference !== ref) throw new Error('Cliente divergente')
      return row.id
    },
    async customerIdentity(ref, id) {
      const target = id ? customerId.parse(id) : client.parse(await unique('customers', ref)).id
      const row = z
        .object({
          id: z.literal(target),
          externalReference: z.literal(ref),
          name: z.string().min(1),
          cpfCnpj: z.string().min(1),
          email: z.string().min(1),
          phone: z.string().nullish(),
          mobilePhone: z.string().nullish(),
          deleted: z.boolean().optional(),
        })
        .parse(await request('customers/' + target))
      if (row.deleted) throw new Error('Cliente não disponível')
      return row
    },
    checkout: callback
      ? async (plan) => {
          if (plan.method !== 'CREDIT_CARD') throw new Error('Checkout reservado ao cartão')
          const data = z
            .object({
              id: z.uuid(),
              link: z.string(),
              status: z.literal('ACTIVE'),
              externalReference: z.literal(plan.reference),
              billingTypes: z.tuple([z.literal('CREDIT_CARD')]),
              chargeTypes: z.tuple([z.literal('RECURRENT')]),
              customer: customerId.nullish(),
            })
            .parse(
              await request('checkouts', {
                externalReference: plan.reference,
                customer: plan.customer,
                minutesToExpire: 60,
                billingTypes: ['CREDIT_CARD'],
                chargeTypes: ['RECURRENT'],
                callback: { successUrl: callback, cancelUrl: callback, expiredUrl: callback },
                items: [
                  {
                    name: 'Psique mensal',
                    quantity: 1,
                    value: plan.cents / 100,
                    imageBase64: await planIcon(),
                  },
                ],
                subscription: { cycle: 'MONTHLY', nextDueDate: plan.due },
              }),
            )
          if (data.customer && data.customer !== plan.customer)
            throw new Error('Cliente divergente')
          return { id: data.id, link: data.link }
        }
      : undefined,
    async checkoutPayments(id) {
      return z
        .object({ hasMore: z.literal(false), data: z.array(invoice).max(1) })
        .parse(
          await request('payments?' + new URLSearchParams({ checkoutSession: z.uuid().parse(id) })),
        ).data
    },
    async subscribe(plan) {
      if ((plan.method !== 'PIX' || !directPix) && plan.method !== 'BOLETO')
        throw new Error('Selecione Pix ou boleto para a fatura.')
      return match(
        await request('subscriptions', {
          customer: plan.customer,
          externalReference: plan.reference,
          value: plan.cents / 100,
          cycle: 'MONTHLY',
          billingType: plan.method,
          pixAutomaticAuthorizationMode: 'DISABLED',
          nextDueDate: plan.due,
        }),
        plan,
      )
    },
    async find(plan) {
      return match(await unique('subscriptions', plan.reference), plan)
    },
    async get(id) {
      return subscription.parse(await request('subscriptions/' + subscriptionId.parse(id)))
    },
    async invoices(id) {
      const path = 'subscriptions/' + subscriptionId.parse(id) + '/payments'
      const items: Invoice[] = []
      for (let page = 0; page < 50; page++) {
        const result = z
          .object({ data: z.array(invoice), hasMore: z.boolean(), totalCount: z.int().optional() })
          .parse(await request(path + '?offset=' + items.length + '&limit=100'))
        items.push(...result.data)
        if (!result.hasMore) {
          if (result.totalCount !== undefined && result.totalCount !== items.length) break
          return items
        }
        if (!result.data.length) break
      }
      throw new Error('Listagem incompleta')
    },
  }
}
export function platformFromEnv(): Platform | null {
  const {
    ASAAS_PLATFORM_ENV: mode,
    ASAAS_PLATFORM_KEY: key,
    ASAAS_PLATFORM_WEBHOOK_TOKEN: token,
  } = process.env
  if (!mode || !key || !token) return null
  if (!['sandbox', 'production'].includes(mode) || token.length < 32 || token === key)
    throw new Error('Revise a configuração Asaas da plataforma.')
  const callback = process.env.ASAAS_PLATFORM_CHECKOUT_RETURN || undefined
  if (
    callback &&
    (!/^https:\/\/[a-zA-Z0-9.-]+\/painel\/assinatura$/.test(callback) ||
      new URL(callback).href !== callback)
  )
    throw new Error('Revise o retorno HTTPS da assinatura.')
  return asaas(
    mode === 'production' ? 'production' : 'sandbox',
    key,
    token,
    fetch,
    callback,
    process.env.ASAAS_PLATFORM_DIRECT_PIX === 'true',
  )
}
