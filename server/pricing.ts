import {ownerFinancialWrite} from './platform-lock.ts'
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { subscriptionOrder, type Profile } from '../contracts.ts'
import { tokenHash } from './auth.ts'
import { transaction, ownerWrite } from './owner-access.ts'
import type { Platform } from './asaas.ts'

const reason = z.string().trim().min(3, 'Informe o motivo.').max(200)
const days = z
  .string()
  .regex(/^\d{1,3}$/, 'Use dias inteiros.')
  .transform(Number)
  .pipe(z.int().min(1, 'Mínimo de um dia.').max(365, 'Máximo de 365 dias.'))
const schedule = z.strictObject({
  version: z.int().positive(),
  amount: subscriptionOrder.shape.amount,
  reason,
  starts: z.iso.date('Informe uma data válida.'),
  notice: days.default(30),
  cadence: days.default(7),
})
const accept = z.strictObject({
  ticket: z.uuid(),
  version: z.int().positive(),
  old_cents: z.int().positive(),
  cents: z.int().positive(),
  first_due: z.iso.date(),
  starts: z.iso.date(),
  terms: z.literal('adjust-v1'),
})
const limits = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }
const clash = (reply: FastifyReply) =>
  reply.code(409).send({
    message: 'A proposta mudou ou está indisponível. Atualize a página e confira os dados.',
  })

export async function price(db: Pool | PoolClient, now: Date) {
  return (
    (
      await db.query(
        `SELECT version,cents FROM platform_prices p WHERE effective_at<=$1
 AND NOT EXISTS(SELECT FROM platform_withdrawals w WHERE w.version=p.version)
 ORDER BY version DESC LIMIT 1`,
        [now],
      )
    ).rows[0] ?? null
  )
}

async function insertNotices(
  db: PoolClient,
  day: string,
  now: Date,
  mode: Platform['mode'],
  org?: string,
) {
  // Se o serviço ficou parado, entregar apenas o aviso mais recente devido.
  await db.query(
    `INSERT INTO platform_notices(reference,version,recipient,event,old_cents,first_due,delivered_at)
 SELECT f.reference,f.version,m.account_id,
 CASE WHEN f.starts<=$1 THEN 'effective' ELSE 'advance-'||(($1::date-(f.starts-f.notice))/f.cadence)::text END,
 f.old_cents,f.first_due,$2
 FROM price_offers($1) f JOIN platform_subscriptions s USING(reference)
 JOIN memberships m ON m.organization_id=s.psychologist_id AND m.active AND m.role='owner'
 JOIN accounts a ON a.id=m.account_id AND a.active
 WHERE ($4::uuid IS NULL OR s.psychologist_id=$4) AND s.environment=$3 AND f.starts-f.notice<=$1 AND f.stage='offered'
 ON CONFLICT DO NOTHING`,
    [day, now, mode, org ?? null],
  )
}

// Mesmo lock da programação. Uma entrega nunca passa à frente da retirada.
export async function deliverNotices(
  db: Pool,
  day: string,
  now: Date,
  mode: Platform['mode'],
  org?: string,
) {
  await transaction(db, async (tx) => {
    await tx.query('LOCK TABLE platform_prices IN SHARE MODE')
    await insertNotices(tx, day, now, mode, org)
  })
}
export async function notices(db: Pool, org: string, req: FastifyRequest, mode: Platform['mode']) {
  return (
    await db.query(
      `SELECT n.id,n.event,n.delivered_at,n.read_at,n.old_cents,n.first_due::text,d.starts::text,p.cents,p.version,
 w.version IS NOT NULL AS withdrawn,s.retired_at IS NOT NULL OR x.reference IS NOT NULL AS ended
 FROM platform_notices n JOIN platform_prices p USING(version) JOIN platform_schedules d USING(version)
 LEFT JOIN platform_withdrawals w USING(version) JOIN platform_subscriptions s ON s.reference=n.reference
 LEFT JOIN platform_stops x ON x.reference=n.reference
 JOIN sessions k ON k.account_id=n.recipient AND k.organization_id=s.psychologist_id
 WHERE k.token_hash=$1 AND s.psychologist_id=$2 AND s.environment=$3
 ORDER BY n.delivered_at DESC,n.event='withdrawn' DESC,n.id`,
      [tokenHash(req.cookies.psique ?? ''), org, mode],
    )
  ).rows
}

