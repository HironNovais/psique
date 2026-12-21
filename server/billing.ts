import type { Pool, PoolClient } from 'pg'
import { Refused, safeInvoice, type Platform, type Invoice, type Plan } from './asaas.ts'

type Row = Plan & { phase: string; subscription_id: string | null; psychologist_id: string }
const fields =
  'psychologist_id,phase,reference,customer_id AS customer,subscription_id,cents,first_due::text AS due'
const invalid = () => new Error('A conciliação requer revisão.')

// O estado anterior ao POST fica confirmado no banco mesmo se o processo cair.
// Só a transição prepared -> confirming permite um POST de assinatura.
async function createOnce(db: PoolClient, provider: Platform, owner: string) {
  const {
    rows: [plan],
  } = await db.query<Row>(
    `UPDATE platform_subscriptions SET phase='confirming',
 retry_at=now()+interval '1 minute' WHERE psychologist_id=$1 AND environment=$2 AND phase='prepared'
 RETURNING ${fields}`,
    [owner, provider.mode],
  )
  if (!plan) return
  let remote: string
  try {
    remote = await provider.subscribe(plan)
  } catch (e) {
    if (e instanceof Refused) {
      await db.query(
        "UPDATE platform_subscriptions SET phase='rejected',failed=true WHERE psychologist_id=$1 AND phase='confirming'",
        [owner],
      )
    }
    throw e
  }
  await db.query(
    `UPDATE platform_subscriptions SET subscription_id=$2,phase='linked',retry_at=now()
 WHERE psychologist_id=$1 AND phase='confirming'`,
    [owner, remote],
  )
}

export async function linkCustomer(db: Pool | PoolClient, owner: string, id: string) {
  await db.query(
    `UPDATE platform_subscriptions SET customer_id=$2,phase='prepared',retry_at=now()
 WHERE psychologist_id=$1 AND phase='customer'`,
    [owner, id],
  )
}

async function applyInvoices(tx: PoolClient, provider: Platform, row: Row, items: Invoice[]) {
  const ids = new Set<string>()
  const owner = row.psychologist_id
  for (const item of items) {
    if (
      item.customer !== row.customer ||
      item.subscription !== row.subscription_id ||
      ids.has(item.id)
    )
      throw invalid()
    ids.add(item.id)
    const status = item.deleted ? 'DELETED' : item.status
    const result = await tx.query(
      `INSERT INTO platform_invoices AS old
 (payment_id,psychologist_id,subscription_id,cents,due,status,invoice_url,paid_on,seen_overdue)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$6='OVERDUE')
 ON CONFLICT(payment_id) DO UPDATE SET cents=excluded.cents,
 paid_on=coalesce(excluded.paid_on,old.paid_on),seen_overdue=old.seen_overdue OR excluded.seen_overdue,
 status=CASE WHEN old.status='OVERDUE' AND excluded.status NOT IN ('RECEIVED','CONFIRMED','RECEIVED_IN_CASH','DELETED')
 THEN old.status ELSE excluded.status END,invoice_url=excluded.invoice_url
 WHERE old.psychologist_id=excluded.psychologist_id AND old.subscription_id=excluded.subscription_id
 AND NOT (old.status IN ('RECEIVED','CONFIRMED','RECEIVED_IN_CASH') AND excluded.status IN ('PENDING','OVERDUE'))`,
      [
        item.id,
        owner,
        row.subscription_id,
        item.value,
        item.originalDueDate ?? item.dueDate,
        status,
        safeInvoice(provider.mode, item.invoiceUrl),
        ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'].includes(status)
          ? (item.clientPaymentDate ?? item.paymentDate ?? null)
          : null,
      ],
    )
    // Um retorno contraditório não deve reabrir uma fatura paga para nova cobrança.
    if (!result.rowCount) throw invalid()
  }
  // A ausência de um registro na resposta não comprova quitação.
  await tx.query(
    `UPDATE platform_invoices SET invoice_url=NULL WHERE psychologist_id=$1 AND NOT(payment_id=ANY($2::text[]))`,
    [owner, [...ids]],
  )
  // Calcule após importar o lote inteiro. A ordem dos retornos não altera os ciclos.
  // A carência fica fixada na primeira conciliação do atraso, sem redução retroativa.
  await tx.query(
    `UPDATE platform_invoices i SET grace_days=(
       SELECT CASE WHEN p.reduced_days IS NOT NULL AND
         late_cycles(i.psychologist_id,date_trunc('month',i.due::timestamp)::date,p.cycles)>=p.threshold
         THEN p.reduced_days ELSE p.grace_days END
       FROM billing_policies p WHERE p.starts_on<=i.due ORDER BY p.version DESC LIMIT 1)
     WHERE psychologist_id=$1 AND status='OVERDUE' AND grace_days IS NULL`,
    [owner],
  )
  await tx.query(
    `UPDATE accounts SET billing_blocked=d.deadline IS NOT NULL,billing_grace_until=d.deadline
    FROM (SELECT min(due+grace_days) AS deadline FROM platform_invoices
    WHERE psychologist_id=$1 AND status='OVERDUE') d WHERE psychologist_id=$1`,
    [owner],
  )
}

