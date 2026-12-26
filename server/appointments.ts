import { agendaPageInput, patientPageInput, pageCursor, readCursor, patientMatch } from './paging.ts'
import { mayAdmit, reviewMessage } from './verification.ts'
import { lockCare, revalidateCare, type AuthorizeCare, type Scope } from './care.ts'
import { assignedPatient } from './care-team.ts'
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
  type PatientChoice,
  type AgendaFilter,
} from '../contracts.ts'

const params = z.strictObject({ id: z.uuid() })
const path = '/api/appointments'
const unavailable = 'A consulta mudou. Atualize a agenda antes de continuar.'

const slotSearch = booking.pick({ date: true, repeat: true }).extend({
  duration: z.int().min(1).max(1440),
  appointment_id: z.uuid().optional(),
  patient_id: z.uuid().optional(),
  expected_zone: z.string().max(100),
  rules_version: z.int().nonnegative(),
})

// A prévia e a gravação consideram a agenda do profissional e as demais
// consultas da mesma ficha, sem expor qual profissional ocupa aquele horário.
const conflict = `EXISTS(SELECT FROM appointments ap WHERE ap.psychologist_id=$1
   AND ap.status<>'cancelled' AND ap.id IS DISTINCT FROM $9
   AND ((ap.professional_id=$2 AND ap.starts_at < start+make_interval(mins=>$8+a.gap)
         AND ap.ends_at > start-make_interval(mins=>a.gap))
     OR (ap.patient_id=$10 AND ap.starts_at < start+make_interval(mins=>$8)
         AND ap.ends_at > start)))`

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
    `SELECT status, revision, starts_at, ends_at, request_status,mode,patient_id FROM appointments ap
     WHERE psychologist_id=$1 AND id=$2 AND professional_id=$3 AND (NOT $4::boolean OR ends_at>$5)
       AND EXISTS (SELECT FROM patient_professionals care WHERE care.organization_id=ap.psychologist_id
         AND care.patient_id=ap.patient_id AND care.professional_id=ap.professional_id AND care.active)
     FOR UPDATE`,
    [scope.org, id, scope.professional, scope.coordinator, now],
  )
  if (!item) throw new BookingError('Consulta não encontrada.', undefined, 404)
  if (item.status !== 'scheduled' || item.revision !== revision) throw new BookingError(unavailable)
  return item
}

