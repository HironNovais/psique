import type { Pool, PoolClient } from 'pg'
import type { FastifyRequest } from 'fastify'
import { tokenHash } from './auth.ts'

// Releitura após a espera pela organização, com locks até o fim da escrita.
// O cookie determina a identidade. O UUID autorizado não basta por si só.
export async function requireOwner(
  tx: PoolClient, org: string, req: FastifyRequest, lock = true,
) {
  const {
    rows: [actor],
  } = await tx.query<{ id: string; version: number }>(
    `
 SELECT a.id,a.session_version AS version FROM memberships m
 JOIN accounts a ON a.id=m.account_id
 JOIN sessions s ON s.account_id=a.id AND s.organization_id=m.organization_id
 JOIN professional_profiles p ON p.organization_id=m.organization_id AND p.account_id=m.account_id
 WHERE m.organization_id=$1 AND s.token_hash=$2 AND s.version=a.session_version
 AND s.expires_at>clock_timestamp() AND a.active AND m.active AND m.role='owner'` + (lock ? ' FOR SHARE OF m,a,s,p' : ''),
    [org, tokenHash(req.cookies.psique ?? '')],
  )
  if (!actor) throw Object.assign(new Error('Acesso revogado'), { statusCode: 403 })
  return actor
}

export async function transaction<T>(db: Pool, work: (tx: PoolClient) => Promise<T>) {
  const tx = await db.connect()
  try {
    await tx.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    const result = await work(tx)
    await tx.query('COMMIT')
    return result
  } catch (error) {
    await tx.query('ROLLBACK')
    throw error
  } finally {
    tx.release()
  }
}

export async function lockOffice(tx: PoolClient, org: string) {
  const lock = await tx.query(
    'SELECT id FROM organizations WHERE id=$1 AND active FOR NO KEY UPDATE',
    [org],
  )
  return !!lock.rowCount
}
// Integrações protegem a organização contra suspensão explícita sem
// serializar uma escrita independente da agenda. Suspensão pede FOR UPDATE.
export async function holdActiveOffice(tx: PoolClient, org: string) {
  return !!(
    await tx.query('SELECT id FROM organizations WHERE id=$1 AND active FOR KEY SHARE', [org])
  ).rowCount
}

export async function ownerWrite<T>(
  db: Pool,
  org: string,
  req: FastifyRequest,
  work: (tx: PoolClient, actor: { id: string; version: number }) => Promise<T>,
  exclusive = false,
) {
  return transaction(db, async (tx) => {
    const active = exclusive
      ? (await tx.query('SELECT id FROM organizations WHERE id=$1 AND active FOR UPDATE', [org]))
          .rowCount
      : await lockOffice(tx, org)
    if (!active) throw Object.assign(new Error('Consultório indisponível'), { statusCode: 403 })
    return work(tx, await requireOwner(tx, org, req))
  })
}