const dueWork = `(s.retry_at<=clock_timestamp() OR (NOT s.failed AND EXISTS (SELECT FROM platform_events e WHERE e.psychologist_id=s.psychologist_id AND processed_at IS NULL)))`

// As notificações só solicitam uma releitura. Nunca atribuem valor, URL ou estado.
// Serializa por consultório e confirma a leitura junto com a baixa do lote de eventos.
export async function reconcile(
  db: Pool,
  provider: Platform,
  owner: string,
  trigger: 'manual' | 'timer' = 'manual',
) {
  const tx = await db.connect()
  try {
    for (let step = 0; step < 2; step++) {
      await tx.query('BEGIN ISOLATION LEVEL READ COMMITTED')
      const {
        rows: [row],
      } = await tx.query<Row>(
        `SELECT ${fields} FROM platform_subscriptions
 WHERE psychologist_id=$1 AND environment=$2 FOR NO KEY UPDATE SKIP LOCKED`,
        [owner, provider.mode],
      )
      if (!row || row.phase === 'rejected') {
        await tx.query('ROLLBACK')
        return false
      }
      // A lista do temporizador é apenas uma sugestão. Confira novamente o
      // vencimento e os eventos pendentes após obter o bloqueio da assinatura.
      if (trigger === 'timer' && step === 0) {
        const due = await tx.query(
          `SELECT 1 FROM platform_subscriptions s
          WHERE s.psychologist_id=$1 AND s.environment=$2 AND ${dueWork}`,
          [owner, provider.mode],
        )
        if (!due.rowCount) {
          await tx.query('ROLLBACK')
          return false
        }
      }
      if (row.phase === 'customer') {
        await linkCustomer(tx, owner, await provider.customer(row.reference))
      } else if (row.phase === 'confirming') {
        const id = await provider.find(row)
        await tx.query(
          `UPDATE platform_subscriptions SET subscription_id=$2,phase='linked' WHERE psychologist_id=$1`,
          [owner, id],
        )
        row.subscription_id = id
      }
      if (!row.subscription_id) {
        await tx.query('COMMIT')
        await createOnce(tx, provider, owner)
        continue
      }
      const id = row.subscription_id
      const pending = await tx.query(
        `SELECT event_id FROM platform_events WHERE psychologist_id=$1 AND processed_at IS NULL`,
        [owner],
      )
      const state = await provider.get(id)
      if (
        state.id !== id ||
        state.customer !== row.customer ||
        state.externalReference !== row.reference ||
        state.cycle !== 'MONTHLY'
      )
        throw invalid()
      const items = await provider.invoices(id)
      await applyInvoices(tx, provider, row, items)
      await tx.query(
        `UPDATE platform_subscriptions SET cents=$2,status=$3,next_due=$4,synced_at=now(),
 failed=false,retry_at=now()+interval '15 minutes' WHERE psychologist_id=$1`,
        [owner, state.value, state.deleted ? 'DELETED' : state.status, state.nextDueDate ?? null],
      )
      await tx.query(
        `UPDATE platform_events SET processed_at=now() WHERE psychologist_id=$1 AND event_id=ANY($2::text[])`,
        [owner, pending.rows.map((r) => r.event_id)],
      )
      await tx.query('COMMIT')
      return true
    }
    return false
  } catch {
    await tx.query('ROLLBACK')
    await tx.query(
      `UPDATE platform_subscriptions SET failed=true,retry_at=now()+interval '2 minutes' WHERE psychologist_id=$1 AND environment=$2`,
      [owner, provider.mode],
    )
    return false
  } finally {
    tx.release()
  }
}

export async function syncBilling(db: Pool, provider: Platform) {
  const rows = await db.query(
    `SELECT psychologist_id FROM platform_subscriptions s WHERE environment=$1 AND phase<>'rejected'
 AND ${dueWork}
 ORDER BY retry_at LIMIT 5`,
    [provider.mode],
  )
  for (const row of rows.rows) await reconcile(db, provider, row.psychologist_id, 'timer')
}

export function startBilling(db: Pool, provider: Platform) {
  let running = false
  const timer = setInterval(async () => {
    if (running) return
    running = true
    try {
      await syncBilling(db, provider)
    } catch {
      console.error('Falha na conciliação das assinaturas.')
    } finally {
      running = false
    }
  }, 5000)
  timer.unref()
  return () => clearInterval(timer)
}
