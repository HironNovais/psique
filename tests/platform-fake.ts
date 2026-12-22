import { randomBytes, randomUUID } from 'node:crypto'
import type { Platform, Invoice, Subscriber, Plan, CustomerIdentity } from '../server/asaas.ts'

export function fakePlatform() {
  const customers = new Map<string, CustomerIdentity>()
  const subscriptions = new Map<string, Subscriber>()
  const invoices = new Map<string, Invoice[]>()
  const sessions = new Map<string, Plan>()
  const control = {
    loseCheckout: false,
    customers: 0,
    subscriptions: 0,
    loseCustomer: false,
    loseSubscription: false,
    offline: false,
  }
  const provider: Platform = {
    directPix: true,
    mode: 'sandbox',
    webhook: randomBytes(32).toString('hex'),
    async updateSubscription(id, cents) {
      subscriptions.get(id)!.value = cents
    },
    async updatePayment(i, cents) {
      const b = invoices.get(i.subscription)!.find((b) => b.id === i.id)!
      if (b.deleted || b.status !== 'PENDING') throw new Error('Fatura alterada')
      b.value = cents
    },
    async deactivate(id) {
      subscriptions.get(id)!.status = 'INACTIVE'
      return id
    },
    async payment(id) {
      return structuredClone([...invoices.values()].flat().find((item) => item.id === id)!)
    },
    async removePayment(id) {
      const item = [...invoices.values()].flat().find((item) => item.id === id)!
      if (item.status !== 'PENDING') throw new Error('Situação alterada')
      item.deleted = true
    },
    async cancelCheckout(id, reference) {
      if (sessions.get(id)?.reference !== reference) throw new Error('Checkout divergente')
      return 'CANCELED'
    },
    async customer(ref, name, document, email, phone) {
      if (name && document) {
        customers.set(ref, {
          id: 'cus_test' + ++control.customers,
          externalReference: ref,
          name,
          cpfCnpj: document,
          email: email ?? '',
          phone: phone ?? null,
          mobilePhone: null,
        })
        if (control.loseCustomer) throw new Error('Resposta perdida')
      }
      const row = customers.get(ref)
      if (!row) throw new Error('Não encontrado')
      return row.id
    },
    async customerIdentity(ref, id) {
      if (control.offline) throw new Error('Indisponível')
      const row = customers.get(ref)
      if (!row || (id && row.id !== id)) throw new Error('Cliente divergente')
      return structuredClone(row)
    },
    async checkout(plan) {
      const id = randomUUID()
      sessions.set(id, plan)
      if (control.loseCheckout) throw new Error('Resposta perdida')
      return { id, link: 'https://sandbox.asaas.com/checkoutSession/show/' + id }
    },
    async checkoutPayments(id) {
      if (control.offline) throw new Error('Indisponível')
      return structuredClone([...invoices.values()].flat().filter((i) => i.checkoutSession === id))
    },
    async subscribe(plan) {
      const id = 'sub_test' + ++control.subscriptions
      subscriptions.set(id, {
        id,
        customer: plan.customer,
        externalReference: plan.reference,
        cycle: 'MONTHLY',
        status: 'ACTIVE',
        value: plan.cents,
        billingType: plan.method,
        nextDueDate: plan.due,
      })
      invoices.set(id, [
        {
          id: 'pay_' + id,
          customer: plan.customer,
          subscription: id,
          value: plan.cents,
          billingType: plan.method,
          status: 'PENDING',
          dueDate: plan.due,
          invoiceUrl: 'https://sandbox.asaas.com/i/' + id,
        },
      ])
      if (control.loseSubscription) throw new Error('Resposta perdida')
      return id
    },
    async find(plan) {
      const matches = [...subscriptions.values()].filter(
        (s) =>
          s.externalReference === plan.reference &&
          s.customer === plan.customer &&
          s.value === plan.cents,
      )
      if (matches.length !== 1) throw new Error('Ambígua')
      return matches[0].id
    },
    async get(id) {
      if (control.offline) throw new Error('Offline')
      return { ...subscriptions.get(id)! }
    },
    async invoices(id) {
      return structuredClone(invoices.get(id)!)
    },
  }
  async function complete(checkout: string) {
    const id = await provider.subscribe(sessions.get(checkout)!)
    const invoice = invoices.get(id)![0]
    invoice.checkoutSession = checkout
    return invoice
  }
  return { provider, customers, subscriptions, invoices, control, sessions, complete }
}
