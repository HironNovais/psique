import type { FastifyInstance } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { careWrite, revalidateCare, type AuthorizeCare } from './care.ts'
import { mayCreate } from './db.ts'
import { mayAdmit, reviewMessage } from './verification.ts'

// p is the local patient. $2 is the authorized professional, never a public ID.
export const assignedPatient = `EXISTS (SELECT FROM patient_professionals care
  WHERE care.organization_id=p.psychologist_id AND care.patient_id=p.id
    AND care.professional_id=$2 AND care.active)`

const params = z.strictObject({ id: z.uuid() })
const assignment = z.strictObject({
  professional_id: z.uuid(),
  active: z.boolean(),
  revision: z.int().nonnegative(),
})
const path = '/api/care/patients/:id/team'

async function roster(db: Pool | PoolClient, org: string, id: string, synthetic: boolean) {
  return (
    await db.query(
      `SELECT pr.account_id AS id,pr.display_name AS name,pr.crp,
        pr.account_id=p.professional_id AS primary,
        coalesce(c.active,false) AS assigned,coalesce(c.revision,0) AS revision,
        (a.active AND NOT a.activation_pending AND m.active AND m.role IN ('owner','professional')
          AND ($3::boolean OR professional_can_admit(p.psychologist_id,pr.account_id))) AS eligible
      FROM patients p JOIN professional_profiles pr ON pr.organization_id=p.psychologist_id
      JOIN memberships m ON m.organization_id=pr.organization_id AND m.account_id=pr.account_id
      JOIN accounts a ON a.id=m.account_id
      LEFT JOIN patient_professionals c ON c.organization_id=p.psychologist_id
        AND c.patient_id=p.id AND c.professional_id=m.account_id
      WHERE p.psychologist_id=$1 AND p.id=$2
        AND (c.active OR (a.active AND m.active AND m.role IN ('owner','professional')))
      ORDER BY (pr.account_id=p.professional_id) DESC,pr.display_name,pr.account_id`,
      [org, id, synthetic],
    )
  ).rows
}

export function careTeamRoutes(
  app: FastifyInstance,
  db: Pool,
  authorize: AuthorizeCare,
  clock: () => Date,
  zone: string,
  synthetic: boolean,
) {
  const missing = { message: 'Paciente ou profissional indisponível.' }
  const denied = { message: 'Somente o titular pode gerenciar a equipe de atendimento.' }
  app.get(path, async (req, reply) => {
    const scope = await authorize(req, reply)
    if (!scope) return
    if (!scope.owner || !scope.self) return reply.code(403).send(denied)
    const { id } = params.parse(req.params)
    const team = await roster(db, scope.org, id, synthetic)
    await revalidateCare(db, scope, req)
    return team.length ? { team } : reply.code(404).send(missing)
  })
  app.put(path, async (req, reply) => {
    const scope = await authorize(req, reply)
    if (!scope) return
    if (!scope.owner || !scope.self) return reply.code(403).send(denied)
    const { id } = params.parse(req.params)
    const input = assignment.parse(req.body)
    const org = scope.org
    const keys = [org, id, input.professional_id]
    const result = await careWrite(db, scope, req, async (tx) => {
      const {
        rows: [p],
      } = await tx.query(
        'SELECT professional_id FROM patients WHERE psychologist_id=$1 AND id=$2 FOR UPDATE',
        keys.slice(0, 2),
      )
      if (!p) return 'missing'
      if (p.professional_id === input.professional_id) return 'primary'
      const {
        rows: [previous],
      } = await tx.query(
        'SELECT revision,active FROM patient_professionals WHERE organization_id=$1 AND patient_id=$2 AND professional_id=$3 FOR UPDATE',
        keys,
      )
      if (
        (previous?.revision ?? 0) !== input.revision ||
        (previous?.active ?? false) === input.active
      )
        return 'stale'
      if (input.active) {
        const now = clock()
        const today = new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(now)
        if (!(await mayCreate(tx, org, today, now))) return 'restriction'
        if (
          !(
            await tx.query(
              `SELECT FROM memberships m JOIN accounts a ON a.id=m.account_id
              JOIN professional_profiles pr ON pr.organization_id=m.organization_id AND pr.account_id=m.account_id
              WHERE m.organization_id=$1 AND m.account_id=$2 AND m.role IN ('owner','professional')
              AND m.active AND a.active AND NOT a.activation_pending FOR SHARE OF m,a,pr`,
              [org, input.professional_id],
            )
          ).rowCount
        )
          return 'missing'
        if (!(await mayAdmit(tx, org, input.professional_id, synthetic))) return 'review'
      } else if (
        (
          await tx.query(
            `SELECT FROM appointments WHERE psychologist_id=$1 AND patient_id=$2
            AND professional_id=$3 AND status='scheduled' LIMIT 1`,
            keys,
          )
        ).rowCount
      ) {
        return 'scheduled'
      }
      await tx.query(
        `INSERT INTO patient_professionals(organization_id,patient_id,professional_id,active,changed_by)
        VALUES($1,$2,$3,$4,$5)
        ON CONFLICT (organization_id,patient_id,professional_id) DO UPDATE
          SET active=excluded.active,changed_by=excluded.changed_by,changed_at=clock_timestamp(),
              revision=patient_professionals.revision+1`,
        [...keys, input.active, scope.professional],
      )
      return { team: await roster(tx, org, id, synthetic) }
    })
    if (result === 'missing') return reply.code(404).send(missing)
    if (result === 'review') return reply.code(403).send({ message: reviewMessage })
    if (result === 'restriction')
      return reply
        .code(403)
        .send({ message: 'Regularize a assinatura para ampliar a equipe de atendimento.' })
    if (result === 'primary')
      return reply.code(409).send({ message: 'O responsável principal permanece na ficha.' })
    if (result === 'scheduled')
      return reply
        .code(409)
        .send({
          message:
            'Há consultas agendadas com este profissional. Confira a agenda, inclusive os horários passados, e registre as realizações ou os cancelamentos antes de removê-lo.',
        })
    if (result === 'stale')
      return reply
        .code(409)
        .send({ message: 'A equipe mudou. Feche e abra novamente para atualizar.' })
    return result
  })
}
