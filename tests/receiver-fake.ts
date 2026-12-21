import { randomBytes, randomUUID } from 'node:crypto'
import { asaas } from '../server/asaas.ts'
import type { ReceiverConfig } from '../server/receiver.ts'
export function fakeReceiver() {
  const keys = new Map<string, string>()
  const issue = (id = randomUUID()) => {
    const key = '$aact_hmlg_' + randomBytes(32).toString('hex')
    keys.set(key, id)
    return key
  }
  const platformId = randomUUID(),
    platformKey = issue(platformId)
  const control = {
    ambiguous: false,
    offline: false,
    document: '12ABC34501DE35',
    unexpected: false,
    reads: 0,
  }
  const http: typeof fetch = async (url, init) => {
    const key = new Headers(init?.headers).get('access_token') ?? ''
    const endpoint = String(url).replace('https://api-sandbox.asaas.com/v3/', '')
    if (
      !keys.has(key) ||
      init?.method !== 'GET' ||
      init.body ||
      init.redirect !== 'error' ||
      !['wallets/', 'myAccount/commercialInfo/'].includes(endpoint)
    ) {
      control.unexpected = true
      return new Response(null, { status: 403 })
    }
    control.reads++
    if (control.offline) throw new Error('Falha de rede simulada')
    if (endpoint === 'wallets/')
      return Response.json({
        offset: 0,
        hasMore: control.ambiguous,
        totalCount: 1,
        data: [{ id: keys.get(key) }],
      })
    return Response.json({ cpfCnpj: control.document })
  }
  const platform = asaas('sandbox', platformKey, randomBytes(32).toString('hex'), http)
  const receiver: ReceiverConfig = { mode: 'sandbox', master: randomBytes(32), http }
  return { keys, issue, platformKey, platformId, platform, control, receiver }
}

// Transporte privado de testes. Nenhum dado de autenticação é exibido.
export function invoices(fake: ReturnType<typeof fakeReceiver>) {
  const api = fake.receiver.http
  type RecordData = Record<string, unknown> & { id: string }
  const all = new Map<string, Map<string, RecordData>>()
  const settings = {
    lost: '',
    hidden: '',
    unreadable: '',
    payOnDelete: false,
    pixExpiration: '',
    blockDelete: false,
    posts: [] as string[],
    deletes: 0,
    conflict: false,
  }
  const hooks = new Map<string, { token: string; url: string }>()
  const records = (wallet: string) => {
    if (!all.has(wallet)) all.set(wallet, new Map())
    return all.get(wallet)!
  }
  fake.receiver.webhook = { origin: 'https://psique.example.test', email: 'fixture@example.test' }
  fake.receiver.http = async (url, init) => {
    const path = new URL(String(url))
    if (path.pathname.includes('/wallets/') || path.pathname.includes('/myAccount/'))
      return api(url, init)
    const key = new Headers(init?.headers).get('access_token') ?? ''
    const wallet = fake.keys.get(key)
    const [, version, kind, id] = path.pathname.split('/')
    if (
      !wallet ||
      wallet === fake.platformId ||
      path.origin !== 'https://api-sandbox.asaas.com' ||
      init?.redirect !== 'error' ||
      version !== 'v3' ||
      !['customers', 'payments', 'webhooks'].includes(kind)
    ) {
      fake.control.unexpected = true
      return new Response(null, { status: 403 })
    }
    const rows = records(wallet)
    const lost = () => {
      if (settings.lost === kind) {
        settings.lost = ''
        throw new Error('Resposta perdida')
      }
    }
    if (init.method === 'POST' || init.method === 'PUT') {
      if (init.method === 'POST') settings.posts.push(kind)
      const body = JSON.parse(String(init.body))
      const code =
        id ?? (kind === 'customers' ? 'cus_' : kind === 'payments' ? 'pay_' : '') + randomUUID()
      if (kind === 'webhooks') {
        hooks.set(wallet, { url: new URL(body.url).pathname, token: body.authToken })
        body.hasAuthToken = !!body.authToken
        delete body.authToken
      } else if (
        body.creditCard ||
        body.split ||
        body.description ||
        body.email ||
        body.phone ||
        body.subscription
      )
        fake.control.unexpected = true
      const row = {
        ...body,
        id: code,
        deleted: false,
        ...(kind === 'payments'
          ? { status: 'PENDING', invoiceUrl: 'https://sandbox.asaas.com/i/' + code }
          : {}),
      }
      rows.set(kind + '/' + code, row)
      lost()
      return Response.json(row)
    }
    if (!id) {
      const data = [...rows]
        .filter(
          ([k, v]) =>
            settings.hidden !== kind &&
            k.startsWith(kind + '/') &&
            (kind === 'webhooks' ||
              v.externalReference === path.searchParams.get('externalReference')),
        )
        .map(([, v]) => v)
      if (settings.conflict && kind === 'payments' && data.length)
        data.push({ ...data[0], id: 'pay_other' })
      const offset = Number(path.searchParams.get('offset'))
      return Response.json({
        offset,
        totalCount: data.length,
        hasMore: data.length > offset + 1,
        data: data.slice(offset, offset + 1),
      })
    }
    if (settings.unreadable === kind) throw new Error('Leitura indisponível')
    const row = rows.get(kind + '/' + id)
    if (!row) return new Response(null, { status: 404 })
    if (kind === 'payments' && path.pathname.endsWith('/pixQrCode')) {
      return settings.pixExpiration &&
        !row.deleted &&
        ['PENDING', 'OVERDUE'].includes(String(row.status))
        ? Response.json({ expirationDate: settings.pixExpiration, payload: 'synthetic-qr' })
        : new Response(null, { status: 404 })
    }
    if (init.method === 'DELETE') {
      settings.deletes++
      if (settings.payOnDelete) row.status = 'RECEIVED'
      if (settings.blockDelete || !['PENDING', 'OVERDUE'].includes(String(row.status)))
        return new Response(null, { status: 400 })
      row.deleted = true
      lost()
    }
    return Response.json(row)
  }
  return { settings, records, hooks }
}