export function pricingRoutes(
  app: FastifyInstance,
  db: Pool,
  provider: Platform | null,
  authorize: (
    r: FastifyRequest,
    s: FastifyReply,
    p: 'admin' | 'owner',
  ) => Promise<Profile | undefined>,
  clock: () => Date,
  today: () => string,
  zone: string,
) {
  for (const cancel of [false, true]) {
    app.post(
      '/api/admin/price/' + (cancel ? 'withdraw' : 'schedule'),
      limits,
      async (req, reply) => {
        if (!(await authorize(req, reply, 'admin'))) return
        z.strictObject({}).parse(req.query)
        const data = cancel
          ? z.strictObject({ version: z.int().positive(), reason }).parse(req.body)
          : schedule.parse(req.body)
        const version = await transaction(db, async (tx) => {
          await tx.query('LOCK TABLE platform_prices IN SHARE ROW EXCLUSIVE MODE')
          const actor = (
            await tx.query(
              `SELECT a.id FROM sessions k JOIN accounts a ON a.id=k.account_id
 WHERE k.token_hash=$1 AND a.active AND a.role='admin' AND k.version=a.session_version AND k.expires_at>clock_timestamp()
 FOR SHARE OF a,k`,
              [tokenHash(req.cookies.psique ?? '')],
            )
          ).rows[0]
          if (!actor) return
          const now = clock(),
            day = today()
          if (cancel) {
            const saved = await tx.query(
              `INSERT INTO platform_withdrawals(version,actor,reason,recorded_at)
 SELECT d.version,$2,$3,$4 FROM platform_schedules d JOIN platform_prices p USING(version)
 WHERE d.version=$1 AND d.starts>$5 AND p.effective_at>$4 ON CONFLICT DO NOTHING`,
              [data.version, actor.id, data.reason, now, day],
            )
            if (!saved.rowCount) return
            await tx.query(
              `INSERT INTO platform_notices(reference,version,recipient,event,old_cents,first_due,delivered_at)
 SELECT DISTINCT ON(n.reference,n.recipient) n.reference,n.version,n.recipient,'withdrawn',n.old_cents,n.first_due,$2
 FROM platform_notices n WHERE n.version=$1 ORDER BY n.reference,n.recipient,n.delivered_at DESC ON CONFLICT DO NOTHING`,
              [data.version, now],
            )
            return data.version
          }
          const p = schedule.parse(req.body)
          const current = await price(tx, now)
          if (!current || p.version !== current.version || p.amount === current.cents) return
          const next = (
            await tx.query(
              `INSERT INTO platform_prices(version,cents,changed_by,reason,effective_at)
 SELECT (SELECT max(version)+1 FROM platform_prices),$1,$2,$3,$4::date::timestamp AT TIME ZONE $5
 WHERE $4::date>=$6::date+$7::int AND NOT EXISTS(
 SELECT FROM platform_schedules d WHERE d.starts>$6 AND NOT EXISTS(SELECT FROM platform_withdrawals w WHERE w.version=d.version))
 RETURNING version`,
              [p.amount, actor.id, p.reason, p.starts, zone, day, p.notice],
            )
          ).rows[0]
          if (!next) return
          await tx.query('INSERT INTO platform_schedules VALUES($1,$2,$3,$4,$5)', [
            next.version,
            p.starts,
            p.notice,
            p.cadence,
            now,
          ])
          if (provider) await insertNotices(tx, day, now, provider.mode)
          return next.version
        })
        return version
          ? { version }
          : reply.code(409).send({
              message:
                'Confira o preço, a versão e a antecedência. Só pode haver um reajuste futuro.',
            })
      },
    )
  }
  app.post('/api/subscription/accept-price', limits, async (req, reply) => {
    const u = await authorize(req, reply, 'owner')
    if (!u?.organization_id) return
    if (!provider) return clash(reply)
    const org = u.organization_id
    z.strictObject({}).parse(req.query)
    const d = accept.parse(req.body)
    const saved = await ownerFinancialWrite(db, org, req, async (tx, a) => {
      await tx.query('LOCK TABLE platform_prices IN SHARE MODE')
      const current = await tx.query(
        `SELECT f.reference,f.stage FROM price_offers($1) f JOIN platform_subscriptions s USING(reference)
 WHERE s.ticket=$2 AND s.environment=$3 AND s.psychologist_id=$4 AND f.version=$5 AND f.old_cents=$6 AND f.cents=$7
 AND f.first_due=$8 AND f.starts=$9 AND f.starts-f.notice<=$1 AND NOT s.failed
 AND EXISTS(SELECT FROM platform_conversions v WHERE v.reference=s.reference)
 AND (f.stage<>'offered' OR (s.cents=contract_cents(s.reference,f.first_due)
 AND NOT EXISTS(SELECT FROM platform_rate_runs r WHERE r.reference=s.reference AND r.first_due>=f.first_due)))`,
        [
          today(),
          d.ticket,
          provider.mode,
          org,
          d.version,
          d.old_cents,
          d.cents,
          d.first_due,
          d.starts,
        ],
      )
      const row = current.rows[0]
      if (!row) return false
      if (row.stage !== 'offered') return true
      await tx.query('INSERT INTO platform_acceptances VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [
        row.reference,
        d.version,
        d.old_cents,
        d.cents,
        d.first_due,
        a.id,
        clock(),
        d.terms,
      ])
      await tx.query(
        "INSERT INTO platform_rate_log(reference,version,state) VALUES($1,$2,'waiting')",
        [row.reference, d.version],
      )
      await tx.query('UPDATE platform_subscriptions SET retry_at=now() WHERE reference=$1', [
        row.reference,
      ])
      return true
    })
    return saved ? { accepted: true } : clash(reply)
  })
  app.post('/api/subscription/read-notice', limits, async (req, reply) => {
    const u = await authorize(req, reply, 'owner')
    if (!u?.organization_id) return
    z.strictObject({}).parse(req.query)
    const { id } = z.strictObject({ id: z.uuid() }).parse(req.body)
    const org = u.organization_id
    const r = await ownerWrite(db, org, req, (tx, a) =>
      tx.query(
        `UPDATE platform_notices n SET read_at=coalesce(read_at,$1)
 FROM platform_subscriptions s WHERE s.reference=n.reference AND s.environment=$2 AND s.psychologist_id=$3 AND n.id=$4 AND n.recipient=$5`,
        [clock(), provider?.mode ?? null, org, id, a.id],
      ),
    )
    return r.rowCount ? { read: true } : reply.code(404).send({ message: 'Aviso indisponível.' })
  })
}
