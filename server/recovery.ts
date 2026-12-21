import type { Mail } from './mail.ts'
import { setTimeout as delay } from 'node:timers/promises'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { requestReset, resetPassword } from '../contracts.ts'
import { hashPassword, tokenHash } from './auth.ts'

export async function recoveryRoutes(app: FastifyInstance, db: Pool, mail: Mail) {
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
      UPDATE accounts SET reset_hash=$2,reset_expires_at=clock_timestamp()+$3*interval '1 minute'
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
    const { token, password } = resetPassword.parse(req.body)
    // A troca e o consumo do link ocorrem na mesma atualização condicional.
    const result = await db.query(
      `UPDATE accounts SET password_hash=$2, session_version=session_version+1,
      reset_hash=NULL,reset_expires_at=NULL
      WHERE active AND id IN (SELECT id FROM account_access) AND reset_hash=$1 AND reset_expires_at>clock_timestamp()`,
      [tokenHash(token), await hashPassword(password)],
    )
    if (!result.rowCount)
      return reply.code(400).send({ message: 'Link inválido ou expirado. Solicite um novo link.' })
    return { changed: true }
  })
}
