import { createPublicKey, verify } from 'node:crypto'
import { z } from 'zod'

const header = z.object({
  alg: z.literal('RS256'),
  kid: z.string().min(1),
  crit: z.never().optional(),
})
const publicKey = z.object({
  kid: z.string(),
  kty: z.literal('RSA'),
  alg: z.literal('RS256'),
  use: z.literal('sig'),
  n: z.string().min(1),
  e: z.string().min(1),
})
const claims = z.object({
  iss: z.enum(['accounts.google.com', 'https://accounts.google.com']),
  aud: z.string(),
  azp: z.string().optional(),
  sub: z.string().min(1).max(255),
  nonce: z.string().min(1),
  exp: z.int().positive(),
  iat: z.int().positive(),
})
const json = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))

// Só aceitamos o perfil RS256 do Google e uma única audiência. O token
// não pode indicar onde buscar certificados nem escolher outro algoritmo.
export async function googleSubject(
  jwt: string,
  audience: string,
  nonce: string,
  request: (url: string, init: RequestInit) => Promise<Response>,
) {
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(jwt) || jwt.length > 16384) throw new Error('ID token')
  const [first, second, signature] = jwt.split('.')
  const { kid } = header.parse(json(first))
  const response = await request('https://www.googleapis.com/oauth2/v3/certs', {})
  if (!response.ok) throw new Error('JWKS')
  const { keys } = z
    .object({ keys: z.array(z.object({ kid: z.string() }).passthrough()) })
    .parse(await response.json())
  const candidates = keys.filter((k) => k.kid === kid)
  if (candidates.length !== 1) throw new Error('JWKS')
  const key = createPublicKey({ key: publicKey.parse(candidates[0]), format: 'jwk' })
  if (
    !verify(
      'RSA-SHA256',
      Buffer.from(first + '.' + second),
      key,
      Buffer.from(signature, 'base64url'),
    )
  )
    throw new Error('Assinatura inválida')
  const payload = claims.parse(json(second))
  const now = Math.floor(Date.now() / 1000)
  if (
    !nonce ||
    payload.nonce !== nonce ||
    payload.aud !== audience ||
    (payload.azp !== undefined && payload.azp !== audience) ||
    payload.exp <= now ||
    payload.iat > now + 60 ||
    payload.iat >= payload.exp
  )
    throw new Error('ID token inválido')
  return payload.sub
}
