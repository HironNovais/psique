import { careWrite, revalidateCare, type AuthorizeCare } from './care.ts'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { Pool } from 'pg'
import type { FastifyRequest } from 'fastify'
import { challenge, protect, reveal, meetLink, type GoogleConfig } from './google.ts'
import {
  connected,
  enqueue,
  retire,
  reserveRoom,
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

export async function googleRoutes(
  app: FastifyInstance,
  db: Pool,
  authorize: AuthorizeCare,
  config: GoogleConfig | null,
  clock: () => Date,
) {
  const window = callWindow()
  async function personal(req: FastifyRequest, reply: FastifyReply) {
    const scope = await authorize(req, reply)
    if (scope && !scope.self) {
      reply.code(403).send({ message: 'Acesso exclusivo do profissional.' })
      return
    }
    return scope
  }
  app.get(path, async (req, reply) => {
    const scope = await personal(req, reply)
    if (!scope) return
    const { org: owner, professional } = scope
    const {
      rows: [data],
    } = await db.query(
      `SELECT
   (SELECT CASE WHEN ${connected} THEN 'connected' ELSE 'expired' END FROM google_connections g WHERE psychologist_id=$1 AND professional_id=$2) AS status,
   (SELECT count(*)::int FROM calendar_events WHERE psychologist_id=$1 AND professional_id=$2 AND state='remove_failed') AS cleanup`,
      [owner, professional],
    )
    await revalidateCare(db, scope, req)
    return {
      status: !config ? 'disabled' : (data.status ?? 'disconnected'),
      cleanup: data.cleanup,
      stored: !!data.status,
    }
  })
  app.post(path + '/start', limits, async (req, reply) => {
    const scope = await personal(req, reply)
    if (!scope) return
    const { org: owner, professional } = scope
    if (!config) return disabled(reply)
    const state = secret(),
      verifier = secret()
    await careWrite(db, scope, req, (tx) =>
      tx.query(
        `INSERT INTO google_oauth(psychologist_id,state_hash,session_hash,verifier,expires_at,professional_id)
    VALUES($1,$2,$3,$4,clock_timestamp()+interval '10 minutes',$5)
    ON CONFLICT(psychologist_id,professional_id) DO UPDATE SET state_hash=$2,session_hash=$3,verifier=$4,expires_at=excluded.expires_at,claimed_at=NULL`,
        [
          owner,
          tokenHash(state),
          tokenHash(req.cookies.psique!),
          protect(
            config.key,
            'pkce:' + (scope.owner ? owner : owner + ':' + professional),
            verifier,
          ),
          professional,
        ],
      ),
    )
    return {
      url: config.provider.authorize(state, challenge(verifier), oidcNonce(verifier)),
    }
  })
  app.post(path + '/callback', limits, async (req, reply) => {
    const scope = await personal(req, reply)
    if (!scope) return
    const { org: owner, professional } = scope
    if (!config) return disabled(reply)
    const { state, code } = z
      .strictObject({
        state: z.string().regex(/^[\w-]{43}$/),
        code: z.string().max(4096).optional(),
      })
      .parse(req.body)
    const claim = [owner, tokenHash(state), tokenHash(req.cookies.psique!), professional]
    const entry = await careWrite(db, scope, req, async (client) => {
      const result = await client.query(
        `UPDATE google_oauth SET claimed_at=clock_timestamp()
 WHERE psychologist_id=$1 AND professional_id=$4 AND state_hash=$2 AND session_hash=$3
 AND claimed_at IS NULL AND expires_at>clock_timestamp() RETURNING verifier`,
        claim,
      )
      return result.rows[0]
    })
    if (!entry || !code) return reply.code(400).send({ message: invalid })
    let grant
    try {
      const verifier = reveal(
        config.key,
        'pkce:' + (scope.owner ? owner : owner + ':' + professional),
        entry.verifier,
      )
      grant = await config.provider.exchange(code, verifier, oidcNonce(verifier))
    } catch {
      return reply.code(400).send({ message: invalid })
    }
    const ok = await careWrite(db, scope, req, async (client) => {
      const valid = await client.query(
        `DELETE FROM google_oauth WHERE psychologist_id=$1 AND professional_id=$4
 AND state_hash=$2 AND session_hash=$3 AND claimed_at IS NOT NULL
 AND expires_at>clock_timestamp() RETURNING 1`,
        claim,
      )
      if (
        !valid.rowCount ||
        (
          await client.query(
            `SELECT 1 FROM google_connections g WHERE psychologist_id=$1 AND professional_id=$2 AND ${connected}`,
            [owner, professional],
          )
        ).rowCount
      )
        return false
      // O bloqueio do consultório serializa a primeira associação com desconexões.
      // Eventos legados sem identidade exigem conferência, mesmo após revogar o acesso.
      const subject = tokenHash('google:' + grant.subject)
      const {
        rows: [binding],
      } = await client.query(
        `SELECT
       (SELECT subject_hash FROM google_identities WHERE psychologist_id=$1 AND professional_id=$2) AS subject_hash,
       EXISTS(SELECT FROM calendar_events WHERE psychologist_id=$1 AND professional_id=$2) AS legacy, EXISTS(SELECT FROM google_identities WHERE psychologist_id=$1 AND professional_id<>$2 AND subject_hash=$3) AS used`,
        [owner, professional, subject],
      )

      if (
        binding.used ||
        (binding.subject_hash ? binding.subject_hash !== subject : binding.legacy)
      )
        return 'mismatch'
      if (!binding.subject_hash)
        await client.query(
          'INSERT INTO google_identities(psychologist_id,subject_hash,professional_id) VALUES($1,$2,$3)',
          [owner, subject, professional],
        )
      await client.query(
        `INSERT INTO google_connections(psychologist_id,refresh_cipher,expires_at,professional_id)
      VALUES($1,$2,clock_timestamp()+$3*interval '1 second',$4)
      ON CONFLICT(psychologist_id,professional_id) DO UPDATE SET refresh_cipher=$2,expires_at=excluded.expires_at`,
        [
          owner,
          protect(
            config.key,
            'refresh:' + (scope.owner ? owner : owner + ':' + professional),
            grant.refresh,
          ),
          grant.expiresIn ?? null,
          professional,
        ],
      )
      await enqueue(client, owner, clock(), professional)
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
    const scope = await personal(req, reply)
    if (!scope) return
    const { org: owner, professional } = scope
    const stored = await careWrite(db, scope, req, async (client) => {
      await client.query(
        'DELETE FROM google_oauth WHERE psychologist_id=$1 AND professional_id=$2',
        [owner, professional],
      )
      const {
        rows: [record],
      } = await client.query(
        'DELETE FROM google_connections WHERE psychologist_id=$1 AND professional_id=$2 RETURNING refresh_cipher',
        [owner, professional],
      )
      await retire(client, owner, null, clock(), professional)
      return record?.refresh_cipher
    })
    let revoked = false
    if (config && stored) {
      try {
        await config.provider.revoke(
          reveal(
            config.key,
            'refresh:' + (scope.owner ? owner : owner + ':' + professional),
            stored,
          ),
        )
        revoked = true
      } catch {
        /* Credencial local já removida. A tela orienta revogação na conta Google. */
      }
    }
    return { disconnected: true, revoked }
  })
  app.post(path + '/cleanup', limits, async (req, reply) => {
    const scope = await personal(req, reply)
    if (!scope) return
    const { org: owner, professional } = scope
    if (!config) return disabled(reply)
    await careWrite(db, scope, req, (tx) =>
      tx.query(
        `UPDATE calendar_events SET state='remove',next_try=now(),attempts=0 WHERE psychologist_id=$1 AND professional_id=$2 AND state='remove_failed'`,
        [owner, professional],
      ),
    )
    return { queued: true }
  })
  app.put('/api/appointments/:id/call', async (req, reply) => {
    const scope = await personal(req, reply)
    if (!scope) return
    const { org: owner, professional } = scope
    const { id } = idParam.parse(req.params)
    const input = z
      .discriminatedUnion('action', [
        z.strictObject({
          action: z.literal('manual'),
          revision,
          url: meetLink,
        }),
        z.strictObject({ action: z.enum(['generate', 'clear']), revision }),
      ])
      .parse(req.body)
    const saved = await careWrite(db, scope, req, async (client) => {
      if (
        input.action === 'generate' &&
        (!config ||
          !(
            await client.query(
              `SELECT 1 FROM google_connections g WHERE psychologist_id=$1 AND professional_id=$2 AND ${connected}`,
              [owner, professional],
            )
          ).rowCount)
      )
        return false
      const now = clock()
      if (input.action === 'manual') {
        if (!(await reserveRoom(client, owner, id, input.url))) return false
        const same = await client.query(
          `SELECT 1 FROM appointments ap
          WHERE ap.psychologist_id=$1 AND ap.professional_id=$6 AND ap.id=$2 AND ap.revision=$3
           AND ap.mode='online' AND ap.status='scheduled' AND ap.ends_at>$4 AND ap.manual_meet_url=$5 FOR UPDATE OF ap`,
          [owner, id, input.revision, now, input.url, professional],
        )
        if (same.rowCount) return true
      }
      const result = await client.query(
        `UPDATE appointments SET manual_meet_url=$4,revision=revision+1
    WHERE psychologist_id=$1 AND professional_id=$6 AND id=$2 AND revision=$3 AND mode='online' AND status='scheduled' AND ends_at>$5`,
        [
          owner,
          id,
          input.revision,
          input.action === 'manual' ? input.url : null,
          now,
          professional,
        ],
      )
      if (!result.rowCount) return false
      await retire(client, owner, id, now, professional)
      if (input.action === 'generate') await enqueue(client, owner, now, professional, id)
      return true
    })
    if (!saved)
      return reply.code(409).send({
        message:
          input.action === 'manual'
            ? 'Não foi possível salvar. Atualize a agenda e use uma sala exclusiva desta consulta.'
            : 'Verifique a consulta e a conexão com o Google. Atualize a agenda.',
      })
    return { saved: true }
  })
  app.get('/api/appointments/:id/call', async (req, reply) => {
    const scope = await personal(req, reply)
    if (!scope) return
    const { org: owner, professional } = scope
    const { id } = idParam.parse(req.params)
    const {
      rows: [row],
    } = await db.query(
      `SELECT ${callUrl} AS url FROM appointments ap ${callJoin}
   WHERE ap.psychologist_id=$1 AND ap.professional_id=$6 AND ap.id=$2 AND (${callAccess})='open'`,
      [owner, id, clock(), ...window, professional],
    )
    await revalidateCare(db, scope, req)
    const url = meetLink.safeParse(row?.url)
    if (!url.success) return reply.code(404).send({ message: 'Chamada indisponível.' })
    return reply.redirect(url.data, 302)
  })
}
