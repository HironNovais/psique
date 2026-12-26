import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { createHash } from 'node:crypto'
import { tokenHash, verifyPassword } from './auth.ts'
import { credentials, factor } from '../contracts.ts'
import { consumeFactor } from './security.ts'
import { transaction, lockOffice } from './owner-access.ts'
import { officeViewer, portalToken } from './portal-access.ts'
export const reviewMessage =
  'A verificação do registro e da identidade do profissional responsável precisa estar concluída. Consulte Meu Perfil ou procure a administração.'
const limits = { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }
const reportLimit = { config: { rateLimit: { max: 4, timeWindow: '1 minute' } } }
const empty = z.strictObject({})
const idParam = z.strictObject({ id: z.uuid() })
const version = z.int().nonnegative()
const snapshot = z.strictObject({
  version,
  identity_revision: z.int().positive(),
  membership_revision: z.int().positive(),
})
const reviewInput = snapshot.extend({
  source_state: z.enum(['available', 'unavailable']),
  registry: z.enum(['pending', 'active', 'inactive', 'divergent']),
  identity: z.enum(['pending', 'confirmed', 'divergent']),
  password: credentials.shape.password,
  factor,
})
export const report = z.strictObject({
  category: z.enum(['registry', 'identity', 'presentation', 'other']),
  detail: z
    .string()
    .trim()
    .max(200)
    .refine((v) => !v.includes('\0'), 'Confira o relato.')
    .default(''),
})
type Query = PoolClient | Pool
export async function mayAdmit(db: Query, org: string, target: string | null, bypass = false) {
  if (bypass) return true
  const {
    rows: [r],
  } = await db.query(
    "SELECT professional_can_admit($1,coalesce($2::uuid,(SELECT account_id FROM memberships WHERE organization_id=$1 AND role='owner'))) AS allowed",
    [org, target],
  )
  return !!r?.allowed
}
const selfSQL =
  "SELECT d.* FROM verification_directory d JOIN account_access a ON a.id=d.professional_id AND a.organization_id=d.organization_id JOIN sessions s ON s.account_id=a.id AND s.organization_id=a.organization_id AND s.version=a.session_version WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND a.membership_role IN ('owner','professional') AND d.activity='psychology' AND d.active"
