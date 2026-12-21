import type { Pool, PoolClient } from 'pg'
import type { ChargeMethod } from '../contracts.ts'

export type ChargeRequest = {
  psychologist_id: string
  patient_id: string
  appointment_id: string
  reference: string
  method: ChargeMethod
  cents: number
  due: string
}
type Payment = ChargeRequest & { payment_id: string; state: 'open' | 'paid' | 'late' }
// Não há credenciais, destino ou adaptador Asaas para este fluxo.
export interface ChargeProvider {
  create(request: ChargeRequest): Promise<void>
  read(tx: PoolClient, owner: string, reference: string): Promise<Payment | undefined>
}
export function localCharges(db: Pool): ChargeProvider {
  return {
    async create(row) {
      await db.query(
        `INSERT INTO simulated_payments(psychologist_id,patient_id,appointment_id,reference,method,cents,due)
 VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [
          row.psychologist_id,
          row.patient_id,
          row.appointment_id,
          row.reference,
          row.method,
          row.cents,
          row.due,
        ],
      )
    },
    async read(tx, owner, reference) {
      return (
        await tx.query<Payment>(
          `SELECT psychologist_id,patient_id,appointment_id,reference,payment_id,method,cents,due::text,state
 FROM simulated_payments WHERE psychologist_id=$1 AND reference=$2 FOR UPDATE`,
          [owner, reference],
        )
      ).rows[0]
    },
  }
}
