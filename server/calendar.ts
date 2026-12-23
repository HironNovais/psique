import type { WorkerCycle } from './runtime-health.ts'
import { z } from 'zod'
import type { Pool, PoolClient } from 'pg'
import { ExpiredGrant, meetLink, reveal, type GoogleConfig } from './google.ts'

export function callWindow() {
  const minutes = z.coerce.number().int().min(0).max(1440)
  const before = minutes.parse(process.env.MEET_BEFORE_MINUTES ?? 10)
  const after = minutes.parse(process.env.MEET_AFTER_MINUTES ?? 10)
  return [before, after] as const
}

export const currentEvent = `e.state NOT IN ('remove','remove_failed')`
export const connected = `g.refresh_cipher IS NOT NULL AND (g.expires_at IS NULL OR g.expires_at>clock_timestamp())`
export const callJoin = `LEFT JOIN calendar_events e ON e.psychologist_id=ap.psychologist_id AND e.professional_id=ap.professional_id AND e.appointment_id=ap.id AND ${currentEvent}`
// A mesma definição de sala efetiva vale para a reserva e a leitura. No painel
// $1 é a organização autenticada. No portal $1 é o token e o escopo vem de viewer.
type RoomScope = '$1' | '(SELECT psychologist_id FROM viewer)'
const occupiedRoom = 'COALESCE(other.manual_meet_url,ce.meet_url)'
function activeRooms(org: RoomScope) {
  return `FROM appointments other
    LEFT JOIN calendar_events ce ON ce.psychologist_id=other.psychologist_id
      AND ce.professional_id=other.professional_id AND ce.appointment_id=other.id
      AND ce.state NOT IN ('remove','remove_failed')
    WHERE other.psychologist_id=${org}
      AND other.mode='online' AND other.status='scheduled'
      AND ${occupiedRoom} IS NOT NULL`
}

export async function reserveRoom(db: PoolClient, org: string, id: string, room: string) {
  // Serializar somente o mesmo destino entre o worker e a escrita manual.
  // O SELECT posterior vê o commit que liberou a reserva em READ COMMITTED.
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [org + ':' + room])
  const result = await db.query(
    `SELECT 1 ${activeRooms('$1')} AND other.id<>$2 AND ${occupiedRoom}=$3 LIMIT 1`,
    [org, id, room],
  )
  return result.rowCount === 0
}

function callsFor(org: RoomScope) {
  // Agrupar uma vez por consulta SQL, antes dos filtros da página. Uma sala
  // repetida no legado impede a entrada em ambas as consultas do consultório.
  const room = 'COALESCE(ap.manual_meet_url,e.meet_url)'
  const url = `CASE WHEN ${room} IS NULL THEN NULL
    WHEN EXISTS(SELECT FROM memberships member JOIN accounts actor ON actor.id=member.account_id
      WHERE member.organization_id=ap.psychologist_id AND member.account_id=ap.professional_id AND member.active AND actor.active
      AND member.role IN ('owner','professional'))
    AND ${room} NOT IN (
      SELECT ${occupiedRoom} ${activeRooms(org)}
      GROUP BY ${occupiedRoom} HAVING count(DISTINCT other.id)>1
    ) THEN ${room} END`
  const access = `CASE WHEN ap.status<>'scheduled' OR ap.mode<>'online' OR ${url} IS NULL THEN 'unavailable'
    WHEN $3::timestamptz < ap.starts_at-$4*interval '1 minute' THEN 'early'
    WHEN $3::timestamptz >= ap.ends_at+$5*interval '1 minute' THEN 'closed' ELSE 'open' END`
  return { url, access }
}
export const { url: callUrl, access: callAccess } = callsFor('$1')
export const portalCalls = callsFor('(SELECT psychologist_id FROM viewer)')

