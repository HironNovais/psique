import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { credentials, factor, patientDetails, taxId, crpNumber, type Profile } from '../contracts.ts'
import { registrationPatch, recordOptions } from './patient-record.ts'
import { hashPassword, tokenHash, verifyPassword } from './auth.ts'
import { transaction, lockOffice } from './owner-access.ts'
import { signupTag } from './signup.ts'
import type { Mail } from './mail.ts'
import {
  auditSecurity,
  consumeFactor,
  createRecoveryCodes,
  matchedCounter,
  newTotp,
  rotateSessions,
  sealTotp,
} from './security.ts'
const empty = z.strictObject({}),
  name = z
    .string()
    .trim()
    .min(2, 'Informe um nome.')
    .max(100)
    .refine((s) => !s.includes('\0'), 'Informe um nome válido.'),
  text = (max: number) =>
    z
      .string()
      .trim()
      .max(max)
      .refine((s) => !s.includes('\0'), 'Confira este campo.')
const phone = patientDetails.shape.mobile.unwrap(),
  email = credentials.shape.email,
  revision = z.int().positive(),
  authentication = { password: credentials.shape.password, factor }
const personal = z.strictObject({
  name,
  phone,
  photo: patientDetails.shape.photo,
  revision,
  display_name: name.optional(),
  specialty_codes: z.array(z.string().regex(/^[a-z_]{1,64}$/)).max(13).refine(v => new Set(v).size===v.length, 'Não repita áreas declaradas.').optional(),
  crp: crpNumber.optional(),
  password: z.string().max(128).optional().default(''),
  factor,
})
const office = z.strictObject({
  name,
  legal_name: text(120),
  document: z.union([z.literal(''), taxId]),
  contact_email: z.union([z.literal(''), email]),
  contact_phone: phone,
  professional_address: text(350),
  professional_cep: z
    .string()
    .trim()
    .transform((s) => s.replace('-', ''))
    .refine((s) => s === '' || /^\d{8}$/.test(s), 'Informe um CEP com oito números.'),
  revision,
  ...authentication,
})
const limits = { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } },
  stale = () => Object.assign(new Error('Perfil alterado. Reabra a página.'), { statusCode: 409 }),
  denied = () => Object.assign(new Error('Acesso restrito.'), { statusCode: 403 })
