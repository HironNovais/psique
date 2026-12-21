import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import type { Profile } from '../contracts.ts'

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 ** 2 }, (error, key) =>
      error ? reject(error) : resolve(key),
    ),
  )
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex')
  return salt + ':' + (await derive(password, salt)).toString('hex')
}

export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex')

export async function verifyPassword(password: string, stored?: string) {
  const [salt, expected] = (stored ?? 'missing:').split(':')
  const key = await derive(password, salt)
  return !!stored && timingSafeEqual(key, Buffer.from(expected, 'hex'))
}

export async function login(db: Pool, email: string, password: string) {
  const {
    rows: [account],
  } = await db.query('SELECT id, password_hash, session_version FROM accounts WHERE email=$1', [
    email,
  ])
  if (!(await verifyPassword(password, account?.password_hash))) return
  const token = randomBytes(32).toString('hex')
  // Uma suspensão entre a leitura da senha e o INSERT também invalida o login.
  const result = await db.query(
    `INSERT INTO sessions (token_hash, account_id, version, expires_at, organization_id)
     SELECT $1,id,session_version,now()+interval '8 hours',organization_id
     FROM account_access WHERE id=$2 AND session_version=$3`,
    [tokenHash(token), account.id, account.session_version],
  )
  if (result.rowCount) return token
}

export async function current(db: Pool, request: FastifyRequest, today: string, now: Date) {
  if (!request.cookies.psique) return
  const { rows } = await db.query<Omit<Profile, 'simulation'>>(
    `SELECT CASE WHEN a.role='admin' THEN 'admin' WHEN a.membership_role='owner' THEN 'psychologist'
      ELSE 'staff' END AS role, a.name,a.membership_role,a.organization_name,a.organization_id,
      a.organization_id AS psychologist_id,a.crp,a.activity,
      CASE WHEN a.membership_role='owner' THEN trial_status(a.organization_id,$3) END AS trial,
      CASE WHEN a.membership_role='owner' THEN a.plan END AS plan,
      CASE WHEN a.membership_role='owner' THEN billing_restricted(a.billing_blocked,a.billing_grace_until,$2,trial_expired(a.organization_id,$3))
           ELSE false END AS billing_blocked,
      CASE WHEN a.membership_role='owner' THEN a.billing_grace_until::text END AS grace_until
      FROM account_access a JOIN sessions s ON s.account_id=a.id AND s.version=a.session_version
       AND s.organization_id IS NOT DISTINCT FROM a.organization_id
      WHERE s.token_hash=$1 AND s.expires_at>now()`,
    [tokenHash(request.cookies.psique), today, now],
  )
  return rows[0]
}