export async function enqueue(
  db: PoolClient,
  owner: string,
  now: Date,
  professional: string,
  id: string | null = null,
) {
  await db.query(
    `INSERT INTO calendar_events(psychologist_id,appointment_id,state,professional_id)
    SELECT ap.psychologist_id,ap.id,'queued',ap.professional_id FROM appointments ap
    JOIN google_connections g ON ap.psychologist_id=g.psychologist_id AND ap.professional_id=g.professional_id
    WHERE ap.professional_id=$4 AND ap.psychologist_id=$1 AND ($2::uuid IS NULL OR ap.id=$2) AND ap.mode='online'
    AND ap.status='scheduled' AND ap.ends_at>$3 AND ap.manual_meet_url IS NULL AND ${connected}
    ON CONFLICT DO NOTHING`,
    [owner, id, now, professional],
  )
}

// Invalida a conferência na mesma transação que altera a agenda. Uma gravação
// tardia do provedor nunca torna visível um evento retirado.
export async function retire(
  db: PoolClient,
  owner: string,
  id: string | null,
  now: Date,
  professional: string,
) {
  await db.query(
    `UPDATE calendar_events e SET state='remove',meet_url=NULL,next_try=now(),attempts=0
    WHERE e.professional_id=$5 AND e.psychologist_id=$1 AND ${currentEvent}
      -- Uma sala adotada manualmente ainda pode depender do evento que a criou.
      -- Só retirar esse evento depois da remoção ou substituição da sala.
      AND NOT EXISTS (SELECT 1 FROM appointments linked
        WHERE linked.psychologist_id=e.psychologist_id AND linked.id=e.appointment_id
        AND linked.status='scheduled' AND linked.mode='online' AND linked.manual_meet_url=e.meet_url)
      AND (e.appointment_id=$2 OR ($2::uuid IS NULL AND EXISTS (
        SELECT 1 FROM appointments ap WHERE ap.psychologist_id=e.psychologist_id
          AND ap.id=e.appointment_id AND ap.status='scheduled' AND ap.ends_at+$4*interval '1 minute'>$3)))`,
    [owner, id, now, callWindow()[1], professional],
  )
}

export async function calendarChanged(
  db: PoolClient,
  owner: string,
  id: string,
  now: Date,
  professional: string,
) {
  await db.query(
    `UPDATE appointments SET manual_meet_url=NULL WHERE psychologist_id=$1 AND id=$2 AND professional_id=$3
       AND (mode<>'online' OR status<>'scheduled') AND manual_meet_url IS NOT NULL`,
    [owner, id, professional],
  )
  await retire(db, owner, id, now, professional)
  await enqueue(db, owner, now, professional, id)
}

const eligibleJob = `
   FROM calendar_events e
   JOIN google_connections g USING(psychologist_id,professional_id)
   JOIN clinics a USING(psychologist_id)
   JOIN appointments ap ON ap.psychologist_id=e.psychologist_id AND ap.id=e.appointment_id
   JOIN memberships m ON m.organization_id=e.psychologist_id AND m.account_id=e.professional_id
   JOIN accounts acct ON acct.id=m.account_id
   WHERE m.active AND m.role IN ('owner','professional') AND acct.active AND ap.professional_id=e.professional_id AND a.active AND ${connected} AND e.next_try<=clock_timestamp()
    AND (e.state='remove' OR (e.state IN ('queued','pending') AND ap.status='scheduled' AND ap.mode='online'
     AND ap.ends_at>$1 AND ap.manual_meet_url IS NULL AND NOT EXISTS(
       SELECT 1 FROM calendar_events old WHERE old.psychologist_id=e.psychologist_id
        AND old.appointment_id=e.appointment_id AND old.state IN ('remove','remove_failed'))))`

