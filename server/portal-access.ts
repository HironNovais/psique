import { randomBytes } from 'node:crypto'
import type { Mail } from './mail.ts'
import { setTimeout as delay } from 'node:timers/promises'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { careWrite, type AuthorizeCare, type Scope } from './care.ts'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { confirmLink, linkCheck, portalLogin, portalRecovery, credentials } from '../contracts.ts'
import { transaction } from './owner-access.ts'
import { hashPassword, verifyPassword, tokenHash } from './auth.ts'

const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } })
const secret = () => randomBytes(32).toString('hex')
export const portalToken = (req: FastifyRequest) => tokenHash(req.cookies.psique_patient ?? '')
const scope = '/api/portal'
const invalid = { message: 'Link inválido ou expirado. Solicite um novo link.' }
export type Owner = (req: FastifyRequest, reply: FastifyReply) => Promise<string | null | undefined>

export async function accessRoutes(
  app: FastifyInstance,
  db: Pool,
  mail: Mail,
  owner: AuthorizeCare,
) {
  const hours = z.coerce
    .number()
    .int()
    .positive()
    .max(8760)
    .parse(process.env.INVITE_HOURS ?? 24)
  const reset = z.coerce
    .number()
    .int()
    .min(1)
    .max(1440)
    .parse(process.env.RESET_MINUTES ?? 30)
  // A conta sem senha só aceita convite. Após ativação, só aceita recuperação.
  async function issue(clinic: string, target: string, invitation?: { req: FastifyRequest; assigned: Scope; email: string }) {
    const invite = Boolean(invitation)
    const { id, hash } = mail.issue()
    const write = (tx: Pool | PoolClient) =>
      tx.query(
        `WITH recipient AS (
      UPDATE patients p SET link_hash=$3,link_expires_at=clock_timestamp()+$4*interval '1 minute',
        link_clinic_version=a.portal_version
       FROM clinics a WHERE p.psychologist_id=$1 AND a.psychologist_id=p.psychologist_id AND a.active
       AND ${invite ? 'p.id=$2 AND p.professional_id=$7 AND p.portal_password IS NULL AND p.email=$8' : 'p.email=$2 AND p.portal_password IS NOT NULL'}
       RETURNING p.psychologist_id,p.id)
      INSERT INTO mail_outbox(id,kind,psychologist_id,patient_id) SELECT $5,$6,psychologist_id,id FROM recipient`,
        [
          clinic,
          target,
          hash,
          invite ? hours * 60 : reset,
          id,
          invite ? 'patient_invite' : 'patient_reset',
          ...(invitation ? [invitation.assigned.professional, invitation.email] : []),
        ],
      )
    const result =
      invitation ? await careWrite(db, invitation.assigned, invitation.req, write) : await write(db)
    if (result.rowCount) await mail.flush(id)
    return !!result.rowCount
  }
  app.post('/api/patients/:id/invite', limit(30), async (req, reply) => {
    const clinic = await owner(req, reply)
    if (!clinic) return
    if (!clinic.owner) return reply.code(403).send({ message: 'Acesso restrito.' })
    const { expected_email } = z.strictObject({ expected_email: portalRecovery.shape.email }).parse(req.body ?? {})
    const { id } = z.strictObject({ id: z.uuid() }).parse(req.params)
    if (!(await issue(clinic.org, id, { req, assigned: clinic, email: expected_email })))
      return reply.code(409).send({ message: 'Paciente indisponível, e-mail alterado ou acesso já ativado. Atualize a lista antes de enviar.' })
    return reply.code(202).send({ local: mail.local })
  })
  app.post(scope + '/password/request', limit(5), async (req, reply) => {
    const { email, psychologist_id } = portalRecovery.parse(req.body)
    const minimum = delay(200)
    try {
      await issue(psychologist_id, email)
    } catch {
      console.error('Falha na fila de recuperação do portal.')
    }
    await minimum
    return reply.code(202).send({ accepted: true })
  })
  const usable = `p.link_hash=$1 AND p.link_expires_at>clock_timestamp()
   AND (p.portal_password IS NULL)=$2 AND p.psychologist_id=a.psychologist_id
   AND p.link_clinic_version=a.portal_version AND a.active`
  for (const endpoint of ['activate', 'password/reset']) {
    const invite = endpoint === 'activate'
    app.post(scope + '/' + endpoint + '/check', limit(20), async (req, reply) => {
      const { token } = linkCheck.parse(req.body)
      const {
        rows: [details],
      } = await db.query(
        `SELECT p.email,pr.display_name AS professional,a.psychologist_id
       FROM patients p JOIN professional_profiles pr ON pr.organization_id=p.psychologist_id AND pr.account_id=p.professional_id,clinics a WHERE ${usable}`,
        [tokenHash(token), invite],
      )
      return details ?? reply.code(400).send(invalid)
    })
    app.post(scope + '/' + endpoint, limit(10), async (req, reply) => {
      const { token, password } = confirmLink.parse(req.body)
      const result = await db.query(
        `UPDATE patients p SET portal_password=$3,portal_version=p.portal_version+1,
       link_hash=NULL,link_expires_at=NULL,link_clinic_version=NULL FROM clinics a WHERE ${usable}`,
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
    FROM patients p JOIN clinics a USING(psychologist_id) WHERE p.psychologist_id=$1 AND p.email=$2 AND a.active`,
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
    FROM patients p JOIN clinics a USING(psychologist_id)
    WHERE p.psychologist_id=$2 AND p.id=$3 AND p.portal_version=$4 AND a.portal_version=$5 AND a.active`,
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
  app.put(scope + '/password', limit(6), async (req, reply) => {
    z.strictObject({}).parse(req.query)
    const input = z
      .strictObject({
        current: z.string().min(1, 'Informe a senha atual.').max(128),
        password: credentials.shape.password,
        confirmation: z.string().max(128),
      })
      .refine((v) => v.password === v.confirmation, {
        path: ['confirmation'],
        message: 'As senhas precisam ser iguais.',
      })
      .parse(req.body)
    const token = portalToken(req)
    const {
      rows: [user],
    } = await db.query(
      `WITH v AS (${viewer}) SELECT p.portal_password FROM v JOIN patients p
        ON p.psychologist_id=v.psychologist_id AND p.id=v.id`,
      [token],
    )
    const expired = { message: 'Entre novamente no portal.' }
    if (!user) return reply.code(401).send(expired)
    if (!(await verifyPassword(input.current, user.portal_password)))
      return reply
        .code(400)
        .send({ message: 'Confira a senha atual.', fields: { current: ['Senha incorreta.'] } })
    const hash = await hashPassword(input.password)
    const saved = await transaction(db, async (tx) => {
      const {
        rows: [who],
      } = await tx.query(viewer + ' FOR SHARE OF a FOR UPDATE OF p,s', [token])
      if (!who) return false
      const {
        rows: [row],
      } = await tx.query(
        `UPDATE patients SET portal_password=$3,portal_version=portal_version+1,
          link_hash=NULL,link_expires_at=NULL,link_clinic_version=NULL
         WHERE psychologist_id=$1 AND id=$2 AND portal_password=$4 RETURNING portal_version`,
        [who.psychologist_id, who.id, hash, user.portal_password],
      )
      if (!row) return false
      await tx.query('UPDATE patient_sessions SET patient_version=$2 WHERE token_hash=$1', [
        token,
        row.portal_version,
      ])
      return true
    })
    return saved ? { changed: true } : reply.code(401).send(expired)
  })
  app.post(scope + '/logout', async (req, reply) => {
    await db.query('DELETE FROM patient_sessions WHERE token_hash=$1', [portalToken(req)])
    reply.clearCookie('psique_patient', { path: scope })
    return { authenticated: false }
  })
}

// O escopo das consultas vem exclusivamente da sessão, inclusive nas mutações.
export const viewer = `SELECT a.calendar_zone,p.id,p.psychologist_id,p.name,p.email,p.frequency,pr.display_name AS professional,pr.crp,
    (m.active AND actor.active AND m.role IN ('owner','professional')) AS professional_active
  FROM patient_sessions s JOIN patients p ON p.id=s.patient_id AND p.psychologist_id=s.psychologist_id
  JOIN organizations a ON a.id=p.psychologist_id JOIN professional_profiles pr ON pr.organization_id=p.psychologist_id AND pr.account_id=p.professional_id
  JOIN memberships m ON m.organization_id=p.psychologist_id AND m.account_id=p.professional_id JOIN accounts actor ON actor.id=m.account_id
  WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND s.patient_version=p.portal_version
  AND s.clinic_version=a.portal_version AND a.active AND p.portal_password IS NOT NULL`
