import type { Pool, PoolClient } from 'pg'
import type { FastifyRequest } from 'fastify'
import { lockOffice, requireOwner, transaction } from './owner-access.ts'

// O mesmo domínio serializa transições financeiras e avisos que dependem
// delas. Não é bloqueio da agenda. Adquirir antes dos locks da organização.
export const platformSyncKey = "hashtextextended('psique:sync:A:' || $1::text, 0)"
export async function lockFinancial(tx:PoolClient, org:string) {
  await tx.query(`SELECT pg_advisory_xact_lock(${platformSyncKey})`,[org])
}
export async function tryNoticeLock(tx:PoolClient,org:string) {
  return (await tx.query<{ok:boolean}>(`SELECT pg_try_advisory_xact_lock_shared(${platformSyncKey}) AS ok`,[org])).rows[0].ok
}
export function ownerFinancialWrite<T>(
  db:Pool,org:string,req:FastifyRequest,
  work:(tx:PoolClient,actor:{id:string;version:number})=>Promise<T>,
) {
  return transaction(db,async tx=>{
    await lockFinancial(tx,org)
    if(!(await lockOffice(tx,org))) throw Object.assign(new Error('Consultório indisponível'),{statusCode:403})
    return work(tx,await requireOwner(tx,org,req))
  })
}