// O primeiro SELECT pode ter visto o evento antes do commit de outro worker,
// mesmo com SKIP LOCKED. Já sob o bloqueio da conexão, READ COMMITTED dá ao
// segundo comando um novo snapshot. Não se bloqueia a edição da agenda.
async function claimJob(client: PoolClient, now: Date) {
  const {
    rows: [candidate],
  } = await client.query(
    `SELECT g.psychologist_id,e.event_id,e.state,ap.revision,e.next_try::text AS due
     ${eligibleJob}
     ORDER BY e.next_try,e.event_id LIMIT 1 FOR UPDATE OF g SKIP LOCKED`,
    [now],
  )
  if (!candidate) return
  const {
    rows: [current],
  } = await client.query(
    `SELECT e.event_id,e.appointment_id,e.psychologist_id,e.professional_id,m.role,e.state,g.refresh_cipher,ap.starts_at,ap.ends_at
     ${eligibleJob}
     AND e.psychologist_id=$2 AND e.event_id=$3 AND e.state=$4
     AND ap.revision=$5 AND e.next_try=$6::timestamptz FOR SHARE OF m,acct SKIP LOCKED`,
    [
      now,
      candidate.psychologist_id,
      candidate.event_id,
      candidate.state,
      candidate.revision,
      candidate.due,
    ],
  )
  return current
}

export async function runCalendarJob(db: Pool, google: GoogleConfig, now: Date) {
  const client = await db.connect()
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    const job = await claimJob(client, now)
    if (job) {
      const keys = [job.psychologist_id, job.event_id, job.state]
      const guard = 'psychologist_id=$1 AND event_id=$2 AND state=$3'
      const remove = job.state === 'remove'
      const event = { id: job.event_id, start: job.starts_at, end: job.ends_at }
      try {
        const refresh = reveal(
          google.key,
          'refresh:' +
            (job.role === 'owner'
              ? job.psychologist_id
              : job.psychologist_id + ':' + job.professional_id),
          job.refresh_cipher,
        )
        const access = await google.provider.access(refresh)
        if (remove) {
          await google.provider.remove(access, event.id)
          await client.query('DELETE FROM calendar_events WHERE ' + guard, keys)
        } else {
          const result =
            job.state === 'pending'
              ? await google.provider.check(access, event)
              : await google.provider.create(access, event)
          const url = result.state === 'ready' ? meetLink.parse(result.url) : null
          const duplicate =
            url && !(await reserveRoom(client, job.psychologist_id, job.appointment_id, url))
          await client.query(
            `UPDATE calendar_events SET state=$4,meet_url=$5,attempts=0,next_try=clock_timestamp()+interval '15 seconds' WHERE ${guard}`,
            [...keys, duplicate ? 'failed' : result.state, duplicate ? null : url],
          )
        }
      } catch (error) {
        if (error instanceof ExpiredGrant) {
          await client.query(
            'UPDATE google_connections SET refresh_cipher=NULL,expires_at=NULL WHERE psychologist_id=$1 AND professional_id=$2',
            [job.psychologist_id, job.professional_id],
          )
        } else {
          // Uma resposta perdida é repetida com o mesmo ID. Falha definitiva exige ação na agenda.
          await client.query(
            `UPDATE calendar_events SET attempts=attempts+1,
      state=CASE WHEN attempts>=2 THEN $4 ELSE state END,
      next_try=clock_timestamp()+interval '30 seconds' WHERE ${guard}`,
            [...keys, remove ? 'remove_failed' : 'failed'],
          )
        }
      }
    }
    await client.query('COMMIT')
    return !!job
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export function startCalendar(db: Pool, google: GoogleConfig, clock: () => Date, cycle?: WorkerCycle) {
  let running = false
  const timer = setInterval(async () => {
    if (running) return
    running = true
    try {
      const work = async () => {
        for (let i = 0; i < 5; i++) if (!(await runCalendarJob(db, google, clock()))) break
      }
      if (cycle) await cycle.run(work)
      else await work()
    } catch {
      console.error('Sincronização do Calendar interrompida.')
    } finally {
      running = false
    }
  }, 5000)
  timer.unref()
  return () => { cycle?.stop(); clearInterval(timer) }
}
