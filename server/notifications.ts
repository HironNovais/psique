import { notificationFilters } from '../contracts.ts'
import { cursorPageInput, pageCursor, readCursor } from './paging.ts'
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import type { Platform } from './asaas.ts'
import { holdActiveOffice, ownerWrite, transaction } from './owner-access.ts'
import {tryNoticeLock} from './platform-lock.ts'
import { deliverNotices } from './pricing.ts'

type Mode = Platform['mode'] | null
type Entry = {
  id: string
  event: string
  delivered_at: Date
  read_at: Date | null
  ends_at: Date | null
  days_before: number | null
  cents: number | null
  due: string | null
  version: number | null
  old_cents: number | null
  starts: string | null
  withdrawn: boolean
}
const brl = (cents: number) =>
  (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const date = (d: string) => d.split('-').reverse().join('/')
const maxHours = z.coerce
  .number()
  .int()
  .min(1)
  .max(168)
  .parse(process.env.ACCOUNT_NOTICE_MAX_HOURS ?? 48)
const lead = z.coerce
  .number()
  .int()
  .min(1)
  .max(30)
  .parse(process.env.INVOICE_NOTICE_DAYS ?? 3)
const path = '/painel/assinatura'
const projection =
  'n.id,n.event,n.delivered_at,n.read_at,n.ends_at,n.days_before,n.cents,n.due::text,n.version,n.old_cents,n.starts::text,n.withdrawn'
function describe(n: Entry, zone: string) {
  const money = n.cents ? brl(n.cents) : ''
  const due = n.due ? date(n.due) : ''
  const bill = money + ' com vencimento em ' + due + '.'
  if (n.version) {
    const cancelled = n.event === 'withdrawn'
    return {
      subject: cancelled ? 'Reajuste cancelado' : 'Reajuste da mensalidade',
      text:
        'De ' +
        brl(n.old_cents!) +
        ' para ' +
        money +
        ', com vigência em ' +
        date(n.starts!) +
        '. Primeiro vencimento previsto em ' +
        due +
        '. ' +
        (n.withdrawn
          ? 'A programação foi retirada.'
          : 'Confira o aceite, a regularização e o cancelamento da renovação em Minha Assinatura.'),
    }
  }
  switch (n.event) {
    case 'trial': {
      const end =
        n.ends_at!.toLocaleString('pt-BR', {
          dateStyle: 'short',
          timeStyle: 'short',
          timeZone: zone,
        }) +
        ' (' +
        zone +
        ')'
      return n.days_before === 0
        ? {
            subject: 'Avaliação encerrada',
            text:
              'O período gratuito terminou em ' +
              end +
              '. Confira a contratação em Minha Assinatura.',
          }
        : {
            subject:
              'Avaliação · aviso de ' + n.days_before + (n.days_before === 1 ? ' dia' : ' dias'),
            text:
              'A avaliação gratuita termina em ' + end + '. Confira as condições do plano mensal.',
          }
    }
    case 'confirmed':
      return {
        subject: 'Assinatura confirmada',
        text: 'A primeira mensalidade foi confirmada. Confira a vigência e as faturas do plano.',
      }
    case 'ended':
      return {
        subject: 'Renovação encerrada',
        text: 'O cancelamento foi confirmado. O período já pago e as dívidas anteriores permanecem registrados.',
      }
    case 'soon':
      return {
        subject: 'Vencimento próximo',
        text: bill + ' Consulte a forma de pagamento do plano.',
      }
    case 'due':
      return {
        subject: 'Dia do vencimento',
        text: bill + ' Confira a situação da fatura antes de pagar.',
      }
    case 'late':
      return {
        subject: 'Mensalidade em atraso',
        text: bill + ' Confira as pendências para regularizar sua assinatura.',
      }
    case 'settled':
      return {
        subject: 'Mensalidade regularizada',
        text: 'Pagamento confirmado de ' + bill + ' Confira a situação atual do plano.',
      }
    default:
      throw new Error('Evento desconhecido')
  }
}

const trialDue = `SELECT DISTINCT ON(e.organization_id) e.organization_id,e.days_before,e.due_at
 FROM trial_events e WHERE e.due_at<=$1 AND ($2::uuid IS NULL OR e.organization_id=$2)
 AND NOT EXISTS(SELECT FROM platform_conversions v WHERE v.psychologist_id=e.organization_id)
 ORDER BY e.organization_id,e.due_at DESC`

const trialCandidates = `WITH latest AS (${trialDue})
 SELECT e.organization_id,a.id,'trial',e.days_before,$1 FROM latest e JOIN account_access a USING(organization_id)
 JOIN organizations o ON o.id=e.organization_id
 WHERE a.membership_role='owner' AND NOT EXISTS(SELECT FROM account_notices n
 WHERE n.organization_id=e.organization_id AND n.recipient=a.id AND n.days_before=e.days_before AND n.event='trial')`

async function insertTrial(tx: PoolClient, now: Date, ids: string[]) {
  return (
    await tx.query(
      `INSERT INTO account_notices(organization_id,recipient,event,days_before,delivered_at)
     ${trialCandidates} AND e.organization_id=ANY($3::uuid[]) ON CONFLICT DO NOTHING`,
      [now, ids.length === 1 ? ids[0] : null, ids],
    )
  ).rowCount
}

export async function trialNotices(db: Pool, now: Date) {
  return transaction(db, async (tx) => {
    // Pular consultórios em conciliação e reler conversões após obter o lock.
    const { rows } = await tx.query(
      trialCandidates + ' ORDER BY e.due_at LIMIT 100 FOR NO KEY UPDATE OF o SKIP LOCKED',
      [now, null],
    )
    return rows.length
      ? insertTrial(
          tx,
          now,
          rows.map((r) => r.organization_id),
        )
      : 0
  })
}

// Dentro da conciliação, após a releitura de todo o extrato e sob o lock da organização.
// Avisos de baixa exigem uma mudança de estado comprovada na mesma cobrança.
export async function billingNotices(
  tx: PoolClient,
  ref: string,
  day: string,
  now: Date,
  ids: string[],
  previousLate: string[],
  converted: boolean,
  closed: boolean,
) {
  await tx.query(
    `WITH contract AS (
 SELECT s.*,a.id AS recipient FROM platform_subscriptions s JOIN account_access a ON a.organization_id=s.psychologist_id
 WHERE s.reference=$1 AND a.membership_role='owner' AND NOT s.failed
 ), bills AS (
 SELECT b.*,CASE WHEN b.status='OVERDUE' AND b.due<=$2 THEN 'late'
 WHEN b.status='PENDING' AND b.due=$2 THEN 'due'
 WHEN b.status='PENDING' AND b.due>$2 AND b.due<=$2::date+$4::integer THEN 'soon'
 WHEN b.status IN ('RECEIVED','CONFIRMED') AND b.seen_overdue AND b.payment_id=ANY($5::text[]) THEN 'settled' END AS event
 FROM notice_invoices b WHERE b.reference=$1 AND b.payment_id=ANY($3::text[])
 ), events AS (
 SELECT DISTINCT ON(event) event,payment_id,due,cents FROM bills WHERE event IS NOT NULL
 ORDER BY event,CASE WHEN event='soon' THEN due END,due DESC,payment_id
 )
 INSERT INTO account_notices(organization_id,recipient,reference,event,payment_id,due,cents,delivered_at)
 SELECT c.psychologist_id,c.recipient,c.reference,e.event,e.payment_id,e.due,e.cents,$6::timestamptz
 FROM contract c CROSS JOIN events e
 UNION ALL SELECT c.psychologist_id,c.recipient,c.reference,'confirmed',NULL,NULL,NULL,$6::timestamptz FROM contract c
 WHERE $7 AND c.status='ACTIVE' AND EXISTS(SELECT FROM platform_conversions v WHERE v.reference=c.reference)
 UNION ALL SELECT c.psychologist_id,c.recipient,c.reference,'ended',NULL,NULL,NULL,$6::timestamptz FROM contract c
 WHERE $8 AND c.status IN ('INACTIVE','EXPIRED') ON CONFLICT DO NOTHING`,
    [ref, day, ids, lead, previousLate, now, converted, closed],
  )
}

export async function noticeLetter(
  tx: PoolClient,
  job: { id: string; psychologist_id: string; notice_epoch: number },
  mode: Mode,
  clock: () => Date,
  zone: string,
) {
  const org = job.psychologist_id
  // Proteger suspensão e transições financeiras, sem bloquear agendamento.
  // O job já está reservado: não esperar por uma conciliação que pode estar
  // enfileirando avisos. A fila adia pela mesma referência, sem novo envio.
  if (!(await holdActiveOffice(tx,org))) return
  if (!(await tryNoticeLock(tx,org))) return 'busy' as const
  const account = (
    await tx.query(
      `SELECT a.id,a.email,n.version FROM owner_inbox n
 JOIN memberships m ON m.organization_id=n.organization_id AND m.account_id=n.recipient
 JOIN accounts a ON a.id=m.account_id JOIN professional_profiles p ON p.organization_id=m.organization_id AND p.account_id=m.account_id
 WHERE n.id=$1 AND n.organization_id=$2 AND m.role='owner' AND m.active AND a.active AND a.session_version=$3
 FOR SHARE OF a,m,p`,
      [job.id, org, job.notice_epoch],
    )
  ).rows[0]
  if (!account) return
  if(account.version!=null) await tx.query('LOCK TABLE platform_prices IN SHARE MODE')
  const now = clock(),
    day = new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(now)
  const result = await tx.query<Entry>(
    `WITH trial AS (${trialDue})
 SELECT ${projection} FROM owner_inbox n
 LEFT JOIN platform_subscriptions s ON s.reference=n.reference AND s.psychologist_id=n.organization_id
 LEFT JOIN platform_stops x ON x.reference=s.reference
 LEFT JOIN notice_invoices i ON i.reference=s.reference AND i.payment_id=n.payment_id AND i.cents=n.cents AND i.due=n.due
 WHERE n.id=$3 AND n.organization_id=$2 AND n.recipient=$4 AND n.delivered_at<=$1 AND n.delivered_at>$1::timestamptz-make_interval(hours=>$8)
 AND (n.reference IS NULL OR n.environment=$5)
 AND CASE
 WHEN n.event='trial' THEN EXISTS(SELECT FROM trial t WHERE t.organization_id=n.organization_id AND t.days_before=n.days_before)
 WHEN n.event='withdrawn' THEN n.withdrawn AND s.retired_at IS NULL AND x.reference IS NULL
 WHEN n.version IS NOT NULL THEN NOT n.withdrawn AND EXISTS(SELECT FROM price_offers($6) f
   WHERE f.reference=n.reference AND f.version=n.version AND f.stage='offered' AND f.first_due=n.due AND f.old_cents=n.old_cents
    AND n.event=CASE WHEN f.starts<=$6 THEN 'effective' ELSE 'advance-'||(($6::date-(f.starts-f.notice))/f.cadence)::text END)
 WHEN n.event='confirmed' THEN s.status='ACTIVE' AND s.retired_at IS NULL AND x.reference IS NULL AND NOT s.failed
 AND EXISTS(SELECT FROM platform_conversions v JOIN platform_periods p USING(reference,payment_id) JOIN notice_invoices b USING(reference,payment_id) WHERE v.reference=s.reference)
 WHEN n.event='ended' THEN x.kind='subscription' AND x.state='stopped' AND s.status IN ('INACTIVE','EXPIRED') AND s.retired_at IS NULL AND NOT s.failed
 WHEN n.event='soon' THEN i.status='PENDING' AND i.due>$6 AND i.due<=$6::date+$7::int
 WHEN n.event='due' THEN i.status='PENDING' AND i.due=$6
 WHEN n.event='late' THEN i.status='OVERDUE' AND i.due<=$6 AND NOT EXISTS(SELECT FROM notice_invoices other WHERE other.reference=i.reference AND other.status='OVERDUE' AND other.due>i.due AND other.due<=$6)
 WHEN n.event='settled' THEN i.status IN ('RECEIVED','CONFIRMED') AND i.seen_overdue
 ELSE false END`,
    [now, org, job.id, account.id, mode, day, lead, maxHours],
  )
  const n = result.rows[0]
  if (n) return { ...describe(n, zone), email: account.email, path }
}

export function notificationRoutes(
  app: FastifyInstance,
  db: Pool,
  mode: Mode,
  clock: () => Date,
  zone: string,
  owner: (req: FastifyRequest, reply: FastifyReply) => Promise<string | null | undefined>,
) {
  const scope =
    'FROM owner_inbox n WHERE n.organization_id=$1 AND n.recipient=$2 AND (n.reference IS NULL OR n.environment=$3)'
  const pageInput = cursorPageInput.extend({ filter: z.enum(notificationFilters).default('all') })
  const filterSql = { all: '', unread: ' AND n.read_at IS NULL', read: ' AND n.read_at IS NOT NULL' } as const
  const unread = async (tx: PoolClient, args: (string | null)[]) =>
    (await tx.query<{ unread: number }>(
      'SELECT count(*)::int AS unread ' + scope + ' AND n.read_at IS NULL', args,
    )).rows[0].unread
  async function list(req: FastifyRequest, reply: FastifyReply, countOnly = false, input = pageInput.parse({})) {
    const org = await owner(req, reply)
    if (!org) return
    // O cursor vincula o escopo autorizado à sessão e aos parâmetros da página.
    const context = { list: 'notifications', organization: org, environment: mode, filter: input.filter, limit: input.limit }
    const cursor = countOnly ? null : readCursor(req.cookies.psique!, context, input.cursor)
    if (cursor && !z.iso.datetime().safeParse(cursor.order).success)
      return reply.code(400).send({ message: 'Cursor inválido. Atualize a lista.' })
    const now = clock()
    const day = new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(now)
    if (mode) await deliverNotices(db, day, now, mode, org)
    return ownerWrite(db, org, req, async (tx, a) => {
      await insertTrial(tx, clock(), [org])
      const args = [org, a.id, mode]
      if (countOnly) return { unread: await unread(tx, args) }
      // Contagem global e itens no mesmo snapshot, sem carregar todo o inbox.
      // A chave UTC preserva microssegundos (Date do JS perde microssegundos).
      const messages = (await tx.query<Entry & { unread: number; page_order: string }>(
        'WITH total AS (SELECT count(*)::int AS unread ' + scope + ' AND n.read_at IS NULL) ' +
        'SELECT total.unread,p.* FROM total LEFT JOIN LATERAL (SELECT ' + projection +
        ",to_char(n.delivered_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS page_order " +
        scope + filterSql[input.filter] +
        ' AND ($4::timestamptz IS NULL OR (n.delivered_at,n.id)<($4::timestamptz,$5::uuid))' +
        ' ORDER BY n.delivered_at DESC,n.id DESC LIMIT $6) p ON true ORDER BY p.delivered_at DESC,p.id DESC',
        [...args,cursor?.order ?? null,cursor?.id ?? null,input.limit+1],
      )).rows
      const rows = messages.filter(n=>n.id).slice(0,input.limit)
      const last = rows.at(-1)
      return {
        unread: messages[0].unread,
        items: rows.map(n=>({ id:n.id,created:n.delivered_at,read:n.read_at,category:n.version?'price':n.event,...describe(n,zone) })),
        next_cursor: last && messages.length>input.limit ? pageCursor(req.cookies.psique!,context,{id:last.id,order:last.page_order}) : null,
      }
    })
  }
  app.get('/api/notifications', async (req, reply) => {
    const { count } = z.strictObject({ count: z.literal('1').optional() }).parse(req.query)
    // Compatibilidade de GET: agora no máximo a primeira página, com cursor explícito.
    return list(req, reply, !!count)
  })
  app.post('/api/notifications/page', async (req, reply) => {
    z.strictObject({}).parse(req.query)
    return list(req, reply, false, pageInput.parse(req.body))
  })
  app.post('/api/notifications/read', async (req, reply) => {
    const org = await owner(req, reply)
    if (!org) return
    z.strictObject({}).parse(req.query)
    const { id } = z.strictObject({ id: z.uuid() }).parse(req.body)
    const read = await ownerWrite(db, org, req, async (tx, a) => {
      const row = (
        await tx.query(
          'SELECT version FROM owner_inbox WHERE organization_id=$1 AND recipient=$2 AND id=$3 AND (reference IS NULL OR environment=$4)',
          [org, a.id, id, mode],
        )
      ).rows[0]
      if (!row) return
      const table = row.version ? 'platform_notices' : 'account_notices'
      const updated = (
        await tx.query(
          'UPDATE ' +
            table +
            ' SET read_at=coalesce(read_at,$1) WHERE id=$2 AND recipient=$3 RETURNING read_at',
          [clock(), id, a.id],
        )
      ).rows[0]
      return updated ? { read: updated.read_at, unread: await unread(tx, [org,a.id,mode]) } : undefined
    })
    return read ?? reply.code(404).send({ message: 'Aviso indisponível.' })
  })
}
