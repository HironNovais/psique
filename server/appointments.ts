import { lockCare, type AuthorizeCare, type Scope } from './care.ts'
import { mayCreate } from './db.ts'
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { callWindow, callAccess, calendarChanged, currentEvent, connected } from './calendar.ts'
import { z } from 'zod'
import {
  booking,
  rescheduling,
  transition,
  declineRequest,
  type Appointment,
} from '../contracts.ts'

const params = z.strictObject({ id: z.uuid() })
const path = '/api/appointments'
const unavailable = 'A consulta mudou. Atualize a agenda antes de continuar.'

class BookingError extends Error {
  status: number
  field?: string
  constructor(message: string, field?: string, status = 409) {
    super(message)
    this.field = field
    this.status = status
  }
}

async function existing(db: PoolClient, scope: Scope, id: string, revision: number, now: Date) {
  const {
    rows: [item],
  } = await db.query(
    'SELECT status, revision, starts_at, ends_at, request_status,mode,patient_id FROM appointments WHERE psychologist_id=$1 AND id=$2 AND professional_id=$3 AND (NOT $4::boolean OR ends_at>$5) FOR UPDATE',
    [scope.org, id, scope.professional, scope.coordinator, now],
  )
  if (!item) throw new BookingError('Consulta não encontrada.', undefined, 404)
  if (item.status !== 'scheduled' || item.revision !== revision) throw new BookingError(unavailable)
  return item
}

async function reserve(
  db: PoolClient,
  scope: Scope,
  zone: string,
  clock: () => Date,
  req: FastifyRequest,
) {
  const { org: owner, professional } = scope
  const editing = req.method === 'PUT'
  const input = editing ? rescheduling.parse(req.body) : booking.parse(req.body)
  const id = editing ? params.parse(req.params).id : null
  const original =
    id && 'revision' in input ? await existing(db, scope, id, input.revision, clock()) : undefined
  if ('patient_id' in input) {
    const patient = await db.query(
      'SELECT id FROM patients WHERE psychologist_id=$1 AND id=$2 AND professional_id=$3 FOR KEY SHARE',
      [owner, input.patient_id, professional],
    )
    if (!patient.rowCount)
      throw new BookingError('Escolha um paciente do consultório.', 'patient_id', 400)
  }
  const {
    rows: [policy],
  } = await db.query(
    `SELECT a.*,coalesce(o.calendar_zone,$3) AS zone FROM availability a
  JOIN organizations o ON o.id=a.psychologist_id WHERE a.psychologist_id=$1 AND a.professional_id=$2 FOR SHARE OF a`,
    [owner, professional, zone],
  )
  if (!policy) throw new BookingError('Configure a disponibilidade antes de agendar.')
  if (
    (input.expected_zone ?? zone) !== policy.zone ||
    (input.rules_version !== undefined && input.rules_version !== policy.rules_version)
  )
    throw new BookingError(
      'A disponibilidade ou o fuso mudou. Atualize a agenda antes de confirmar.',
    )
  const duration =
    input.duration ?? (original ? (original.ends_at - original.starts_at) / 60000 : policy.duration)
  const repeat = 'repeat' in input ? input.repeat : undefined
  const patient = 'patient_id' in input ? input.patient_id : original.patient_id
  // A série avança por datas civis. A linearização é o bloqueio do consultório.
  // Conferir todas as ocorrências antes da primeira escrita, incluindo a pausa.
  const { rows: slots } = await db.query(
    `WITH dates AS (
    SELECT ($3::date + n*$4::int*7)+$5::time AS wall FROM generate_series(0,$6::int-1) n
  ), instants AS (
    SELECT wall,wall AT TIME ZONE $7 AS start FROM dates
  )
  SELECT wall::date::text AS date,start,start+make_interval(mins=>$8) AS finish,
   slot_issue(a,wall,$8,$7) AS issue,
   EXISTS(SELECT FROM appointments ap WHERE ap.psychologist_id=$1 AND ap.status<>'cancelled'
   AND ap.id IS DISTINCT FROM $9 AND (ap.professional_id=$2 OR ap.patient_id=$10)
   AND ap.starts_at < start+make_interval(mins=>$8+a.gap)
   AND ap.ends_at > start-make_interval(mins=>a.gap)) AS conflict
  FROM instants CROSS JOIN availability a WHERE a.psychologist_id=$1 AND a.professional_id=$2 ORDER BY wall`,
    [
      owner,
      professional,
      input.date,
      repeat?.weeks ?? 1,
      input.time,
      repeat?.count ?? 1,
      policy.zone,
      duration,
      id,
      patient,
    ],
  )
  const now = clock()
  const issues: string[] = []
  for (const slot of slots) {
    const message =
      slot.date.length !== 10
        ? 'Data fora do limite.'
        : slot.start <= now
          ? 'Escolha uma data e horário futuros.'
          : (slot.issue ?? (slot.conflict ? 'O horário coincide com outra consulta.' : null))
    if (!message) continue
    if (!repeat)
      throw new BookingError(
        message,
        slot.issue?.includes('dia') ? 'date' : 'time',
        slot.conflict && !slot.issue ? 409 : 400,
      )
    issues.push(slot.date.split('-').reverse().join('/') + ' · ' + message)
  }
  if (issues.length) throw new BookingError('Nenhuma sessão foi reservada. ' + issues.join(' '))
  const slot = slots[0]
  if (
    original?.request_status === 'pending' &&
    original.starts_at.getTime() === slot.start.getTime()
  )
    throw new BookingError(
      'Escolha outro horário ou use Manter horário para recusar o pedido.',
      'time',
    )
  if (
    original &&
    original.starts_at.getTime() === slot.start.getTime() &&
    original.ends_at.getTime() === slot.finish.getTime() &&
    original.mode === input.mode
  )
    return { id, revision: original.revision, status: original.status, unchanged: true }
  if (!id) {
    const created = []
    for (const occurrence of slots) {
      const {
        rows: [item],
      } = await db.query(
        `INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,professional_id)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,revision,status`,
        [owner, patient, occurrence.start, occurrence.finish, input.mode, professional],
      )
      created.push(item)
    }
    return repeat ? { ...created[0], occurrences: created } : created[0]
  }
  return (
    await db.query(
      `UPDATE appointments SET starts_at=$3,ends_at=$4,mode=$5,revision=revision+1,
   request_status=CASE WHEN request_status='pending' THEN 'rescheduled' END,
   requested_at=NULL,request_note=NULL
   WHERE psychologist_id=$1 AND id=$2 AND professional_id=$6 RETURNING id,revision,status`,
      [owner, id, slot.start, slot.finish, input.mode, professional],
    )
  ).rows[0]
}

