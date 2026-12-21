import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { callWindow, callAccess, callJoin, callUrl } from './calendar.ts'
import { meetLink } from './google.ts'
import { z } from 'zod'
import { sessionRequest } from '../contracts.ts'
import { accessRoutes, portalToken, type Owner } from './portal-access.ts'

// O escopo das consultas vem exclusivamente da sessão, inclusive nas mutações.
const viewer = `SELECT p.id,p.psychologist_id,p.name,p.email,p.frequency,a.name AS professional,a.crp
  FROM patient_sessions s JOIN patients p ON p.id=s.patient_id AND p.psychologist_id=s.psychologist_id
  JOIN accounts a ON a.psychologist_id=p.psychologist_id
  WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND s.patient_version=p.portal_version
  AND s.clinic_version=a.portal_version AND a.active AND NOT a.billing_blocked AND p.portal_password IS NOT NULL`
const expired = { message: 'Entre novamente no portal.' }
export async function portalRoutes(
  app: FastifyInstance,
  db: Pool,
  outbox: string,
  clock: () => Date,
  zone: string,
  owner: Owner,
) {
  await accessRoutes(app, db, outbox, owner)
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
    SELECT v.name,v.email,v.frequency,v.professional,v.crp,
      to_char($3::timestamptz AT TIME ZONE $2,'YYYY-MM-DD') AS today,
      ARRAY(SELECT row_to_json(item) FROM (
        SELECT ap.id,mode,status,revision,request_status,${callAccess} AS call_access,
          to_char(starts_at AT TIME ZONE $2,'YYYY-MM-DD') AS date,
          to_char(starts_at AT TIME ZONE $2,'HH24:MI') AS time,
          to_char(ends_at AT TIME ZONE $2,'HH24:MI') AS end_time,
          to_char(requested_at AT TIME ZONE $2,'YYYY-MM-DD') AS requested_date,
          to_char(requested_at AT TIME ZONE $2,'HH24:MI') AS requested_time,
          (extract(epoch FROM ends_at-starts_at)/60)::int AS duration,
          starts_at<=$3 AS started,ends_at<=$3 AS ended
        FROM appointments ap ${callJoin} WHERE ap.psychologist_id=v.psychologist_id AND ap.patient_id=v.id
        ORDER BY starts_at,ap.id) item) AS items FROM viewer v`,
      [portalToken(req), zone, clock(), before, after],
    )
    if (!data) return reply.code(401).send(expired)
    return { ...data, zone }
  })
  app.post('/api/portal/appointments/:id/request', async (req, reply) => {
    z.strictObject({}).parse(req.query)
    const { id } = z.strictObject({ id: z.uuid() }).parse(req.params)
    const input = sessionRequest.parse(req.body)
    // A sugestão não reserva o horário. Só o PUT profissional valida e efetiva a mudança.
    const {
      rows: [result],
    } = await db.query(
      `WITH viewer AS (${viewer} FOR SHARE OF a,p,s),
   proposed AS (SELECT $3::date+$4::time AS wall),
   slot AS (SELECT wall AT TIME ZONE $5 AS instant,wall FROM proposed),
   changed AS (
     UPDATE appointments ap SET request_status='pending',requested_at=slot.instant,request_note=$6,revision=revision+1
     FROM viewer v,slot WHERE ap.psychologist_id=v.psychologist_id AND ap.patient_id=v.id
     AND ap.id=$2 AND ap.revision=$7 AND ap.status='scheduled' AND ap.starts_at>$8::timestamptz
     AND ap.request_status IS DISTINCT FROM 'pending' AND ap.starts_at<>slot.instant
     AND slot.instant>$8 AND slot.instant AT TIME ZONE $5=slot.wall RETURNING ap.id)
   SELECT EXISTS(SELECT FROM viewer) AS authenticated,EXISTS(SELECT FROM changed) AS sent,
    slot.instant>$8 AND slot.instant AT TIME ZONE $5=slot.wall AS valid FROM slot`,
      [
        portalToken(req),
        id,
        input.date,
        input.time,
        zone,
        input.note || null,
        input.revision,
        clock(),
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
