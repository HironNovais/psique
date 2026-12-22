import { createHmac, randomInt } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { Job, Letter, MailSetup } from './mail.ts'

export class NotPublished extends Error {
  retry: boolean
  after: number
  constructor(retry = true, after = 0) {
    super('Publicação recusada.')
    this.retry = retry
    this.after = after
  }
}

type Reservation = Job & {
  attempts: number
  state: 'pending' | 'uncertain'
  payload_tag: string | null
  reserved_at: Date | null
  channel: string | null
}
type Render = (tx: PoolClient, job: Job) => Promise<Letter | undefined | 'busy'>
const limit = 6
const windowMs = 23 * 3600000
const forever = 'infinity'
const delay = (attempt: number, after = 0) =>
  Math.max(after, 15 * 2 ** (attempt - 1)) + randomInt(1, 11)

export function dispatcher(db: Pool, setup: MailSetup, clock: () => Date, render: Render) {
  const delivery = setup.delivery
  const channel = delivery.channel ?? 'local'
  const route = delivery.route ?? 'local'
  const local = channel === 'local'
  const tag = (job: Job, letter: Letter) =>
    createHmac('sha256', setup.key)
      .update(
        JSON.stringify([
          'letter/v1',
          route,
          channel,
          job.id,
          job.psychologist_id,
          job.patient_id,
          job.account_id,
          job.charge_id,
          job.appointment_id,
          job.team_invite_id,
          job.notice_epoch,
          letter,
        ]),
      )
      .digest('hex')

  function inWindow(first: Date, at: Date) {
    return local || (+at >= +first && +at - +first < windowMs)
  }
  return async function run(id?: string) {
    const tx = await db.connect()
    try {
      await tx.query('BEGIN')
      const job = (
        await tx.query<Reservation>(
          `SELECT * FROM mail_outbox WHERE delivery_route=$2 AND retry_at<=$3
         AND (state='pending' OR (state='uncertain' AND payload_tag IS NOT NULL AND $4))
         AND ($1::uuid IS NULL OR id=$1)
         ORDER BY retry_at,created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`,
          [id ?? null, route, clock(), !!delivery.idempotent],
        )
      ).rows[0]
      if (!job) {
        await tx.query('COMMIT')
        return false
      }
      const attempt = job.attempts + 1
      const uncertain = job.state === 'uncertain'
      const first = job.reserved_at ?? clock()
      const schedule = (possible: boolean, seconds: number) => {
        const next = new Date(+clock() + seconds * 1000)
        if (attempt >= limit || !inWindow(first, next) || (possible && !delivery.idempotent))
          return forever
        return next
      }
      // Uma negativa posterior nunca prova que outra tentativa não foi aceita.
      async function stop(
        state: 'discarded' | 'uncertain' | 'failed' | 'pending',
        retry: Date | string = forever,
      ) {
        if (uncertain) state = 'uncertain'
        if (retry === forever && state === 'pending') state = 'failed'
        const clear = !uncertain && (state === 'discarded' || (local && state === 'pending'))
        await tx.query(
          `UPDATE mail_outbox SET state=$2,attempts=$3,retry_at=$4,
          payload_tag=CASE WHEN $5 THEN NULL ELSE payload_tag END,
          reserved_at=CASE WHEN $5 THEN NULL ELSE reserved_at END WHERE id=$1`,
          [job.id, state, attempt, retry, clear],
        )
        await tx.query('COMMIT')
        return true
      }
      if (attempt > limit || !inWindow(first, clock()) || (job.channel && job.channel !== channel))
        return await stop('failed')
      const check = async (record: Job) => {
        try {
          return await render(tx, record)
        } catch (error) {
          if (record.kind !== 'patient_charge') throw error
          return 'unavailable' as const
        }
      }
      // A disputa de lock não é tentativa de entrega. Antes da reserva,
      // ou após uma reserva deste processo sem chamada ao provedor, a
      // mesma mensagem volta ao estado original com espera curta.
      async function deferBusy() {
        const retry = new Date(+clock()+10000+randomInt(1,6)*1000)
        if(!inWindow(first,retry)) return stop('failed')
        await tx.query(
          `UPDATE mail_outbox SET state=$2,attempts=$3,retry_at=$4,
           payload_tag=$5,reserved_at=$6,channel=$7 WHERE id=$1`,
          [job.id,job.state,job.attempts,retry,job.payload_tag,job.reserved_at,job.channel],
        )
        await tx.query('COMMIT')
        return true
      }
      const preview = await check(job)
      if(preview==='busy') return deferBusy()
      if (preview === 'unavailable')
        return await stop('pending', schedule(uncertain, delay(attempt, 300)))
      if (!preview) return await stop('discarded')
      const hash = tag(job, preview)
      if (job.payload_tag && job.payload_tag !== hash) return await stop('failed')
      // A reserva sobrevive à perda da conexão ou do processo. SMTP comum
      // não tem prazo para retomada automática depois desta confirmação.
      await tx.query(
        `UPDATE mail_outbox SET state='uncertain',attempts=$2,retry_at=$3,
        channel=$4,payload_tag=$5,reserved_at=$6 WHERE id=$1`,
        [job.id, attempt, schedule(true, delay(attempt, 90)), channel, hash, first],
      )
      await tx.query('COMMIT')
      await tx.query('BEGIN')
      const held = (
        await tx.query<Reservation>(
          `SELECT * FROM mail_outbox WHERE id=$1 AND state='uncertain'
        AND attempts=$2 AND delivery_route=$3 AND payload_tag=$4 FOR UPDATE`,
          [job.id, attempt, route, hash],
        )
      ).rows[0]
      if (!held) {
        await tx.query('COMMIT')
        return false
      }
      // Readquirir os vínculos depois do commit. Manter os locks até gravar o resultado.
      const current = await check(held)
      if(current==='busy') return deferBusy()
      if (current === 'unavailable')
        return await stop('pending', schedule(uncertain, delay(attempt, 300)))
      if (!current) return await stop('discarded')
      if (!inWindow(first, clock()) || hash !== tag(held, current)) return await stop('failed')
      let receipt
      try {
        receipt = await delivery.publish(job.id, current)
      } catch (error) {
        if (error instanceof NotPublished) {
          if (!error.retry || error.after >= 86400) return await stop('failed')
          return await stop('pending', schedule(uncertain, delay(attempt, error.after)))
        }
        return await stop('uncertain', schedule(true, delay(attempt)))
      }
      // Uma primeira resposta de duplicidade sem envio anterior incerto não é evidência suficiente.
      if (receipt?.duplicate && !uncertain) return await stop('uncertain')
      if (job.kind === 'patient_charge') {
        await tx.query(
          'UPDATE patient_charges SET sent=sent+1 WHERE psychologist_id=$1 AND patient_id=$2 AND id=$3',
          [job.psychologist_id, job.patient_id, job.charge_id],
        )
      }
      await tx.query(
        `UPDATE mail_outbox SET state=$2,published_at=$3,provider_request=$4,
        deduplicated=$5,retry_at='infinity' WHERE id=$1`,
        [
          job.id,
          local ? 'sent' : 'accepted',
          clock(),
          receipt?.requestId ?? null,
          receipt?.duplicate ?? false,
        ],
      )
      await tx.query('COMMIT')
      return true
    } catch (e) {
      await tx.query('ROLLBACK')
      throw e
    } finally {
      tx.release()
    }
  }
}
