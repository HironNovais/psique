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
    if (cookie && (expected || route === '/api/me' || route === '/api/portal/me')) {
      const context = tokenHash((portal ? 'portal:' : 'staff:') + cookie)
      if (expected && expected !== context)
        return reply
          .code(409)
          .header('X-Psique-Refresh', '1')
          .send({ message: 'A sessão mudou em outra aba. Reabra o formulário.',code:'session_changed' })
      if (route === '/api/me' || route === '/api/portal/me')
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
  profileRoutes(app, db, mail, delivery.key, clock, signup.SIGNUP_HMAC_KEY)
  registerVerificationRoutes(app, db, clock)
  app.post('/api/login', limits(10), async (req, reply) => {
    const data = staffLogin.parse(req.body)
    const token = await login(db, data.email, data.password, data.factor, delivery.key, clock())
    if (!token)
      return reply
        .code(401)
        .send({
          message:
            'Confira o e-mail, senha e, se ativado, o código de dois fatores ou de recuperação.',
        })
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
    const { rows } = await db.query(pendingReviews, [user.organization_id])
    await revalidateMembership(db, req, user)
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
         ORDER BY l.last_contact_at DESC,l.id`,
        [user.organization_id, user.membership_role, tokenHash(req.cookies.psique!)],
    )
    await revalidateMembership(db, req, user)
    return rows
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
          })
        })
        return report ?? reply.code(403).send({ message: 'Acesso revogado.' })
      })
      adminVerificationRoutes(admin, db, clock, delivery.key)
      admin.get(
        '/psychologists',
        async () =>
          (
            await db.query(`SELECT ${directoryFields} FROM office_directory ORDER BY name, crp`, [
              today(),
              clock(),
            ])
          ).rows,
      )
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
      '/cadastro',
      '/cadastro/confirmar',
      '/entrar',
      '/recuperar',
      '/redefinir',
      '/portal',
      '/portal/sessoes',
      '/portal/perfil',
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
      '/painel/agenda',
      '/painel/contatos',
      '/painel/disponibilidade',
    ])
      app.get(path, async (_, reply) => reply.type('text/html; charset=utf-8').send(html))
  }
  return app.decorate('mail', mail)
}
