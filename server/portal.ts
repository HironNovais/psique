import type { Mail } from './mail.ts'
import { statement } from './charges.ts'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { callWindow, callAccess, callJoin, callUrl } from './calendar.ts'
import { meetLink } from './google.ts'
import { z } from 'zod'
import { sessionRequest } from '../contracts.ts'
import { accessRoutes, portalToken, viewer } from './portal-access.ts'
import type { AuthorizeCare } from './care.ts'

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
    SELECT coalesce(v.calendar_zone,$2) AS zone,v.name,v.email,v.frequency,v.professional,v.professional_active,v.crp,${mail.simulation ? statement : "'[]'::json AS charges"},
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
      [portalToken(req), zone, clock(), before, after],
    )
    if (!data) return reply.code(401).send(expired)
    return { ...data, simulation: mail.simulation }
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