async function changeStatus(db: PoolClient, scope: Scope, clock: () => Date, req: FastifyRequest) {
  const { id } = params.parse(req.params)
  const owner = scope.org
  const input = z.union([transition, declineRequest]).parse(req.body)
  if (scope.coordinator && input.status === 'completed')
    throw new BookingError('Acesso restrito.', undefined, 403)
  const item = await existing(db, scope, id, input.revision, clock())
  if (input.status === 'declined') {
    if (item.request_status !== 'pending') throw new BookingError(unavailable)
    return (
      await db.query(
        `UPDATE appointments SET request_status='declined',request_note=NULL,requested_at=NULL,revision=revision+1
      WHERE psychologist_id=$1 AND id=$2 AND professional_id=$3 RETURNING id,revision,status`,
        [owner, id, scope.professional],
      )
    ).rows[0]
  }
  if (input.status === 'completed' && item.ends_at > clock())
    throw new BookingError('A sessão só pode ser marcada como realizada após o término.')
  return (
    await db.query(
      `UPDATE appointments SET status=$3,revision=revision+1,request_status=NULL,requested_at=NULL,request_note=NULL
    WHERE psychologist_id=$1 AND id=$2 AND professional_id=$4 RETURNING id,revision,status`,
      [owner, id, input.status, scope.professional],
    )
  ).rows[0]
}

