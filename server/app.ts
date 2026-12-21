import { receiveLead, pendingReviews, keepSeparate } from './leads.ts'
import { withCreationAccess } from './db.ts'
import Fastify, { type FastifyRequest, type FastifyReply } from 'fastify'
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import files from '@fastify/static'
import { resolve } from 'node:path'
import type { Pool } from 'pg'
import { z } from 'zod'
import { credentials, psychologist, lead, status, type Profile } from '../contracts.ts'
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
const fields = (dateParam: string) => `psychologist_id, name, email, crp, plan, active,
billing_restricted(billing_blocked,billing_grace_until,${dateParam}) AS billing_blocked`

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
) {
  const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(clock())
  const simulation =
    simulator === 'true' &&
    platform?.mode !== 'production' &&
    (!process.env.ASAAS_PLATFORM_ENV || process.env.ASAAS_PLATFORM_ENV === 'sandbox')
  const mail = createMail(
    db,
    setup ?? (await localSetup(resolve('private/outbox'))),
    clock,
    zone,
    simulation,
  )
  const app = Fastify({ bodyLimit: 8192 })
  await app.register(cookie)
  await app.register(rateLimit, { global: false })
  app.addHook('onRequest', async (request, reply) => {
    reply
      .header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .header(
        'Content-Security-Policy',
        "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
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
      !['GET', 'HEAD'].includes(request.method) &&
      request.headers['x-psique'] !== '1'
    ) {
      return reply.code(403).send({ message: 'Origem não autorizada.' })
    }
  })
  app.setErrorHandler(
    (error: Error & { statusCode?: number; code?: string; constraint?: string }, _, reply) => {
      if (error instanceof z.ZodError) {
        return reply
          .code(400)
          .send({ message: 'Revise os campos.', fields: z.flattenError(error).fieldErrors })
      }
      if (
        error.code === '23505' &&
        ['accounts_email_key', 'accounts_crp_key', 'unique_patient_email'].includes(
          error.constraint ?? '',
        )
      ) {
        const field = error.constraint === 'accounts_crp_key' ? 'crp' : 'email'
        return reply
          .code(409)
          .send({ message: 'Revise os campos.', fields: { [field]: ['Já cadastrado.'] } })
      }
      if (error.code === '23503' && error.constraint === 'appointment_patient') {
        return reply.code(409).send({
          message:
            'Não é possível excluir este paciente. Há consultas vinculadas, inclusive no histórico.',
        })
      }
      const code = error.statusCode ?? 500
      reply.code(code).send({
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
          "SELECT psychologist_id, name, crp FROM accounts WHERE role='psychologist' AND active AND NOT billing_restricted(billing_blocked,billing_grace_until,$1) ORDER BY name, crp",
          [today()],
        )
      ).rows,
  )

  app.get(
    '/api/portal/professionals',
    async () =>
      (
        await db.query(
          "SELECT psychologist_id,name,crp FROM accounts WHERE role='psychologist' AND active ORDER BY name,crp",
        )
      ).rows,
  )
  app.post('/api/leads', limits(15), async (req, reply) => {
    z.strictObject({}).parse(req.query)
    const data = lead.parse(req.body)
    const result = await withCreationAccess(db, data.psychologist_id, today, (tx) =>
      receiveLead(tx, data, clock),
    )
    if (!result)
      return reply.code(409).send({
        message: 'Profissional indisponível.',
        fields: { psychologist_id: ['Escolha outro profissional.'] },
      })
    return reply.code(201).send({ received: true })
  })

  await recoveryRoutes(app, db, mail)
  app.post('/api/login', limits(10), async (req, reply) => {
    const data = credentials.parse(req.body)
    const token = await login(db, data.email, data.password)
    if (!token)
      return reply
        .code(401)
        .send({ message: 'Verifique seu e-mail e senha ou a situação da conta.' })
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

  async function authorize(req: FastifyRequest, reply: FastifyReply, role?: Profile['role']) {
    const user = await current(db, req, today())
    if (!user) {
      reply.code(401).send({ message: 'Entre novamente.' })
      return
    }
    if (role && user.role !== role) {
      reply.code(403).send({ message: 'Acesso restrito.' })
      return
    }
    return { ...user, simulation }
  }
  chargeRoutes(
    app,
    db,
    async (req, reply) => (await authorize(req, reply, 'psychologist'))?.psychologist_id,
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
  await billingRoutes(app, db, platform, authorize, clock, zone)
  await googleRoutes(
    app,
    db,
    async (req, reply) => (await authorize(req, reply, 'psychologist'))?.psychologist_id,
    google,
    clock,
  )
  await portalRoutes(
    app,
    db,
    mail,
    clock,
    zone,
    async (req, reply) => (await authorize(req, reply, 'psychologist'))?.psychologist_id,
  )
  await clinicRoutes(
    app,
    db,
    async (req, reply) => (await authorize(req, reply, 'psychologist'))?.psychologist_id,
    clock,
    zone,
    simulation,
  )
  app.get('/api/me', async (req, reply) => {
    const user = await authorize(req, reply)
    if (user) return user
  })

  app.get('/api/leads/reviews', async (req, reply) => {
    const user = await authorize(req, reply, 'psychologist')
    if (!user) return
    z.strictObject({}).parse(req.query)
    return (await db.query(pendingReviews, [user.psychologist_id])).rows
  })

  app.post('/api/leads/reviews/:id', async (req, reply) => {
    const user = await authorize(req, reply, 'psychologist')
    if (!user) return
    z.strictObject({}).parse(req.query)
    z.strictObject({}).parse(req.body)
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    const result = await db.query(keepSeparate, [user.psychologist_id, id])
    if (!result.rowCount)
      return reply.code(404).send({ message: 'Revisão indisponível. Atualize a lista.' })
    return { reviewed: true }
  })

  app.get('/api/leads', async (req, reply) => {
    const user = await authorize(req, reply, 'psychologist')
    if (!user) return
    z.strictObject({}).parse(req.query)
    return (
      await db.query(
        `SELECT id,name,email,phone,created_at,last_contact_at,legacy_review FROM leads
         WHERE psychologist_id=$1 AND merged_into IS NULL ORDER BY last_contact_at DESC,id`,
        [user.psychologist_id],
      )
    ).rows
  })

  await app.register(
    async (admin) => {
      admin.addHook('onRequest', async (req, reply) => {
        await authorize(req, reply, 'admin')
      })
      admin.get(
        '/psychologists',
        async () =>
          (
            await db.query(
              `SELECT ${fields('$1')} FROM accounts WHERE role='psychologist' ORDER BY name, crp`,
              [today()],
            )
          ).rows,
      )
      admin.post('/psychologists', limits(30), async (req, reply) => {
        const data = psychologist.parse(req.body)
        const result = await db.query(
          `INSERT INTO accounts (role, psychologist_id, name, email, password_hash, crp, plan, active)
         VALUES ('psychologist', gen_random_uuid(), $1,$2,$3,$4,$5,$6) RETURNING ${fields('$7')}`,
          [
            data.name,
            data.email,
            await hashPassword(data.password),
            data.crp,
            data.plan,
            data.active === 'active',
            today(),
          ],
        )
        return reply.code(201).send(result.rows[0])
      })
      admin.patch('/psychologists/:id', async (req, reply) => {
        const { id } = z.object({ id: z.uuid() }).parse(req.params)
        const { active } = status.parse(req.body)
        const result = await db.query(
          `UPDATE accounts SET active=$2,
         reset_hash=CASE WHEN active<>$2 THEN NULL ELSE reset_hash END,
         reset_expires_at=CASE WHEN active<>$2 THEN NULL ELSE reset_expires_at END,
         portal_version=portal_version+CASE WHEN active<>$2 THEN 1 ELSE 0 END,
         session_version=session_version+CASE WHEN active<>$2 THEN 1 ELSE 0 END
         WHERE psychologist_id=$1 AND role='psychologist' RETURNING ${fields('$3')}`,
          [id, active, today()],
        )
        if (!result.rowCount)
          return reply.code(404).send({ message: 'Profissional não encontrado.' })
        return result.rows[0]
      })
    },
    { prefix: '/api/admin' },
  )

  if (serveWeb) {
    await app.register(files, { root: resolve('dist'), serve: false })
    app.get('/assets/:name', async (req, reply) => {
      const { name } = z.object({ name: z.string().regex(/^[\w.-]+$/) }).parse(req.params)
      return reply.sendFile('assets/' + name)
    })
    for (const path of [
      '/',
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
      '/painel/cobrancas',
      '/painel/assinatura',
      '/painel/integracoes',
      '/painel/google/retorno',
      '/painel/pacientes',
      '/painel/agenda',
      '/painel/contatos',
      '/painel/disponibilidade',
    ])
      app.get(path, async (_, reply) => reply.sendFile('index.html'))
  }
  return app.decorate('mail', mail)
}
