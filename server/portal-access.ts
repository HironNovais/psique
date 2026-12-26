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
const officeTitle = `coalesce((SELECT nullif(trim(title),'') FROM office_preferences
  WHERE organization_id=p.psychologist_id AND portal_brand),a.name)`
const invalid = { message: 'Link inválido ou expirado. Solicite um novo link.' }
export type Owner = (req: FastifyRequest, reply: FastifyReply) => Promise<string | null | undefined>

export async function accessRoutes(app: FastifyInstance, db: Pool, mail: Mail, owner: AuthorizeCare) {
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
  async function issue(
    clinic: string,
    target: string,
    invitation?: { req: FastifyRequest; assigned: Scope; email: string },
  ) {
    const invite = Boolean(invitation)
    const { id, hash } = mail.issue()
    const write = (tx: Pool | PoolClient) =>
      tx.query(
        `WITH recipient AS (
      UPDATE patients p SET link_hash=$3,link_expires_at=clock_timestamp()+$4*interval '1 minute',
        link_clinic_version=a.portal_version
       FROM clinics a WHERE p.psychologist_id=$1 AND a.psychologist_id=p.psychologist_id AND a.active
       AND ${invite ? 'p.id=$2 AND p.professional_id=$7 AND p.portal_password IS NULL AND p.email=$8' : 'p.email=$2 AND p.portal_password IS NOT NULL AND p.portal_account_id IS NULL'}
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
    const result = invitation
      ? await careWrite(db, invitation.assigned, invitation.req, write)
      : await write(db)
    if (result.rowCount) await mail.flush(id)
    return !!result.rowCount
  }
  app.post('/api/patients/:id/invite', limit(30), async (req, reply) => {
    const clinic = await owner(req, reply)
    if (!clinic) return
    if (!clinic.owner) return reply.code(403).send({ message: 'Acesso restrito.' })
    const { expected_email } = z
      .strictObject({ expected_email: portalRecovery.shape.email })
      .parse(req.body ?? {})
    const { id } = z.strictObject({ id: z.uuid() }).parse(req.params)
    if (!(await issue(clinic.org, id, { req, assigned: clinic, email: expected_email })))
      return reply
        .code(409)
        .send({
          message:
            'Paciente indisponível, e-mail alterado ou acesso já ativado. Atualize a lista antes de enviar.',
        })
    return reply.code(202).send({ local: mail.local })
  })
  // O fluxo legado só recupera uma credencial ainda não importada.
  app.post(scope + '/password/request', limit(5), async (req, reply) => {
    const { email, psychologist_id } = portalRecovery.parse(req.body)
    const minimum = delay(200)
    try {
      if (psychologist_id) await issue(psychologist_id, email)
      else {
        const { id, hash } = mail.issue()
        const queued = await db.query(
          `WITH target AS (
          UPDATE portal_accounts SET reset_hash=$2,reset_until=clock_timestamp()+$3*interval '1 minute'
          WHERE email=$1 RETURNING id)
          INSERT INTO mail_outbox(id,kind) SELECT $4,'portal_recovery' FROM target`,
          [email, hash, reset, id],
        )
        if (queued.rowCount) await mail.flush(id)
      }
    } catch {
      console.error('Falha na fila de recuperação do portal.')
    }
    await minimum
    return reply.code(202).send({ accepted: true })
  })

  const usable = `p.link_hash=$1 AND p.link_expires_at>clock_timestamp() AND p.portal_account_id IS NULL
    AND (p.portal_password IS NULL)=$2 AND p.link_clinic_version=a.portal_version AND a.active`
  const recovery = 'reset_hash=$1 AND reset_until>clock_timestamp()'
  for (const endpoint of ['activate', 'password/reset']) {
    const invite = endpoint === 'activate'
    app.post(scope + '/' + endpoint + '/check', limit(20), async (req, reply) => {
      const { token } = linkCheck.parse(req.body)
      const digest = tokenHash(token)
      if (!invite) {
        const {
          rows: [account],
        } = await db.query(
          `SELECT email, true AS has_account, 'Caminos' AS professional, '' AS office_name FROM portal_accounts WHERE ${recovery}`,
          [digest],
        )
        if (account) return account
      }
      const {
        rows: [details],
      } = await db.query(
        `SELECT p.email,pr.display_name AS professional,p.psychologist_id,${officeTitle} AS office_name,
          EXISTS(SELECT 1 FROM portal_accounts u WHERE u.email=p.email) AS has_account
          FROM patients p JOIN professional_profiles pr ON pr.organization_id=p.psychologist_id AND pr.account_id=p.professional_id
          JOIN organizations a ON a.id=p.psychologist_id WHERE ${usable}`,
        [digest, invite],
      )
      return details ?? reply.code(400).send(invalid)
    })
    app.post(scope + '/' + endpoint, limit(10), async (req, reply) => {
      const { token, password } = confirmLink.parse(req.body)
      const digest = tokenHash(token)
      const hash = await hashPassword(password)
      if (!invite) {
        const changed = await db.query(
          `UPDATE portal_accounts SET password_hash=$2,session_version=session_version+1,
          reset_hash=NULL,reset_until=NULL WHERE ${recovery}`,
          [digest, hash],
        )
        if (changed.rowCount) return { changed: true }
        const legacy = await db.query(
          `UPDATE patients p SET portal_password=$3,portal_version=p.portal_version+1,
          link_hash=NULL,link_expires_at=NULL,link_clinic_version=NULL FROM organizations a
          WHERE a.id=p.psychologist_id AND ${usable}`,
          [digest, false, hash],
        )
        return legacy.rowCount ? { changed: true } : reply.code(400).send(invalid)
      }
      const accepted = await transaction(db, async (tx) => {
        const {
          rows: [record],
        } = await tx.query(
          `SELECT p.id,p.email FROM patients p JOIN organizations a ON a.id=p.psychologist_id
          WHERE ${usable} FOR SHARE OF a FOR UPDATE OF p`,
          [digest, true],
        )
        if (!record) return 'expired'
        return (await attach(tx, record, password, hash)) ? 'ok' : 'denied'
      })
      if (accepted === 'expired') return reply.code(400).send(invalid)
      if (accepted === 'denied')
        return reply
          .code(400)
          .send({ message: 'Confira a senha da sua conta pessoal. O convite continua disponível.' })
      return { changed: true }
    })
  }

  // Só uma prova das duas credenciais autoriza associar uma ficha antiga.
  app.post(scope + '/import', limit(5), async (req, reply) => {
    const input = credentials
      .extend({ psychologist_id: z.uuid(), old_password: credentials.shape.password })
      .parse(req.body)
    const ok = await transaction(db, async (tx) => {
      const {
        rows: [record],
      } = await tx.query(
        `SELECT p.id,p.email,p.portal_password FROM patients p JOIN organizations a ON a.id=p.psychologist_id
        WHERE a.id=$1 AND a.active AND p.email=$2 AND p.portal_account_id IS NULL AND p.portal_password IS NOT NULL
        FOR SHARE OF a FOR UPDATE OF p`,
        [input.psychologist_id, input.email],
      )
      const verified = await verifyPassword(input.old_password, record?.portal_password)
      const hash = await hashPassword(input.password)
      if (!verified) return false
      return attach(tx, record, input.password, hash)
    })
    return ok
      ? { changed: true }
      : reply.code(400).send({ message: 'Confira o acesso antigo e a senha da conta pessoal.' })
  })

  app.post(scope + '/login', limit(10), async (req, reply) => {
    const { email, password, psychologist_id } = portalLogin.parse(req.body)
    const {
      rows: [user],
    } = await db.query('SELECT id,password_hash,session_version FROM portal_accounts WHERE email=$1', [
      email,
    ])
    const denied = () =>
      reply
        .code(401)
        .send({
          message: 'Confira o e-mail e a senha. Se tinha acessos separados, use Integrar acesso antigo.',
        })
    const token = secret()
    const digest = tokenHash(token)
    if (!(await verifyPassword(password, user?.password_hash))) return denied()
    const saved = await transaction(db, async (tx) => {
      const account = await tx.query(
        `SELECT id FROM portal_accounts WHERE id=$1 AND session_version=$2 AND password_hash=$3 FOR SHARE`,
        [user.id, user.session_version, user.password_hash],
      )
      if (!account.rowCount) return false
      // Um cliente antigo que envie a clínica explicitamente recebe só aquela ficha.
      const { rows: links } = await tx.query(
        `SELECT p.psychologist_id,p.id,p.portal_version,a.portal_version AS clinic_version
        FROM patients p JOIN organizations a ON a.id=p.psychologist_id
        WHERE p.portal_account_id=$1 AND a.active AND ($2::uuid IS NULL OR a.id=$2)
        ORDER BY p.id FOR SHARE OF p,a`,
        [user.id, psychologist_id ?? null],
      )
      if (psychologist_id && !links.length) return false
      await tx.query(
        `INSERT INTO patient_sessions(token_hash,portal_account_id,account_version,linked_at_login,expires_at)
        VALUES($1,$2,$3,$4,clock_timestamp()+interval '8 hours')`,
        [digest, user.id, user.session_version, !!links.length],
      )
      await tx.query(
        `INSERT INTO portal_session_access(token_hash,psychologist_id,patient_id,patient_version,clinic_version)
        SELECT $1,psychologist_id,id,portal_version,clinic_version FROM jsonb_to_recordset($2::jsonb)
        AS g(psychologist_id uuid,id uuid,portal_version integer,clinic_version integer)`,
        [digest, JSON.stringify(links)],
      )
      await tx.query('DELETE FROM patient_sessions WHERE token_hash=$1 OR expires_at<=now()', [
        portalToken(req),
      ])
      return true
    })
    if (!saved) return denied()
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
        current: z.string().min(1).max(128),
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
    } = await db.query(personalSession, [token])
    const expired = { message: 'Entre novamente no portal.' }
    if (!user) return reply.code(401).send(expired)
    if (!(await verifyPassword(input.current, user.password_hash)))
      return reply
        .code(400)
        .send({ message: 'Confira a senha atual.', fields: { current: ['Senha incorreta.'] } })
    const hash = await hashPassword(input.password)
    const ok = await transaction(db, async (tx) => {
      const {
        rows: [who],
      } = await tx.query(personalSession + ' FOR UPDATE OF u,s', [token])
      if (!who || who.password_hash !== user.password_hash) return false
      const {
        rows: [row],
      } = await tx.query(
        `UPDATE portal_accounts SET password_hash=$2,session_version=session_version+1,
        reset_hash=NULL,reset_until=NULL WHERE id=$1 RETURNING session_version`,
        [who.id, hash],
      )
      await tx.query('UPDATE patient_sessions SET account_version=$2 WHERE token_hash=$1', [
        token,
        row.session_version,
      ])
      return true
    })
    return ok ? { changed: true } : reply.code(401).send(expired)
  })
  app.post(scope + '/logout', async (req, reply) => {
    await db.query('DELETE FROM patient_sessions WHERE token_hash=$1', [portalToken(req)])
    reply.clearCookie('psique_patient', { path: scope })
    return { authenticated: false }
  })
}

async function attach(
  tx: PoolClient,
  record: { id: string; email: string },
  password: string,
  hash: string,
) {
  const {
    rows: [created],
  } = await tx.query(
    `INSERT INTO portal_accounts(email,password_hash) VALUES($1,$2)
    ON CONFLICT(email) DO NOTHING RETURNING id`,
    [record.email, hash],
  )
  let id = created?.id
  if (!created) {
    const {
      rows: [user],
    } = await tx.query('SELECT id,password_hash FROM portal_accounts WHERE email=$1 FOR SHARE', [
      record.email,
    ])
    if (!(await verifyPassword(password, user?.password_hash))) return false
    id = user.id
  }
  await tx.query(
    `UPDATE patients SET portal_account_id=$2,portal_password='linked',portal_version=portal_version+1,
    link_hash=NULL,link_expires_at=NULL,link_clinic_version=NULL WHERE id=$1`,
    [record.id, id],
  )
  return true
}

export const personalSession = `SELECT u.id,u.email,u.password_hash,s.linked_at_login FROM patient_sessions s
  JOIN portal_accounts u ON u.id=s.portal_account_id AND u.session_version=s.account_version
  WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp()`

// A sessão contém uma fotografia dos acessos aceitos. Cada leitura ainda
// verifica a versão da clínica, da ficha e da conta, inclusive após revogação.
export const viewer = `SELECT a.calendar_zone,p.id,p.psychologist_id,p.name,p.email,p.frequency,p.professional_id,
    pr.display_name AS professional,pr.crp,${officeTitle} AS office_name,
    (m.active AND actor.active AND m.role IN ('owner','professional')) AS professional_active
  FROM patient_sessions s
  LEFT JOIN portal_session_access g ON g.token_hash=s.token_hash
  LEFT JOIN portal_accounts u ON u.id=s.portal_account_id
  JOIN patients p ON p.id=coalesce(g.patient_id,s.patient_id) AND p.psychologist_id=coalesce(g.psychologist_id,s.psychologist_id)
  JOIN organizations a ON a.id=p.psychologist_id JOIN professional_profiles pr ON pr.organization_id=p.psychologist_id AND pr.account_id=p.professional_id
  JOIN memberships m ON m.organization_id=p.psychologist_id AND m.account_id=p.professional_id JOIN accounts actor ON actor.id=m.account_id
  WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND coalesce(g.patient_version,s.patient_version)=p.portal_version
   AND coalesce(g.clinic_version,s.clinic_version)=a.portal_version AND a.active AND p.portal_password IS NOT NULL
   AND ((s.portal_account_id IS NULL AND p.portal_account_id IS NULL AND g.token_hash IS NULL)
    OR (p.portal_account_id=u.id AND u.session_version=s.account_version AND g.token_hash IS NOT NULL))`

// Sem indicação de clínica só aceitamos sessões com uma única ficha.
// O header restringe uma concessão existente, nunca a cria.
export function officeViewer(req: FastifyRequest) {
  const header = req.headers['x-psique-office']
  if (header !== undefined) {
    const office = z.uuid().parse(header)
    return viewer + ` AND p.psychologist_id='${office}'::uuid`
  }
  return (
    viewer +
    ' AND (s.portal_account_id IS NULL OR (SELECT count(*) FROM portal_session_access WHERE token_hash=s.token_hash)=1)'
  )
}