async function assertMovable(db: PoolClient, scope: Scope, id: string) {
  const protectedRecord = await db.query(
    'SELECT 1 FROM clinical_evolutions WHERE organization_id=$1 AND professional_id=$2 AND id=$3',
    [scope.org, scope.professional, id],
  )
  if (protectedRecord.rowCount) throw new BookingError('Esta consulta não pode ser alterada. Preserve o atendimento original.')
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
  if (id) await assertMovable(db, scope, id)
  if ('patient_id' in input) {
    const patient = await db.query(
      `SELECT FROM patients p WHERE p.psychologist_id=$1 AND p.id=$3 AND ${assignedPatient} FOR SHARE`,
      [owner, professional, input.patient_id],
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
   ${conflict} AS conflict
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
  if (input.status === 'cancelled') await assertMovable(db, scope, id)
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
  syntheticAdmission = false,
) {
  const day = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const window = callWindow()

  function agendaSql(scope: Scope, week: boolean, paged = false, pageWhere = '', pageReview = '', direction = 'ASC') {
    return `WITH agenda AS (
      SELECT CASE WHEN ap.status='scheduled' AND ap.ends_at>$3 THEN coalesce(
        slot_issue(av,ap.starts_at AT TIME ZONE $2,(extract(epoch FROM ap.ends_at-ap.starts_at)/60)::int,$2),
        CASE WHEN av.gap>0 AND EXISTS(SELECT FROM appointments other WHERE other.psychologist_id=ap.psychologist_id AND other.professional_id=ap.professional_id
          AND other.id<>ap.id AND other.status<>'cancelled' AND other.starts_at<ap.ends_at+make_interval(mins=>av.gap)
          AND other.ends_at>ap.starts_at-make_interval(mins=>av.gap)) THEN 'Intervalo insuficiente entre consultas.' END) END AS review,
       ${paged ? "ap.starts_at AS page_instant,to_char(ap.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS page_time," : ''}ap.id,ap.patient_id,p.name AS patient,ap.mode,ap.status,ap.revision,ap.request_status,${scope.coordinator ? '' : 'ap.request_note,'}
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
      WHERE ap.psychologist_id=$1 AND ap.professional_id=$7 AND (NOT $9::boolean OR (ap.status='scheduled' AND ap.ends_at>$3))
      AND (NOT $6::boolean OR (
        ap.starts_at >= (date_trunc('week',$3::timestamptz AT TIME ZONE $2) AT TIME ZONE $2)
          - CASE WHEN unique_local(date_trunc('week',$3::timestamptz AT TIME ZONE $2),$2)
            THEN interval '0' ELSE interval '36 hours' END
        AND ap.starts_at < ((date_trunc('week',$3::timestamptz AT TIME ZONE $2)+interval '7 days') AT TIME ZONE $2)
          + CASE WHEN unique_local(date_trunc('week',$3::timestamptz AT TIME ZONE $2)+interval '7 days',$2)
            THEN interval '0' ELSE interval '36 hours' END
      )) ${pageWhere})
     SELECT * FROM agenda WHERE (NOT $6::boolean OR this_week) ${pageReview}
     ${paged ? 'ORDER BY page_instant ' + direction + ',id ' + direction + ' LIMIT $14' : 'ORDER BY date,time,id' + (week ? '' : ' LIMIT 101')}`
  }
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
        agendaSql(scope, week),
        [owner, localZone, now, ...window, week, scope.professional, scope.self, scope.coordinator],
      )
      await revalidateCare(db, scope, req)
      if (!week && rows.length > 100)
        return reply.code(409).send({ message: 'A agenda possui mais de 100 consultas. Atualize a página para usar a lista paginada completa.' })
      return {
        today: new Intl.DateTimeFormat('sv-SE', { timeZone: localZone }).format(now),
        zone: localZone,
        items: rows,
      }
    }
  }
  app.get(path, list(false))
  app.get(path + '/week', list(true))

  app.post(path + '/page', async (req, reply) => {
    const scope = await authorize(req, reply, true)
    if (!scope) return
    const input = agendaPageInput.parse(req.body)
    if (scope.coordinator && (input.filter === 'completed' || input.filter === 'cancelled'))
      return reply.code(403).send({ message: 'Acesso restrito.' })
    const now = clock()
    const localZone = (await db.query('SELECT coalesce(calendar_zone,$2) AS zone FROM organizations WHERE id=$1', [scope.org, zone])).rows[0].zone as string
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: localZone }).format(now)
    const direction = ['today','upcoming'].includes(input.filter) ? 'ASC' : 'DESC'
    const compare = direction === 'ASC' ? '>' : '<'
    const dayStart = "date_trunc('day',$3::timestamptz AT TIME ZONE $2)"
    const nextDay = "(" + dayStart + " + interval '1 day')"
    // A faixa indexável conserva o predicado civil exato; em uma fronteira
    // ambígua ou inexistente ampliar somente essa borda e deixar o filtro civil decidir.
    const low = `(${dayStart} AT TIME ZONE $2) - CASE WHEN unique_local(${dayStart},$2) THEN interval '0' ELSE interval '36 hours' END`
    const high = `(${nextDay} AT TIME ZONE $2) + CASE WHEN unique_local(${nextDay},$2) THEN interval '0' ELSE interval '36 hours' END`
    const day = "(ap.starts_at AT TIME ZONE $2)::date"
    const local = "($3::timestamptz AT TIME ZONE $2)::date"
    const predicates: Record<AgendaFilter,string> = {
      today: `ap.status='scheduled' AND ap.starts_at >= ${low} AND ap.starts_at < ${high} AND ${day}=${local}`,
      upcoming: `ap.status='scheduled' AND ap.starts_at >= ((${nextDay}) AT TIME ZONE $2) - CASE WHEN unique_local(${nextDay},$2) THEN interval '0' ELSE interval '36 hours' END AND ${day}>${local}`,
      past: `ap.status='scheduled' AND ap.starts_at < ((${dayStart}) AT TIME ZONE $2) + CASE WHEN unique_local(${dayStart},$2) THEN interval '0' ELSE interval '36 hours' END AND ${day}<${local}`,
      completed: "ap.status='completed'",
      cancelled: "ap.status='cancelled'",
      requests: "ap.request_status='pending'",
      review: "ap.status='scheduled' AND ap.ends_at>$3",
    }
    const context = { purpose: 'agenda', org: scope.org, professional: scope.professional, role: scope.role, filter: input.filter, search: input.search, patient: input.patient_id ?? null, zone: localZone, day: today, limit: input.limit }
    let cursor: ReturnType<typeof readCursor>
    try { cursor = readCursor(req.cookies.psique!, context, input.cursor) }
    catch { return reply.code(400).send({ message: 'Cursor inválido ou desatualizado. Atualize a lista.' }) }
    if (cursor && !z.iso.datetime().safeParse(cursor.order).success)
      return reply.code(400).send({ message: 'Cursor inválido. Atualize a lista.' })
    const conditions = `AND ${predicates[input.filter]}
      AND ($10::uuid IS NULL OR ap.patient_id=$10)
      AND ($10::uuid IS NOT NULL OR $11::text='' OR ${patientMatch('$11::text')})
      AND ($12::timestamptz IS NULL OR (ap.starts_at,ap.id) ${compare} ($12::timestamptz,$13::uuid))`
    const { rows } = await db.query<Appointment & { page_time: string; page_instant: Date }>(
      agendaSql(scope,false,true,conditions,input.filter === 'review' ? 'AND review IS NOT NULL' : '',direction),
      [scope.org,localZone,now,...window,false,scope.professional,scope.self,scope.coordinator,input.patient_id ?? null,input.search,cursor?.order ?? null,cursor?.id ?? null,input.limit+1],
    )
    await revalidateCare(db,scope,req)
    const items=rows.slice(0,input.limit)
    const last=items.at(-1)
    return { today, zone: localZone, items: items.map(({page_time,page_instant,...item})=>item),
      next_cursor: last && rows.length>input.limit ? pageCursor(req.cookies.psique!,context,{order:last.page_time,id:last.id}) : null }
  })
  app.post(path + '/patients/page', async (req, reply) => {
    const scope = await authorize(req,reply,true)
    if(!scope) return
    const input=patientPageInput.parse(req.body)
    const context={purpose:'patients',org:scope.org,professional:scope.professional,role:scope.role,search:input.search,active:input.active_only,limit:input.limit}
    let cursor: ReturnType<typeof readCursor>
    try { cursor=readCursor(req.cookies.psique!,context,input.cursor) }
    catch { return reply.code(400).send({message:'Cursor inválido. Atualize a busca.'}) }
    const {rows}=await db.query<PatientChoice>(
      `SELECT p.id,p.name,p.email FROM patients p WHERE p.psychologist_id=$1 AND ${assignedPatient}
       AND (NOT $3::boolean OR p.portal_password IS NOT NULL)
       AND ($4::text='' OR ${patientMatch('$4::text')})
       AND ($5::text IS NULL OR (p.name COLLATE "C",p.id)>($5::text COLLATE "C",$6::uuid))
       ORDER BY p.name COLLATE "C",p.id LIMIT $7`,
       [scope.org,scope.professional,input.active_only,input.search,cursor?.order ?? null,cursor?.id ?? null,input.limit+1],
    )
    await revalidateCare(db,scope,req)
    const items=rows.slice(0,input.limit)
    const last=items.at(-1)
    return {items,next_cursor:last&&rows.length>input.limit ? pageCursor(req.cookies.psique!,context,{order:last.name,id:last.id}) : null}
  })
  app.get(path + '/patients', async (req, reply) => {
    const scope = await authorize(req, reply)
    if (!scope) return
    const { rows } = await db.query(
      `SELECT id,name,email FROM patients p WHERE p.psychologist_id=$1 AND ${assignedPatient}
       ORDER BY name,id LIMIT 101`,
      [scope.org, scope.professional],
    )
    await revalidateCare(db, scope, req)
    if(rows.length>100)return reply.code(409).send({message:'Atualize a página para buscar na lista completa de pacientes.'})
    return rows
  })
  app.post(path + '/slots', async (req, reply) => {
    const scope = await authorize(req, reply)
    if (!scope) return
    const input = slotSearch.parse(req.body)
    if (input.patient_id && (input.appointment_id || !(await db.query(
      `SELECT FROM patients p WHERE p.psychologist_id=$1 AND p.id=$3 AND ${assignedPatient}`,
      [scope.org,scope.professional,input.patient_id],
    )).rowCount)) return reply.code(400).send({message:'Escolha um paciente da agenda.'})
    const now = clock()
    const {
      rows: [policy],
    } = await db.query(
      `SELECT a.rules_version,coalesce(o.calendar_zone,$3) AS zone,
          ap.id AS original_id,ap.patient_id,
          CASE WHEN ap.request_status='pending' THEN ap.starts_at END AS pending_start
       FROM availability a JOIN organizations o ON o.id=a.psychologist_id
       LEFT JOIN appointments ap ON ap.id=$4 AND ap.psychologist_id=a.psychologist_id
         AND ap.professional_id=a.professional_id AND ap.status='scheduled'
         AND (NOT $5::boolean OR ap.ends_at>$6)
         AND EXISTS (SELECT FROM patient_professionals care WHERE care.organization_id=ap.psychologist_id
           AND care.patient_id=ap.patient_id AND care.professional_id=ap.professional_id AND care.active)
       WHERE a.psychologist_id=$1 AND a.professional_id=$2`,
      [scope.org, scope.professional, zone, input.appointment_id ?? null, scope.coordinator, now],
    )
    await revalidateCare(db, scope, req)
    if (
      !policy ||
      input.expected_zone !== policy.zone ||
      input.rules_version !== policy.rules_version
    )
      return reply.code(409).send({ message: 'A disponibilidade mudou. Atualize a página.' })
    if (input.appointment_id && !policy.original_id)
      return reply.code(409).send({ message: unavailable })

    // Sugestões por turno e logo após reservas avulsas. Para séries, o mesmo
    // horário civil precisa estar livre em todas as datas, inclusive nas exceções.
    const { rows } = await db.query<{ date: string; time: string }>(
      `WITH days AS (
        SELECT date_trunc('week',$3::date::timestamp)::date+n AS day FROM generate_series(0,6) n
      ), occurrences AS (
        SELECT day,day+n*$4::int*7 AS session_day FROM days CROSS JOIN generate_series(0,$6::int-1) n
      ), windows AS (
        SELECT day,session_day,day+(w->>'start')::time AS first,day+(w->>'end')::time AS last,
          make_interval(mins=>$8+a.gap) AS step
        FROM occurrences CROSS JOIN availability a CROSS JOIN LATERAL jsonb_array_elements(coalesce(
          (SELECT x->'windows' FROM jsonb_array_elements(a.exceptions) x
            WHERE session_day BETWEEN (x->>'from')::date AND (x->>'to')::date),
          a.weekly->(extract(isodow FROM day)::int::text),'[]')) w
        WHERE a.psychologist_id=$1 AND a.professional_id=$2
      ), candidates AS (
        SELECT unnest(ARRAY(SELECT generate_series(first,last-step,greatest(step,interval '10 minutes')))) AS base
        FROM windows WHERE day=session_day
        UNION
        SELECT first FROM windows WHERE day<>session_day
        UNION
        SELECT day + ((b.ends_at AT TIME ZONE $7)::time) + make_interval(mins=>a.gap)
        FROM appointments b JOIN availability a USING(psychologist_id,professional_id)
        JOIN occurrences ON (b.ends_at AT TIME ZONE $7)::date=session_day
        WHERE b.psychologist_id=$1 AND b.professional_id=$2 AND b.status<>'cancelled'
          AND b.id IS DISTINCT FROM $9
          AND (b.ends_at AT TIME ZONE $7)::time + make_interval(mins=>a.gap) >= (b.ends_at AT TIME ZONE $7)::time
        UNION
        SELECT date_trunc('minute',$5::timestamptz AT TIME ZONE $7)+interval '1 minute'
        WHERE ($5::timestamptz AT TIME ZONE $7)::date IN (SELECT day FROM days)
      )
      SELECT to_char(base,'YYYY-MM-DD') AS date,to_char(base,'HH24:MI') AS time
      FROM candidates CROSS JOIN availability a
      WHERE a.psychologist_id=$1 AND a.professional_id=$2
        AND (base AT TIME ZONE $7)>$5 AND (base AT TIME ZONE $7) IS DISTINCT FROM $11::timestamptz
        AND NOT EXISTS (
          SELECT FROM generate_series(0,$6::int-1) n
          CROSS JOIN LATERAL (SELECT base+n*$4::int*interval '7 days' AS wall) d
          CROSS JOIN LATERAL (SELECT wall AT TIME ZONE $7 AS start) i
          WHERE slot_issue(a,wall,$8,$7) IS NOT NULL OR ${conflict}
        )
      ORDER BY base`,
      [
        scope.org,
        scope.professional,
        input.date,
        input.repeat?.weeks ?? 1,
        now,
        input.repeat?.count ?? 1,
        policy.zone,
        input.duration,
        policy.original_id,
        policy.patient_id ?? input.patient_id ?? null,
        policy.pending_start,
      ],
    )
    await revalidateCare(db, scope, req)
    return rows
  })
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
      if(req.method==='POST' && !(await mayAdmit(client,owner,scope.professional,syntheticAdmission)))throw new BookingError(reviewMessage,undefined,403)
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
      if (error && typeof error === 'object' && 'code' in error && error.code === '23P01' &&
          'constraint' in error && (error.constraint === 'appointment_no_overlap' || error.constraint === 'appointment_patient_no_overlap'))
        return reply.code(409).send({ message: 'Revise os campos.', code:'slot_conflict', fields: { time: ['O horário coincide com outra consulta.'] } })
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
