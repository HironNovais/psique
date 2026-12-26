import { patientListInput, pageCursor, readCursor, patientMatch } from './paging.ts'
import type { Patient } from '../contracts.ts'
import { mayCreate } from './db.ts'
import {mayAdmit,reviewMessage} from './verification.ts'
import { contactCount } from './leads.ts'
import { careWrite, revalidateCare, type AuthorizeCare, type Scope } from './care.ts'
import { appointmentRoutes } from './appointments.ts'
import { assignedPatient, careTeamRoutes } from './care-team.ts'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { advancedHours, ownerHours, availability, workingHours } from '../contracts.ts'
import {
  ownerRecord,
  ownerEdit,
  initialRecord,
  professionalRecord,
  recordOptions,
  registrationPatch,
  staleRecord,
} from './patient-record.ts'

function validZone(zone: string) {
  try {
    new Intl.DateTimeFormat('pt-BR', { timeZone: zone })
    return true
  } catch {
    return false
  }
}
function fields(scope: Scope, table = 'patients') {
  if (scope.coordinator) return 'id,name,email'
  const listing = table === 'p'
  const basic = listing
    ? "id,name,email,frequency,(p.professional_id=$2 AND registration ? 'mobile') AS has_mobile,p.professional_id<>$2 AS additional_care"
    : "id,name,email,frequency,registration ? 'mobile' AS has_mobile"
  if (!scope.owner) return basic
  const fee = listing
    ? `CASE WHEN p.professional_id=$2 THEN p.fee_cents ELSE (
       SELECT a.fee_cents FROM availability a WHERE a.psychologist_id=p.psychologist_id AND a.professional_id=$2
      ) END AS fee_cents`
    : 'fee_cents'
  return `${basic}, ${fee}, CASE WHEN portal_password IS NOT NULL THEN 'active' WHEN link_hash IS NULL THEN 'inactive'
 WHEN link_clinic_version IS DISTINCT FROM (SELECT a.portal_version FROM clinics a WHERE a.psychologist_id=${table}.psychologist_id) THEN 'revoked'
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
  syntheticAdmission = false,
) {
  await appointmentRoutes(app, db, authorize, clock, zone, syntheticAdmission)
  careTeamRoutes(app, db, authorize, clock, zone, syntheticAdmission)
  app.get('/api/summary', async (req, reply) => {
    const scope = await authorize(req, reply)
    if (!scope) return
    const metrics = scope.owner
      ? `(SELECT count(*)::int FROM patients p WHERE p.psychologist_id=$1 AND ${assignedPatient}) AS patients,
             (SELECT count(*)::int FROM patient_charges c JOIN appointments ap
               ON ap.psychologist_id=c.psychologist_id AND ap.patient_id=c.patient_id AND ap.id=c.appointment_id
               WHERE (c.source=$3 OR ($3='manual' AND c.source='asaas' AND EXISTS(
 SELECT FROM receiver_orders o JOIN receiver_accounts r USING(organization_id,environment,wallet)
 WHERE o.organization_id=c.psychologist_id AND o.charge_id=c.id AND o.environment=$4 AND r.state='connected'))) AND c.psychologist_id=$1 AND c.state IN ('open','late') AND ap.status<>'cancelled') AS outstanding,
             (${contactCount}) AS contacts,
             (SELECT count(*)::int FROM patients p JOIN clinics a ON a.psychologist_id=p.psychologist_id
              WHERE p.psychologist_id=$1 AND p.professional_id=$2 AND p.portal_password IS NULL
                AND p.link_hash IS NOT NULL AND p.link_expires_at>clock_timestamp()
                AND p.link_clinic_version=a.portal_version) AS pending_invites,`
      : ''
    const summary = (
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
    await revalidateCare(db, scope, req)
    return summary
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
    const { rows } = await db.query(
        `SELECT ${fields(scope,'p')}
           FROM patients p WHERE p.psychologist_id=$1 AND ${assignedPatient} ORDER BY name,id LIMIT 101`,
        [scope.org, scope.professional],
      )
    await revalidateCare(db, scope, req)
    if(rows.length>100)return reply.code(409).send({message:'Atualize a página para usar a lista paginada completa de pacientes.'})
    return rows
  })

  app.post('/api/patients/page',async(req,reply)=>{
    const scope=await authorize(req,reply,true)
    if(!scope)return
    const input=patientListInput.parse(req.body)
    // A situação de acesso ao portal pertence ao titular.
    if(!scope.owner && input.filter!=='all')return denied(reply)
    const context={purpose:'patient-list',org:scope.org,professional:scope.professional,role:scope.role,search:input.search,filter:input.filter,limit:input.limit}
    let cursor: ReturnType<typeof readCursor>
    try{cursor=readCursor(req.cookies.psique!,context,input.cursor)}
    catch{return reply.code(400).send({message:'Cursor inválido. Atualize a lista.'})}
    const matching=`($3::text='' OR ${patientMatch('$3::text')}) AND
     ($4::text='all' OR ($4='active' AND p.portal_password IS NOT NULL)
      OR ($4='pending' AND p.portal_password IS NULL AND p.link_hash IS NOT NULL))`
    const {rows:[result]}=await db.query<{total:number;matching:number;items:Patient[]}>(
      `WITH counts AS (
        SELECT count(*)::int AS total,count(*) FILTER(WHERE ${matching})::int AS matching FROM patients p WHERE p.psychologist_id=$1 AND ${assignedPatient}
      ), page AS (
        SELECT ${fields(scope,'p')}
          FROM patients p WHERE p.psychologist_id=$1 AND ${assignedPatient} AND ${matching}
         AND ($5::text IS NULL OR (p.name COLLATE "C",p.id)>($5::text COLLATE "C",$6::uuid))
         ORDER BY p.name COLLATE "C",p.id LIMIT $7
      )
      SELECT counts.*,coalesce((SELECT json_agg(page ORDER BY page.name COLLATE "C",page.id) FROM page),'[]'::json) AS items FROM counts`,
      [scope.org,scope.professional,input.search,input.filter,cursor?.order??null,cursor?.id??null,input.limit+1],
    )
    await revalidateCare(db,scope,req)
    const items=result.items.slice(0,input.limit),last=items.at(-1)
    return {total:result.total,matching:result.matching,items,
      next_cursor:last&&result.items.length>input.limit?pageCursor(req.cookies.psique!,context,{order:last.name,id:last.id}):null}
  })
  const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(clock())
  app.post('/api/patients', recordOptions, async (req, reply) => {
    const scope = await authorize(req, reply)
    if (!scope) return
    if (scope.coordinator) return denied(reply)
    const input = (scope.owner ? ownerRecord : initialRecord)
      .extend({
        source_contact: z
          .strictObject({ id: z.uuid(), revision: z.int().positive() })
          .optional(),
      })
      .parse(req.body)
    const details = await registrationPatch(input, today(), false)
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
      if(!(await mayAdmit(tx,scope.org,scope.professional,syntheticAdmission)))return 'review' as const
      return tx.query(
        `INSERT INTO patients(psychologist_id,professional_id,name,email,frequency,fee_cents,registration,source_lead_id)
     SELECT $1,$2,$3,$4,$5,$6,jsonb_strip_nulls($7::jsonb),$8
     WHERE $8::uuid IS NULL OR EXISTS (
       SELECT FROM leads WHERE psychologist_id=$1 AND id=$8 AND merged_into IS NULL
         AND revision=$9
     ) RETURNING ${fields(scope)}`,
        [
          scope.org,
          scope.professional,
          input.name,
          input.email,
          input.frequency,
          'fee' in input ? input.fee : null,
          details,
          input.source_contact?.id,
          input.source_contact?.revision,
        ],
      )
    })
    if (!result)
      return reply.code(403).send({ message: 'Regularize a assinatura para cadastrar pacientes.' })
    if(result==='review') return reply.code(403).send({message:reviewMessage})
    if (!result.rowCount)
      return reply.code(409).send({ message: 'Contato alterado ou indisponível. Reabra a ficha.' })
    return reply.code(201).send(result.rows[0])
  })
  app.get('/api/patients/:id/whatsapp', async (req, reply) => {
    const scope = await authorize(req, reply)
    if (!scope) return
    if (scope.coordinator || !scope.active) return denied(reply)
    const { id } = params.parse(req.params)
    const { rows } = await db.query(
      `SELECT registration->>'mobile' AS phone FROM patients
       WHERE psychologist_id=$1 AND professional_id=$2 AND id=$3`,
      [scope.org, scope.professional, id],
    )
    await revalidateCare(db, scope, req)
    const phone = rows[0]?.phone
    if (!phone || !/^\+[1-9]\d{1,14}$/.test(phone))
      return reply.code(404).send({ message: 'Celular indisponível.' })
    return reply.redirect('https://wa.me/' + phone.slice(1), 302)
  })
  app.get('/api/patients/:id', async (req, reply) => {
    const scope = await authorize(req, reply)
    if (!scope) return
    const { id } = params.parse(req.params)
    const { rows } = await db.query(
        `SELECT ${fields(scope)}${scope.coordinator ? '' : ',registration_public(registration,false) AS registration,registration ? \'cpf\' AS cpf_locked,profile_revision'} FROM patients WHERE psychologist_id=$1 AND professional_id=$2 AND id=$3`,
        [scope.org, scope.professional, id],
    )
    await revalidateCare(db, scope, req)
    return rows[0] ?? missing(reply)
  })
  app.put('/api/patients/:id', recordOptions, async (req, reply) => {
    const scope = await authorize(req, reply)
    if (!scope) return
    if (scope.coordinator) return denied(reply)
    const { id } = params.parse(req.params)
    const input = (scope.owner ? ownerEdit : professionalRecord).parse(req.body)
    const details = await registrationPatch(input, today(), true)
    const result = await careWrite(db, scope, req, async (tx) => {
      const {
        rows: [current],
      } = await tx.query(
        'SELECT email,fee_cents,profile_revision FROM patients WHERE psychologist_id=$1 AND id=$2 AND professional_id=$3 FOR UPDATE',
        [scope.org, id, scope.professional],
      )
      if (!current) return null
      if (input.profile_revision !== current.profile_revision)
        return 'stale'
      return tx.query(
        `UPDATE patients SET name=$3,email=$4,frequency=$5,fee_cents=$6,
       registration=registration_merge(registration,$8::jsonb),
       portal_password=CASE WHEN email=$4 THEN portal_password END,
       portal_version=portal_version+CASE WHEN email=$4 THEN 0 ELSE 1 END,
       link_hash=CASE WHEN email=$4 THEN link_hash END,
       link_clinic_version=CASE WHEN email=$4 THEN link_clinic_version END,
       link_expires_at=CASE WHEN email=$4 THEN link_expires_at END
      WHERE psychologist_id=$1 AND id=$2 AND professional_id=$7 RETURNING ${fields(scope)}`,
        [
          scope.org,
          id,
          input.name,
          'email' in input ? input.email : current.email,
          input.frequency,
          'fee' in input ? input.fee : current.fee_cents,
          scope.professional,
          details,
        ],
      )
    })
    if (result === 'stale') return reply.code(409).send(staleRecord)
    return result?.rows[0] ?? missing(reply)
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
