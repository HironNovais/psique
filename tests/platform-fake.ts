import { randomBytes } from 'node:crypto'
import type { Platform, Invoice, Subscriber } from '../server/asaas.ts'

export function fakePlatform() {
  const customers = new Map<string, string>()
  const subscriptions = new Map<string, Subscriber>()
  const invoices = new Map<string, Invoice[]>()
  const control = {
    customers: 0,
    subscriptions: 0,
    loseCustomer: false,
    loseSubscription: false,
    offline: false,
  }
  const provider: Platform = {
    mode: 'sandbox',
    webhook: randomBytes(32).toString('hex'),
    async customer(ref, name, document) {
      if (name && document) {
        customers.set(ref, 'cus_test' + ++control.customers)
        if (control.loseCustomer) throw new Error('Resposta perdida')
      }
      const id = customers.get(ref)
      if (!id) throw new Error('Não encontrado')
      return id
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
        nextDueDate: plan.due,
      })
      invoices.set(id, [
        {
          id: 'pay_' + id,
          customer: plan.customer,
          subscription: id,
          value: plan.cents,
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
  return { provider, subscriptions, invoices, control }
}
