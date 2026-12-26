import { directoryRoutes } from './directory.ts'
import { clinicalRoutes } from './clinical-records.ts'
import { directoryPage, officeMatch } from './admin-paging.ts'
import { errorContract } from './error-contract.ts'
import { RuntimeHealth, runtimeHealthReport } from './runtime-health.ts'
import { platformPayerTag } from './platform-payer.ts'
import { receivingRoutes } from './receiver-orders.ts'
import { receiverHook } from './receiver-hooks.ts'
import { receiverRoutes, receiverFromEnv, type ReceiverConfig } from './receiver.ts'
import { notificationRoutes } from './notifications.ts'
import { appearance, preferenceRoutes } from './preferences.ts'
import { careAccess, revalidateMembership } from './care.ts'
import { type SignupSettings, signupRoutes, signupReviewRoutes } from './signup.ts'
import { teamRoutes } from './team.ts'
import { allowed, type Permission, registerPractice, directoryFields } from './organizations.ts'
import { leadPageInput, reviewPageInput, pageCursor, readCursor, contactMatch } from './paging.ts'
import type { Contact, LeadReview } from '../contracts.ts'
import { contactCount, receiveLead, pendingReviews, keepSeparate } from './leads.ts'
import { assertSchemaReady, withCreationAccess } from './db.ts'
import Fastify, { type FastifyRequest, type FastifyReply } from 'fastify'
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import { exportRoutes } from './export.ts'
import type { Socket } from 'node:net'
import { resolve } from 'node:path'
import { readFile, readdir } from 'node:fs/promises'
import type { Pool, PoolClient } from 'pg'
import { randomBytes, randomUUID } from 'node:crypto'
import { transaction } from './owner-access.ts'
import { z } from 'zod'
import { staffLogin, psychologist, lead, status } from '../contracts.ts'
import { profileRoutes } from './profile.ts'
import { mayAdmit, registerVerificationRoutes, adminVerificationRoutes } from './verification.ts'
import { current, hashPassword, login, tokenHash } from './auth.ts'

import { billingRoutes, webhookPath } from './billing-routes.ts'
import { platformFromEnv, type Platform } from './asaas.ts'
import { createMail, localSetup, type MailSetup } from './mail.ts'
import { chargeRoutes, chargeHook } from './charges.ts'
import { localCharges, type ChargeProvider } from './charge-provider.ts'
import { googleRoutes } from './google-routes.ts'
import { googleFromEnv, type GoogleConfig } from './google.ts'
import { recoveryRoutes } from './recovery.ts'
import { portalRoutes } from './portal.ts'
import { clinicRoutes } from './clinic.ts'

