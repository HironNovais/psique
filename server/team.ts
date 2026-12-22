import { z } from 'zod'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import {
  teamInvite,
  teamChange,
  teamRevision,
  teamAcceptance,
  linkCheck,
  type TeamRole,
  type TeamLog,
} from '../contracts.ts'
import type { Owner } from './portal-access.ts'
import type { Mail } from './mail.ts'
import { hashPassword, tokenHash } from './auth.ts'
import { ownerWrite, transaction, lockOffice } from './owner-access.ts'
import { recordOptions, registrationPatch } from './patient-record.ts'

const empty = z.strictObject({})
const param = z.strictObject({ id: z.uuid() })
const limits = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }
const invalid = (reply: FastifyReply) =>
  reply
    .code(400)
    .send({ message: 'Convite inválido ou vencido. Solicite um novo convite ao responsável.' })
const conflict = (reply: FastifyReply) =>
  reply
    .code(409)
    .send({ message: 'Não foi possível concluir. Confira os dados e atualize a equipe.' })
const unique = (e: unknown) => (e as { code?: string }).code === '23505'
type RoleInput = z.output<typeof teamInvite>
type Actor = { id: string; version: number }

async function audit(
  tx: PoolClient,
  organization: string,
  actor: string,
  action: TeamLog['action'],
  role: TeamRole,
  now: Date,
  target?: string,
  invite?: string,
) {
  await tx.query(
    `INSERT INTO team_audit(organization_id,actor_id,action,role,occurred_at,target_id,invite_id)
 VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [organization, actor, action, role, now, target, invite],
  )
}

export function teamRoutes(
  app: FastifyInstance,
  db: Pool,
  owner: Owner,
  mail: Mail,
  clock: () => Date,
  today: () => string,
) {
  const hours = z.coerce
    .number()
    .int()
    .min(1)
    .max(8760)
    .parse(process.env.TEAM_INVITE_HOURS ?? 24)
  const expires = (now: Date) => new Date(now.getTime() + hours * 3600000)
  const base = '/api/team'
  const invitations = base + '/invites'

  app.get(base, async (req, reply) => {
    const org = await owner(req, reply)
    if (!org) return
    empty.parse(req.query)
    return ownerWrite(db, org, req, async (tx) => {
      const members = await tx.query(
        `SELECT a.id,a.name,a.email,m.role,m.revision,p.activity,p.crp,
     CASE WHEN m.active THEN 'active' ELSE 'revoked' END AS state
     FROM memberships m JOIN accounts a ON a.id=m.account_id
     LEFT JOIN professional_profiles p ON p.organization_id=m.organization_id AND p.account_id=m.account_id
     WHERE m.organization_id=$1 AND m.role<>'owner' AND NOT EXISTS(
      SELECT FROM team_invites i WHERE i.organization_id=$1 AND i.target_id=m.account_id AND i.state='pending')
     ORDER BY m.active DESC,a.name,a.id`,
        [org],
      )
      const invites = await tx.query(
        `SELECT i.id,i.revision,i.name,i.email,i.role,i.activity,i.crp,i.expires_at,
     CASE WHEN i.expires_at<=$2 OR i.issuer_version<>a.session_version THEN 'expired' ELSE 'pending' END AS state
     FROM team_invites i JOIN accounts a ON a.id=i.issuer_id WHERE i.organization_id=$1 AND i.state='pending'
     ORDER BY i.expires_at DESC,i.id`,
        [org, clock()],
      )
      const history = await tx.query(
        `SELECT h.id,h.action,h.role,h.occurred_at,coalesce(i.name,a.name) AS name
     FROM team_audit h LEFT JOIN team_invites i ON i.id=h.invite_id AND i.organization_id=h.organization_id
     LEFT JOIN accounts a ON a.id=h.target_id WHERE h.organization_id=$1 ORDER BY h.id DESC LIMIT 20`,
        [org],
      )
      return { members: members.rows, invites: invites.rows, history: history.rows }
    })
  })

  app.get(base + '/:id/record', async (req, reply) => {
    const org = await owner(req, reply)
    if (!org) return
    empty.parse(req.query)
    const { id } = param.parse(req.params)
    const record = await ownerWrite(db, org, req, async (tx) => {
      const result = await tx.query(
        `SELECT registration_public(team_registration,true) AS registration FROM memberships
         WHERE organization_id=$1 AND account_id=$2 AND role<>'owner'
         UNION ALL
         SELECT registration_public(coalesce(m.team_registration,i.registration),true) FROM team_invites i
         LEFT JOIN memberships m ON m.organization_id=i.organization_id AND m.account_id=i.target_id
         WHERE i.organization_id=$1 AND i.id=$2 AND i.state='pending'`,
        [org, id],
      )
      return result.rows[0]
    })
    return record ?? reply.code(404).send({ message: 'Ficha indisponível. Atualize a equipe.' })
  })

  async function publish(
    tx: PoolClient,
    org: string,
    actor: Actor,
    data: RoleInput,
    now: Date,
    target?: { id: string; revision: number },
    registration: object = {},
  ) {
    const job = mail.issue()
    const {
      rows: [invite],
    } = await tx.query(
      `INSERT INTO team_invites(organization_id,issuer_id,issuer_version,name,email,role,activity,crp,token_hash,expires_at,target_id,target_revision,registration)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,jsonb_strip_nulls($13::jsonb)) RETURNING id`,
      [
        org,
        actor.id,
        actor.version,
        data.name,
        data.email,
        data.role,
        data.activity,
        data.crp,
        job.hash,
        expires(now),
        target?.id,
        target?.revision,
        registration,
      ],
    )
    await audit(tx, org, actor.id, 'invited', data.role, now, target?.id, invite.id)
    return enqueue(tx, org, invite.id, job.id)
  }
  async function enqueue(tx: PoolClient, org: string, id: string, job: string) {
    await tx.query(
      "INSERT INTO mail_outbox(id,kind,psychologist_id,team_invite_id) VALUES($1,'team_invite',$2,$3)",
      [job, org, id],
    )
    return job
  }
  async function sent(reply: FastifyReply, id?: string) {
    if (!id) return conflict(reply)
    await mail.flush(id)
    return reply.code(202).send({ local: mail.local })
  }

  app.post(invitations, { ...limits, ...recordOptions }, async (req, reply) => {
    const org = await owner(req, reply)
    if (!org) return
    empty.parse(req.query)
    const data = teamInvite.parse(req.body)
    const registration = {
      ...Object.fromEntries(Object.entries(await registrationPatch(data, today(), false)).filter(([, value]) => value !== null)),
      fee_cents: data.fee,
      frequency: data.frequency || undefined,
    }
    try {
      const id = await ownerWrite(db, org, req, async (tx, actor) => {
        // Procurar somente na equipe local. Não reservar a identidade global
        // antes da comprovação pelo destinatário.
        const known = await tx.query(
          `SELECT FROM memberships m JOIN accounts a ON a.id=m.account_id
      WHERE m.organization_id=$1 AND a.email=$2`,
          [org, data.email],
        )
        if (known.rowCount) return
        return publish(tx, org, actor, data, clock(), undefined, registration)
      })
      return sent(reply, id)
    } catch (error) {
      if (unique(error)) return conflict(reply)
      throw error
    }
  })

  for (const action of ['cancel', 'resend']) {
    app.post(invitations + '/:id/' + action, limits, async (req, reply) => {
      const org = await owner(req, reply)
      if (!org) return
      empty.parse(req.query)
      const { id } = param.parse(req.params)
      const { revision } = teamRevision.parse(req.body)
      const job = mail.issue()
      const done = await ownerWrite(db, org, req, async (tx, actor) => {
        const now = clock()
        const {
          rows: [changed],
        } = await tx.query(
          `UPDATE team_invites SET revision=revision+1,state=$4,token_hash=$5,
        expires_at=coalesce($6,expires_at),issuer_id=$7,issuer_version=$8,
        registration=CASE WHEN $4='cancelled' THEN '{}'::jsonb ELSE registration END
      WHERE organization_id=$1 AND id=$2 AND state='pending' AND revision=$3 RETURNING role,target_id`,
          [
            org,
            id,
            revision,
            action === 'cancel' ? 'cancelled' : 'pending',
            action === 'cancel' ? null : job.hash,
            action === 'cancel' ? null : expires(now),
            actor.id,
            actor.version,
          ],
        )
        if (!changed) return false
        await audit(
          tx,
          org,
          actor.id,
          action === 'cancel' ? 'cancelled' : 'resent',
          changed.role,
          now,
          changed.target_id,
          id,
        )
        if (action === 'resend') await enqueue(tx, org, id, job.id)
        return true
      })
      if (!done) return conflict(reply)
      return action === 'cancel' ? { cancelled: true } : sent(reply, job.id)
    })
  }

  for (const action of ['revoke', 'invite']) {
    app.post(base + '/members/:id/' + action, limits, async (req, reply) => {
      const org = await owner(req, reply)
      if (!org) return
      empty.parse(req.query)
      const { id } = param.parse(req.params)
      const input =
        action === 'invite'
          ? teamChange.parse(req.body)
          : { ...teamRevision.parse(req.body), role: undefined }
      const result = await ownerWrite(db, org, req, async (tx, actor) => {
        const {
          rows: [person],
        } = await tx.query(
          `SELECT a.name,a.email,m.active,m.role,m.revision,p.activity,p.crp
     FROM memberships m JOIN accounts a ON a.id=m.account_id
     LEFT JOIN professional_profiles p ON p.organization_id=m.organization_id AND p.account_id=m.account_id
     WHERE m.organization_id=$1 AND m.account_id=$2 AND m.role<>'owner' AND m.revision=$3
     AND NOT EXISTS(SELECT FROM team_invites i WHERE i.organization_id=$1 AND i.target_id=$2 AND i.state='pending')
     FOR UPDATE OF m`,
          [org, id, input.revision],
        )
        if (!person) return
        if (input.role) {
          if (person.active && input.role === person.role) return
          if (
            input.role === 'professional' &&
            person.activity &&
            (input.activity !== person.activity || (input.crp ?? null) !== person.crp)
          )
            return
        } else if (!person.active) return
        const now = clock()
        let revision = person.revision
        if (person.active) {
          const disabled = await tx.query(
            'UPDATE memberships SET active=false WHERE organization_id=$1 AND account_id=$2 RETURNING revision',
            [org, id],
          )
          revision = disabled.rows[0].revision
          await audit(tx, org, actor.id, 'revoked', person.role, now, id)
        }
        if (!input.role) return { revoked: true }
        const job = await publish(
          tx,
          org,
          actor,
          { ...input, name: person.name, email: person.email },
          now,
          { id, revision },
        )
        return { job }
      })
      if (!result) return conflict(reply)
      return result.job ? sent(reply, result.job) : { revoked: true }
    })
  }

  app.post(invitations + '/check', limits, async (req, reply) => {
    empty.parse(req.query)
    const { token } = linkCheck.parse(req.body)
    const {
      rows: [invite],
    } = await db.query(
      `SELECT i.email,i.name,i.role,i.activity,i.crp,i.expires_at,
    i.target_id IS NOT NULL AS returning,o.name AS organization FROM eligible_team_invites i
    JOIN organizations o ON o.id=i.organization_id WHERE i.token_hash=$1 AND i.expires_at>$2`,
      [tokenHash(token), clock()],
    )
    return invite ?? invalid(reply)
  })

  app.post(invitations + '/accept', limits, async (req, reply) => {
    empty.parse(req.query)
    const data = teamAcceptance.parse(req.body)
    const hash = tokenHash(data.token)
    const {
      rows: [candidate],
    } = await db.query(
      `SELECT organization_id,target_id FROM eligible_team_invites
    WHERE token_hash=$1 AND expires_at>$2 AND role=$3`,
      [hash, clock(), data.role],
    )
    if (!candidate || Boolean(candidate.target_id) === Boolean(data.password)) return invalid(reply)
    const password = data.password ? await hashPassword(data.password) : null
    try {
      const ok = await transaction(db, async (tx) => {
        const org = candidate.organization_id
        if (!(await lockOffice(tx, org))) return false
        const {
          rows: [i],
        } = await tx.query(
          `SELECT * FROM eligible_team_invites WHERE token_hash=$1 AND organization_id=$2
      FOR UPDATE`,
          [hash, org],
        )
        if (!i || i.role !== data.role || i.expires_at <= clock()) return false
        let target = i.target_id
        if (!target) {
          const account = await tx.query(
            `INSERT INTO accounts(role,name,email,password_hash,active,email_verified_at)
       VALUES('member',$1,$2,$3,true,$4) RETURNING id`,
            [i.name, i.email, password, clock()],
          )
          target = account.rows[0].id
          await tx.query(
            'INSERT INTO memberships(organization_id,account_id,role,team_registration) VALUES($1,$2,$3,$4)',
            [org, target, i.role, i.registration],
          )
        } else {
          const changed = await tx.query(
            `UPDATE memberships SET role=$3,active=true
       WHERE organization_id=$1 AND account_id=$2 AND NOT active AND role<>'owner' AND revision=$4`,
            [org, target, i.role, i.target_revision],
          )
          if (!changed.rowCount) return false
          const verified = await tx.query(
            `UPDATE accounts SET email_verified_at=$3 WHERE id=$1 AND email=$2 AND active`,
            [target, i.email, clock()],
          )
          if (!verified.rowCount) throw new Unusable()
        }
        if (i.role === 'professional') {
          const saved = await tx.query(
            `INSERT INTO professional_profiles(organization_id,account_id,display_name,activity,crp)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(organization_id,account_id) DO NOTHING`,
            [org, target, i.name, i.activity, i.crp],
          )
          if (
            !saved.rowCount &&
            !(
              await tx.query(
                `SELECT FROM professional_profiles WHERE organization_id=$1 AND account_id=$2
       AND activity=$3 AND crp IS NOT DISTINCT FROM $4`,
                [org, target, i.activity, i.crp],
              )
            ).rowCount
          )
            throw new Unusable()
        }
        const now = clock()
        if (i.expires_at <= now) throw new Unusable()
        await tx.query(
          "UPDATE team_invites SET state='accepted',token_hash=NULL,registration='{}' WHERE organization_id=$1 AND id=$2",
          [org, i.id],
        )
        await audit(tx, org, target, 'accepted', i.role, now, target, i.id)
        return true
      })
      return ok ? { accepted: true } : invalid(reply)
    } catch (error) {
      if (error instanceof Unusable || unique(error)) return conflict(reply)
      throw error
    }
  })
}
class Unusable extends Error {}