const sessionHash = (req: FastifyRequest) => tokenHash(req.cookies.psique ?? '')
async function lockSelf(tx: PoolClient, req: FastifyRequest) {
  const hash = sessionHash(req)
  const {
    rows: [c],
  } = await tx.query('SELECT organization_id FROM sessions WHERE token_hash=$1', [hash])
  if (!c?.organization_id || !(await lockOffice(tx, c.organization_id))) return
  const {
    rows: [actor],
  } = await tx.query(
    "SELECT a.id FROM accounts a JOIN sessions s ON s.account_id=a.id AND s.version=a.session_version JOIN memberships m ON m.account_id=a.id AND m.organization_id=s.organization_id JOIN professional_profiles p ON p.organization_id=m.organization_id AND p.account_id=m.account_id WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND a.active AND m.active AND m.role IN ('owner','professional') AND p.activity='psychology' FOR UPDATE OF a,s,m,p",
    [hash],
  )
  if (!actor) return
  return (await tx.query(selfSQL, [hash])).rows[0]
}
async function lockAdmin(tx: PoolClient, req: FastifyRequest) {
  return (
    await tx.query(
      "SELECT a.id,a.password_hash,a.totp_sealed,a.totp_counter FROM accounts a JOIN sessions s ON s.account_id=a.id AND s.version=a.session_version WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND a.active AND a.role='admin' AND s.organization_id IS NULL FOR UPDATE OF a,s",
      [sessionHash(req)],
    )
  ).rows[0]
}
async function audit(
  tx: PoolClient,
  org: string,
  professional: string,
  actor: string,
  action: 'submitted' | 'reviewed',
  at: Date,
) {
  await tx.query(
    'INSERT INTO professional_review_events(organization_id,professional_id,version,identity_revision,membership_revision,actor_id,action,registry,identity,source_state,reason,occurred_at) SELECT organization_id,professional_id,version,identity_revision,membership_revision,$3,$4,registry,identity,source_state,reason,$5 FROM professional_verifications WHERE organization_id=$1 AND professional_id=$2',
    [org, professional, actor, action, at],
  )
}
const stale = { message: 'O perfil ou a revisão mudou. Atualize a página antes de continuar.' }
const denied = { message: 'Acesso restrito.' }
function sameSnapshot(d: any, input: z.output<typeof snapshot>) {
  return (
    d.version === input.version &&
    d.identity_revision === input.identity_revision &&
    d.membership_revision === input.membership_revision
  )
}
function selfProjection(d: any) {
  const {
    organization_id,
    professional_id,
    activity,
    legal_name,
    display_name,
    reviewed_by,
    ...status
  } = d
  return status
}
export async function saveReport(
  db: Query,
  target: { organization_id: string; professional_id: string },
  source: 'public' | 'patient',
  data: z.output<typeof report>,
  now: Date,
) {
  const key = createHash('sha256')
    .update(data.category + '\0' + data.detail.toLowerCase().replace(/\s+/g, ' '))
    .digest('hex')
  await db.query(
    'INSERT INTO professional_reports(organization_id,professional_id,source,category,detail,report_day,fingerprint,created_at) VALUES($1,$2,$3,$4,$5,$6::date,$7,$8) ON CONFLICT(organization_id,professional_id,report_day,fingerprint) DO NOTHING',
    [
      target.organization_id,
      target.professional_id,
      source,
      data.category,
      data.detail,
      now.toISOString().slice(0, 10),
      key,
      now,
    ],
  )
}
export function registerVerificationRoutes(app: FastifyInstance, db: Pool, clock: () => Date) {
  app.get('/api/profile/verification', async (req, reply) => {
    empty.parse(req.query)
    const {
      rows: [d],
    } = await db.query(selfSQL, [sessionHash(req)])
    return d ? selfProjection(d) : reply.code(403).send(denied)
  })
  app.post('/api/profile/verification', limits, async (req, reply) => {
    empty.parse(req.query)
    const input = snapshot.parse(req.body)
    const result = await transaction(db, async (tx) => {
      const d = await lockSelf(tx, req)
      if (!d) return 'denied'
      if (!sameSnapshot(d, input))
        return d.state === 'pending' &&
          d.identity_revision === input.identity_revision &&
          d.membership_revision === input.membership_revision
          ? 'ok'
          : 'stale'
      if (!d.email_confirmed || !d.crp || d.registry_conflict) return 'incomplete'
      if (d.state === 'pending') return 'ok'
      await tx.query(
        "INSERT INTO professional_verifications(organization_id,professional_id,identity_revision,membership_revision,requested_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT(organization_id,professional_id) DO UPDATE SET identity_revision=excluded.identity_revision,membership_revision=excluded.membership_revision,version=professional_verifications.version+1,requested_at=excluded.requested_at,state='pending',registry=CASE WHEN $6 THEN professional_verifications.registry ELSE 'pending' END,identity=CASE WHEN $6 THEN professional_verifications.identity ELSE 'pending' END,source_state=CASE WHEN $6 THEN professional_verifications.source_state ELSE 'unchecked' END,reviewed_at=CASE WHEN $6 THEN professional_verifications.reviewed_at END,reviewed_by=CASE WHEN $6 THEN professional_verifications.reviewed_by END,reason=CASE WHEN $6 THEN professional_verifications.reason END",
        [
          d.organization_id,
          d.professional_id,
          d.identity_revision,
          d.membership_revision,
          clock(),
          d.state !== 'review_required',
        ],
      )
      await audit(tx, d.organization_id, d.professional_id, d.professional_id, 'submitted', clock())
      return 'ok'
    })
    if (result === 'ok') return { submitted: true }
    if (result === 'denied') return reply.code(403).send(denied)
    if (result === 'incomplete')
      return reply
        .code(409)
        .send({
          message:
            'Confirme o e-mail e confira o CRP. Se houver duplicidade, procure a administração.',
        })
    return reply.code(409).send(stale)
  })
  app.post('/api/professional-reports', reportLimit, async (req, reply) => {
    empty.parse(req.query)
    const data = report.extend({ psychologist_id: z.uuid() }).parse(req.body)
    const {
      rows: [target],
    } = await db.query(
      "SELECT m.organization_id,m.account_id AS professional_id FROM memberships m JOIN professional_profiles p USING(organization_id,account_id) WHERE m.organization_id=$1 AND m.role='owner'",
      [data.psychologist_id],
    )
    if (target) await saveReport(db, target, 'public', data, clock())
    return reply.code(202).send({ received: true })
  })
  app.post('/api/portal/professional-reports', reportLimit, async (req, reply) => {
    empty.parse(req.query)
    const data = report.extend({professional_id:z.uuid().optional()}).parse(req.body)
    const {
      rows: [target],
    } = await db.query(
      'WITH v AS (' +
        officeViewer(req) +
        `) SELECT v.psychologist_id AS organization_id,coalesce($2::uuid,v.professional_id) AS professional_id FROM v
          WHERE $2::uuid IS NULL OR $2=v.professional_id OR EXISTS(SELECT 1 FROM appointments ap
           WHERE ap.psychologist_id=v.psychologist_id AND ap.patient_id=v.id AND ap.professional_id=$2 AND ap.status='completed')`,
      [portalToken(req),data.professional_id??null],
    )
    if (!target) return reply.code(401).send({ message: 'Entre novamente no portal.' })
    await saveReport(db, target, 'patient', data, clock())
    return reply.code(202).send({ received: true })
  })
}
export function adminVerificationRoutes(
  app: FastifyInstance,
  db: Pool,
  clock: () => Date,
  key: Buffer,
) {
  app.get('/professional-verifications', async (req) => {
    const { state, page } = z
      .strictObject({
        state: z
          .enum(['all', 'pending', 'decided', 'review_required', 'not_sent', 'unavailable'])
          .default('pending'),
        page: z.coerce.number().int().nonnegative().max(10000).default(0),
      })
      .parse(req.query)
    return (
      await db.query(
        "SELECT organization_id,professional_id,display_name,legal_name,activity,crp,email_confirmed,identity_revision,membership_revision,active,version,requested_at,reviewed_at,reviewed_by,state,registry,identity,source_state,reason,registry_conflict,can_admit FROM verification_directory WHERE activity='psychology' AND ($1='all' OR state=$1 OR ($1='unavailable' AND source_state='unavailable')) ORDER BY requested_at DESC NULLS LAST,professional_id LIMIT 40 OFFSET $2",
        [state, page * 40],
      )
    ).rows
  })
  app.post('/professional-verifications/:id/review', limits, async (req, reply) => {
    empty.parse(req.query)
    const { id } = idParam.parse(req.params),
      input = reviewInput.parse(req.body)
    const result = await transaction(db, async (tx) => {
      const {
        rows: [target],
      } = await tx.query('SELECT organization_id FROM professional_profiles WHERE account_id=$1', [
        id,
      ])
      if (!target) return 'stale'
      await tx.query('SELECT id FROM organizations WHERE id=$1 FOR NO KEY UPDATE', [
        target.organization_id,
      ])
      const actor = await lockAdmin(tx, req)
      if (!actor || actor.id === id) return 'denied'
      await tx.query(
        'SELECT p.account_id FROM professional_profiles p JOIN memberships m USING(organization_id,account_id) JOIN accounts a ON a.id=p.account_id WHERE p.organization_id=$1 AND p.account_id=$2 FOR UPDATE OF p,m,a',
        [target.organization_id, id],
      )
      const {
        rows: [d],
      } = await tx.query(
        'SELECT * FROM verification_directory WHERE organization_id=$1 AND professional_id=$2',
        [target.organization_id, id],
      )
      if (
        !d ||
        !d.active ||
        d.activity !== 'psychology' ||
        !sameSnapshot(d, input) ||
        ['not_sent', 'review_required'].includes(d.state)
      )
        return 'stale'
      if (
        input.source_state === 'available' &&
        input.registry === 'active' &&
        (!d.email_confirmed || d.registry_conflict)
      )
        return 'conflict'
      if (
        !(await verifyPassword(input.password, actor.password_hash)) ||
        !(await consumeFactor(tx, key, actor, input.factor, clock()))
      )
        return 'reauth'
      const unavailable = input.source_state === 'unavailable',
        registry = unavailable ? d.registry : input.registry,
        identity = unavailable ? d.identity : input.identity
      const reason = unavailable
        ? 'source_unavailable'
        : registry === 'inactive'
          ? 'inactive'
          : registry === 'divergent'
            ? 'registry_mismatch'
            : identity === 'divergent'
              ? 'identity_mismatch'
              : registry === 'active' && identity === 'confirmed'
                ? 'matched'
                : identity === 'pending'
                  ? 'identity_pending'
                  : 'review_requested'
      const state = unavailable
        ? d.state
        : registry === 'pending' || identity === 'pending'
          ? 'pending'
          : 'decided'
      await tx.query(
        'UPDATE professional_verifications SET version=version+1,registry=$3,identity=$4,source_state=$5,state=$6,reviewed_at=$7,reviewed_by=$8,reason=$9 WHERE organization_id=$1 AND professional_id=$2',
        [
          d.organization_id,
          id,
          registry,
          identity,
          input.source_state,
          state,
          clock(),
          actor.id,
          reason,
        ],
      )
      await audit(tx, d.organization_id, id, actor.id, 'reviewed', clock())
      return 'ok'
    })
    if (result === 'ok') return { reviewed: true }
    if (result === 'denied') return reply.code(403).send(denied)
    if (result === 'reauth')
      return reply
        .code(403)
        .send({ message: 'Confira a senha atual e o código de segurança, se ativado.' })
    if (result === 'conflict')
      return reply
        .code(409)
        .send({
          message:
            'Registro duplicado ou e-mail ainda não confirmado. Resolva a divergência antes de aprovar.',
        })
    return reply.code(409).send(stale)
  })
  app.get('/professional-reports', async (req) => {
    const { state, page } = z
      .strictObject({
        state: z.enum(['pending', 'handled']).default('pending'),
        page: z.coerce.number().int().nonnegative().max(10000).default(0),
      })
      .parse(req.query)
    return (
      await db.query(
        "SELECT r.id,r.category,r.detail,r.source,r.created_at,r.handled_at,p.display_name,p.crp FROM professional_reports r JOIN professional_profiles p ON p.organization_id=r.organization_id AND p.account_id=r.professional_id WHERE (r.handled_at IS NULL)=($1='pending') ORDER BY r.created_at DESC,r.id LIMIT 40 OFFSET $2",
        [state, page * 40],
      )
    ).rows
  })
  app.post('/professional-reports/:id/handle', limits, async (req, reply) => {
    empty.parse(req.query)
    empty.parse(req.body)
    const { id } = idParam.parse(req.params)
    const result = await transaction(db, async (tx) => {
      const actor = await lockAdmin(tx, req)
      if (!actor) return false
      await tx.query(
        'UPDATE professional_reports SET handled_at=$2,handled_by=$3 WHERE id=$1 AND handled_at IS NULL',
        [id, clock(), actor.id],
      )
      return true
    })
    return result ? { handled: true } : reply.code(403).send(denied)
  })
}
