import type { Mail } from './mail.ts'
import { portalBrand } from './preferences.ts'
import { statement } from './charges.ts'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { callWindow, callAccess, callJoin, callUrl } from './calendar.ts'
import { meetLink } from './google.ts'
import { z } from 'zod'
import { sessionRequest } from '../contracts.ts'
import { accessRoutes, portalToken, viewer } from './portal-access.ts'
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
      `WITH v AS (${viewer})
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
    } = await db.query(viewer, [token])
    if (!session) return reply.code(401).send(expired)
    const today = new Intl.DateTimeFormat('sv-SE', {
      timeZone: session.calendar_zone ?? zone,
    }).format(clock())
    const patch = await registrationPatch(input, today, true)
    const record = await transaction(db, async (tx) => {
      const {
        rows: [who],
      } = await tx.query(viewer + ' FOR SHARE OF a,s FOR UPDATE OF p', [token])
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
      SELECT ${callUrl} AS url FROM viewer v
      JOIN appointments ap ON ap.psychologist_id=v.psychologist_id AND ap.patient_id=v.id
      ${callJoin}
      WHERE ap.id=$2 AND (${callAccess})='open'`,
      [portalToken(req), id, clock(), before, after],
    )
    const link = meetLink.safeParse(row?.url)
    if (!link.success)
      return reply
        .code(404)
        .send({ message: 'Chamada indisponível. Volte ao portal e confira a sessão.' })
    return reply.redirect(link.data, 302)
  })
  app.get('/api/portal/me', async (req, reply) => {
    z.strictObject({}).parse(req.query)
    const {
      rows: [data],
    } = await db.query(
      `WITH viewer AS (${viewer})
    SELECT ${portalBrand} AS appearance,
    coalesce((SELECT minutes FROM office_preferences WHERE organization_id=v.psychologist_id),$6::integer) AS reminder_minutes,
    coalesce((SELECT reminders FROM office_preferences WHERE organization_id=v.psychologist_id),true) AS office_reminders,
    coalesce((SELECT reminders FROM patient_preferences WHERE psychologist_id=v.psychologist_id AND patient_id=v.id),true) AS reminders,
    coalesce(v.calendar_zone,$2) AS zone,v.name,v.email,v.frequency,v.professional,v.professional_active,v.crp,${statement(mail.simulation, mail.receiverMode)},
      to_char($3::timestamptz AT TIME ZONE coalesce(v.calendar_zone,$2),'YYYY-MM-DD') AS today,
      ARRAY(SELECT row_to_json(item) FROM (
        SELECT ap.id,mode,status,revision,request_status,${callAccess} AS call_access,
          to_char(starts_at AT TIME ZONE coalesce(v.calendar_zone,$2),'YYYY-MM-DD') AS date,
          to_char(starts_at AT TIME ZONE coalesce(v.calendar_zone,$2),'HH24:MI') AS time,
          to_char(ends_at AT TIME ZONE coalesce(v.calendar_zone,$2),'HH24:MI') AS end_time,
          to_char(requested_at AT TIME ZONE coalesce(v.calendar_zone,$2),'YYYY-MM-DD') AS requested_date,
          to_char(requested_at AT TIME ZONE coalesce(v.calendar_zone,$2),'HH24:MI') AS requested_time,
          (extract(epoch FROM ends_at-starts_at)/60)::int AS duration,
          starts_at<=$3 AS started,ends_at<=$3 AS ended
        FROM appointments ap ${callJoin} WHERE ap.psychologist_id=v.psychologist_id AND ap.patient_id=v.id
        ORDER BY starts_at,ap.id) item) AS items FROM viewer v`,
      [portalToken(req), zone, clock(), before, after, mail.minutes],
    )
    if (!data) return reply.code(401).send(expired)
    return { ...data, simulation: mail.simulation }
  })
  app.put('/api/portal/reminders', async (req, reply) => {
    z.strictObject({}).parse(req.query)
    const { reminders } = z.strictObject({ reminders: z.boolean() }).parse(req.body)
    const saved = await db.query(
      `WITH viewer AS (${viewer} FOR SHARE OF a,s FOR UPDATE OF p)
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
   proposed AS (SELECT $3::date+$4::time AS wall,coalesce((SELECT calendar_zone FROM viewer),$5) AS tz),
   slot AS (SELECT wall AT TIME ZONE tz AS instant,unique_local(wall,tz) AND tz=$9 AS valid FROM proposed),
   changed AS (
     UPDATE appointments ap SET request_status='pending',requested_at=slot.instant,request_note=$6,revision=revision+1
     FROM viewer v,slot WHERE v.professional_active AND ap.psychologist_id=v.psychologist_id AND ap.patient_id=v.id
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
