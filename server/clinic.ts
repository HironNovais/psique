import { mayCreate } from './db.ts'
import { careWrite, type AuthorizeCare, type Scope } from './care.ts'
import { appointmentRoutes } from './appointments.ts'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { advancedHours, ownerHours, availability, workingHours, patient } from '../contracts.ts'

function validZone(zone: string) {
  try {
    new Intl.DateTimeFormat('pt-BR', { timeZone: zone })
    return true
  } catch {
    return false
  }
}
function fields(scope: Scope) {
  if (scope.coordinator) return 'id,name,email'
  if (!scope.owner) return 'id,name,email,frequency'
  return `id, name, email, frequency, fee_cents, CASE WHEN portal_password IS NOT NULL THEN 'active' WHEN link_hash IS NULL THEN 'inactive'
 WHEN link_clinic_version IS DISTINCT FROM (SELECT a.portal_version FROM clinics a WHERE a.psychologist_id=patients.psychologist_id) THEN 'revoked'
 WHEN link_expires_at<=clock_timestamp() THEN 'expired' ELSE 'invited' END AS access`
}
const schedule = (scope: Scope) =>
  "days, to_char(starts_at,'HH24:MI') AS starts_at, to_char(ends_at,'HH24:MI') AS ends_at, duration,weekly,exceptions,gap,rules_version" +
  (scope.owner ? ', fee_cents' : '')
const params = z.strictObject({ id: z.uuid() })
const denied = (reply: FastifyReply) => reply.code(403).send({ message: 'Acesso restrito.' })
const missing = (reply: FastifyReply) =>
  reply.code(404).send({ message: 'Paciente não encontrado.' })