function fail(
  reply: FastifyReply,
  code = 403,
  message = 'Confira a senha atual e o código de segurança, se ativado.',
) {
  return reply.code(code).send({ message })
}
type Actor = {
  id: string
  role: 'admin' | 'member'
  organization_id: string | null
  membership_role: Profile['membership_role']
  password_hash: string
  session_version: number
  profile_revision: number
  email: string
  name: string
  identity_revision: number
  totp_sealed: string | null
  totp_counter: string | null
  totp_pending: string | null
  totp_pending_expires_at: Date | null
}
async function actor(tx: PoolClient, req: FastifyRequest): Promise<Actor | undefined> {
  const token = tokenHash(req.cookies.psique ?? '')
  const {
    rows: [c],
  } = await tx.query('SELECT organization_id FROM sessions WHERE token_hash=$1', [token])
  if (!c || (c.organization_id && !(await lockOffice(tx, c.organization_id)))) return
  return (
    await tx.query<Actor>(
      `SELECT a.*,v.organization_id,v.membership_role FROM accounts a JOIN account_access v ON v.id=a.id JOIN sessions s ON s.account_id=a.id AND s.version=a.session_version AND s.organization_id IS NOT DISTINCT FROM v.organization_id WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() FOR UPDATE OF a,s`,
      [token],
    )
  ).rows[0]
}
const professionalRole = (role: Actor['membership_role']) => role === 'owner' || role === 'professional'
async function auth(
  tx: PoolClient,
  a: Actor,
  password: string,
  code: string,
  key: Buffer,
  now: Date,
) {
  return (
    (await verifyPassword(password, a.password_hash)) &&
    (await consumeFactor(tx, key, a, code, now))
  )
}
export function profileRoutes(
  app: FastifyInstance,
  db: Pool,
  mail: Mail,
  key: Buffer,
  clock: () => Date,
  signupKey?: string,
) {
  const documentTag = signupTag(key, signupKey),
    base = '/api/profile'
  const write = <T>(req: FastifyRequest, work: (tx: PoolClient, a: Actor) => Promise<T>) =>
    transaction(db, async (tx) => {
      const a = await actor(tx, req)
      if (!a) throw Object.assign(new Error('Entre novamente.'), { statusCode: 401 })
      return work(tx, a)
    })
  app.get(base, async (req) => {
    empty.parse(req.query)
    return write(req, async (tx, a) => {
      const {
        rows: [p],
      } = await tx.query(
        `SELECT a.name,a.email,a.email_verified_at,a.phone,a.photo,a.profile_revision,a.identity_revision,p.display_name,p.activity,p.crp,p.specialties AS legacy_specialties,a.totp_sealed IS NOT NULL AS totp_enabled,(SELECT count(*)::int FROM account_recovery_codes WHERE account_id=a.id) AS recovery_remaining FROM accounts a LEFT JOIN professional_profiles p ON p.account_id=a.id AND p.organization_id=$2 AND $3::boolean WHERE a.id=$1`,
        [a.id, a.organization_id, professionalRole(a.membership_role)],
      )
      const {
        rows: [org],
      } =
        a.membership_role === 'owner'
          ? await tx.query(
              'SELECT name,legal_name,document_kind,contact_email,contact_phone,professional_address,professional_cep,profile_revision FROM organizations WHERE id=$1',
              [a.organization_id],
            )
          : { rows: [] }
      const proposal =
        (
          await tx.query(
            'SELECT email,expires_at FROM account_email_changes WHERE account_id=$1 AND version=$2 AND expires_at>$3',
            [a.id, a.session_version, clock()],
          )
        ).rows[0] ?? null
      const choices = p.activity==='psychology' ? (await tx.query(
        'SELECT c.code,c.label,c.active,EXISTS(SELECT FROM professional_specialties s WHERE s.code=c.code AND s.organization_id=$1 AND s.account_id=$2 AND s.retired_at IS NULL) AS selected FROM professional_specialty_catalog c ORDER BY c.label',
        [a.organization_id,a.id])).rows.filter(c=>c.active || c.selected) : null
      const missing = [
        !p.phone ? 'Telefone' : null,
        !p.email_verified_at ? 'Confirmação de e-mail' : null,
        p.activity === 'psychology' && !crpNumber.safeParse(p.crp).success ? 'CRP' : null,
        p.activity && !['psychology','other'].includes(p.activity) ? 'Atividade requer revisão administrativa' : null,
        p.activity && !p.display_name ? 'Nome público' : null,
      ].filter(Boolean)
      return {
        ...p,
        specialty_options: choices,
        specialty_codes: choices?.filter(c=>c.selected).map(c=>c.code) ?? null,
        complete: missing.length === 0,
        missing,
        organization: org ?? null,
        pending_email: proposal,
      }
    })
  })
  app.put(base, { ...limits, ...recordOptions }, async (req, reply) => {
    empty.parse(req.query)
    const input = personal.parse(req.body)
    const details = await registrationPatch(
      { photo: input.photo },
      clock().toISOString().slice(0, 10),
      false,
    )
    return write(req, async (tx, a) => {
      if (a.profile_revision !== input.revision) throw stale()
      // O cadastro histórico pode sobreviver à troca de vínculo. A autorização
      // é decidida pelo papel atual, já revalidado sob lock da organização.
      const p = professionalRole(a.membership_role)
        ? (await tx.query(
            'SELECT activity,crp,display_name FROM professional_profiles WHERE organization_id=$1 AND account_id=$2 FOR UPDATE',
            [a.organization_id, a.id],
          )).rows[0]
        : undefined
      if (
        !p &&
        (input.crp !== undefined ||
          input.display_name !== undefined ||
          input.specialty_codes !== undefined)
      )
        throw denied()
      const crp = input.crp ?? p?.crp
      if (input.crp !== undefined && p?.activity !== 'psychology') throw denied()
      if (crp && crp !== p?.crp) {
        const [region, number] = crp.split('/')
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,2))', [
          region + '/' + Number(number),
        ])
        if (
          (
            await tx.query(
              `SELECT FROM professional_profiles WHERE account_id<>$1 AND split_part(crp,'/',1)=$2 AND ltrim(split_part(crp,'/',2),'0')=ltrim($3,'0')`,
              [a.id, region, number],
            )
          ).rowCount
        )
          return fail(reply, 409, 'CRP já cadastrado. Procure a administração para revisão.')
      }
      if(input.specialty_codes!==undefined && p?.activity!=='psychology') throw denied()
      const previous: string[] = input.specialty_codes!==undefined ? (await tx.query(
        'SELECT code FROM professional_specialties WHERE organization_id=$1 AND account_id=$2 AND retired_at IS NULL',
        [a.organization_id,a.id])).rows.map(r=>r.code) : []
      const requested = input.specialty_codes ?? previous
      const removed = previous.filter(c=>!requested.includes(c))
      const added = requested.filter(c=>!previous.includes(c))
      if(added.length && (await tx.query('SELECT code FROM professional_specialty_catalog WHERE code=ANY($1::text[]) AND active FOR SHARE',[added])).rowCount!==added.length)
        return fail(reply,400,'Selecione somente áreas disponíveis no catálogo.')
      const sensitive =
        a.name !== input.name ||
        crp !== p?.crp ||
        (input.display_name !== undefined && input.display_name !== p?.display_name) ||
        removed.length > 0 || added.length > 0
      if (sensitive && !(await auth(tx, a, input.password, input.factor, key, clock())))
        return fail(reply)
      await tx.query(
        `UPDATE accounts SET name=$2,phone=nullif($3,''),photo=CASE WHEN $4 THEN $5 ELSE photo END,profile_revision=profile_revision+1,identity_revision=identity_revision+CASE WHEN $6 THEN 1 ELSE 0 END WHERE id=$1`,
        [
          a.id,
          input.name,
          input.phone,
          input.photo !== undefined,
          details.photo ?? null,
          sensitive,
        ],
      )
      if (p)
        await tx.query(
          'UPDATE professional_profiles SET display_name=$3,crp=$4 WHERE organization_id=$1 AND account_id=$2',
          [
            a.organization_id,
            a.id,
            input.display_name ?? p.display_name,
            crp,
          ],
        )
      if(removed.length) await tx.query('UPDATE professional_specialties SET retired_at=clock_timestamp() WHERE organization_id=$1 AND account_id=$2 AND code=ANY($3::text[]) AND retired_at IS NULL',[a.organization_id,a.id,removed])
      if(added.length) await tx.query('INSERT INTO professional_specialties(organization_id,account_id,code) SELECT $1,$2,unnest($3::text[])',[a.organization_id,a.id,added])
      await auditSecurity(tx, a.id, 'profile')
      return { saved: true, review_required: sensitive && !!p }
    })
  })
  app.put(base + '/organization', limits, async (req, reply) => {
    empty.parse(req.query)
    const input = office.parse(req.body)
    return write(req, async (tx, a) => {
      if (a.membership_role !== 'owner') throw denied()
      const {
        rows: [o],
      } = await tx.query('SELECT profile_revision FROM organizations WHERE id=$1 FOR UPDATE', [
        a.organization_id,
      ])
      if (o.profile_revision !== input.revision) throw stale()
      if (!(await auth(tx, a, input.password, input.factor, key, clock()))) return fail(reply)
      const tag = input.document ? documentTag('psique/document/v1/' + input.document) : null,
        kind = input.document ? (input.document.length === 11 ? 'CPF' : 'CNPJ') : null
      await tx.query(
        `UPDATE organizations SET name=$2,legal_name=nullif($3,''),document_tag=coalesce($4,document_tag),document_kind=coalesce($5,document_kind),contact_email=nullif($6,''),contact_phone=nullif($7,''),professional_address=nullif($8,''),professional_cep=nullif($9,''),profile_revision=profile_revision+1 WHERE id=$1`,
        [
          a.organization_id,
          input.name,
          input.legal_name,
          tag,
          kind,
          input.contact_email,
          input.contact_phone,
          input.professional_address,
          input.professional_cep,
        ],
      )
      if (tag)
        await tx.query(
          'UPDATE accounts SET identity_revision=identity_revision+1,profile_revision=profile_revision+1 WHERE id=$1',
          [a.id],
        )
      await auditSecurity(tx, a.id, 'organization')
      return { saved: true }
    })
  })
  app.post(base + '/email', limits, async (req, reply) => {
    empty.parse(req.query)
    const input = z.strictObject({ email, ...authentication }).parse(req.body)
    const job = await write(req, async (tx, a) => {
      if (!(await auth(tx, a, input.password, input.factor, key, clock()))) return
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('signup:'||$1,0))", [
        input.email,
      ])
      if (
        input.email !== a.email &&
        (await tx.query('SELECT FROM accounts WHERE email=$1', [input.email])).rowCount
      )
        return 'conflict'
      const challenge = mail.issue()
      await tx.query(
        `INSERT INTO account_email_changes(account_id,job_id,email,previous_email,version,token_hash,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(account_id) DO UPDATE SET job_id=$2,email=$3,previous_email=$4,version=$5,token_hash=$6,expires_at=$7`,
        [
          a.id,
          challenge.id,
          input.email,
          a.email,
          a.session_version,
          challenge.hash,
          new Date(+clock() + 30 * 60000),
        ],
      )
      await tx.query(
        "INSERT INTO mail_outbox(id,kind,account_id) VALUES($1,'account_email_change',$2)",
        [challenge.id, a.id],
      )
      await auditSecurity(tx, a.id, 'email_requested')
      return challenge.id
    })
    if (!job) return fail(reply)
    if (job === 'conflict')
      return fail(reply, 409, 'E-mail indisponível. Confira ou procure a administração.')
    await mail.flush(job)
    return reply.code(202).send({ requested: true, local: mail.local })
  })
  app.post(base + '/email/confirm', limits, async (req, reply) => {
    empty.parse(req.query)
    const { token } = z.strictObject({ token: z.string().regex(/^[a-f0-9]{64}$/) }).parse(req.body),
      hash = tokenHash(token)
    try {
      const ok = await transaction(db, async (tx) => {
        const {
          rows: [candidate],
        } = await tx.query(
          'SELECT c.account_id,m.organization_id FROM account_email_changes c LEFT JOIN memberships m ON m.account_id=c.account_id WHERE c.token_hash=$1',
          [hash],
        )
        if (
          !candidate ||
          (candidate.organization_id && !(await lockOffice(tx, candidate.organization_id)))
        )
          return false
        const {
          rows: [a],
        } = await tx.query(
          'SELECT * FROM accounts WHERE id=$1 AND id IN (SELECT id FROM account_access) FOR UPDATE',
          [candidate.account_id],
        )
        if (!a) return false
        const {
          rows: [c],
        } = await tx.query(
          'SELECT * FROM account_email_changes WHERE account_id=$1 AND token_hash=$2 AND version=$3 AND previous_email=$4 AND expires_at>$5 FOR UPDATE',
          [a.id, hash, a.session_version, a.email, clock()],
        )
        if (!c) return false
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('signup:'||$1,0))", [c.email])
        if (
          (
            await tx.query(
              "SELECT FROM accounts WHERE email=$1 AND id<>$2 UNION ALL SELECT FROM team_invites WHERE email=$1 AND state='pending' AND expires_at>$3",
              [c.email, a.id, clock()],
            )
          ).rowCount
        )
          return false
        await tx.query(
          'UPDATE accounts SET email=$2,email_verified_at=$3,identity_revision=identity_revision+CASE WHEN email<>$2 THEN 1 ELSE 0 END,profile_revision=profile_revision+1 WHERE id=$1',
          [a.id, c.email, clock()],
        )
        await rotateSessions(tx, a.id, a.session_version)
        await auditSecurity(tx, a.id, 'email_confirmed')
        return true
      })
      return ok
        ? { confirmed: true }
        : fail(
            reply,
            400,
            'Link vencido, substituído ou endereço indisponível. Inicie novamente em Meu Perfil.',
          )
    } catch (e) {
      if ((e as { code?: string }).code === '23505') return fail(reply, 409, 'E-mail indisponível.')
      throw e
    }
  })
  app.post(base + '/password', limits, async (req, reply) => {
    empty.parse(req.query)
    const input = z
        .strictObject({
          ...authentication,
          new_password: credentials.shape.password,
          confirmation: z.string(),
        })
        .refine((v) => v.confirmation === v.new_password, {
          path: ['confirmation'],
          message: 'As senhas precisam ser iguais.',
        })
        .parse(req.body),
      hash = await hashPassword(input.new_password)
    return write(req, async (tx, a) => {
      if (!(await auth(tx, a, input.password, input.factor, key, clock()))) return fail(reply)
      await tx.query('UPDATE accounts SET password_hash=$2 WHERE id=$1', [a.id, hash])
      await rotateSessions(tx, a.id, a.session_version)
      await auditSecurity(tx, a.id, 'password')
      return { changed: true }
    })
  })
  app.get(base + '/sessions', async (req) => {
    empty.parse(req.query)
    return write(
      req,
      async (tx, a) =>
        (
          await tx.query(
            `SELECT id,created_at,expires_at,token_hash=$2 AS current FROM sessions WHERE account_id=$1 AND version=$3 AND expires_at>clock_timestamp() ORDER BY current DESC,created_at DESC NULLS LAST`,
            [a.id, tokenHash(req.cookies.psique!), a.session_version],
          )
        ).rows,
    )
  })
  app.post(base + '/sessions/revoke', limits, async (req, reply) => {
    empty.parse(req.query)
    const input = z
      .strictObject({ id: z.union([z.uuid(), z.literal('others')]), ...authentication })
      .parse(req.body)
    return write(req, async (tx, a) => {
      if (!(await auth(tx, a, input.password, input.factor, key, clock()))) return fail(reply)
      const result = await tx.query(
        `DELETE FROM sessions WHERE account_id=$1 AND version=$2 AND token_hash<>$3 AND ($4='others' OR id::text=$4)`,
        [a.id, a.session_version, tokenHash(req.cookies.psique!), input.id],
      )
      if (!result.rowCount && input.id !== 'others') return fail(reply, 404, 'Sessão indisponível.')
      await auditSecurity(tx, a.id, 'revoke_session')
      return { revoked: true }
    })
  })
  app.post(base + '/totp/start', limits, async (req, reply) => {
    empty.parse(req.query)
    const input = z.strictObject(authentication).parse(req.body)
    return write(req, async (tx, a) => {
      if (a.totp_sealed) return fail(reply, 409, 'Dois fatores já ativos.')
      if (!(await auth(tx, a, input.password, input.factor, key, clock()))) return fail(reply)
      const secret = newTotp()
      await tx.query('UPDATE accounts SET totp_pending=$2,totp_pending_expires_at=$3 WHERE id=$1', [
        a.id,
        sealTotp(key, a.id, secret),
        new Date(+clock() + 10 * 60000),
      ])
      return { secret, issuer: 'Psique', email: a.email }
    })
  })
  app.post(base + '/totp/confirm', limits, async (req, reply) => {
    empty.parse(req.query)
    const input = z
      .strictObject({
        password: credentials.shape.password,
        code: z.string().regex(/^\d{6}$/, 'Informe os seis dígitos.'),
      })
      .parse(req.body)
    return write(req, async (tx, a) => {
      if (
        a.totp_sealed ||
        !a.totp_pending ||
        !a.totp_pending_expires_at ||
        a.totp_pending_expires_at <= clock() ||
        !(await verifyPassword(input.password, a.password_hash))
      )
        return fail(reply)
      const counter = matchedCounter(key, a.id, a.totp_pending, input.code, clock())
      if (counter === undefined)
        return fail(reply, 400, 'Código incorreto ou expirado. Confira o aplicativo autenticador.')
      const codes = await createRecoveryCodes(tx, key, a.id)
      await tx.query('UPDATE accounts SET totp_sealed=totp_pending,totp_counter=$2 WHERE id=$1', [
        a.id,
        counter,
      ])
      await rotateSessions(tx, a.id, a.session_version, tokenHash(req.cookies.psique!))
      await auditSecurity(tx, a.id, 'totp_enabled')
      return { enabled: true, codes }
    })
  })
  app.post(base + '/totp/disable', limits, async (req, reply) => {
    empty.parse(req.query)
    const input = z.strictObject(authentication).parse(req.body)
    return write(req, async (tx, a) => {
      if (!a.totp_sealed || !(await auth(tx, a, input.password, input.factor, key, clock())))
        return fail(reply)
      await tx.query('DELETE FROM account_recovery_codes WHERE account_id=$1', [a.id])
      await tx.query('UPDATE accounts SET totp_sealed=NULL,totp_counter=NULL WHERE id=$1', [a.id])
      await rotateSessions(tx, a.id, a.session_version)
      await auditSecurity(tx, a.id, 'totp_disabled')
      return { disabled: true }
    })
  })
}
