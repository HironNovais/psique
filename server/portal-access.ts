import { randomBytes, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { confirmLink, linkCheck, portalLogin, portalRecovery } from '../contracts.ts'
import { hashPassword, verifyPassword, tokenHash } from './auth.ts'

const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } })
const secret = () => randomBytes(32).toString('hex')
export const portalToken = (req: FastifyRequest) => tokenHash(req.cookies.psique_patient ?? '')
const scope = '/api/portal'
const invalid = { message: 'Link inválido ou expirado. Solicite um novo link.' }
export type Owner = (req: FastifyRequest, reply: FastifyReply) => Promise<string | null | undefined>

export async function accessRoutes(app: FastifyInstance, db: Pool, outbox: string, owner: Owner) {
  const hours = z.coerce
    .number()
    .int()
    .positive()
    .max(8760)
    .parse(process.env.INVITE_HOURS ?? 48)
  const reset = z.coerce
    .number()
    .int()
    .min(1)
    .max(1440)
    .parse(process.env.RESET_MINUTES ?? 30)
  // A conta sem senha só aceita convite. Após ativação, só aceita recuperação.
  async function issue(clinic: string, target: string, invite: boolean) {
    const token = secret()
    const hash = tokenHash(token)
    const client = await db.connect()
    try {
      await client.query('BEGIN')
      const {
        rows: [recipient],
      } = await client.query(
        `UPDATE patients p SET link_hash=$3,link_expires_at=clock_timestamp()+$4*interval '1 minute',
        link_clinic_version=a.portal_version
       FROM accounts a WHERE p.psychologist_id=$1 AND a.psychologist_id=p.psychologist_id AND a.active AND NOT a.billing_blocked
       AND ${invite ? 'p.id=$2 AND p.portal_password IS NULL' : 'p.email=$2 AND p.portal_password IS NOT NULL'}
       RETURNING p.email,p.link_expires_at,a.name AS professional`,
        [clinic, target, hash, invite ? hours * 60 : reset],
      )
      if (recipient) {
        const receipt = {
          type: invite ? 'patient_invite' : 'patient_reset',
          email: recipient.email,
          professional: recipient.professional,
          created_at: new Date(),
          expires_at: recipient.link_expires_at,
          path: (invite ? '/portal/ativar#' : '/portal/redefinir#') + token,
        }
        await writeFile(join(outbox, randomUUID() + '.json'), JSON.stringify(receipt), {
          flag: 'wx',
          mode: 0o600,
        })
      }
      await client.query('COMMIT')
      return !!recipient
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }
  app.post('/api/patients/:id/invite', limit(30), async (req, reply) => {
    const clinic = await owner(req, reply)
    if (!clinic) return
    z.strictObject({}).parse(req.query)
    z.strictObject({}).parse(req.body ?? {})
    const { id } = z.strictObject({ id: z.uuid() }).parse(req.params)
    if (!(await issue(clinic, id, true)))
      return reply.code(409).send({ message: 'Paciente indisponível ou com acesso já ativado.' })
    return reply.code(202).send({ local: true })
  })
  app.post(scope + '/password/request', limit(5), async (req, reply) => {
    const { email, psychologist_id } = portalRecovery.parse(req.body)
    const minimum = delay(200)
    try {
      await issue(psychologist_id, email, false)
    } catch {
      console.error('Falha na caixa local de recuperação do portal.')
    }
    await minimum
    return reply.code(202).send({ accepted: true })
  })
  const usable = `p.link_hash=$1 AND p.link_expires_at>clock_timestamp()
   AND (p.portal_password IS NULL)=$2 AND p.psychologist_id=a.psychologist_id
   AND p.link_clinic_version=a.portal_version AND a.active AND NOT a.billing_blocked`
  for (const endpoint of ['activate', 'password/reset']) {
    const invite = endpoint === 'activate'
    app.post(scope + '/' + endpoint + '/check', limit(20), async (req, reply) => {
      const { token } = linkCheck.parse(req.body)
      const {
        rows: [details],
      } = await db.query(
        `SELECT p.email,a.name AS professional,a.psychologist_id
       FROM patients p,accounts a WHERE ${usable}`,
        [tokenHash(token), invite],
      )
      return details ?? reply.code(400).send(invalid)
    })
    app.post(scope + '/' + endpoint, limit(10), async (req, reply) => {
      const { token, password } = confirmLink.parse(req.body)
      const result = await db.query(
        `UPDATE patients p SET portal_password=$3,portal_version=p.portal_version+1,
       link_hash=NULL,link_expires_at=NULL,link_clinic_version=NULL FROM accounts a WHERE ${usable}`,
        [tokenHash(token), invite, await hashPassword(password)],
      )
      if (!result.rowCount) return reply.code(400).send(invalid)
      return { changed: true }
    })
  }
  app.post(scope + '/login', limit(10), async (req, reply) => {
    const { psychologist_id, email, password } = portalLogin.parse(req.body)
    const {
      rows: [user],
    } = await db.query(
      `SELECT p.id,p.portal_password,p.portal_version,a.portal_version AS clinic_version
    FROM patients p JOIN accounts a USING(psychologist_id) WHERE p.psychologist_id=$1 AND p.email=$2 AND a.active AND NOT a.billing_blocked`,
      [psychologist_id, email],
    )
    const denied = () =>
      reply
        .code(401)
        .send({ message: 'Verifique o consultório, e-mail e senha ou a situação da conta.' })
    if (!(await verifyPassword(password, user?.portal_password))) return denied()
    const token = secret()
    const result = await db.query(
      `INSERT INTO patient_sessions(token_hash,psychologist_id,patient_id,patient_version,clinic_version,expires_at)
    SELECT $1,p.psychologist_id,p.id,p.portal_version,a.portal_version,now()+interval '8 hours'
    FROM patients p JOIN accounts a USING(psychologist_id)
    WHERE p.psychologist_id=$2 AND p.id=$3 AND p.portal_version=$4 AND a.portal_version=$5 AND a.active AND NOT a.billing_blocked`,
      [tokenHash(token), psychologist_id, user.id, user.portal_version, user.clinic_version],
    )
    if (!result.rowCount) return denied()
    await db.query('DELETE FROM patient_sessions WHERE token_hash=$1 OR expires_at<=now()', [
      portalToken(req),
    ])
    reply.setCookie('psique_patient', token, {
      path: scope,
      sameSite: 'strict',
      httpOnly: true,
      secure: process.env.COOKIE_SECURE === 'true',
      maxAge: 8 * 3600,
    })
    return { authenticated: true }
  })
  app.post(scope + '/logout', async (req, reply) => {
    await db.query('DELETE FROM patient_sessions WHERE token_hash=$1', [portalToken(req)])
    reply.clearCookie('psique_patient', { path: scope })
    return { authenticated: false }
  })
}

// O escopo das consultas vem exclusivamente da sessão, inclusive nas mutações.
export const viewer = `SELECT p.id,p.psychologist_id,p.name,p.email,p.frequency,a.name AS professional,a.crp
  FROM patient_sessions s JOIN patients p ON p.id=s.patient_id AND p.psychologist_id=s.psychologist_id
  JOIN accounts a ON a.psychologist_id=p.psychologist_id
  WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND s.patient_version=p.portal_version
  AND s.clinic_version=a.portal_version AND a.active AND NOT a.billing_blocked AND p.portal_password IS NOT NULL`
