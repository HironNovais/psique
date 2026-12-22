import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import type { Profile } from '../contracts.ts'
import { tokenHash } from './auth.ts'
import { transaction, lockOffice } from './owner-access.ts'

const selector = z.strictObject({
  professional_id: z.union([z.uuid(), z.literal('self')]).optional(),
})
type Actor = (req: FastifyRequest, reply: FastifyReply) => Promise<Profile | undefined>
export type Scope = {
  org: string
  professional: string
  role: NonNullable<Profile['membership_role']>
  self: boolean
  active: boolean
  coordinator: boolean
  owner: boolean
}
export type AuthorizeCare = (req: FastifyRequest, reply: FastifyReply, readOnly?: boolean) => Promise<Scope | undefined>
const denied = () => Object.assign(new Error('Escopo clínico indisponível'), { statusCode: 403 })
const directory = `SELECT p.account_id AS id,p.display_name AS name,
 (m.active AND a.active AND m.role IN ('owner','professional')) AS active,
 p.account_id=s.account_id AS self,professional_can_admit(p.organization_id,p.account_id) AS verified_admission
 FROM professional_profiles p JOIN memberships m USING(organization_id,account_id)
 JOIN accounts a ON a.id=m.account_id
 JOIN sessions s ON s.organization_id=p.organization_id AND s.token_hash=$2
 JOIN account_access actor ON actor.id=s.account_id AND actor.organization_id=s.organization_id
  AND actor.session_version=s.version AND actor.membership_role=$3 AND s.expires_at>clock_timestamp()
 WHERE p.organization_id=$1 AND ($3<>'professional' OR p.account_id=s.account_id)`

export function careAccess(
  app: FastifyInstance,
  db: Pool,
  profile: Actor,
  clock: () => Date,
  zone: string,
  syntheticAdmission = false,
): AuthorizeCare {
  app.get('/api/care', async (req, reply) => {
    const actor = await profile(req, reply)
    if (!actor) return
    if (!actor.membership_role) throw denied()
    z.strictObject({}).parse(req.query)
    const { rows } = await db.query(
      directory + ' ORDER BY self DESC,active DESC,name,p.account_id',
      [actor.organization_id, tokenHash(req.cookies.psique!), actor.membership_role],
    )
    const now = clock()
    const {
      rows: [office],
    } = await db.query(
      'SELECT calendar_zone,billing_restricted(billing_blocked,billing_grace_until,$2,trial_expired(id,$3)) AS restricted FROM organizations WHERE id=$1 AND active',
      [
        actor.organization_id,
        new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(now),
        now,
      ],
    )
    if (!office) throw denied()
    await revalidateMembership(db, req, actor)
    return {
      choices: rows.filter((r) => r.active || actor.membership_role === 'owner').map(({verified_admission,...r})=>({...r,can_admit:r.active&&(syntheticAdmission||verified_admission)})),
      restricted: office.restricted,
      zone: office.calendar_zone ?? zone,
    }
  })
  return async (req, reply, readOnly = false) => {
    const actor = await profile(req, reply)
    if (!actor) return
    const role = actor.membership_role,
      org = actor.organization_id
    if (!role || !org) throw denied()
    const { professional_id: target } = selector.parse(req.query)
    // A rota legada sem seletor é sempre a agenda do titular.
    if (!target && role !== 'owner') throw denied()
    const {
      rows: [row],
    } = await db.query(directory + ' AND p.account_id=coalesce($4::uuid,s.account_id)', [
      org,
      tokenHash(req.cookies.psique!),
      role,
      target === 'self' ? null : target,
    ])
    if (!row || (!row.active && (role !== 'owner' || (req.method !== 'GET' && !readOnly)))) throw denied()
    return {
      org,
      professional: row.id,
      role,
      active: row.active,
      self: row.self,
      owner: role === 'owner',
      coordinator: role === 'manager' || role === 'secretary',
    }
  }
}

// Revalidar ator e profissional após obter o bloqueio da organização. Esse
// mesmo bloqueio serializa alterações de função, revogações e reservas.
async function decideCare(db: Pool | PoolClient, scope: Scope, req: FastifyRequest, reading: boolean) {
  const result = await db.query(
    `SELECT FROM sessions s JOIN accounts a ON s.account_id=a.id
 JOIN memberships m ON m.account_id=s.account_id AND m.organization_id=s.organization_id
 JOIN memberships target ON target.organization_id=m.organization_id AND target.account_id=$3
 JOIN accounts t ON t.id=target.account_id JOIN professional_profiles p ON p.organization_id=target.organization_id AND p.account_id=target.account_id
 WHERE m.organization_id=$1 AND s.token_hash=$2 AND s.version=a.session_version AND s.expires_at>clock_timestamp()
 AND a.active AND m.active AND m.role=$4 AND (m.role IN ('owner','manager','secretary') OR (m.role='professional' AND m.account_id=$3))
 AND (t.active AND target.active AND target.role IN ('owner','professional'))=$5::boolean
 AND ($5 OR ($6::boolean AND m.role='owner'))
 AND EXISTS(SELECT FROM organizations o WHERE o.id=m.organization_id AND o.active)
 ${reading ? '' : 'FOR SHARE OF s,a,m,target,t,p'}`,
    [scope.org, tokenHash(req.cookies.psique!), scope.professional, scope.role, scope.active, reading],
  )
  if (!result.rowCount) throw denied()
}
export function lockCare(tx: PoolClient, scope: Scope, req: FastifyRequest) {
  return decideCare(tx, scope, req, false)
}
// Respostas são materializadas no servidor e revalidadas antes de retornar
// dados (inclusive redirecionamentos). Sem lock de escrita durante listas.
// Se a revogação foi confirmada antes desta leitura, nenhuma resposta clínica
// sai. Preserva o histórico que o titular pode consultar sem atender.
export function revalidateCare(db: Pool, scope: Scope, req: FastifyRequest) {
  return decideCare(db, scope, req, true)
}
export async function revalidateMembership(db: Pool, req: FastifyRequest, actor: Profile) {
  const result = await db.query(
    `SELECT FROM account_access a JOIN sessions s ON s.account_id=a.id AND s.organization_id=a.organization_id
     WHERE a.organization_id=$1 AND a.membership_role=$2 AND s.token_hash=$3
       AND s.version=a.session_version AND s.expires_at>clock_timestamp()`,
    [actor.organization_id, actor.membership_role, tokenHash(req.cookies.psique!)],
  )
  if (!result.rowCount) throw denied()
}
export function careWrite<T>(
  db: Pool,
  scope: Scope,
  req: FastifyRequest,
  work: (tx: PoolClient) => Promise<T>,
) {
  return transaction(db, async (tx) => {
    if (!(await lockOffice(tx, scope.org))) throw denied()
    await lockCare(tx, scope, req)
    return work(tx)
  })
}
