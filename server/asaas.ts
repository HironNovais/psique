import { z } from 'zod'

export const customerId = z.string().regex(/^cus_[\w-]{1,120}$/)
export const subscriptionId = z.string().regex(/^sub_[\w-]{1,120}$/)
export const paymentId = z.string().regex(/^pay_[\w-]{1,120}$/)
const money = z
  .number()
  .positive()
  .transform((v) => Math.round(v * 100))
  .pipe(z.int().max(2147483647))
const client = z.object({ id: customerId, externalReference: z.string() })
const subscription = z.object({
  id: subscriptionId,
  customer: customerId,
  externalReference: z.string(),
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
  value: money,
  status: z.string().regex(/^[A-Z_]{1,60}$/),
  dueDate: z.iso.date(),
  originalDueDate: z.iso.date().nullish(),
  clientPaymentDate: z.iso.date().nullish(),
  paymentDate: z.iso.date().nullish(),
  invoiceUrl: z.string().nullish(),
  deleted: z.boolean().optional(),
})
export type Plan = { reference: string; customer: string; cents: number; due: string }
export type Subscriber = z.output<typeof subscription>
export type Invoice = z.output<typeof invoice>
export type Platform = {
  mode: 'sandbox' | 'production'
  webhook: string
  customer: (ref: string, name?: string, document?: string) => Promise<string>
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
export function asaas(
  mode: Platform['mode'],
  key: string,
  webhook: string,
  http: typeof fetch = fetch,
): Platform {
  const base =
    (mode === 'sandbox' ? 'https://api-sandbox.asaas.com' : 'https://api.asaas.com') + '/v3/'
  async function request(path: string, body?: object) {
    const response = await http(base + path, {
      method: body ? 'POST' : 'GET',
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
    async customer(ref, name, document) {
      const row = client.parse(
        document && name
          ? await request('customers', {
              name,
              cpfCnpj: document,
              externalReference: ref,
              notificationDisabled: true,
            })
          : await unique('customers', ref),
      )
      if (row.externalReference !== ref) throw new Error('Cliente divergente')
      return row.id
    },
    async subscribe(plan) {
      return match(
        await request('subscriptions', {
          customer: plan.customer,
          externalReference: plan.reference,
          value: plan.cents / 100,
          cycle: 'MONTHLY',
          billingType: 'UNDEFINED',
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
  return asaas(mode === 'production' ? 'production' : 'sandbox', key, token)
}
