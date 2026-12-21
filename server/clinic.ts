import { mayCreate } from './db.ts'
import { ownerWrite } from './owner-access.ts'
import { appointmentRoutes } from './appointments.ts'
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { availability, patient } from '../contracts.ts'

const fields = `id, name, email, frequency, fee_cents, CASE WHEN portal_password IS NOT NULL THEN 'active' WHEN link_hash IS NULL THEN 'inactive'
 WHEN link_clinic_version IS DISTINCT FROM (SELECT a.portal_version FROM clinics a WHERE a.psychologist_id=patients.psychologist_id) THEN 'revoked'
 WHEN link_expires_at<=clock_timestamp() THEN 'expired' ELSE 'invited' END AS access`
const schedule =
  "days, to_char(starts_at,'HH24:MI') AS starts_at, to_char(ends_at,'HH24:MI') AS ends_at, duration, fee_cents"
const params = z.strictObject({ id: z.uuid() })
type Owner = (req: FastifyRequest, reply: FastifyReply) => Promise<string | null | undefined>

export async function clinicRoutes(
  app: FastifyInstance,
  db: Pool,
  authorize: Owner,
  clock: () => Date,
  zone: string,
  simulation: boolean,
) {
  async function owner(req: FastifyRequest, reply: FastifyReply) {
    const id = await authorize(req, reply)
    if (id) z.strictObject({}).parse(req.query)
    return id
  }
  await appointmentRoutes(app, db, owner, clock, zone)
  function missing(reply: FastifyReply) {
    return reply.code(404).send({ message: 'Paciente não encontrado.' })
  }
  app.get('/api/summary', async (req, reply) => {
    const id = await owner(req, reply)
    if (!id) return
    return (
      await db.query(
        `SELECT (SELECT count(*)::int FROM patients WHERE psychologist_id=$1) AS patients,
             (SELECT count(*)::int FROM patient_charges c JOIN appointments ap
               ON ap.psychologist_id=c.psychologist_id AND ap.patient_id=c.patient_id AND ap.id=c.appointment_id
               WHERE $2::boolean AND c.psychologist_id=$1 AND c.state IN ('open','late') AND ap.status<>'cancelled') AS outstanding,
             (SELECT count(*)::int FROM leads WHERE psychologist_id=$1 AND merged_into IS NULL) AS contacts,
             (SELECT row_to_json(a) FROM (SELECT ${schedule} FROM availability WHERE psychologist_id=$1) a) AS availability`,
        [id, simulation],
      )
    ).rows[0]
  })
  app.put('/api/availability', async (req, reply) => {
    const id = await owner(req, reply)
    if (!id) return
    const input = availability.parse(req.body)
    return (
      await ownerWrite(db, id, req, (tx) =>
        tx.query(
          `INSERT INTO availability (psychologist_id,days,starts_at,ends_at,duration,fee_cents)
      VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (psychologist_id) DO UPDATE SET days=$2,starts_at=$3,ends_at=$4,duration=$5,fee_cents=$6
      RETURNING ${schedule}`,
          [id, input.days, input.starts_at, input.ends_at, input.duration, input.fee],
        ),
      )
    ).rows[0]
  })
  app.get('/api/patients', async (req, reply) => {
    const id = await owner(req, reply)
    if (!id) return
    return (
      await db.query(`SELECT ${fields} FROM patients WHERE psychologist_id=$1 ORDER BY name,id`, [
        id,
      ])
    ).rows
  })
  app.post('/api/patients', async (req, reply) => {
    const id = await owner(req, reply)
    if (!id) return
    const input = patient.parse(req.body)
    const result = await ownerWrite(db, id, req, async (tx) => {
      const today = new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(clock())
      if (!(await mayCreate(tx, id, today, clock()))) return null
      return tx.query(
        `INSERT INTO patients (psychologist_id,name,email,frequency,fee_cents)
     VALUES ($1,$2,$3,$4,$5) RETURNING ${fields}`,
        [id, input.name, input.email, input.frequency, input.fee],
      )
    })
    if (!result)
      return reply.code(403).send({ message: 'Regularize a assinatura para cadastrar pacientes.' })
    return reply.code(201).send(result.rows[0])
  })
  app.get('/api/patients/:id', async (req, reply) => {
    const ownerId = await owner(req, reply)
    if (!ownerId) return
    const { id } = params.parse(req.params)
    return (
      (
        await db.query(`SELECT ${fields} FROM patients WHERE psychologist_id=$1 AND id=$2`, [
          ownerId,
          id,
        ])
      ).rows[0] ?? missing(reply)
    )
  })
  app.put('/api/patients/:id', async (req, reply) => {
    const ownerId = await owner(req, reply)
    if (!ownerId) return
    const { id } = params.parse(req.params)
    const input = patient.parse(req.body)
    const result = await ownerWrite(db, ownerId, req, (tx) =>
      tx.query(
        `UPDATE patients SET name=$3,email=$4,frequency=$5,fee_cents=$6,
       portal_password=CASE WHEN email=$4 THEN portal_password END,
       portal_version=portal_version+CASE WHEN email=$4 THEN 0 ELSE 1 END,
       link_hash=CASE WHEN email=$4 THEN link_hash END,
       link_clinic_version=CASE WHEN email=$4 THEN link_clinic_version END,
       link_expires_at=CASE WHEN email=$4 THEN link_expires_at END
      WHERE psychologist_id=$1 AND id=$2 RETURNING ${fields}`,
        [ownerId, id, input.name, input.email, input.frequency, input.fee],
      ),
    )
    return result.rows[0] ?? missing(reply)
  })
  app.delete('/api/patients/:id', async (req, reply) => {
    const ownerId = await owner(req, reply)
    if (!ownerId) return
    const { id } = params.parse(req.params)
    const result = await ownerWrite(db, ownerId, req, (tx) =>
      tx.query('DELETE FROM patients WHERE psychologist_id=$1 AND id=$2', [ownerId, id]),
    )
    if (!result.rowCount) return missing(reply)
    return { deleted: true }
  })
}