const limits = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } })
export async function createApp(
  db: Pool,
  serveWeb = true,
  setup?: MailSetup,
  clock = () => new Date(),
  zone = process.env.CLINIC_TIMEZONE ?? 'America/Sao_Paulo',
  google: GoogleConfig | null = googleFromEnv(),
  platform: Platform | null = platformFromEnv(),
  charges: ChargeProvider = localCharges(db),
  localSecret = process.env.LOCAL_CHARGE_WEBHOOK_TOKEN,
  simulator = process.env.LOCAL_CHARGE_SIMULATION,
  signup: SignupSettings = {
    TRIAL_DAYS: process.env.TRIAL_DAYS,
    TRIAL_NOTICE_DAYS: process.env.TRIAL_NOTICE_DAYS,
    SIGNUP_HOURS: process.env.SIGNUP_HOURS,
    SIGNUP_HMAC_KEY: process.env.SIGNUP_HMAC_KEY,
  },
  receiver: ReceiverConfig | null = receiverFromEnv(),
  // Injetado explicitamente pelas fixtures; não existe configuração de ambiente para contornar revisão.
  syntheticAdmission = false,
) {
  const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(clock())
  const simulation =
    simulator === 'true' &&
    receiver?.mode !== 'production' &&
    platform?.mode !== 'production' &&
    (!process.env.ASAAS_PLATFORM_ENV || process.env.ASAAS_PLATFORM_ENV === 'sandbox')
  const delivery = setup ?? (await localSetup(resolve('private/outbox')))
  const receiving =
    !simulation &&
    receiver &&
    platform &&
    platform.mode === receiver.mode &&
    platform.walletForSeparation
      ? { config: receiver, platform }
      : null
  const mail = createMail(db, delivery, clock, zone, simulation, platform?.mode ?? null, receiving)
  const app = Fastify({ bodyLimit: 8192, requestIdHeader:false, genReqId:()=>randomUUID() })
  errorContract(app)
  const health = new RuntimeHealth({ mail: true, billing: !!platform, calendar: !!google, receiver: !!receiving })
  app.decorate('runtimeHealth', health)
  // No Node 24, closeIdleConnections não alcança pré-conexões TCP sem
  // primeiro pedido. Preserve inclusive cabeçalhos parcialmente recebidos.
  const fresh = new Set<Socket>()
  let stopping = false
  app.server.on('connection', (socket) => {
    if (stopping && socket.bytesRead === 0) return socket.destroy()
    fresh.add(socket)
    socket.once('close', () => fresh.delete(socket))
  })
  app.server.on('request', (request, response) => {
    fresh.delete(request.socket)
    // Um pedido ativo no início da parada pode voltar a ficar ocioso
    // depois da varredura de server.close(). Aguarde o fim da resposta.
    response.once('finish', () => {
      if (stopping) setImmediate(() => app.server.closeIdleConnections())
    })
  })
  app.addHook('preClose', async () => {
    stopping = true
    for (const socket of fresh) if (socket.bytesRead === 0) socket.destroy()
  })

  await app.register(cookie)
  await app.register(rateLimit, { global: false })
  app.addHook('onRequest', async (request, reply) => {
    reply
      .header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .header(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      )
    // A aba vincula formulários à sessão que carregou o painel ou portal.
    // O identificador só detecta troca de cookie. A autorização continua no servidor.
    const route = request.routeOptions.url ?? ''
    const portal = route.startsWith('/api/portal/')
    const cookie = portal ? request.cookies.psique_patient : request.cookies.psique
    const expected = request.headers['x-psique-context']
    if (cookie && (expected || route === '/api/me' || (route === '/api/portal/me' || route === '/api/portal/summary'))) {
      const context = tokenHash((portal ? 'portal:' : 'staff:') + cookie)
      if (expected && expected !== context)
        return reply
          .code(409)
          .header('X-Psique-Refresh', '1')
          .send({ message: 'A sessão mudou em outra aba. Reabra o formulário.',code:'session_changed' })
      if (route === '/api/me' || (route === '/api/portal/me' || route === '/api/portal/summary'))
        reply.header('X-Psique-Context', context)
    }
    // O navegador não envia um cabeçalho personalizado entre origens sem preflight. Sem CORS.
    if (
      request.routeOptions.url !== webhookPath &&
      request.routeOptions.url !== chargeHook &&
      request.routeOptions.url !== receiverHook &&
      !['GET', 'HEAD'].includes(request.method) &&
      request.headers['x-psique'] !== '1'
    ) {
      return reply.code(403).send({ message: 'Origem não autorizada.' })
    }
  })
  app.get('/api/ready', async (_, reply) => {
    try {
      await assertSchemaReady(db)
      return { ready: true }
    } catch {
      return reply.code(503).send({ ready: false })
    }
  })
  app.setErrorHandler(
    (error: Error & { statusCode?: number; code?: string; constraint?: string }, _, reply) => {
      if (error instanceof z.ZodError) {
        return reply
          .code(400)
          .send({ message: 'Revise os campos.', code:'validation', fields: z.flattenError(error).fieldErrors })
      }
      if (error.code === '23P01' && ['appointment_patient_no_overlap','appointment_no_overlap'].includes(error.constraint ?? ''))
        return reply.code(409).send({message:'O paciente ou profissional já tem uma consulta nesse horário.'})
      if (error.constraint === 'patient_cpf_locked')
        return reply.code(409).send({ message: 'O CPF já foi registrado e não pode ser alterado.',code:'immutable_identity' })
      if (error.constraint === 'patient_source_lead')
        return reply.code(409).send({ message: 'Este contato já foi convertido em paciente.',code:'already_converted' })
      if (
        error.code === '23505' &&
        ['accounts_email_key', 'professional_profiles_crp_key', 'unique_patient_email'].includes(
          error.constraint ?? '',
        )
      ) {
        const field = error.constraint === 'professional_profiles_crp_key' ? 'crp' : 'email'
        return reply
          .code(409)
          .send({ message: 'Revise os campos.', code:'duplicate', fields: { [field]: ['Já cadastrado.'] } })
      }
      if (
        error.code === '23503' &&
        ['appointment_patient', 'assigned_patient'].includes(error.constraint ?? '')
      ) {
        return reply
          .code(409)
          .send({
            code:'linked_history',
            message:
              'Não é possível excluir este paciente. Há consultas vinculadas, inclusive no histórico.',
          })
      }
      const code = error.statusCode ?? 500
      reply
        .code(code)
        .send({
          message:
            code === 429
              ? 'Muitas tentativas. Aguarde um minuto.'
              : code < 500
                ? 'Solicitação inválida.'
                : 'Não foi possível concluir. Tente novamente.',
        })
    },
  )

  app.get(
    '/api/professionals',
    async () =>
      (
        await db.query(
          `SELECT psychologist_id, name, crp FROM office_directory WHERE active AND NOT billing_restricted(billing_blocked,billing_grace_until,$1,trial_expired(psychologist_id,$2)) AND ($3::boolean OR professional_can_admit(psychologist_id,(SELECT account_id FROM memberships WHERE organization_id=psychologist_id AND role='owner'))) ORDER BY name, crp`,
          [today(), clock(), syntheticAdmission],
        )
      ).rows,
  )

  app.get(
    '/api/portal/professionals',
    async () =>
      (
        await db.query(
          'SELECT psychologist_id,name,crp FROM office_directory WHERE active ORDER BY name,crp',
        )
      ).rows,
  )
  app.post('/api/leads', limits(15), async (req, reply) => {
    z.strictObject({}).parse(req.query)
    const data = lead.parse(req.body)
    const result = await withCreationAccess(db, data.psychologist_id, today, clock, async (tx) =>
      (await mayAdmit(tx, data.psychologist_id, null, syntheticAdmission))
        ? receiveLead(tx, data, clock)
        : null,
    )
    if (!result)
      return reply
        .code(409)
        .send({
          message: 'Profissional indisponível.',
          fields: { psychologist_id: ['Escolha outro profissional.'] },
        })
    return reply.code(201).send({ received: true })
  })

  await recoveryRoutes(app, db, mail, delivery.key, clock)
  directoryRoutes(app, db, today, clock)
  profileRoutes(app, db, mail, delivery.key, clock, signup.SIGNUP_HMAC_KEY)
  registerVerificationRoutes(app, db, clock)
  app.post('/api/login', limits(10), async (req, reply) => {
    const data = staffLogin.parse(req.body)
    const result = await login(db, data.email, data.password, data.factor, delivery.key, clock())
    if (!result) return reply.code(401).send({ message: 'Confira o e-mail e a senha.' })
    if (result.factorRequired)
      return reply.code(401).send({
        code: 'factor_required',
        message: 'Informe o código do aplicativo ou um código de recuperação.',
        ...(data.factor && { fields: { factor: ['Código inválido ou já utilizado. Tente outro.'] } }),
      })
    const { token } = result
    await db.query('DELETE FROM sessions WHERE expires_at<=now() OR token_hash=$1', [
      tokenHash(req.cookies.psique ?? ''),
    ])
    reply.setCookie('psique', token, {
      httpOnly: true,
      path: '/',
      sameSite: 'strict',
      secure: process.env.COOKIE_SECURE === 'true',
      maxAge: 8 * 3600,
    })
    return { authenticated: true }
  })
  app.post('/api/logout', async (req, reply) => {
    await db.query('DELETE FROM sessions WHERE token_hash=$1', [
      tokenHash(req.cookies.psique ?? ''),
    ])
    reply.clearCookie('psique', { path: '/' })
    return { authenticated: false }
  })

  async function authorize(req: FastifyRequest, reply: FastifyReply, permission: Permission) {
    const user = await current(db, req, today(), clock())
    if (!user) {
      reply.code(401).send({ message: 'Entre novamente.' })
      return
    }
    if (!allowed(user, permission)) {
      reply.code(403).send({ message: 'Acesso restrito.' })
      return
    }
    return { ...user, simulation: user.role !== 'staff' && simulation }
  }
  preferenceRoutes(
    app,
    db,
    async (req, reply) => (await authorize(req, reply, 'owner'))?.organization_id,
    mail.minutes,
    today,
    clock,
    syntheticAdmission,
  )
  signupRoutes(app, db, mail, clock, delivery.key, signup)
  teamRoutes(
    app,
    db,
    async (req, reply) => (await authorize(req, reply, 'owner'))?.organization_id,
    mail,
    clock,
    today,
  )
  receiverRoutes(
    app,
    db,
    async (req, reply) => (await authorize(req, reply, 'owner'))?.organization_id,
    clock,
    receiver,
    platform,
    simulation,
  )
  if (receiving)
    receivingRoutes(
      app,
      { db, b: receiving, clock, zone },
      async (req, reply) => (await authorize(req, reply, 'owner'))?.organization_id,
      mail,
    )
  chargeRoutes(
    app,
    db,
    async (req, reply) => (await authorize(req, reply, 'owner'))?.organization_id,
    charges,
    mail,
    clock,
    zone,
    localSecret === platform?.webhook ||
      localSecret === process.env.ASAAS_PLATFORM_KEY ||
      localSecret === process.env.ASAAS_PLATFORM_WEBHOOK_TOKEN
      ? undefined
      : localSecret,
    receiving,
  )
  notificationRoutes(
    app,
    db,
    platform?.mode ?? null,
    clock,
    zone,
    async (req, reply) => (await authorize(req, reply, 'owner'))?.organization_id,
  )
  await billingRoutes(app, db, platform, authorize, clock, zone, platformPayerTag(delivery.key))
  const care = careAccess(
    app,
    db,
    (req, reply) => authorize(req, reply, 'profile'),
    clock,
    zone,
    syntheticAdmission,
  )
  await googleRoutes(app, db, care, google, clock)
  await portalRoutes(app, db, mail, clock, zone, care)
  exportRoutes(app, db, clock, zone, mail)
  await clinicRoutes(app, db, care, clock, zone, simulation, mail.receiverMode, syntheticAdmission)
  clinicalRoutes(app,db,clock,zone,delivery.key,syntheticAdmission)
  app.get('/api/me', async (req, reply) => {
    const user = await authorize(req, reply, 'profile')
    if (!user) return
    z.strictObject({}).parse(req.query)
    if (user.organization_id)
      return { ...user, appearance: await appearance(db, user.organization_id) }
    return user
  })

  app.get('/api/leads/reviews', async (req, reply) => {
    const user = await authorize(req, reply, 'review')
    if (!user) return
    z.strictObject({}).parse(req.query)
    const { rows } = await db.query(pendingReviews+' LIMIT 101', [user.organization_id])
    await revalidateMembership(db, req, user)
    if(rows.length>100)return reply.code(409).send({message:'Atualize a página para consultar todas as revisões.'})
    return rows
  })

  app.post('/api/leads/reviews/:id', async (req, reply) => {
    const user = await authorize(req, reply, 'review')
    if (!user) return
    z.strictObject({}).parse(req.query)
    z.strictObject({}).parse(req.body)
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    const result = await db.query(keepSeparate, [
      user.organization_id,
      id,
      tokenHash(req.cookies.psique!),
    ])
    if (!result.rowCount)
      return reply.code(404).send({ message: 'Revisão indisponível. Atualize a lista.' })
    return { reviewed: true }
  })

  app.get('/api/leads', async (req, reply) => {
    const user = await authorize(req, reply, 'contacts')
    if (!user) return
    const { count } = z.strictObject({ count: z.literal('1').optional() }).parse(req.query)
    if (count) {
      const result = (await db.query(contactCount, [user.organization_id])).rows[0]
      await revalidateMembership(db, req, user)
      return result
    }
    const { rows } = await db.query(
        `SELECT l.id,l.name,l.email,l.phone,l.created_at,l.last_contact_at,l.legacy_review,l.revision,
           (SELECT e.message FROM lead_events e WHERE e.psychologist_id=l.psychologist_id
             AND e.lead_id=l.id AND e.message IS NOT NULL ORDER BY e.sequence DESC LIMIT 1) AS message,
           EXISTS (SELECT FROM patients p WHERE p.psychologist_id=l.psychologist_id
             AND p.source_lead_id=l.id AND ($2='owner' OR ($2='professional' AND
               p.professional_id=(SELECT account_id FROM sessions WHERE token_hash=$3)))) AS converted
         FROM leads l WHERE l.psychologist_id=$1 AND l.merged_into IS NULL
         ORDER BY l.last_contact_at DESC,l.id LIMIT 101`,
        [user.organization_id, user.membership_role, tokenHash(req.cookies.psique!)],
    )
    await revalidateMembership(db, req, user)
    if(rows.length>100)return reply.code(409).send({message:'Atualize a página para usar a lista completa de contatos.'})
    return rows
  })


  app.post('/api/leads/page',async(req,reply)=>{
    const user=await authorize(req,reply,'contacts')
    if(!user)return
    z.strictObject({}).parse(req.query)
    const input=leadPageInput.parse(req.body)
    if((user.membership_role==='manager'||user.membership_role==='secretary')&&['converted','unconverted'].includes(input.filter))
      return reply.code(403).send({message:'Acesso restrito.'})
    const context={purpose:'contacts',org:user.organization_id,role:user.membership_role,search:input.search,filter:input.filter,limit:input.limit}
    let cursor:ReturnType<typeof readCursor>
    try{cursor=readCursor(req.cookies.psique!,context,input.cursor)}
    catch{return reply.code(400).send({message:'Cursor inválido. Atualize a lista.'})}
    if(cursor&&!z.iso.datetime().safeParse(cursor.order).success)
      return reply.code(400).send({message:'Cursor inválido.'})
    const {rows:[result]}=await db.query<{total:number;matching:number;items:Array<Contact&{page_time:string}>}>(
      `WITH visible AS MATERIALIZED (
        SELECT l.id,l.name,l.email,l.phone,l.created_at,l.last_contact_at,l.legacy_review,l.revision,
          EXISTS(SELECT FROM patients p WHERE p.psychologist_id=l.psychologist_id AND p.source_lead_id=l.id AND
            ($2='owner' OR ($2='professional' AND p.professional_id=(SELECT account_id FROM sessions WHERE token_hash=$3)))) AS converted
         FROM leads l WHERE l.psychologist_id=$1 AND l.merged_into IS NULL
      ), matching AS MATERIALIZED (
        SELECT * FROM visible l WHERE ($4::text='' OR ${contactMatch('l','$4::text')}) AND
          ($5::text='all' OR ($5='converted' AND converted) OR ($5='unconverted' AND NOT converted) OR ($5='legacy_review' AND legacy_review))
      ), page AS (
        SELECT l.*,to_char(l.last_contact_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS page_time,
          (SELECT e.message FROM lead_events e WHERE e.psychologist_id=$1 AND e.lead_id=l.id AND e.message IS NOT NULL ORDER BY e.sequence DESC LIMIT 1) AS message
         FROM matching l WHERE ($6::timestamptz IS NULL OR l.last_contact_at<$6 OR (l.last_contact_at=$6 AND l.id>$7::uuid))
         ORDER BY l.last_contact_at DESC,l.id LIMIT $8
      )
      SELECT (SELECT count(*)::int FROM visible) AS total,(SELECT count(*)::int FROM matching) AS matching,
        coalesce((SELECT json_agg(page ORDER BY page.last_contact_at DESC,page.id) FROM page),'[]'::json) AS items`,
      [user.organization_id,user.membership_role,tokenHash(req.cookies.psique!),input.search,input.filter,cursor?.order??null,cursor?.id??null,input.limit+1],
    )
    await revalidateMembership(db,req,user)
    const items=result.items.slice(0,input.limit),last=items.at(-1)
    return {total:result.total,matching:result.matching,items:items.map(({page_time,...item})=>({...item,created_at:new Date(item.created_at).toISOString(),last_contact_at:new Date(item.last_contact_at).toISOString()})),
      next_cursor:last&&result.items.length>input.limit?pageCursor(req.cookies.psique!,context,{order:last.page_time,id:last.id}):null}
  })
  app.post('/api/leads/reviews/page',async(req,reply)=>{
    const user=await authorize(req,reply,'review')
    if(!user)return
    z.strictObject({}).parse(req.query)
    const input=reviewPageInput.parse(req.body)
    const context={purpose:'contact-reviews',org:user.organization_id,role:user.membership_role,search:input.search,limit:input.limit}
    let cursor:ReturnType<typeof readCursor>
    try{cursor=readCursor(req.cookies.psique!,context,input.cursor)}
    catch{return reply.code(400).send({message:'Cursor inválido. Atualize as revisões.'})}
    if(cursor&&!/^\d{1,19}$/.test(cursor.order))return reply.code(400).send({message:'Cursor inválido.'})
    const {rows:[result]}=await db.query<{total:number;matching:number;items:Array<LeadReview&{page_sequence:string}>}>(
      `WITH pending AS MATERIALIZED (
        SELECT DISTINCT ON(email,phone,name,candidates,message) id,name,email,phone,message,received_at,candidates,sequence
          FROM lead_events WHERE psychologist_id=$1 AND kind='conflict' AND reviewed_at IS NULL
          ORDER BY email,phone,name,candidates,message,sequence DESC
      ), matching AS MATERIALIZED (
        SELECT * FROM pending r WHERE ($2::text='' OR ${contactMatch('r','$2::text')})
      ), page AS (
        SELECT id,name,email,phone,message,received_at,candidates,sequence::text AS page_sequence
          FROM matching WHERE ($3::bigint IS NULL OR sequence<$3 OR (sequence=$3 AND id>$4::uuid))
          ORDER BY sequence DESC,id LIMIT $5
      )
      SELECT (SELECT count(*)::int FROM pending) AS total,(SELECT count(*)::int FROM matching) AS matching,
        coalesce((SELECT json_agg(page ORDER BY page.page_sequence::bigint DESC,page.id) FROM page),'[]'::json) AS items`,
      [user.organization_id,input.search,cursor?.order??null,cursor?.id??null,input.limit+1],
    )
    await revalidateMembership(db,req,user)
    const items=result.items.slice(0,input.limit),last=items.at(-1)
    return {total:result.total,matching:result.matching,items:items.map(({page_sequence,...item})=>({...item,received_at:new Date(item.received_at).toISOString()})),
      next_cursor:last&&result.items.length>input.limit?pageCursor(req.cookies.psique!,context,{order:last.page_sequence,id:last.id}):null}
  })
  async function issueActivation(tx: PoolClient, accountId: string) {
    const job = mail.issue()
    const updated = await tx.query(
      "UPDATE accounts SET reset_hash=$2,reset_expires_at=clock_timestamp()+interval '24 hours' WHERE id=$1 AND active AND activation_pending AND id IN (SELECT id FROM account_access) RETURNING id",
      [accountId, job.hash],
    )
    if (!updated.rowCount) return undefined
    await tx.query("INSERT INTO mail_outbox(id,kind,account_id) VALUES($1,'account_reset',$2)", [
      job.id,
      accountId,
    ])
    return job.id
  }
  async function adminSession(tx: PoolClient, req: FastifyRequest) {
    return !!(
      await tx.query(
        "SELECT FROM accounts a JOIN sessions s ON s.account_id=a.id AND s.version=a.session_version WHERE s.token_hash=$1 AND s.organization_id IS NULL AND s.expires_at>clock_timestamp() AND a.active AND a.role='admin' FOR SHARE OF a,s",
        [tokenHash(req.cookies.psique ?? '')],
      )
    ).rowCount
  }
  await app.register(
    async (admin) => {
      admin.addHook('onRequest', async (req, reply) => {
        await authorize(req, reply, 'admin')
      })
      signupReviewRoutes(admin, db, clock)
      admin.get('/runtime-health', limits(30), async (req, reply) => {
        z.strictObject({}).parse(req.query)
        const report = await transaction(db, async (tx) => {
          await tx.query("SET LOCAL statement_timeout='2s'; SET LOCAL lock_timeout='1s'")
          if (!(await adminSession(tx, req))) return
          return runtimeHealthReport(tx, health, {
            mailRoute: delivery.delivery.route ?? 'local',
            billing: platform?.mode ?? null,
            calendar: !!google,
            receiver: receiving?.config.mode ?? null,
            pool: {total:db.totalCount,idle:db.idleCount,waiting:db.waitingCount},
          })
        })
        return report ?? reply.code(403).send({ message: 'Acesso revogado.' })
      })
      adminVerificationRoutes(admin, db, clock, delivery.key)
      admin.get('/psychologists', async (req, reply) => {
        const input=directoryPage.parse(req.query), session=req.cookies.psique ?? ''
        const context={area:'admin-directory',search:input.search,filter:input.filter}
        const cursor=readCursor(session,context,input.cursor)
        const result=await transaction(db,async tx=>{
          if(!(await adminSession(tx,req))) return
          const {rows:[row]}=await tx.query(`WITH directory AS MATERIALIZED (
            SELECT ${directoryFields} FROM office_directory
          ), chosen AS (
            SELECT * FROM directory a WHERE ($3='' OR ${officeMatch('a','$3')})
            AND ($4='all' OR $4='active' AND a.active OR $4='suspended' AND NOT a.active OR $4='restricted' AND a.billing_blocked)
            AND ($5::text IS NULL OR (a.name,a.psychologist_id)>($5::text,$6::uuid))
            ORDER BY name,psychologist_id LIMIT $7
          )
          SELECT (SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY name,psychologist_id),'[]') FROM chosen c) AS items,
            jsonb_build_object('all',count(*),'active',count(*) FILTER(WHERE active),'suspended',count(*) FILTER(WHERE NOT active),'restricted',count(*) FILTER(WHERE billing_blocked)) AS totals
          FROM directory`,[today(),clock(),input.search,input.filter,cursor?.order??null,cursor?.id??null,input.limit+1])
          const items=row.items.slice(0,input.limit), last=items.at(-1)
          return {items,totals:row.totals,next_cursor:row.items.length>input.limit&&last?pageCursor(session,context,{id:last.psychologist_id,order:last.name}):null}
        })
        return result??reply.code(403).send({message:'Acesso revogado.'})
      })
      admin.post('/psychologists', limits(30), async (req, reply) => {
        z.strictObject({}).parse(req.query)
        const data = psychologist.omit({ password: true }).parse(req.body)
        const impossibleHash = await hashPassword(randomBytes(32).toString('hex'))
        const saved = await transaction(db, async (tx) => {
          if (!(await adminSession(tx, req))) return undefined
          await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('signup:'||$1,0))", [
            data.email,
          ])
          if (
            (
              await tx.query(
                "SELECT FROM team_invites WHERE email=$1 AND state='pending' AND expires_at>$2",
                [data.email, clock()],
              )
            ).rowCount
          )
            return 'conflict' as const
          const { account_id, ...result } = await registerPractice(
            tx,
            { ...data, active: data.active === 'active' },
            impossibleHash,
          )
          await tx.query('UPDATE accounts SET activation_pending=true WHERE id=$1', [account_id])
          const job = result.active ? await issueActivation(tx, account_id) : undefined
          return { result: { ...result, activation_pending: true }, job }
        })
        if (!saved) return reply.code(403).send({ message: 'Acesso revogado.' })
        if (saved === 'conflict')
          return reply.code(409).send({ message: 'E-mail com convite de equipe pendente.' })
        if (saved.job) await mail.flush(saved.job)
        return reply.code(201).send(saved.result)
      })
      admin.patch('/psychologists/:id', async (req, reply) => {
        z.strictObject({}).parse(req.query)
        const { id } = z.object({ id: z.uuid() }).parse(req.params),
          { active } = status.parse(req.body)
        const saved = await transaction(db, async (tx) => {
          const {
            rows: [previous],
          } = await tx.query('SELECT active FROM organizations WHERE id=$1 FOR UPDATE', [id])
          if (!(await adminSession(tx, req))) return undefined
          if (!previous) return 'missing' as const
          await tx.query('UPDATE organizations SET active=$2 WHERE id=$1', [id, active])
          let job: string | undefined
          if (active && !previous.active) {
            const {
              rows: [person],
            } = await tx.query(
              "SELECT a.id FROM memberships m JOIN accounts a ON a.id=m.account_id WHERE m.organization_id=$1 AND m.role='owner' AND a.activation_pending FOR UPDATE OF a",
              [id],
            )
            if (person) job = await issueActivation(tx, person.id)
          }
          const {
            rows: [result],
          } = await tx.query(
            `SELECT ${directoryFields} FROM office_directory WHERE psychologist_id=$3`,
            [today(), clock(), id],
          )
          return { result, job }
        })
        if (!saved) return reply.code(403).send({ message: 'Acesso revogado.' })
        if (saved === 'missing')
          return reply.code(404).send({ message: 'Profissional não encontrado.' })
        if (saved.job) await mail.flush(saved.job)
        return saved.result
      })
    },
    { prefix: '/api/admin' },
  )

  if (serveWeb) {
    // Só os arquivos públicos gerados pelo Vite. Nenhum caminho vem da requisição.
    const types = new Map([
      ['js', 'text/javascript; charset=utf-8'],
      ['css', 'text/css; charset=utf-8'],
      ['woff', 'font/woff'],
      ['woff2', 'font/woff2'],
      ['webp', 'image/webp'],
    ])
    for (const asset of await readdir(resolve('dist/assets'), { withFileTypes: true })) {
      const type = types.get(asset.name.split('.').at(-1)!)
      if (!asset.isFile() || !type || !/^[-\w]+\.[a-z0-9]+$/.test(asset.name)) continue
      const bytes = await readFile(resolve('dist/assets', asset.name))
      app.get('/assets/' + asset.name, async (_, reply) => reply.type(type).send(bytes))
    }
    const html = (await readFile(resolve('dist/index.html'), 'utf8')).replace(
      '<html ',
      mail.local ? '<html data-mail="local" ' : '<html data-mail="remote" ',
    )
    for (const path of [
      '/',
      '/psicologos',
      '/psicologos/:slug',
      '/consultorios/:slug',
      '/cadastro',
      '/cadastro/confirmar',
      '/entrar',
      '/recuperar',
      '/redefinir',
      '/portal',
      '/portal/sessoes',
      '/portal/perfil',
      '/portal/consultorios',
      '/portal/profissionais',
      '/portal/financeiro',
      '/portal/entrar',
      '/portal/ativar',
      '/portal/recuperar',
      '/portal/redefinir',
      '/painel',
      '/painel/perfil',
      '/confirmar-email',
      '/painel/equipe',
      '/painel/configuracoes',
      '/equipe/aceitar',
      '/painel/cobrancas',
      '/painel/assinatura',
      '/painel/notificacoes',
      '/painel/integracoes',
      '/painel/google/retorno',
      '/painel/pacientes',
      '/painel/prontuario',
      '/painel/agenda',
      '/painel/contatos',
      '/painel/disponibilidade',
    ])
      app.get(path, async (_, reply) => reply.type('text/html; charset=utf-8').send(html))
  }
  return app.decorate('mail', mail)
}