export async function appointmentRoutes(
  app: FastifyInstance,
  db: Pool,
  authorize: AuthorizeCare,
  clock: () => Date,
  zone: string,
) {
  const day = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const window = callWindow()
  function list(week: boolean) {
    return async (req: FastifyRequest, reply: FastifyReply) => {
      const scope = await authorize(req, reply)
      if (!scope) return
      const owner = scope.org
      const now = clock()
      const localZone = (
        await db.query('SELECT coalesce(calendar_zone,$2) AS zone FROM organizations WHERE id=$1', [
          owner,
          zone,
        ])
      ).rows[0].zone
      const { rows } = await db.query<Appointment>(
        `WITH agenda AS (
      SELECT CASE WHEN ap.status='scheduled' AND ap.ends_at>$3 THEN coalesce(
        slot_issue(av,ap.starts_at AT TIME ZONE $2,(extract(epoch FROM ap.ends_at-ap.starts_at)/60)::int,$2),
        CASE WHEN av.gap>0 AND EXISTS(SELECT FROM appointments other WHERE other.psychologist_id=ap.psychologist_id AND other.professional_id=ap.professional_id
          AND other.id<>ap.id AND other.status<>'cancelled' AND other.starts_at<ap.ends_at+make_interval(mins=>av.gap)
          AND other.ends_at>ap.starts_at-make_interval(mins=>av.gap)) THEN 'Intervalo insuficiente entre consultas.' END) END AS review,
       ap.id,p.name AS patient,ap.mode,ap.status,ap.revision,ap.request_status,${scope.coordinator ? '' : 'ap.request_note,'}
       CASE WHEN $8::boolean THEN ${callAccess} ELSE 'unavailable' END AS call_access,
       CASE WHEN NOT $8::boolean THEN 'none' WHEN ap.manual_meet_url IS NOT NULL THEN 'manual'
        WHEN e.state='ready' THEN 'ready'
        WHEN g.psychologist_id IS NOT NULL AND NOT (${connected}) THEN 'expired'
        ELSE COALESCE(e.state,'none') END AS conference,
       to_char(ap.requested_at AT TIME ZONE $2,'YYYY-MM-DD') AS requested_date,
       to_char(ap.requested_at AT TIME ZONE $2,'HH24:MI') AS requested_time,
       to_char(ap.starts_at AT TIME ZONE $2,'YYYY-MM-DD') AS date,
       to_char(ap.starts_at AT TIME ZONE $2,'HH24:MI') AS time,
       (extract(epoch FROM ap.ends_at-ap.starts_at)/60)::int AS duration,
       ap.ends_at<=$3::timestamptz AS ended,
       date_trunc('week',ap.starts_at AT TIME ZONE $2)=date_trunc('week',$3::timestamptz AT TIME ZONE $2) AS this_week
      FROM appointments ap JOIN patients p ON p.psychologist_id=ap.psychologist_id AND p.id=ap.patient_id
      LEFT JOIN availability av ON av.psychologist_id=ap.psychologist_id AND av.professional_id=ap.professional_id
      LEFT JOIN calendar_events e ON e.psychologist_id=ap.psychologist_id AND e.professional_id=ap.professional_id AND e.appointment_id=ap.id AND ${currentEvent}
      LEFT JOIN google_connections g ON g.psychologist_id=ap.psychologist_id AND g.professional_id=ap.professional_id
      WHERE ap.psychologist_id=$1 AND ap.professional_id=$7 AND (NOT $9::boolean OR (ap.status='scheduled' AND ap.ends_at>$3)))
     SELECT * FROM agenda WHERE NOT $6::boolean OR this_week ORDER BY date,time,id`,
        [owner, localZone, now, ...window, week, scope.professional, scope.self, scope.coordinator],
      )
      return {
        today: new Intl.DateTimeFormat('sv-SE', { timeZone: localZone }).format(now),
        zone: localZone,
        items: rows,
      }
    }
  }
  app.get(path, list(false))
  app.get(path + '/week', list(true))
  async function write(req: FastifyRequest, reply: FastifyReply) {
    const scope = await authorize(req, reply)
    if (!scope) return
    const owner = scope.org
    const client = await db.connect()
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
      // Todas as escritas de agenda obtêm o mesmo bloqueio por consultório.
      // O SELECT de conflito é uma instrução posterior e vê a reserva recém-confirmada.
      const lock = await client.query(
        'SELECT id FROM organizations WHERE id=$1 AND active FOR NO KEY UPDATE',
        [owner],
      )
      if (!lock.rowCount) throw new BookingError('Conta indisponível.', undefined, 403)
      await lockCare(client, scope, req)
      if (req.method === 'POST' && !(await mayCreate(client, owner, day.format(clock()), clock())))
        throw new BookingError('Regularize a assinatura para criar consultas.', undefined, 403)
      const result =
        req.method === 'PATCH'
          ? await changeStatus(client, scope, clock, req)
          : await reserve(client, scope, zone, clock, req)
      if (!result.unchanged && (req.method !== 'PATCH' || result.status === 'cancelled'))
        for (const item of result.occurrences ?? [result])
          await calendarChanged(client, owner, item.id, clock(), scope.professional)
      await client.query('COMMIT')
      return reply.code(req.method === 'POST' ? 201 : 200).send(result)
    } catch (error) {
      await client.query('ROLLBACK')
      if (!(error instanceof BookingError)) throw error
      return reply.code(error.status).send({
        message: error.field ? 'Revise os campos.' : error.message,
        fields: error.field ? { [error.field]: [error.message] } : undefined,
      })
    } finally {
      client.release()
    }
  }
  app.post(path, write)
  app.put(path + '/:id', write)
  app.patch(path + '/:id', write)
}
