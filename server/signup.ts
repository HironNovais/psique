import { cursorPageInput, pageCursor, readCursor } from './paging.ts'
import { createHmac } from 'node:crypto'
import { z } from 'zod'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { price } from './pricing.ts'
import { linkCheck, requestReset, signupActivation, type SignupReview } from '../contracts.ts'
import { hashPassword, tokenHash } from './auth.ts'
import { transaction } from './owner-access.ts'
import type { Mail } from './mail.ts'

const empty = z.strictObject({})
const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } })
const invalid = (reply: FastifyReply) =>
  reply.code(400).send({ message: 'Link inválido, substituído ou vencido. Solicite um novo link.' })
const day = 86400000
type Activation = z.infer<typeof signupActivation>
const lockEmail = (tx: PoolClient, email: string) =>
  tx.query("SELECT pg_advisory_xact_lock(hashtextextended('signup:'||$1,0))", [email])

export type SignupSettings = {
  TRIAL_DAYS?: string
  TRIAL_NOTICE_DAYS?: string
  SIGNUP_HOURS?: string
  SIGNUP_HMAC_KEY?: string
}
export function signupTag(localKey: Buffer, configured?: string) {
  const key = configured
    ? Buffer.from(
        z
          .string()
          .regex(/^[0-9a-f]{64}$/i)
          .parse(configured),
        'hex',
      )
    : createHmac('sha256', localKey).update('psique/signup/local/v1').digest()
  return (text: string) => createHmac('sha256', key).update(text).digest('hex')
}
export function signupRoutes(
  app: FastifyInstance,
  db: Pool,
  mail: Mail,
  clock: () => Date,
  localKey: Buffer,
  settings: SignupSettings,
) {
  const days = z.coerce
    .number()
    .int()
    .min(1)
    .max(365)
    .parse(settings.TRIAL_DAYS ?? 30)
  const hours = z.coerce
    .number()
    .int()
    .min(1)
    .max(168)
    .parse(settings.SIGNUP_HOURS ?? 24)
  const offsets = z
    .array(z.coerce.number().int().min(1).max(365))
    .parse((settings.TRIAL_NOTICE_DAYS ?? '7,3').split(',').filter(Boolean))
  const notices = [...new Set([...offsets.filter((n) => n < days), 0])].sort((a, b) => b - a)
  const info = { days, hours, cooldown: 60 }
  const tag = signupTag(localKey, settings.SIGNUP_HMAC_KEY)
  async function protectKey(tx: PoolClient) {
    const fingerprint = tag('psique/signup/version/1')
    await tx.query('INSERT INTO signup_key(fingerprint) VALUES($1) ON CONFLICT DO NOTHING', [
      fingerprint,
    ])
    if (!(await tx.query('SELECT FROM signup_key WHERE fingerprint=$1', [fingerprint])).rowCount)
      throw Object.assign(new Error('Chave de cadastro incompatível'), { statusCode: 503 })
  }
  const base = '/api/signup'
  app.get(base, async () => ({ ...info, price: await price(db, clock()) }))
  app.post(base + '/request', limit(8), async (req, reply) => {
    empty.parse(req.query)
    const { email } = requestReset.parse(req.body)
    // Mesma operação para qualquer e-mail, inclusive contas e convites anteriores.
    const id = await transaction(db, async (tx) => {
      await protectKey(tx)
      await lockEmail(tx, email)
      const now = clock()
      const {
        rows: [usage],
      } = await tx.query(
        `SELECT count(*)::int AS total,max(requested_at) AS latest
     FROM signup_requests WHERE email=$1 AND requested_at>$2`,
        [email, new Date(+now - day)],
      )
      if (
        usage.total >= 5 ||
        (usage.latest && +now - usage.latest.getTime() < info.cooldown * 1000)
      )
        return
      await tx.query(
        'UPDATE signup_requests SET token_hash=NULL WHERE email=$1 AND token_hash IS NOT NULL',
        [email],
      )
      const job = mail.issue()
      await tx.query(
        `INSERT INTO signup_requests(id,email,token_hash,requested_at,expires_at)
       VALUES($1,$2,$3,$4,$5)`,
        [job.id, email, job.hash, now, new Date(+now + hours * 3600000)],
      )
      await tx.query("INSERT INTO mail_outbox(id,kind,signup_id) VALUES($1,'signup',$1)", [job.id])
      return job.id
    })
    await mail.flush(id)
    return reply.code(202).send({ received: true })
  })
  async function candidate(token: string) {
    const {
      rows: [item],
    } = await db.query(
      `SELECT id,email FROM signup_requests
     WHERE token_hash=$1 AND expires_at>$2`,
      [tokenHash(token), clock()],
    )
    return item
  }
  app.post(base + '/check', limit(15), async (req, reply) => {
    empty.parse(req.query)
    const { token } = linkCheck.parse(req.body)
    const item = await candidate(token)
    if (!item) return invalid(reply)
    const approved = await db.query(
      `SELECT FROM signup_reviews r JOIN signup_requests q ON r.request_id=q.id
 WHERE q.email=$1 AND decision='without_trial' AND decided_at<=(SELECT requested_at FROM signup_requests WHERE id=$2)
 AND NOT EXISTS (SELECT FROM organization_trials WHERE review_id=r.id)`,
      [item.email, item.id],
    )
    return { ...info, email: item.email, exception: !!approved.rowCount }
  })
  async function enroll(
    tx: PoolClient,
    data: Activation,
    request: { email: string; id: string },
    password: string,
  ) {
    const { email, id } = request
    await protectKey(tx)
    await lockEmail(tx, email)
    const document = tag('psique/document/v1/' + data.document)
    // Serializar responsáveis iguais, inclusive com e-mails diferentes.
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,1))', [document])
    if (data.crp) {
      const [region, registration] = data.crp.split('/')
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,2))', [
        region + '/' + Number(registration),
      ])
    }
    const {
      rows: [challenge],
    } = await tx.query(
      'SELECT expires_at FROM signup_requests WHERE id=$1 AND token_hash=$2 FOR UPDATE',
      [id, tokenHash(data.token)],
    )
    if (!challenge || challenge.expires_at <= clock()) return
    const {
      rows: [conflict],
    } = await tx.query<{ reason: SignupReview['reason'] | null }>(
      `
     SELECT CASE
     WHEN EXISTS(SELECT FROM accounts WHERE email=$1) THEN 'identity'
     WHEN EXISTS(SELECT FROM team_invites WHERE email=$1 AND state='pending' AND expires_at>$4) THEN 'invite'
     WHEN EXISTS(SELECT FROM professional_profiles WHERE crp=$2 OR
      (split_part(crp,'/',1)=split_part($2,'/',1) AND ltrim(split_part(crp,'/',2),'0')=ltrim(split_part($2,'/',2),'0'))) THEN 'registry'
     WHEN EXISTS(SELECT FROM organization_trials WHERE document_tag=$3) THEN 'document' END AS reason`,
      [email, data.crp, document, clock()],
    )
    const params = [id, data.name, data.organization, data.activity, data.crp, document]
    const review =
      conflict.reason === 'document' && data.without_trial === 'yes'
        ? (
            await tx.query(
              `SELECT r.id FROM signup_reviews r JOIN signup_requests q ON q.id=r.request_id
       WHERE q.email=$1 AND r.name=$2 AND r.organization=$3 AND r.activity=$4 AND r.crp IS NOT DISTINCT FROM $5
       AND r.document_tag=$6 AND r.decision='without_trial' AND r.decided_at <= (SELECT requested_at FROM signup_requests WHERE id=$7)
       AND NOT EXISTS(SELECT FROM organization_trials WHERE review_id=r.id) ORDER BY r.decided_at DESC LIMIT 1 FOR UPDATE OF r`,
              [email, ...params.slice(1), id],
            )
          ).rows[0]
        : null
    let reason = conflict.reason
    const now = clock()
    if (challenge.expires_at <= now) return
    await tx.query('UPDATE signup_requests SET token_hash=NULL,verified_at=$2 WHERE id=$1', [
      id,
      now,
    ])
    if (!reason && data.without_trial)
      throw Object.assign(new Error('Dados incompatíveis'), { statusCode: 400 })
    if (!reason || review) {
      await tx.query('SAVEPOINT registration')
      try {
        const {
          rows: [account],
        } = await tx.query(
          `INSERT INTO accounts(role,email,name,password_hash,active,email_verified_at)
         VALUES('member',$1,$2,$3,true,$4) RETURNING id`,
          [email, data.name, password, now],
        )
        const {
          rows: [org],
        } = await tx.query(
          "INSERT INTO organizations(name,plan) VALUES($1,'monthly') RETURNING id",
          [data.organization],
        )
        await tx.query(
          "INSERT INTO memberships(organization_id,account_id,role) VALUES($1,$2,'owner')",
          [org.id, account.id],
        )
        await tx.query(
          'INSERT INTO professional_profiles(organization_id,account_id,display_name,activity,crp) VALUES($1,$2,$3,$4,$5)',
          [org.id, account.id, data.name, data.activity, data.crp],
        )
        const duration = review ? 0 : days
        await tx.query(
          `INSERT INTO organization_trials(organization_id,account_id,request_id,document_tag,started_at,ends_at,days,notice_days,review_id,consent_version)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'signup-v1')`,
          [
            org.id,
            account.id,
            id,
            document,
            now,
            new Date(+now + duration * day),
            duration,
            review ? [] : notices,
            review?.id,
          ],
        )
        await tx.query(
          `INSERT INTO trial_events(organization_id,days_before,due_at)
         SELECT organization_id,n,ends_at-n*interval '24 hours' FROM organization_trials CROSS JOIN LATERAL unnest(notice_days) AS n WHERE organization_id=$1`,
          [org.id],
        )
        return 'activated'
      } catch (e) {
        const constraint = (e as { constraint?: string }).constraint
        if (constraint === 'accounts_email_key') reason = 'identity'
        else if (constraint === 'professional_profiles_crp_key') reason = 'registry'
        else throw e
        await tx.query('ROLLBACK TO SAVEPOINT registration')
      }
    }
    await tx.query(
      `INSERT INTO signup_reviews(request_id,name,organization,activity,crp,document_tag,reason) VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [...params, reason],
    )
    return 'review'
  }
  app.post(base + '/activate', limit(10), async (req, reply) => {
    empty.parse(req.query)
    const data = signupActivation.parse(req.body)
    const entry = await candidate(data.token)
    if (!entry) return invalid(reply)
    if (data.days !== days)
      return reply
        .code(409)
        .send({ message: 'O prazo mudou. Abra o link original e confira as condições.' })
    const password = await hashPassword(data.password)
    const result = await transaction(db, (tx) => enroll(tx, data, entry, password))
    if (!result) return invalid(reply)
    return { result }
  })
}

// Registrado no escopo protegido pelo hook de Super Admin.
export function signupReviewRoutes(admin: FastifyInstance, db: Pool, clock: () => Date) {
  const path = '/signup-reviews'
  // A leitura do cadastro não depende apenas do hook: conferir novamente
  // a sessão administrativa dentro da transação que lê a fila.
  async function readReviews(req: FastifyRequest, reply: FastifyReply, input: z.output<typeof cursorPageInput>) {
    const context = { list: 'signup-reviews', limit: input.limit }
    const cursor = readCursor(req.cookies.psique ?? '', context, input.cursor)
    if (cursor && cursor.order !== 'unknown' && !z.iso.datetime().safeParse(cursor.order).success)
      return reply.code(400).send({ message: 'Cursor inválido. Atualize a lista.' })
    const result = await transaction(db, async tx => {
      const access = await tx.query(
        "SELECT FROM accounts a JOIN sessions s ON s.account_id=a.id AND s.version=a.session_version WHERE a.role='admin' AND a.active AND s.organization_id IS NULL AND s.token_hash=$1 AND s.expires_at>clock_timestamp() FOR SHARE OF a,s",
        [tokenHash(req.cookies.psique ?? '')],
      )
      if (!access.rowCount) return
      // Legado sem verified_at permanece por último, sem estimar uma data.
      const {rows} = await tx.query<SignupReview & { page_order: string }>(
        `SELECT r.id,r.name,r.organization,q.email,q.verified_at,r.reason,
      coalesce(to_char(q.verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'unknown') AS page_order
      FROM signup_reviews r JOIN signup_requests q ON q.id=r.request_id
      WHERE r.decision IS NULL AND ($1::text IS NULL OR (coalesce(q.verified_at,'infinity'::timestamptz),r.id)>
       (CASE WHEN $1='unknown' THEN 'infinity'::timestamptz ELSE $1::timestamptz END,$2::uuid))
      ORDER BY coalesce(q.verified_at,'infinity'::timestamptz),r.id LIMIT $3`,
        [cursor?.order ?? null,cursor?.id ?? null,input.limit+1],
      )
      const items = rows.slice(0,input.limit)
      const last = items.at(-1)
      return { items:items.map(({page_order,...item})=>item),
        next_cursor:last && rows.length>input.limit ? pageCursor(req.cookies.psique!,context,{id:last.id,order:last.page_order}) : null }
    })
    return result ?? reply.code(403).send({message:'Acesso revogado.'})
  }
  admin.get(path, async (req, reply) => {
    empty.parse(req.query)
    const page = await readReviews(req,reply,cursorPageInput.parse({limit:100}))
    // A rota histórica retorna array (máximo 100), ainda compatível. Interface
    // e novas integrações usam /page, que inclui o cursor para todo o histórico.
    if (!('items' in page)) return page
    if(page.next_cursor) reply.header('X-Psique-Next-Cursor',page.next_cursor).header('X-Psique-Page-Limit','100')
    return page.items
  })
  admin.post(path + '/page', limit(30), async (req, reply) => {
    empty.parse(req.query)
    return readReviews(req, reply, cursorPageInput.parse(req.body))
  })
  admin.post(path + '/:id', limit(20), async (req, reply) => {
    empty.parse(req.query)
    const { id } = z.strictObject({ id: z.uuid() }).parse(req.params)
    const { decision } = z
      .strictObject({ decision: z.enum(['closed', 'without_trial']) })
      .parse(req.body)
    const result = await db.query(
      `WITH actor AS (SELECT a.id FROM accounts a JOIN sessions s ON s.account_id=a.id
    WHERE a.role='admin' AND a.active AND s.token_hash=$1 AND s.version=a.session_version
     AND s.expires_at>clock_timestamp() FOR SHARE OF a,s)
   UPDATE signup_reviews SET decision=$3,decided_by=actor.id,decided_at=$4 FROM actor
   WHERE signup_reviews.id=$2 AND decision IS NULL AND ($3='closed' OR reason='document')`,
      [tokenHash(req.cookies.psique ?? ''), id, decision, clock()],
    )
    if (!result.rowCount)
      return reply.code(409).send({ message: 'Decisão indisponível. Atualize a lista.' })
    return { saved: true }
  })
}

// Leitura da etapa atual da avaliação. Usar a chave (organization_id, days_before)
// para deduplicar a entrega. Uma etapa vencida substitui o aviso anterior.
export async function currentTrialNotice(db: Pool, organization: string, now: Date) {
  const {
    rows: [notice],
  } = await db.query<{ organization_id: string; days_before: number; due_at: Date; ends_at: Date }>(
    `
 SELECT e.organization_id,e.days_before,e.due_at,t.ends_at FROM trial_events e
 JOIN organization_trials t USING(organization_id) JOIN organizations o ON o.id=e.organization_id
 WHERE e.organization_id=$1 AND o.active AND e.due_at<=$2
 AND NOT EXISTS(SELECT FROM platform_conversions v WHERE v.psychologist_id=o.id) ORDER BY e.due_at DESC LIMIT 1`,
    [organization, now],
  )
  return notice
}
