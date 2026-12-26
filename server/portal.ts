import type { Mail } from './mail.ts'
import { portalBrand } from './preferences.ts'
import { publicClinicSlug, publicProfessional } from './directory.ts'
import { chargeJoins, portalChargeFields, portalChargeState, portalChargeWhere } from './charges.ts'
import { pageCursor, readCursor } from './paging.ts'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { callWindow, callJoin, portalCalls } from './calendar.ts'
import { meetLink } from './google.ts'
import { z } from 'zod'
import { sessionRequest, portalSessionFilters, type PortalSession, type Charge } from '../contracts.ts'
import { accessRoutes, portalToken, viewer, officeViewer, personalSession } from './portal-access.ts'
import type { AuthorizeCare } from './care.ts'
import { personalRecord, recordOptions, registrationPatch, staleRecord } from './patient-record.ts'
import { transaction } from './owner-access.ts'

const expired = { message: 'Entre novamente no portal.' }
export async function portalRoutes(
  app: FastifyInstance,
  db: Pool,
  mail: Mail,
  clock: () => Date,
  zone: string,
  owner: AuthorizeCare,
) {
  await accessRoutes(app, db, mail, owner)
  app.get('/api/portal/profile', async (req, reply) => {
    z.strictObject({}).parse(req.query)
    const {
      rows: [record],
    } = await db.query(
      `WITH v AS (${officeViewer(req)})
       SELECT v.name,v.email,v.frequency,registration_public(p.registration,false) AS registration,p.registration?'cpf' AS cpf_locked,p.profile_revision FROM v
       JOIN patients p ON p.psychologist_id=v.psychologist_id AND p.id=v.id`,
      [portalToken(req)],
    )
    return record ?? reply.code(401).send(expired)
  })
  app.put('/api/portal/profile', recordOptions, async (req, reply) => {
    z.strictObject({}).parse(req.query)
    const input = personalRecord.parse(req.body)
    const token = portalToken(req)
    const {
      rows: [session],
    } = await db.query(officeViewer(req), [token])
    if (!session) return reply.code(401).send(expired)
    const today = new Intl.DateTimeFormat('sv-SE', {
      timeZone: session.calendar_zone ?? zone,
    }).format(clock())
    const patch = await registrationPatch(input, today, true)
    const record = await transaction(db, async (tx) => {
      const {
        rows: [who],
      } = await tx.query(officeViewer(req) + ' FOR SHARE OF a,s FOR UPDATE OF p', [token])
      if (!who) return null
      const {
        rows: [saved],
      } = await tx.query(
        `UPDATE patients SET name=$3, registration=registration_merge(registration,$4::jsonb)
         WHERE psychologist_id=$1 AND id=$2 AND profile_revision=$5
         RETURNING name,email,frequency,registration_public(registration,false) AS registration,registration?'cpf' AS cpf_locked,profile_revision`,
        [who.psychologist_id, who.id, input.name, patch, input.profile_revision],
      )
      return saved ?? 'stale'
    })
    if (!record) return reply.code(401).send(expired)
    if (record === 'stale') return reply.code(409).send(staleRecord)
    return record
  })
  const [before, after] = callWindow()
  app.get('/api/portal/appointments/:id/call', async (req, reply) => {
    z.strictObject({}).parse(req.query)
    const { id } = z.strictObject({ id: z.uuid() }).parse(req.params)
    const {
      rows: [row],
    } = await db.query(
      `WITH viewer AS (${viewer})
      SELECT ${portalCalls.url} AS url FROM viewer v
      JOIN appointments ap ON ap.psychologist_id=v.psychologist_id AND ap.patient_id=v.id
      ${callJoin}
      WHERE ap.id=$2 AND (${portalCalls.access})='open'`,
      [portalToken(req), id, clock(), before, after],
    )
    const link = meetLink.safeParse(row?.url)
    if (!link.success)
      return reply
        .code(404)
        .send({ message: 'Chamada indisponível. Volte ao portal e confira a sessão.' })
    return reply.redirect(link.data, 302)
  })
  const origin = `v.psychologist_id AS office_id,v.office_name,ap.professional_id,
    (SELECT display_name FROM professional_profiles WHERE organization_id=ap.psychologist_id AND account_id=ap.professional_id) AS professional,
    EXISTS(SELECT 1 FROM memberships staff JOIN accounts act ON act.id=staff.account_id
     WHERE staff.organization_id=ap.psychologist_id AND staff.account_id=ap.professional_id AND staff.active AND act.active AND staff.role IN ('owner','professional')) AS professional_active,
    coalesce(v.calendar_zone,$2) AS zone`
  const sessionFields = `${origin},ap.id,mode,status,revision,request_status,${portalCalls.access} AS call_access,
          to_char(starts_at AT TIME ZONE coalesce(v.calendar_zone,$2),'YYYY-MM-DD') AS date,
          to_char(starts_at AT TIME ZONE coalesce(v.calendar_zone,$2),'HH24:MI') AS time,
          to_char(ends_at AT TIME ZONE coalesce(v.calendar_zone,$2),'HH24:MI') AS end_time,
          to_char(requested_at AT TIME ZONE coalesce(v.calendar_zone,$2),'YYYY-MM-DD') AS requested_date,
          to_char(requested_at AT TIME ZONE coalesce(v.calendar_zone,$2),'HH24:MI') AS requested_time,
          (extract(epoch FROM ends_at-starts_at)/60)::int AS duration,
          starts_at<=$3 AS started,ends_at<=$3 AS ended, to_char(ap.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS page_time`
  const identity = `SELECT ${portalBrand} AS appearance,
    coalesce((SELECT minutes FROM office_preferences WHERE organization_id=v.psychologist_id),$6::integer) AS reminder_minutes,
    coalesce((SELECT reminders FROM office_preferences WHERE organization_id=v.psychologist_id),true) AS office_reminders,
    coalesce((SELECT reminders FROM patient_preferences WHERE psychologist_id=v.psychologist_id AND patient_id=v.id),true) AS reminders,
    coalesce(v.calendar_zone,$2) AS zone,v.name,v.email,v.frequency,v.professional,v.professional_active,v.crp,
      to_char($3::timestamptz AT TIME ZONE coalesce(v.calendar_zone,$2),'YYYY-MM-DD') AS today`
  const offices = `${identity},v.psychologist_id AS office_id,v.office_name,v.professional_id,
    ${publicClinicSlug('v.psychologist_id', '($3::timestamptz AT TIME ZONE $2)::date', '$3')} AS clinic_slug,
    ARRAY(SELECT jsonb_build_object('professional_id',h.professional_id,'name',h.display_name,'crp',h.crp,
     'last_date',to_char(h.last_at AT TIME ZONE coalesce(v.calendar_zone,$2),'YYYY-MM-DD'),'completed',h.completed,
     'slug',profile.public_profile->>'slug','photo',profile.public_profile->>'photo')
     FROM (SELECT ap.professional_id,pr.display_name,pr.crp,max(ap.starts_at) last_at,count(*) completed
           FROM appointments ap JOIN professional_profiles pr ON pr.organization_id=ap.psychologist_id AND pr.account_id=ap.professional_id
           WHERE ap.psychologist_id=v.psychologist_id AND ap.patient_id=v.id AND ap.status='completed'
           GROUP BY ap.professional_id,pr.display_name,pr.crp) h
     CROSS JOIN LATERAL (SELECT ${publicProfessional('v.psychologist_id', 'h.professional_id', '($3::timestamptz AT TIME ZONE $2)::date', '$3')} AS public_profile) profile
     ORDER BY h.last_at DESC,h.professional_id) AS professionals
    FROM viewer v`
  const args = (req: Parameters<typeof portalToken>[0]) => [
    portalToken(req),
    zone,
    clock(),
    before,
    after,
    mail.minutes,
  ]
  const pageInput = z.strictObject({
    limit: z.int().min(1).max(100).default(50),
    cursor: z.string().max(1024).optional(),
  })
  const category = `CASE WHEN ap.status='completed' THEN 'completed' WHEN ap.status='cancelled' THEN 'cancelled' WHEN ap.ends_at<=$3 THEN 'previous' ELSE 'upcoming' END`
  app.get('/api/portal/summary', async (req, reply) => {
    z.strictObject({}).parse(req.query)
    const {
      rows: [data],
    } = await db.query(
      `WITH viewer AS (${viewer}), offices AS (${offices}), sessions AS (
       SELECT ${sessionFields},${category} AS category FROM viewer v JOIN appointments ap ON ap.psychologist_id=v.psychologist_id AND ap.patient_id=v.id ${callJoin}
      ), next AS (
       SELECT * FROM sessions s WHERE category='upcoming' OR call_access='open'
       ORDER BY CASE WHEN category='upcoming' AND (started OR call_access='open') THEN 0 WHEN call_access='open' THEN 1 ELSE 2 END,page_time,id LIMIT 1
      ), activity AS (
       SELECT * FROM sessions s WHERE NOT EXISTS(SELECT FROM next n WHERE n.id=s.id)
       ORDER BY CASE WHEN category='upcoming' THEN 0 ELSE 1 END,
         CASE WHEN category='upcoming' THEN page_time END ASC,CASE WHEN category='upcoming' THEN id END ASC,
         CASE WHEN category<>'upcoming' THEN page_time END DESC,CASE WHEN category<>'upcoming' THEN id END DESC LIMIT 3
      ), balance AS (
       SELECT ${portalChargeState(mail.receiverMode)} AS state,c.cents,c.source
       FROM viewer v JOIN patient_charges c ON c.psychologist_id=v.psychologist_id AND c.patient_id=v.id ${chargeJoins}
       WHERE ${portalChargeWhere(mail.simulation)}
      )
      SELECT chosen.*,ARRAY(SELECT row_to_json(o) FROM offices o ORDER BY o.office_name,o.office_id) AS offices,
      (SELECT to_jsonb(n)-'page_time'-'category' FROM next n) AS next,
      ARRAY(SELECT to_jsonb(a)-'page_time'-'category' FROM activity a) AS activity,
      (SELECT json_build_object('upcoming',count(*) FILTER(WHERE category='upcoming'),'completed',count(*) FILTER(WHERE category='completed'),'cancelled',count(*) FILTER(WHERE category='cancelled'),'previous',count(*) FILTER(WHERE category='previous')) FROM sessions) AS counts,
      (SELECT json_build_object('outstanding',count(*) FILTER(WHERE state IN ('open','late')),'cents',coalesce(sum(cents) FILTER(WHERE state IN ('open','late')),0),'late',count(*) FILTER(WHERE state='late'),'reviewing',coalesce(bool_or(state IN ('review','confirming','stopping','dispute')),false),'total',count(*),'asaas',coalesce(bool_or(source='asaas'),false)) FROM balance) AS finance
      FROM offices chosen ORDER BY chosen.office_name,chosen.office_id LIMIT 1`,
      args(req),
    )
    if (!data) {
      const {
        rows: [account],
      } = await db.query(personalSession, [portalToken(req)])
      if (!account || account.linked_at_login) return reply.code(401).send(expired)
      return {
        email: account.email,
        name: account.email.split('@')[0],
        offices: [],
        office_name: '',
        professional: '',
        professional_active: false,
        crp: null,
        appearance: null,
        frequency: 'single',
        zone,
        today: new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(clock()),
        simulation: mail.simulation,
        next: null,
        activity: [],
        counts: { upcoming: 0, completed: 0, cancelled: 0, previous: 0 },
        finance: { outstanding: 0, cents: 0, late: 0, reviewing: false, total: 0, asaas: false },
      }
    }
    return { ...data, simulation: mail.simulation }
  })
  app.post('/api/portal/sessions/page', async (req, reply) => {
    z.strictObject({}).parse(req.query)
    const input = pageInput
      .extend({
        filter: z.enum(portalSessionFilters),
        office_id: z.uuid().optional(),
        professional_id: z.uuid().optional(),
      })
      .refine((i) => i.filter === 'completed' || (!i.office_id && !i.professional_id))
      .parse(req.body)
    const token = portalToken(req),
      context = {
        purpose: 'portal-sessions',
        filter: input.filter,
        limit: input.limit,
        office: input.office_id ?? null,
        professional: input.professional_id ?? null,
      }
    const cursor = readCursor(token, context, input.cursor)
    if (cursor && !z.iso.datetime().safeParse(cursor.order).success)
      return reply.code(400).send({ message: 'Cursor inválido.' })
    const op = input.filter === 'upcoming' ? '>' : '<',
      direction = input.filter === 'upcoming' ? 'ASC' : 'DESC'
    const {
      rows: [data],
    } = await db.query<{ total: number; items: (PortalSession & { page_time: string })[] }>(
      `WITH viewer AS (${viewer}), matching AS (
     SELECT ap.* FROM viewer v JOIN appointments ap ON ap.psychologist_id=v.psychologist_id AND ap.patient_id=v.id WHERE (${category})=$6 AND ($10::uuid IS NULL OR ap.psychologist_id=$10) AND ($11::uuid IS NULL OR ap.professional_id=$11)
    ), page AS (
      SELECT ${sessionFields} FROM viewer v JOIN matching ap ON ap.psychologist_id=v.psychologist_id AND ap.patient_id=v.id ${callJoin}
      WHERE ($7::timestamptz IS NULL OR (ap.starts_at,ap.id)${op}($7::timestamptz,$8::uuid))
      ORDER BY ap.starts_at ${direction},ap.id ${direction} LIMIT $9
    ) SELECT (SELECT count(*)::int FROM matching) AS total,
     ARRAY(SELECT row_to_json(p) FROM page p) AS items WHERE EXISTS (SELECT 1 FROM viewer)`,
      [
        ...args(req).slice(0, 5),
        input.filter,
        cursor?.order ?? null,
        cursor?.id ?? null,
        input.limit + 1,
        input.office_id ?? null,
        input.professional_id ?? null,
      ],
    )
    if (!data) {
      const {
        rows: [account],
      } = await db.query(personalSession, [token])
      if (account && !account.linked_at_login)
        return { total: 0, matching: 0, items: [], next_cursor: null }
      return reply.code(401).send(expired)
    }
    const rows = data.items.slice(0, input.limit),
      last = rows.at(-1)
    return {
      total: data.total,
      matching: data.total,
      items: rows.map(({ page_time, ...item }) => item),
      next_cursor:
        last && data.items.length > input.limit
          ? pageCursor(token, context, { id: last.id, order: last.page_time })
          : null,
    }
  })
  app.post('/api/portal/statement/page', async (req, reply) => {
    z.strictObject({}).parse(req.query)
    const input = pageInput.parse(req.body)
    const token = portalToken(req),
      context = {
        purpose: 'portal-statement',
        limit: input.limit,
        environment: mail.receiverMode,
        simulation: mail.simulation,
      }
    const cursor = readCursor(token, context, input.cursor)
    if (cursor && !z.iso.date().safeParse(cursor.order).success)
      return reply.code(400).send({ message: 'Cursor inválido.' })
    const {
      rows: [data],
    } = await db.query<{ total: number; items: Charge[] }>(
      `WITH viewer AS (${viewer}), matching AS (
      SELECT c.id,c.due FROM viewer v JOIN patient_charges c ON c.psychologist_id=v.psychologist_id AND c.patient_id=v.id WHERE ${portalChargeWhere(mail.simulation)}
    ), page AS (
      SELECT ${origin},${portalChargeFields(mail.receiverMode)} FROM viewer v JOIN patient_charges c ON c.psychologist_id=v.psychologist_id AND c.patient_id=v.id ${chargeJoins}
      WHERE c.id IN(SELECT id FROM matching) AND ($4::date IS NULL OR c.due<$4::date OR (c.due=$4::date AND c.id>$5::uuid))
      ORDER BY c.due DESC,c.id LIMIT $6
    ) SELECT (SELECT count(*)::int FROM matching) AS total,ARRAY(SELECT row_to_json(p) FROM page p) AS items WHERE EXISTS (SELECT 1 FROM viewer)`,
      [token, zone, clock(), cursor?.order ?? null, cursor?.id ?? null, input.limit + 1],
    )
    if (!data) {
      const {
        rows: [account],
      } = await db.query(personalSession, [token])
      if (account && !account.linked_at_login)
        return { total: 0, matching: 0, items: [], next_cursor: null }
      return reply.code(401).send(expired)
    }
    const items = data.items.slice(0, input.limit),
      last = items.at(-1)
    return {
      total: data.total,
      matching: data.total,
      items,
      next_cursor:
        last && data.items.length > input.limit
          ? pageCursor(token, context, { id: last.id, order: last.due })
          : null,
    }
  })
  app.get('/api/portal/me', async (req, reply) => {
    z.strictObject({}).parse(req.query)
    const {
      rows: [data],
    } = await db.query(
      `WITH viewer AS (${viewer})
    ${identity},
      ARRAY(SELECT row_to_json(item) FROM (
        SELECT ${origin},${portalChargeFields(mail.receiverMode)} FROM viewer v JOIN patient_charges c ON c.psychologist_id=v.psychologist_id AND c.patient_id=v.id ${chargeJoins}
        WHERE ${portalChargeWhere(mail.simulation)} ORDER BY c.due DESC,c.id LIMIT 101) item) AS charges,
      ARRAY(SELECT to_jsonb(item)-'page_time' FROM (
        SELECT ${sessionFields} FROM viewer v JOIN appointments ap ON ap.psychologist_id=v.psychologist_id AND ap.patient_id=v.id ${callJoin}
        ORDER BY ap.starts_at,ap.id LIMIT 101) item) AS items FROM viewer v ORDER BY v.office_name,v.psychologist_id LIMIT 1`,
      [portalToken(req), zone, clock(), before, after, mail.minutes],
    )
    if (!data) return reply.code(401).send(expired)
    if (data.items.length > 100 || data.charges.length > 100)
      return reply.code(409).send({ message: 'Use a consulta paginada no portal atualizado.' })
    return { ...data, simulation: mail.simulation }
  })
  app.put('/api/portal/reminders', async (req, reply) => {
    z.strictObject({}).parse(req.query)
    const { reminders } = z.strictObject({ reminders: z.boolean() }).parse(req.body)
    const saved = await db.query(
      `WITH viewer AS (${officeViewer(req)} FOR SHARE OF a,s FOR UPDATE OF p)
      INSERT INTO patient_preferences(psychologist_id,patient_id,reminders)
      SELECT psychologist_id,id,$2 FROM viewer
      ON CONFLICT(psychologist_id,patient_id) DO UPDATE SET reminders=$2`,
      [portalToken(req), reminders],
    )
    if (!saved.rowCount) return reply.code(401).send(expired)
    return { reminders }
  })
  app.post('/api/portal/appointments/:id/request', async (req, reply) => {
    z.strictObject({}).parse(req.query)
    const { id } = z.strictObject({ id: z.uuid() }).parse(req.params)
    const input = sessionRequest.parse(req.body)
    // A sugestão não reserva o horário. Só o PUT profissional valida e efetiva a mudança.
    const {
      rows: [result],
    } = await db.query(
      `WITH viewer AS (${viewer} FOR SHARE OF a,p,s,m,actor),
   proposed AS (SELECT $3::date+$4::time AS wall,coalesce((SELECT v.calendar_zone FROM viewer v JOIN appointments ap ON ap.psychologist_id=v.psychologist_id AND ap.patient_id=v.id WHERE ap.id=$2),$5) AS tz),
   slot AS (SELECT wall AT TIME ZONE tz AS instant,unique_local(wall,tz) AND tz=$9 AS valid FROM proposed),
   changed AS (
     UPDATE appointments ap SET request_status='pending',requested_at=slot.instant,request_note=$6,revision=revision+1
     FROM viewer v,slot WHERE EXISTS (SELECT 1 FROM memberships member JOIN accounts actor ON actor.id=member.account_id
        WHERE member.organization_id=ap.psychologist_id AND member.account_id=ap.professional_id AND member.active AND actor.active AND member.role IN ('owner','professional') FOR SHARE OF member,actor)
     AND ap.psychologist_id=v.psychologist_id AND ap.patient_id=v.id
     AND ap.id=$2 AND ap.revision=$7 AND ap.status='scheduled' AND ap.starts_at>$8::timestamptz
     AND ap.request_status IS DISTINCT FROM 'pending' AND ap.starts_at<>slot.instant
     AND slot.instant>$8 AND slot.valid RETURNING ap.id)
   SELECT EXISTS(SELECT FROM viewer) AS authenticated,EXISTS(SELECT FROM changed) AS sent,
    slot.instant>$8 AND slot.valid AS valid FROM slot`,
      [
        portalToken(req),
        id,
        input.date,
        input.time,
        zone,
        input.note || null,
        input.revision,
        clock(),
        input.expected_zone ?? zone,
      ],
    )
    if (!result.authenticated) return reply.code(401).send(expired)
    if (!result.valid)
      return reply.code(400).send({
        message: 'Revise os campos.',
        fields: { date: ['Escolha uma data e um horário futuros válidos.'] },
      })
    if (!result.sent)
      return reply.code(409).send({
        message:
          'Escolha um horário diferente para uma sessão futura sem pedido pendente. Atualize a página se necessário.',
      })
    return { requested: true }
  })
}
