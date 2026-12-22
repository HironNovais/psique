import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

// O conector local pode servir outros domínios. O serviço não recebe a chave Asaas
// nem credenciais do banco. Só encaminha o POST para um destino fixo, sem cookies.
const host = process.env.PSIQUE_WEBHOOK_HOST
if (!host || !/^[a-z0-9.-]+$/.test(host)) throw new Error('Configure PSIQUE_WEBHOOK_HOST.')
const path = '/api/webhooks/asaas/platform'
const limit = 131072
const port = Number(process.env.PSIQUE_HTTP_PORT)
if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 3000)
  throw new Error('Configure uma porta local diferente da porta do túnel.')

async function forward(req: IncomingMessage, res: ServerResponse) {
  const finish = (status: number) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(status === 200 ? '{"received":true}' : '{}')
  }
  // Favoritos locais anteriores ao túnel. Nunca redirecionar o domínio público.
  if (
    req.method === 'GET' &&
    (req.headers.host === '127.0.0.1:3000' || req.headers.host === 'localhost:3000') &&
    !req.headers['cf-ray'] &&
    !req.headers['x-forwarded-proto'] &&
    req.url &&
    /^\/(?:entrar|painel(?:\/[a-z0-9-]+)?)?$/.test(req.url)
  ) {
    res.writeHead(302, {
      Location: 'http://127.0.0.1:' + port + req.url,
      'Cache-Control': 'no-store',
    })
    return res.end()
  }
  if (
    req.method !== 'POST' ||
    req.url !== path ||
    req.headers.host !== host ||
    req.headers['x-forwarded-proto'] !== 'https'
  )
    return finish(404)
  const token = req.headers['asaas-access-token']
  if (typeof token !== 'string' || token.length < 32 || token.length > 255) return finish(401)
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    return finish(415)
  if (Number(req.headers['content-length']) > limit) return finish(413)
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) return finish(413)
    chunks.push(chunk)
  }
  // O Psique valida o token. Não devolver detalhes internos nem confirmar falhas ao Asaas.
  const result = await fetch('http://app:3000' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'asaas-access-token': token },
    body: Buffer.concat(chunks),
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  })
  await result.body?.cancel()
  finish(result.status)
}

createServer({ requestTimeout: 12000, headersTimeout: 8000 }, (req, res) => {
  forward(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(502)
    res.end()
  })
}).listen(8080, '0.0.0.0')
