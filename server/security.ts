import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { PoolClient } from 'pg'
import { protect, reveal } from './google.ts'
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
function base32(bytes: Buffer) {
  let value = 0,
    bits = 0,
    result = ''
  for (const b of bytes) {
    value = (value << 8) | b
    bits += 8
    while (bits >= 5) result += alphabet[(value >>> (bits -= 5)) & 31]
  }
  if (bits) result += alphabet[(value << (5 - bits)) & 31]
  return result
}
function unbase32(value: string) {
  let data = 0,
    bits = 0
  const result: number[] = []
  for (const c of value) {
    const n = alphabet.indexOf(c)
    if (n < 0) throw new Error('Segredo inválido')
    data = (data << 5) | n
    bits += 5
    if (bits >= 8) result.push((data >>> (bits -= 8)) & 255)
  }
  return Buffer.from(result)
}
export const newTotp = () => base32(randomBytes(20))
const sealKey = (key: Buffer) => createHmac('sha256', key).update('psique/totp/seal/v1').digest()
export const sealTotp = (key: Buffer, id: string, value: string) =>
  protect(sealKey(key), 'psique/totp/' + id, value)
export function totpCode(secret: string, at: Date) {
  return atCounter(secret, Math.floor(+at / 30000))
}
function atCounter(secret: string, counter: number) {
  const b = Buffer.alloc(8)
  b.writeBigUInt64BE(BigInt(counter))
  const h = createHmac('sha1', unbase32(secret)).update(b).digest()
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0')
}
export function matchedCounter(
  key: Buffer,
  id: string,
  sealed: string,
  code: string,
  now: Date,
  after?: string | number | null,
) {
  if (!/^\d{6}$/.test(code)) return
  const secret = reveal(sealKey(key), 'psique/totp/' + id, sealed)
  const step = Math.floor(+now / 30000)
  for (const c of [step, step - 1, step + 1]) {
    if (c < 0 || c <= Number(after ?? -1)) continue
    if (timingSafeEqual(Buffer.from(atCounter(secret, c)), Buffer.from(code))) return c
  }
}
const recoveryTag = (key: Buffer, id: string, code: string) =>
  createHmac('sha256', key)
    .update('psique/recovery/v1/' + id + '/' + code)
    .digest('hex')
export async function createRecoveryCodes(tx: PoolClient, key: Buffer, id: string) {
  const codes = Array.from({ length: 10 }, () =>
    randomBytes(10)
      .toString('hex')
      .toUpperCase()
      .match(/.{1,5}/g)!
      .join('-'),
  )
  await tx.query('DELETE FROM account_recovery_codes WHERE account_id=$1', [id])
  await tx.query(
    'INSERT INTO account_recovery_codes(account_id,code_hash) SELECT $1,unnest($2::text[])',
    [id, codes.map((c) => recoveryTag(key, id, c.replaceAll('-', '')))],
  )
  return codes
}
type FactorAccount = {
  id: string
  totp_sealed: string | null
  totp_counter: string | number | null
}
export async function consumeFactor(
  tx: PoolClient,
  key: Buffer,
  a: FactorAccount,
  input: string,
  now: Date,
) {
  if (!a.totp_sealed) return true
  if (/^\d{6}$/.test(input)) {
    const c = matchedCounter(key, a.id, a.totp_sealed, input, now, a.totp_counter)
    if (c === undefined) return false
    await tx.query('UPDATE accounts SET totp_counter=$2 WHERE id=$1', [a.id, c])
    return true
  }
  const code = input.trim().replaceAll('-', '').toUpperCase()
  if (!/^[0-9A-F]{20}$/.test(code)) return false
  return !!(
    await tx.query('DELETE FROM account_recovery_codes WHERE account_id=$1 AND code_hash=$2', [
      a.id,
      recoveryTag(key, a.id, code),
    ])
  ).rowCount
}
export async function auditSecurity(tx: PoolClient, id: string, action: string) {
  await tx.query('INSERT INTO account_security_events(account_id,action) VALUES($1,$2)', [
    id,
    action,
  ])
}
export async function rotateSessions(
  tx: PoolClient,
  id: string,
  previous: number,
  keepTokenHash?: string,
) {
  await tx.query(
    'UPDATE accounts SET session_version=session_version+1,reset_hash=NULL,reset_expires_at=NULL,totp_pending=NULL,totp_pending_expires_at=NULL WHERE id=$1',
    [id],
  )
  await tx.query(
    "UPDATE team_invites SET issuer_version=$3 WHERE issuer_id=$1 AND issuer_version=$2 AND state='pending'",
    [id, previous, previous + 1],
  )
  await tx.query('DELETE FROM account_email_changes WHERE account_id=$1', [id])
  if (keepTokenHash)
    await tx.query(
      'UPDATE sessions SET version=$2 WHERE account_id=$1 AND version=$3 AND token_hash=$4',
      [id, previous + 1, previous, keepTokenHash],
    )
}