export async function clinicRoutes(
  app: FastifyInstance,
  db: Pool,
  authorize: AuthorizeCare,
  clock: () => Date,
  zone: string,
  simulation: boolean,
  receiverMode: 'sandbox' | 'production' | null,
) {
  await appointmentRoutes(app, db, authorize, clock, zone)
  app.get('/api/summary', async (req, reply) => {
    const scope = await authorize(req, reply)
    if (!scope) return
    const metrics = scope.owner
      ? `(SELECT count(*)::int FROM patients WHERE psychologist_id=$1 AND professional_id=$2) AS patients,
             (SELECT count(*)::int FROM patient_charges c JOIN appointments ap
               ON ap.psychologist_id=c.psychologist_id AND ap.patient_id=c.patient_id AND ap.id=c.appointment_id
               WHERE (c.source=$3 OR ($3='manual' AND c.source='asaas' AND EXISTS(
 SELECT FROM receiver_orders o JOIN receiver_accounts r USING(organization_id,environment,wallet)
 WHERE o.organization_id=c.psychologist_id AND o.charge_id=c.id AND o.environment=$4 AND r.state='connected'))) AND c.psychologist_id=$1 AND c.state IN ('open','late') AND ap.status<>'cancelled') AS outstanding,
             (SELECT count(*)::int FROM leads WHERE psychologist_id=$1 AND merged_into IS NULL) AS contacts,`
      : ''
    return (
      await db.query(
        `SELECT ${metrics}
       (SELECT row_to_json(a) FROM (SELECT ${schedule(scope)} FROM availability WHERE psychologist_id=$1 AND professional_id=$2) a) AS availability`,
        [
          scope.org,
          scope.professional,
          ...(scope.owner ? [simulation ? 'simulation' : 'manual', receiverMode] : []),
        ],
      )
    ).rows[0]
  })
  app.put('/api/availability', { bodyLimit: 131072 }, async (req, reply) => {
    const scope = await authorize(req, reply)
    if (!scope) return
    if (scope.coordinator) return denied(reply)
    const advanced = typeof req.body === 'object' && req.body !== null && 'weekly' in req.body
    const input = advanced
      ? scope.owner
        ? ownerHours.parse(req.body)
        : advancedHours.parse(req.body)
      : scope.owner
        ? availability.parse(req.body)
        : workingHours.parse(req.body)
    const weekly =
      'weekly' in input
        ? input.weekly
        : Object.fromEntries(
            input.days.map((day) => [day, [{ start: input.starts_at, end: input.ends_at }]]),
          )
    const chosen = 'zone' in input && typeof input.zone === 'string' ? input.zone : undefined
    if (chosen && chosen !== zone) {
      const valid =
        chosen === 'UTC' ||
        (chosen.includes('/') &&
          !chosen.startsWith('posix/') &&
          !chosen.startsWith('right/') &&
          validZone(chosen) &&
          (await db.query('SELECT FROM pg_timezone_names WHERE name=$1', [chosen])).rowCount)
      if (!valid)
        return reply.code(400).send({
          message: 'Fuso IANA inválido.',
          fields: { zone: ['Escolha um fuso IANA válido.'] },
        })
    }
    const saved = await careWrite(db, scope, req, async (tx) => {
      const {
        rows: [office],
      } = await tx.query(
        'SELECT coalesce(calendar_zone,$2) AS zone FROM organizations WHERE id=$1',
        [scope.org, zone],
      )
      const {
        rows: [old],
      } = await tx.query(
        'SELECT days,rules_version FROM availability WHERE psychologist_id=$1 AND professional_id=$2 FOR UPDATE',
        [scope.org, scope.professional],
      )
      if (
        'weekly' in input
          ? input.expected_zone !== office.zone || input.rules_version !== (old?.rules_version ?? 0)
          : old?.days === null
      )
        return
      if (chosen && chosen !== office.zone)
        await tx.query('UPDATE organizations SET calendar_zone=$2 WHERE id=$1', [scope.org, chosen])
      return (
        await tx.query(
          `INSERT INTO availability(psychologist_id,professional_id,days,starts_at,ends_at,duration,fee_cents,weekly,exceptions,gap)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON CONFLICT(psychologist_id,professional_id) DO UPDATE SET days=$3,starts_at=$4,ends_at=$5,duration=$6,
      weekly=$8,exceptions=$9,gap=$10,rules_version=availability.rules_version+1${scope.owner ? ',fee_cents=$7' : ''}
      RETURNING ${schedule(scope)}`,
          [
            scope.org,
            scope.professional,
            ...('days' in input
              ? [input.days, input.starts_at, input.ends_at]
              : [null, null, null]),
            input.duration,
            'fee' in input ? input.fee : null,
            JSON.stringify(weekly),
            JSON.stringify('exceptions' in input ? input.exceptions : []),
            'gap' in input ? input.gap : 0,
          ],
        )
      ).rows[0]
    })
    if (!saved)
      return reply.code(409).send({
        message: 'A disponibilidade ou o fuso mudou. Atualize a página e revise os horários.',
      })
    return saved
  })
  app.get('/api/patients', async (req, reply) => {
    const scope = await authorize(req, reply)
    if (!scope) return
    return (
      await db.query(
        `SELECT ${fields(scope)} FROM patients WHERE psychologist_id=$1 AND professional_id=$2 ORDER BY name,id`,
        [scope.org, scope.professional],
      )
    ).rows
  })
  app.post('/api/patients', async (req, reply) => {
    const scope = await authorize(req, reply)
    if (!scope) return
    if (scope.coordinator) return denied(reply)
    const input = scope.owner
      ? patient.parse(req.body)
      : patient.omit({ fee: true }).parse(req.body)
    const result = await careWrite(db, scope, req, async (tx) => {
      const now = clock()
      if (
        !(await mayCreate(
          tx,
          scope.org,
          new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(now),
          now,
        ))
      )
        return null
      return tx.query(
        `INSERT INTO patients(psychologist_id,professional_id,name,email,frequency,fee_cents)
     VALUES($1,$2,$3,$4,$5,$6) RETURNING ${fields(scope)}`,
        [
          scope.org,
          scope.professional,
          input.name,
          input.email,
          input.frequency,
          'fee' in input ? input.fee : null,
        ],
      )
    })
    if (!result)
      return reply.code(403).send({ message: 'Regularize a assinatura para cadastrar pacientes.' })
    return reply.code(201).send(result.rows[0])
  })
  app.get('/api/patients/:id', async (req, reply) => {
    const scope = await authorize(req, reply)
    if (!scope) return
    const { id } = params.parse(req.params)
    return (
      (
        await db.query(
          `SELECT ${fields(scope)} FROM patients WHERE psychologist_id=$1 AND professional_id=$2 AND id=$3`,
          [scope.org, scope.professional, id],
        )
      ).rows[0] ?? missing(reply)
    )
  })
  app.put('/api/patients/:id', async (req, reply) => {
    const scope = await authorize(req, reply)
    if (!scope) return
    if (scope.coordinator) return denied(reply)
    const { id } = params.parse(req.params)
    const result = await careWrite(db, scope, req, (tx) => {
      if (!scope.owner) {
        const input = patient.pick({ name: true, frequency: true }).parse(req.body)
        return tx.query(
          `UPDATE patients SET name=$4,frequency=$5 WHERE psychologist_id=$1 AND professional_id=$2 AND id=$3 RETURNING ${fields(scope)}`,
          [scope.org, scope.professional, id, input.name, input.frequency],
        )
      }
      const input = patient.parse(req.body)
      return tx.query(
        `UPDATE patients SET name=$3,email=$4,frequency=$5,fee_cents=$6,
       portal_password=CASE WHEN email=$4 THEN portal_password END,
       portal_version=portal_version+CASE WHEN email=$4 THEN 0 ELSE 1 END,
       link_hash=CASE WHEN email=$4 THEN link_hash END,
       link_clinic_version=CASE WHEN email=$4 THEN link_clinic_version END,
       link_expires_at=CASE WHEN email=$4 THEN link_expires_at END
      WHERE psychologist_id=$1 AND id=$2 AND professional_id=$7 RETURNING ${fields(scope)}`,
        [scope.org, id, input.name, input.email, input.frequency, input.fee, scope.professional],
      )
    })
    return result.rows[0] ?? missing(reply)
  })
  app.delete('/api/patients/:id', async (req, reply) => {
    const scope = await authorize(req, reply)
    if (!scope) return
    if (!scope.owner) return denied(reply)
    const { id } = params.parse(req.params)
    const result = await careWrite(db, scope, req, (tx) =>
      tx.query('DELETE FROM patients WHERE psychologist_id=$1 AND professional_id=$2 AND id=$3', [
        scope.org,
        scope.professional,
        id,
      ]),
    )
    return result.rowCount ? { deleted: true } : missing(reply)
  })
}
