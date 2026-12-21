import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import type { Owner } from './portal-access.ts'
import { challenge, protect, reveal, meetLink, type GoogleConfig } from './google.ts'
import {
  connected,
  enqueue,
  retire,
  callJoin,
  callUrl,
  callAccess,
  callWindow,
} from './calendar.ts'
import { tokenHash } from './auth.ts'

const path = '/api/google'
const disabled = (reply: FastifyReply) =>
  reply.code(503).send({ message: 'Google Calendar não configurado.' })
const idParam = z.strictObject({ id: z.uuid() })
const revision = z.number().int().positive()
const invalid = 'Autorização inválida, expirada ou cancelada. Inicie uma nova conexão.'
const limits = { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }
const oidcNonce = (verifier: string) => challenge('psique:oidc:' + verifier)
const secret = () => randomBytes(32).toString('base64url')

async function locked<T>(db: Pool, owner: string, work: (client: PoolClient) => Promise<T>) {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const lock = await client.query(
      'SELECT id FROM accounts WHERE psychologist_id=$1 AND active FOR UPDATE',
      [owner],
    )
    if (!lock.rowCount) throw Object.assign(new Error(), { statusCode: 403 })
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}

export async function googleRoutes(
  app: FastifyInstance,
  db: Pool,
  authorize: Owner,
  config: GoogleConfig | null,
  clock: () => Date,
) {
  const window = callWindow()
  app.get(path, async (req, reply) => {
    const owner = await authorize(req, reply)
    if (!owner) return
    z.strictObject({}).parse(req.query)
    const {
      rows: [data],
    } = await db.query(
      `SELECT
   (SELECT CASE WHEN ${connected} THEN 'connected' ELSE 'expired' END FROM google_connections g WHERE psychologist_id=$1) AS status,
   (SELECT count(*)::int FROM calendar_events WHERE psychologist_id=$1 AND state='remove_failed') AS cleanup`,
      [owner],
    )
    return {
      status: !config ? 'disabled' : (data.status ?? 'disconnected'),
      cleanup: data.cleanup,
      stored: !!data.status,
    }
  })
  app.post(path + '/start', limits, async (req, reply) => {
    const owner = await authorize(req, reply)
    if (!owner) return
    if (!config) return disabled(reply)
    const state = secret(),
      verifier = secret()
    await db.query(
      `INSERT INTO google_oauth(psychologist_id,state_hash,session_hash,verifier,expires_at)
    VALUES($1,$2,$3,$4,clock_timestamp()+interval '10 minutes')
    ON CONFLICT(psychologist_id) DO UPDATE SET state_hash=$2,session_hash=$3,verifier=$4,expires_at=excluded.expires_at`,
      [
        owner,
        tokenHash(state),
        tokenHash(req.cookies.psique!),
        protect(config.key, 'pkce:' + owner, verifier),
      ],
    )
    return { url: config.provider.authorize(state, challenge(verifier), oidcNonce(verifier)) }
  })
  app.post(path + '/callback', limits, async (req, reply) => {
    const owner = await authorize(req, reply)
    if (!owner) return
    if (!config) return disabled(reply)
    const { state, code } = z
      .strictObject({
        state: z.string().regex(/^[\w-]{43}$/),
        code: z.string().max(4096).optional(),
      })
      .parse(req.body)
    const ok = await locked(db, owner, async (client) => {
      const {
        rows: [entry],
      } = await client.query(
        `DELETE FROM google_oauth WHERE psychologist_id=$1 AND state_hash=$2
      AND session_hash=$3 AND expires_at>clock_timestamp() RETURNING verifier`,
        [owner, tokenHash(state), tokenHash(req.cookies.psique!)],
      )
      if (!entry || !code) return false
      if (
        (
          await client.query(
            `SELECT 1 FROM google_connections g WHERE psychologist_id=$1 AND ${connected}`,
            [owner],
          )
        ).rowCount
      )
        return false
      let grant
      try {
        const verifier = reveal(config.key, 'pkce:' + owner, entry.verifier)
        grant = await config.provider.exchange(code, verifier, oidcNonce(verifier))
      } catch {
        return false
      }
      // O bloqueio do consultório serializa a primeira associação com desconexões.
      // Eventos legados sem identidade exigem conferência, mesmo após revogar o acesso.
      const {
        rows: [binding],
      } = await client.query(
        `SELECT
       (SELECT subject_hash FROM google_identities WHERE psychologist_id=$1) AS subject_hash,
       EXISTS(SELECT FROM calendar_events WHERE psychologist_id=$1) AS legacy`,
        [owner],
      )
      const subject = tokenHash('google:' + grant.subject)
      if (binding.subject_hash ? binding.subject_hash !== subject : binding.legacy)
        return 'mismatch'
      if (!binding.subject_hash)
        await client.query(
          'INSERT INTO google_identities(psychologist_id,subject_hash) VALUES($1,$2)',
          [owner, subject],
        )
      await client.query(
        `INSERT INTO google_connections(psychologist_id,refresh_cipher,expires_at)
      VALUES($1,$2,clock_timestamp()+$3*interval '1 second')
      ON CONFLICT(psychologist_id) DO UPDATE SET refresh_cipher=$2,expires_at=excluded.expires_at`,
        [owner, protect(config.key, 'refresh:' + owner, grant.refresh), grant.expiresIn ?? null],
      )
      await enqueue(client, owner, clock())
      return true
    })
    if (ok === 'mismatch')
      return reply.code(409).send({
        message:
          'Não foi possível confirmar a conta original. Use a mesma conta Google ou solicite revisão dos eventos anteriores.',
      })
    if (!ok) return reply.code(400).send({ message: invalid })
    return { connected: true }
  })
  app.post(path + '/disconnect', limits, async (req, reply) => {
    const owner = await authorize(req, reply)
    if (!owner) return
    const stored = await locked(db, owner, async (client) => {
      await client.query('DELETE FROM google_oauth WHERE psychologist_id=$1', [owner])
      const {
        rows: [record],
      } = await client.query(
        'DELETE FROM google_connections WHERE psychologist_id=$1 RETURNING refresh_cipher',
        [owner],
      )
      await retire(client, owner, null, clock())
      return record?.refresh_cipher
    })
    let revoked = false
    if (config && stored) {
      try {
        await config.provider.revoke(reveal(config.key, 'refresh:' + owner, stored))
        revoked = true
      } catch {
        /* Credencial local já removida. A tela orienta revogação na conta Google. */
      }
    }
    return { disconnected: true, revoked }
  })
  app.post(path + '/cleanup', limits, async (req, reply) => {
    const owner = await authorize(req, reply)
    if (!owner) return
    if (!config) return disabled(reply)
    await db.query(
      `UPDATE calendar_events SET state='remove',next_try=now(),attempts=0 WHERE psychologist_id=$1 AND state='remove_failed'`,
      [owner],
    )
    return { queued: true }
  })
  app.put('/api/appointments/:id/call', async (req, reply) => {
    const owner = await authorize(req, reply)
    if (!owner) return
    z.strictObject({}).parse(req.query)
    const { id } = idParam.parse(req.params)
    const input = z
      .discriminatedUnion('action', [
        z.strictObject({ action: z.literal('manual'), revision, url: meetLink }),
        z.strictObject({ action: z.enum(['generate', 'clear']), revision }),
      ])
      .parse(req.body)
    const saved = await locked(db, owner, async (client) => {
      if (
        input.action === 'generate' &&
        (!config ||
          !(
            await client.query(
              `SELECT 1 FROM google_connections g WHERE psychologist_id=$1 AND ${connected}`,
              [owner],
            )
          ).rowCount)
      )
        return false
      const now = clock()
      if (input.action === 'manual') {
        const same = await client.query(
          `SELECT 1 FROM appointments ap ${callJoin}
          WHERE ap.psychologist_id=$1 AND ap.id=$2 AND ap.revision=$3
           AND ap.mode='Online' AND ap.status='scheduled' AND ap.ends_at>$4 AND ${callUrl}=$5 FOR UPDATE OF ap`,
          [owner, id, input.revision, now, input.url],
        )
        if (same.rowCount) return true
      }
      const result = await client.query(
        `UPDATE appointments SET manual_meet_url=$4,revision=revision+1
    WHERE psychologist_id=$1 AND id=$2 AND revision=$3 AND mode='Online' AND status='scheduled' AND ends_at>$5`,
        [owner, id, input.revision, input.action === 'manual' ? input.url : null, now],
      )
      if (!result.rowCount) return false
      await retire(client, owner, id, now)
      if (input.action === 'generate') await enqueue(client, owner, now, id)
      return true
    })
    if (!saved)
      return reply
        .code(409)
        .send({ message: 'Verifique a consulta e a conexão com o Google. Atualize a agenda.' })
    return { saved: true }
  })
  app.get('/api/appointments/:id/call', async (req, reply) => {
    const owner = await authorize(req, reply)
    if (!owner) return
    z.strictObject({}).parse(req.query)
    const { id } = idParam.parse(req.params)
    const {
      rows: [row],
    } = await db.query(
      `SELECT ${callUrl} AS url FROM appointments ap ${callJoin}
   WHERE ap.psychologist_id=$1 AND ap.id=$2 AND (${callAccess})='open'`,
      [owner, id, clock(), ...window],
    )
    const url = meetLink.safeParse(row?.url)
    if (!url.success) return reply.code(404).send({ message: 'Chamada indisponível.' })
    return reply.redirect(url.data, 302)
  })
}
