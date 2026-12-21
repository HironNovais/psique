import { readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import { credentials } from '../contracts.ts'
import { hashPassword } from './auth.ts'

export function database(options?: string) {
  if (!process.env.DATABASE_URL) throw new Error('Defina DATABASE_URL.')
  return new Pool({ connectionString: process.env.DATABASE_URL, options })
}

export async function initialize(db: Pool) {
  await db.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'))
}

export async function bootstrap(db: Pool, email?: string, password?: string) {
  const data = credentials.parse({ email, password })
  const result = await db.query(
    `INSERT INTO accounts (name, email, role, password_hash, active)
     SELECT 'Super Admin', $1, 'admin', $2, true
     WHERE NOT EXISTS (SELECT FROM accounts WHERE role='admin')`,
    [data.email, await hashPassword(data.password)],
  )
  if (!result.rowCount) throw new Error('Já existe um Super Admin.')
}
