import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto'
import { googleSubject } from './google-identity.ts'
import { z } from 'zod'

export const scope = 'https://www.googleapis.com/auth/calendar.events.owned'
export const meetLink = z
  .string()
  .length(36, 'Use o formato https://meet.google.com/abc-defg-hij')
  .regex(
    /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/,
    'Informe uma URL válida do Google Meet, sem parâmetros.',
  )
export class ExpiredGrant extends Error {}
export type GoogleEvent = { id: string; start: Date; end: Date }
export type Conference = { state: 'pending' | 'failed' } | { state: 'ready'; url: string }
export interface GoogleProvider {
  authorize(state: string, challenge: string, nonce: string): string
  exchange(
    code: string,
    verifier: string,
    nonce: string,
  ): Promise<{ subject: string; refresh: string; expiresIn?: number }>
  access(refresh: string): Promise<string>
  revoke(refresh: string): Promise<void>
  create(token: string, event: GoogleEvent): Promise<Conference>
  check(token: string, event: GoogleEvent): Promise<Conference>
  remove(token: string, id: string): Promise<void>
}
export type GoogleConfig = { key: Buffer; provider: GoogleProvider }
export const challenge = (verifier: string) =>
  createHash('sha256').update(verifier).digest('base64url')

export function protect(key: Buffer, context: string, value: string) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from(context))
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url')
}
export function reveal(key: Buffer, context: string, value: string) {
  const bytes = Buffer.from(value, 'base64url')
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  cipher.setAAD(Buffer.from(context))
  cipher.setAuthTag(bytes.subarray(12, 28))
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8')
}

const tokenEndpoint = 'https://oauth2.googleapis.com/token'
const events = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
const tokenBody = z.object({
  id_token: z.string().optional(),
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  refresh_token_expires_in: z.number().positive().optional(),
  scope: z.string().optional(),
})
const responseEvent = z.object({
  id: z.string(),
  status: z.string().optional(),
  start: z.object({ dateTime: z.string() }),
  end: z.object({ dateTime: z.string() }),
  conferenceData: z.object({
    createRequest: z.object({
      requestId: z.string(),
      status: z.object({ statusCode: z.string() }),
    }),
    entryPoints: z.array(z.object({ entryPointType: z.string(), uri: z.string() })).optional(),
  }),
})
export function googleProvider(
  client_id: string,
  client_secret: string,
  redirect_uri: string,
  http: typeof fetch = fetch,
): GoogleProvider {
  const request = (url: string, init: RequestInit) =>
    http(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(8000) })
  async function token(params: Record<string, string>) {
    const response = await request(tokenEndpoint, {
      method: 'POST',
      body: new URLSearchParams({ client_id, client_secret, ...params }),
    })
    const data = await response.json()
    if (data?.error === 'invalid_grant') throw new ExpiredGrant()
    if (!response.ok) throw new Error('OAuth')
    const grant = tokenBody.parse(data)
    if (grant.scope && !grant.scope.split(' ').includes(scope)) throw new ExpiredGrant()
    return grant
  }
  const headers = (access: string) => ({
    Authorization: 'Bearer ' + access,
    'Content-Type': 'application/json',
  })
  async function parse(response: Response, event: GoogleEvent): Promise<Conference> {
    if (response.status === 401) throw new ExpiredGrant()
    if (!response.ok) throw new Error('Calendar')
    const item = responseEvent.parse(await response.json())
    const data = item.conferenceData
    if (
      item.id !== event.id ||
      item.status === 'cancelled' ||
      data.createRequest.requestId !== event.id ||
      Date.parse(item.start.dateTime) !== event.start.getTime() ||
      Date.parse(item.end.dateTime) !== event.end.getTime()
    )
      return { state: 'failed' }
    if (data.createRequest.status.statusCode === 'pending') return { state: 'pending' }
    const url = meetLink.safeParse(
      data.entryPoints?.find((entry) => entry.entryPointType === 'video')?.uri,
    )
    if (data.createRequest.status.statusCode !== 'success' || !url.success)
      return { state: 'failed' }
    return { state: 'ready', url: url.data }
  }
  async function check(access: string, event: GoogleEvent) {
    return parse(await request(events + '/' + event.id, { headers: headers(access) }), event)
  }
  return {
    authorize(state, code_challenge, nonce) {
      return (
        'https://accounts.google.com/o/oauth2/v2/auth?' +
        new URLSearchParams({
          client_id,
          redirect_uri,
          scope: 'openid ' + scope,
          nonce,
          response_type: 'code',
          access_type: 'offline',
          prompt: 'consent',
          state,
          code_challenge,
          code_challenge_method: 'S256',
        })
      )
    },
    async exchange(code, code_verifier, nonce) {
      const grant = await token({
        grant_type: 'authorization_code',
        redirect_uri,
        code,
        code_verifier,
      })
      if (!grant.refresh_token || !grant.scope?.split(' ').includes('openid') || !grant.id_token)
        throw new ExpiredGrant()
      const subject = await googleSubject(grant.id_token, client_id, nonce, request)
      return { subject, refresh: grant.refresh_token, expiresIn: grant.refresh_token_expires_in }
    },
    async access(refresh_token) {
      return (await token({ grant_type: 'refresh_token', refresh_token })).access_token
    },
    async revoke(refresh) {
      const result = await request('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        body: new URLSearchParams({ token: refresh }),
      })
      if (!result.ok) throw new Error('Revogação não confirmada')
    },
    async create(access, event) {
      const body = {
        id: event.id,
        summary: 'Sessão',
        visibility: 'private',
        start: { dateTime: event.start.toISOString() },
        end: { dateTime: event.end.toISOString() },
        reminders: { useDefault: false },
        conferenceData: {
          createRequest: { requestId: event.id, conferenceSolutionKey: { type: 'hangoutsMeet' } },
        },
      }
      const response = await request(events + '?conferenceDataVersion=1&sendUpdates=none', {
        method: 'POST',
        headers: headers(access),
        body: JSON.stringify(body),
      })
      if (response.status === 409) return check(access, event)
      return parse(response, event)
    },
    check,
    async remove(access, id) {
      const response = await request(events + '/' + id + '?sendUpdates=none', {
        method: 'DELETE',
        headers: headers(access),
      })
      if (response.status === 401) throw new ExpiredGrant()
      if (!response.ok && ![404, 410].includes(response.status)) throw new Error('Calendar')
    },
  }
}

export function googleFromEnv(): GoogleConfig | null {
  const {
    GOOGLE_CLIENT_ID: id,
    GOOGLE_CLIENT_SECRET: secret,
    GOOGLE_REDIRECT_URI: uri,
    GOOGLE_TOKEN_KEY: key,
  } = process.env
  if (!id || !secret || !uri || !key) return null
  const redirect = new URL(uri)
  if (
    redirect.pathname !== '/painel/google/retorno' ||
    redirect.search ||
    redirect.hash ||
    redirect.username ||
    redirect.password ||
    !(
      redirect.protocol === 'https:' ||
      (redirect.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(redirect.hostname))
    ) ||
    !/^[a-f0-9]{64}$/i.test(key)
  )
    throw new Error('Revise GOOGLE_REDIRECT_URI e GOOGLE_TOKEN_KEY.')
  return { key: Buffer.from(key, 'hex'), provider: googleProvider(id, secret, uri) }
}
