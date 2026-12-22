import type { Mail } from './mail.ts'
import { setTimeout as delay } from 'node:timers/promises'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { requestReset, resetPassword, factor } from '../contracts.ts'
import { consumeFactor, rotateSessions, auditSecurity } from './security.ts'
import { transaction } from './owner-access.ts'
import { hashPassword, tokenHash } from './auth.ts'

export async function recoveryRoutes(
  app: FastifyInstance,
  db: Pool,
  mail: Mail,
  key: Buffer,
  clock: () => Date,
) {
  const minutes = z.coerce
    .number()
    .int()
    .min(1)
    .max(1440)
    .parse(process.env.RESET_MINUTES ?? 30)
  const limit = { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }
  app.post('/api/password/request', limit, async (req, reply) => {
    const { email } = requestReset.parse(req.body)
    const minimum = delay(200)
    const { id, hash } = mail.issue()
    try {
      const result = await db.query(
        `WITH recipient AS (
      UPDATE accounts SET reset_hash=$2,reset_expires_at=clock_timestamp()+CASE WHEN activation_pending THEN interval '24 hours' ELSE $3*interval '1 minute' END
      WHERE email=$1 AND active AND id IN (SELECT id FROM account_access) RETURNING id)
      INSERT INTO mail_outbox(id,kind,account_id) SELECT $4,'account_reset',id FROM recipient`,
        [email, hash, minutes, id],
      )
      if (result.rowCount) await mail.flush(id)
    } catch {
      console.error('Falha ao registrar recuperação.')
    }
    await minimum
    return reply.code(202).send({ accepted: true })
  })
  app.post('/api/password/reset', limit, async (req, reply) => {
    const { token, password, factor: code } = resetPassword.extend({ factor }).parse(req.body)
    const hash = await hashPassword(password)
    const changed = await transaction(db, async (tx) => {
      const {
        rows: [account],
      } = await tx.query(
        `SELECT id,session_version,totp_sealed,totp_counter FROM accounts WHERE active AND id IN (SELECT id FROM account_access) AND reset_hash=$1 AND reset_expires_at>clock_timestamp() FOR UPDATE`,
        [tokenHash(token)],
      )
      if (!account || !(await consumeFactor(tx, key, account, code, clock()))) return false
      await tx.query(
        'UPDATE accounts SET password_hash=$2,email_verified_at=CASE WHEN activation_pending THEN coalesce(email_verified_at,clock_timestamp()) ELSE email_verified_at END,activation_pending=false WHERE id=$1',
        [account.id, hash],
      )
      await rotateSessions(tx, account.id, account.session_version)
      await auditSecurity(tx, account.id, 'password_reset')
      return true
    })
    if (!changed)
      return reply
        .code(400)
        .send({
          message:
            'Link inválido ou expirado, ou código de segurança incorreto. Confira ou solicite um novo link.',
        })
    return { changed: true }
  })
}
