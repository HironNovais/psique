import { receivingRoutes } from './receiver-orders.ts'
import { receiverHook } from './receiver-hooks.ts'
import { receiverRoutes, receiverFromEnv, type ReceiverConfig } from './receiver.ts'
import { notificationRoutes } from './notifications.ts'
import { appearance, preferenceRoutes } from './preferences.ts'
import { careAccess } from './care.ts'
import { type SignupSettings, signupRoutes, signupReviewRoutes } from './signup.ts'
import { teamRoutes } from './team.ts'
import { allowed, type Permission, registerPractice, directoryFields } from './organizations.ts'
import { contactCount, receiveLead, pendingReviews, keepSeparate } from './leads.ts'
import { withCreationAccess } from './db.ts'
import Fastify, { type FastifyRequest, type FastifyReply } from 'fastify'
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import { exportRoutes } from './export.ts'
import type { Socket } from 'node:net'
import { resolve } from 'node:path'
import { readFile, readdir } from 'node:fs/promises'
import type { Pool } from 'pg'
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
  const app = Fastify({ bodyLimit: 8192 })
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
          .send({ message: 'A sessão mudou em outra aba. Reabra o formulário.' })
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
      const probe = { text: 'SELECT id FROM mail_outbox LIMIT 0', query_timeout: 2000 }
      await db.query(probe)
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
          .send({ message: 'Revise os campos.', fields: z.flattenError(error).fieldErrors })
      }
      if (error.constraint === 'patient_cpf_locked')
        return reply.code(409).send({ message: 'O CPF já foi registrado e não pode ser alterado.' })
      if (error.constraint === 'patient_source_lead')
        return reply.code(409).send({ message: 'Este contato já foi convertido em paciente.' })
      if (
        error.code === '23505' &&
        ['accounts_email_key', 'professional_profiles_crp_key', 'unique_patient_email'].includes(
          error.constraint ?? '',
        )
      ) {
        const field = error.constraint === 'professional_profiles_crp_key' ? 'crp' : 'email'
        return reply
          .code(409)
          .send({ message: 'Revise os campos.', fields: { [field]: ['Já cadastrado.'] } })
      }
      if (
        error.code === '23503' &&
        ['appointment_patient', 'assigned_patient'].includes(error.constraint ?? '')
      ) {
        return reply
          .code(409)
          .send({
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
      (await mayAdmit(tx,data.psychologist_id,null,syntheticAdmission)) ? receiveLead(tx, data, clock) : null,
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
  registerVerificationRoutes(app,db,clock)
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
  )
  notificationRoutes(
    app,
    db,
    platform?.mode ?? null,
    clock,
    zone,
    async (req, reply) => (await authorize(req, reply, 'owner'))?.organization_id,
  )
  await billingRoutes(app, db, platform, authorize, clock, zone)
  const care = careAccess(app, db, (req, reply) => authorize(req, reply, 'profile'), clock, zone, syntheticAdmission)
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
    return (await db.query(pendingReviews, [user.organization_id])).rows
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
    if (count) return (await db.query(contactCount, [user.organization_id])).rows[0]
    return (
      await db.query(
        `SELECT l.id,l.name,l.email,l.phone,l.created_at,l.last_contact_at,l.legacy_review,
           (SELECT e.message FROM lead_events e WHERE e.psychologist_id=l.psychologist_id
             AND e.lead_id=l.id AND e.message IS NOT NULL ORDER BY e.sequence DESC LIMIT 1) AS message,
           EXISTS (SELECT FROM patients p WHERE p.psychologist_id=l.psychologist_id
             AND p.source_lead_id=l.id AND ($2='owner' OR ($2='professional' AND
               p.professional_id=(SELECT account_id FROM sessions WHERE token_hash=$3)))) AS converted
         FROM leads l WHERE l.psychologist_id=$1 AND l.merged_into IS NULL
         ORDER BY l.last_contact_at DESC,l.id`,
        [user.organization_id, user.membership_role, tokenHash(req.cookies.psique!)],
      )
    ).rows
  })

  await app.register(
    async (admin) => {
      admin.addHook('onRequest', async (req, reply) => {
        await authorize(req, reply, 'admin')
      })
      signupReviewRoutes(admin, db, clock)
      adminVerificationRoutes(admin,db,clock,delivery.key)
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
        const data = psychologist.parse(req.body)
        const { account_id, ...result } = await registerPractice(
          db,
          { ...data, active: data.active === 'active' },
          await hashPassword(data.password),
        )
        return reply.code(201).send(result)
      })
      admin.patch('/psychologists/:id', async (req, reply) => {
        const { id } = z.object({ id: z.uuid() }).parse(req.params)
        const { active } = status.parse(req.body)
        const result = await db.query(
          `WITH target AS MATERIALIZED (SELECT id FROM organizations WHERE id=$2 FOR UPDATE),
           changed AS (UPDATE organizations o SET active=$3 FROM target t WHERE o.id=t.id RETURNING o.id,o.active)
           SELECT d.psychologist_id,d.name,d.email,d.crp,d.plan,c.active,
             billing_restricted(d.billing_blocked,d.billing_grace_until,$1,trial_expired(d.psychologist_id,$4)) AS billing_blocked,trial_status(d.psychologist_id,$4) AS trial
           FROM changed c JOIN office_directory d ON d.psychologist_id=c.id`,
          [today(), id, active, clock()],
        )
        if (!result.rowCount)
          return reply.code(404).send({ message: 'Profissional não encontrado.' })
        return result.rows[0]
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
