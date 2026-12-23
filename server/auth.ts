import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import { consumeFactor } from './security.ts'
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
  const candidate = Buffer.from(expected ?? '', 'hex')
  return !!stored && candidate.length === key.length && timingSafeEqual(key, candidate)
}

export async function login(
  db: Pool,
  email: string,
  password: string,
  factor: string,
  key: Buffer,
  now: Date,
) {
  const {
    rows: [candidate],
  } = await db.query(
    'SELECT id,password_hash,session_version FROM accounts WHERE email=$1 AND NOT activation_pending',
    [email],
  )
  if (!(await verifyPassword(password, candidate?.password_hash))) return
  const token = randomBytes(32).toString('hex'),
    tx = await db.connect()
  try {
    await tx.query('BEGIN')
    const {
      rows: [account],
    } = await tx.query(
      `SELECT id,password_hash,session_version,totp_sealed,totp_counter FROM accounts
       WHERE id=$1 AND email=$2 AND NOT activation_pending
         AND id IN (SELECT id FROM account_access) FOR UPDATE`,
      [candidate.id, email],
    )
    if (
      !account ||
      account.password_hash !== candidate.password_hash ||
      account.session_version !== candidate.session_version
    ) {
      await tx.query('ROLLBACK')
      return
    }
    if (!(await consumeFactor(tx, key, account, factor, now))) {
      await tx.query('ROLLBACK')
      return { factorRequired: true } as const
    }
    const result = await tx.query(
      `INSERT INTO sessions(token_hash,account_id,version,expires_at,organization_id) SELECT $1,id,session_version,now()+interval '8 hours',organization_id FROM account_access WHERE id=$2 AND session_version=$3`,
      [tokenHash(token), account.id, account.session_version],
    )
    if (!result.rowCount) {
      await tx.query('ROLLBACK')
      return
    }
    await tx.query('COMMIT')
    return { token }
  } catch (e) {
    await tx.query('ROLLBACK')
    throw e
  } finally {
    tx.release()
  }
}

export async function current(db: Pool, request: FastifyRequest, today: string, now: Date) {
  if (!request.cookies.psique) return
  const { rows } = await db.query<Omit<Profile, 'simulation'>>(
    `SELECT CASE WHEN a.role='admin' THEN 'admin' WHEN a.membership_role='owner' THEN 'psychologist'
      ELSE 'staff' END AS role, a.name,a.membership_role,a.organization_name,a.organization_id,
      a.organization_id AS psychologist_id,a.crp,a.activity,
      CASE WHEN a.role='admin' THEN false ELSE (i.phone IS NULL OR i.email_verified_at IS NULL OR coalesce(a.activity='psychology' AND a.crp IS NULL,false) OR (a.activity IS NOT NULL AND nullif(p.display_name,'') IS NULL)) END AS profile_incomplete,
      CASE WHEN a.membership_role='owner' THEN trial_status(a.organization_id,$3) END AS trial,
      CASE WHEN a.membership_role='owner' THEN a.plan END AS plan,
      CASE WHEN a.membership_role='owner' THEN billing_restricted(a.billing_blocked,a.billing_grace_until,$2,trial_expired(a.organization_id,$3))
           ELSE false END AS billing_blocked,
      CASE WHEN a.membership_role='owner' THEN a.billing_grace_until::text END AS grace_until
      FROM account_access a JOIN accounts i ON i.id=a.id
      LEFT JOIN professional_profiles p ON p.account_id=a.id AND p.organization_id=a.organization_id AND a.membership_role IN ('owner','professional')
      JOIN sessions s ON s.account_id=a.id AND s.version=a.session_version
       AND s.organization_id IS NOT DISTINCT FROM a.organization_id
      WHERE s.token_hash=$1 AND s.expires_at>now() AND NOT i.activation_pending`,
    [tokenHash(request.cookies.psique), today, now],
  )
  return rows[0]
}
