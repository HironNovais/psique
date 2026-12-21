import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { requestReset, resetPassword } from '../contracts.ts'
import { hashPassword, tokenHash } from './auth.ts'

export async function recoveryRoutes(app: FastifyInstance, db: Pool, outbox: string) {
  const minutes = z.coerce
    .number()
    .int()
    .min(1)
    .max(1440)
    .parse(process.env.RESET_MINUTES ?? 30)
  await mkdir(outbox, { mode: 0o700, recursive: true })
  const limit = { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }
  app.post('/api/password/request', limit, async (req, reply) => {
    const { email } = requestReset.parse(req.body)
    const minimum = delay(200)
    const token = randomBytes(32).toString('hex')
    const hash = tokenHash(token)
    const result = await db.query(
      `UPDATE accounts SET reset_hash=$2,reset_expires_at=now()+$3*interval '1 minute'
      WHERE email=$1 AND active RETURNING reset_expires_at`,
      [email, hash, minutes],
    )
    if (result.rowCount) {
      const receipt = {
        email,
        created_at: new Date(),
        expires_at: result.rows[0].reset_expires_at,
        path: '/redefinir#' + token,
      }
      try {
        await writeFile(join(outbox, randomUUID() + '.json'), JSON.stringify(receipt), {
          mode: 0o600,
          flag: 'wx',
        })
      } catch {
        await db.query(
          'UPDATE accounts SET reset_hash=NULL,reset_expires_at=NULL WHERE reset_hash=$1',
          [hash],
        )
        console.error('Falha na caixa de saída local de recuperação.')
      }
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
      WHERE active AND reset_hash=$1 AND reset_expires_at>clock_timestamp()`,
      [tokenHash(token), await hashPassword(password)],
    )
    if (!result.rowCount)
      return reply.code(400).send({ message: 'Link inválido ou expirado. Solicite um novo link.' })
    return { changed: true }
  })
}
