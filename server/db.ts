import { readFile } from 'node:fs/promises'
import { Pool, type PoolClient } from 'pg'
import { credentials } from '../contracts.ts'
import { hashPassword } from './auth.ts'

export function database(options?: string, mailRoute = 'local') {
  if (!process.env.DATABASE_URL) throw new Error('Defina DATABASE_URL.')
  if (!/^(local|[0-9a-f]{64})$/.test(mailRoute)) throw new Error('Destino de e-mail inválido.')
  const pool = new Pool({
    connectionTimeoutMillis: 5000,
    connectionString: process.env.DATABASE_URL,
    options: ((options ?? '') + ' -c psique.mail_route=' + mailRoute).trim(),
  })
  pool.on('error', () => console.error('Conexão ociosa do banco interrompida.'))
  return pool
}

export async function initialize(db: Pool) {
  await db.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'))
}

export async function bootstrap(db: Pool, email?: string, password?: string) {
  const data = credentials.parse({ email, password })
  const result = await db.query(
    `INSERT INTO accounts (name, email, role, password_hash, active)
     VALUES ('Super Admin', $1, 'admin', $2, true)
     ON CONFLICT (role) WHERE role='admin' DO NOTHING`,
    [data.email, await hashPassword(data.password)],
  )
  if (!result.rowCount) throw new Error('Já existe um Super Admin.')
}

// O relógio é consultado após a espera pelo lock. Uma conciliação ou virada
// de dia entre a abertura do formulário e a escrita não concede acesso antigo.
export async function mayCreate(tx: PoolClient, owner: string, today: string, now: Date) {
  const access = await tx.query(
    `SELECT 1 FROM organizations WHERE id=$1 AND active
     AND NOT billing_restricted(billing_blocked,billing_grace_until,$2,trial_expired(id,$3))`,
    [owner, today, now],
  )
  return !!access.rowCount
}

export async function withCreationAccess<T>(
  db: Pool,
  owner: string,
  today: () => string,
  clock: () => Date,
  create: (tx: PoolClient) => Promise<T>,
) {
  const tx = await db.connect()
  try {
    await tx.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    // Serializa as captações do mesmo consultório antes de procurar canais,
    // inclusive quando ainda não existe uma linha de contato para bloquear.
    const lock = await tx.query(
      'SELECT id FROM organizations WHERE id=$1 AND active FOR NO KEY UPDATE',
      [owner],
    )
    if (!lock.rowCount || !(await mayCreate(tx, owner, today(), clock()))) {
      await tx.query('ROLLBACK')
      return null
    }
    const result = await create(tx)
    await tx.query('COMMIT')
    return result
  } catch (error) {
    await tx.query('ROLLBACK')
    throw error
  } finally {
    tx.release()
  }
}
