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
  return { issue, platformKey, platformId, platform, control, receiver }
}
