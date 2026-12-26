import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { z } from 'zod'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import { lead } from '../contracts.ts'
import {
  directoryLabels,
  durations,
  publicationIssues,
  ufs,
  type DirectoryDraft,
  type DirectorySettings,
  type PublicEntry,
} from '../directory-contract.ts'
import { transaction, lockOffice } from './owner-access.ts'
import { mayCreate } from './db.ts'
import { tokenHash } from './auth.ts'
import { report, saveReport } from './verification.ts'
import { cursorPageInput, readCursor, pageCursor, searchText } from './paging.ts'

const empty = z.strictObject({})
const slugParam = z.strictObject({ slug: z.uuid() })
const positive = z.int().positive()
const shortText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((t) => !t.includes('\0'), 'Confira o texto.')
const unique = (xs: string[]) => new Set(xs).size === xs.length
const list = (form: z.ZodString | z.ZodType<string>, max = 10) =>
  z.array(form).max(max).refine(unique, 'Opção repetida.')
function values(k: keyof typeof directoryLabels, max = 10) {
  return list(z.enum(Object.keys(directoryLabels[k])), max)
}
const options = {
  modes: values('modes'),
  audiences: values('audiences'),
  approaches: values('approaches'),
  topics: values('topics'),
  languages: values('languages'),
}
const district = shortText(80).refine(
  (v) => !v || /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .’'-]{1,79}$/u.test(v),
  'Informe só o bairro.',
)
const city = z.string().regex(/^\d{7}$/)
const draftInput = z
  .strictObject({
    about: z.enum(['', ...Object.keys(directoryLabels.about)]),
    work: z.enum(['', ...Object.keys(directoryLabels.work)]),
    ...options,
    duration: positive.refine((v) => durations.includes(v)),
    show_photo: z.boolean(),
    show_clinic: z.boolean().default(false),
    payment: z.literal('private'),
    city_code: z.union([city, z.literal('')]),
    district,
    education: z
      .array(
        z
          .strictObject({
            level: z.enum(Object.keys(directoryLabels.education)),
            title: z.enum(Object.keys(directoryLabels.courses)),
            year: z.int().min(1900).max(9999),
          })
          .refine((t) => t.level !== 'degree' || t.title === 'psychology'),
      )
      .max(8)
      .refine((rows) => unique(rows.map((r) => JSON.stringify(r))), 'Formação repetida.'),
  })
  .refine((v) => v.modes.includes('in_person') || (!v.city_code && !v.district), {
    path: ['city_code'],
    message: 'Remova a localização do atendimento online.',
  })
const edit = z.strictObject({
  action: z.enum(['draft', 'publish', 'hide']),
  revision: z.int().nonnegative(),
  profile_revision: positive,
  membership_revision: positive,
  draft: z.unknown().optional(),
})
const filters = z
  .strictObject({
    q: shortText(90),
    areas: list(z.string().regex(/^[a-z_]{1,64}$/), 40),
    ufs: list(z.enum(ufs), 27),
    cities: list(city, 100),
    districts: list(district, 60),
    favorites: list(z.uuid(), 100),
    modes: values('modes'),
    topics: values('topics', 40),
    approaches: values('approaches', 40),
    languages: values('languages', 40),
    audiences: values('audiences', 40),
  })
  .partial()
  .extend({
    offset: z.int().min(0).max(1000000).default(0),
    limit: z.int().min(1).max(24).default(6),
  })
const contactInput = z.strictObject({
  submission_id: z.uuid(),
  revision: positive,
  name: lead.shape.name.refine(
    (v) =>
      /^[\p{L}\p{M}.'’ -]{2,}\s+[\p{L}\p{M}.'’ -]{2,}$/u.test(v) &&
      v.split(/\s+/).every((x) => /\p{L}/u.test(x)),
    'Informe nome e sobrenome.',
  ),
  email: lead.shape.email,
  phone: lead.shape.phone.refine(
    (v) => !!v && /^\+55[1-9]\d9\d{8}$/.test(v),
    'Confira seu WhatsApp com DDD.',
  ),
  reasons: values('reasons').refine((a) => a.length > 0, 'Selecione um motivo.'),
})
const unavailable = (reply: FastifyReply) =>
  reply.code(404).send({ message: 'Perfil indisponível.' })
const conflict = (reply: FastifyReply) =>
  reply.code(409).send({ message: 'Os dados mudaram. Atualize a página antes de continuar.' })
const limits = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } })
const areasSql = String.raw`SELECT s.code,c.label FROM professional_specialties s
 JOIN professional_specialty_catalog c ON c.code=s.code
 WHERE s.organization_id=p.organization_id AND s.account_id=p.account_id AND s.retired_at IS NULL AND c.active`
const related = `LEFT JOIN directory_cities city ON city.code=d.city_code
 LEFT JOIN LATERAL (SELECT json_agg(t ORDER BY t.label) AS areas, array_agg(t.code) AS codes,
   string_agg(t.label,' ') AS area_names FROM (${areasSql}) t) terms ON true
 LEFT JOIN LATERAL (SELECT json_agg(json_build_object('level',e.level,'title',e.title,'year',e.year) ORDER BY e.position) AS education
   FROM directory_education e WHERE e.slug=d.slug) edu ON true`
// O mesmo predicado cobre resultados, facetas, detalhe, foto, denúncia e entrega.
// A exceção sintética da agenda nunca autoriza divulgação.
const confirmed = `v.state='decided' AND v.source_state='available' AND v.reason='matched'
 AND v.reviewed_by<>p.account_id AND v.reviewed_at IS NOT NULL`
export const visible = `FROM directory_profiles d
 JOIN organizations o ON o.id=d.organization_id
 JOIN professional_profiles p ON p.organization_id=d.organization_id AND p.account_id=d.professional_id
 JOIN memberships m ON m.organization_id=p.organization_id AND m.account_id=p.account_id
 JOIN accounts a ON a.id=d.professional_id
 JOIN professional_verifications v ON v.organization_id=d.organization_id AND v.professional_id=d.professional_id
 ${related}
 WHERE d.authorized AND d.identity_revision=a.identity_revision AND d.membership_revision=m.revision
 AND d.verification_version=v.version AND ${confirmed}
 AND p.activity='psychology' AND btrim(p.display_name)<>'' AND professional_can_admit(d.organization_id,d.professional_id)
 AND o.active AND NOT billing_restricted(o.billing_blocked,o.billing_grace_until,$1,trial_expired(o.id,$2))
 AND terms.areas IS NOT NULL AND edu.education IS NOT NULL`

// Fragmentos SQL internos. O perfil consultado deve pertencer ao atendimento.
const eligible = visible.replace(/\$[12]/g, (key) =>
  key === '$1' ? 'visit_context.day' : 'visit_context.instant',
)
export function publicClinicSlug(org: string, day: string, now: string) {
  return `(SELECT (SELECT c.slug FROM clinic_profiles c
    JOIN office_preferences s ON s.organization_id=c.organization_id
    WHERE c.organization_id=visit_context.org AND c.published AND btrim(s.title)<>''
    AND EXISTS(SELECT 1 ${eligible} AND d.show_clinic AND d.organization_id=c.organization_id))
   FROM (VALUES (${org},${day}::date,${now}::timestamptz)) visit_context(org,day,instant))`
}
export function publicProfessional(org: string, professional: string, day: string, now: string) {
  return `(SELECT (SELECT json_build_object('slug',d.slug,'photo',
    CASE WHEN a.photo IS NOT NULL AND d.photo_revision=a.profile_revision
    THEN '/api/directory/profiles/'||d.slug||'/photo' END)
    ${eligible} AND d.organization_id=visit_context.org AND d.professional_id=visit_context.professional)
   FROM (VALUES (${org},${professional},${day}::date,${now}::timestamptz))
    visit_context(org,professional,day,instant))`
}
const projection = `d.slug,d.revision,p.display_name AS name,p.crp,terms.areas,d.about,d.work,
 d.approaches,d.topics,d.languages,d.audiences,d.modes,d.duration,d.payment,
 city.code AS city_code,city.uf,city.name AS city,d.district,edu.education,
 d.show_clinic,CASE WHEN d.show_clinic THEN (
   SELECT json_build_object('slug',c.slug,'title',s.title) FROM clinic_profiles c
   JOIN office_preferences s ON s.organization_id=c.organization_id
   WHERE c.organization_id=d.organization_id AND c.published AND btrim(s.title)<>''
 ) END AS clinic,
 (a.photo IS NOT NULL AND d.photo_revision=a.profile_revision) AS show_photo`
function entry(r: QueryResultRow, draft?: DirectoryDraft): PublicEntry {
  const d = draft ?? r
  return {
    slug: r.slug ?? '',
    revision: r.revision ?? 0,
    name: r.name,
    crp: r.crp,
    areas: r.areas ?? [],
    about: d.about,
    work: d.work,
    approaches: d.approaches,
    topics: d.topics,
    languages: d.languages,
    audiences: d.audiences,
    modes: d.modes,
    duration: d.duration,
    payment: d.payment,
    education: d.education ?? [],
    location:
      d.modes.includes('in_person') && r.city_code
        ? { city_code: r.city_code, city: r.city, uf: r.uf, district: r.district ?? '' }
        : null,
    photo: !d.show_photo ? null : draft ? r.photo : '/api/directory/profiles/' + r.slug + '/photo',
    ...(r.clinic ? { clinic: r.clinic } : {}),
  }
}
type Self = { org: string; id: string }
async function self(tx: PoolClient, req: FastifyRequest): Promise<Self | undefined> {
  const hash = tokenHash(req.cookies.psique ?? '')
  const org = (await tx.query('SELECT organization_id FROM sessions WHERE token_hash=$1', [hash]))
    .rows[0]?.organization_id
  if (!org || !(await lockOffice(tx, org))) return
  const {
    rows: [user],
  } = await tx.query(
    `SELECT m.account_id AS id FROM memberships m
 JOIN accounts a ON a.id=m.account_id JOIN professional_profiles p ON p.organization_id=m.organization_id AND p.account_id=m.account_id
 JOIN sessions s ON s.organization_id=m.organization_id AND s.account_id=a.id AND s.version=a.session_version
 WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND m.organization_id=$2 AND a.active AND m.active
 AND m.role IN ('owner','professional') AND p.activity='psychology' FOR SHARE OF m,a,p,s`,
    [hash, org],
  )
  if (user) return { org, id: user.id }
}
async function settings(tx: PoolClient, actor: Self, dates: [string, Date]) {
  const { org, id } = actor
  const {
    rows: [r],
  } = await tx.query(
    `SELECT ${projection},d.authorized,a.photo,a.profile_revision,a.identity_revision,
 m.revision AS membership_revision,v.version AS verification_version,professional_can_admit($1,$2)
 AND ${confirmed} AS eligible
 FROM professional_profiles p JOIN memberships m ON m.organization_id=p.organization_id AND m.account_id=p.account_id JOIN accounts a ON a.id=p.account_id
 LEFT JOIN professional_verifications v ON v.organization_id=p.organization_id AND v.professional_id=p.account_id
 LEFT JOIN directory_profiles d ON d.organization_id=p.organization_id AND d.professional_id=p.account_id
 ${related} WHERE p.organization_id=$1 AND p.account_id=$2`,
    [org, id],
  )
  const blockers: string[] = []
  if (!r.name?.trim()) blockers.push('Informe seu nome público em Meu Perfil.')
  if (!r.eligible) blockers.push('Confirme o e-mail e conclua a verificação de identidade e CRP.')
  if (!r.areas?.length) blockers.push('Selecione uma área de atuação ativa em Meu Perfil.')
  if (!(await mayCreate(tx, org, ...dates)))
    blockers.push('Regularize o acesso do consultório antes de publicar.')
  const draft: DirectoryDraft = {
    about: r.about ?? '',
    work: r.work ?? '',
    approaches: r.approaches ?? [],
    topics: r.topics ?? [],
    audiences: r.audiences ?? [],
    languages: r.languages ?? [],
    modes: r.modes ?? [],
    education: r.education ?? [],
    duration: r.duration ?? 50,
    payment: 'private',
    city_code: r.city_code ?? '',
    district: r.district ?? '',
    show_photo: !!r.show_photo,
    show_clinic: !!r.show_clinic,
  }
  const published =
    !!r.authorized &&
    !!(await tx.query('SELECT 1 ' + visible + ' AND d.slug=$3', [...dates, r.slug])).rowCount
  const data: DirectorySettings = {
    revision: r.revision ?? 0,
    profile_revision: r.profile_revision,
    membership_revision: r.membership_revision,
    draft,
    preview: entry(r, draft),
    blockers,
    has_photo: !!r.photo,
    published,
    authorized: !!r.authorized,
  }
  return { data, identity: r.identity_revision, verification: r.verification_version }
}

function invalid(field: string, message: string): never {
  throw new z.ZodError([{ code: 'custom', path: [field], message }])
}
async function saveProfile(
  tx: PoolClient,
  actor: Self,
  dates: [string, Date],
  input: z.infer<typeof edit>,
  reply: FastifyReply,
) {
  const { org, id } = actor
  const { data, identity, verification } = await settings(tx, actor, dates)
  const publishing = input.action === 'publish'
  if (data.membership_revision !== input.membership_revision) return conflict(reply)
  let slug = data.preview.slug
  if (input.action === 'hide') {
    if (!data.authorized) return data
    await tx.query(
      'UPDATE directory_profiles SET authorized=false,photo_revision=NULL,show_clinic=false,revision=revision+1 WHERE slug=$1',
      [slug],
    )
  } else {
    if (data.revision !== input.revision || data.profile_revision !== input.profile_revision)
      return conflict(reply)
    const d = draftInput.parse(input.draft)
    if (d.show_photo && !data.has_photo)
      invalid('show_photo', 'Cadastre uma foto em Meu Perfil primeiro.')
    if (
      d.city_code &&
      !(await tx.query('SELECT 1 FROM directory_cities WHERE code=$1', [d.city_code])).rowCount
    )
      invalid('city_code', 'Município indisponível.')
    const year = Number(dates[0].slice(0, 4))
    if (d.education.some((e) => e.year > year)) invalid('education', 'Confira o ano de conclusão.')
    if (publishing) {
      if (data.blockers.length) return reply.code(409).send({ message: data.blockers.join(' ') })
      const issues = publicationIssues(d, year)
      if (Object.keys(issues).length)
        throw new z.ZodError(
          Object.entries(issues).map(([key, message]) => ({
            code: 'custom',
            path: [key],
            message,
          })),
        )
    }
    const {
      rows: [saved],
    } = await tx.query(
      `INSERT INTO directory_profiles AS d
   (organization_id,professional_id,identity_revision,membership_revision,verification_version,revision,authorized,photo_revision,
    about,work,approaches,topics,audiences,languages,modes,duration,payment,city_code,district,show_clinic)
   VALUES ($1,$2,$3,$4,$5,1,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,NULLIF($17,''),NULLIF($18,''),$19)
   ON CONFLICT(organization_id,professional_id) DO UPDATE SET
    identity_revision=EXCLUDED.identity_revision,membership_revision=EXCLUDED.membership_revision,
    verification_version=EXCLUDED.verification_version,revision=d.revision+1,authorized=EXCLUDED.authorized,
    photo_revision=EXCLUDED.photo_revision,show_clinic=EXCLUDED.show_clinic,about=EXCLUDED.about,work=EXCLUDED.work,approaches=EXCLUDED.approaches,
    topics=EXCLUDED.topics,audiences=EXCLUDED.audiences,languages=EXCLUDED.languages,modes=EXCLUDED.modes,
    duration=EXCLUDED.duration,payment=EXCLUDED.payment,city_code=EXCLUDED.city_code,district=EXCLUDED.district RETURNING slug`,
      [
        org,
        id,
        identity,
        data.membership_revision,
        verification,
        publishing,
        d.show_photo ? data.profile_revision : null,
        d.about,
        d.work,
        d.approaches,
        d.topics,
        d.audiences,
        d.languages,
        d.modes,
        d.duration,
        d.payment,
        d.city_code,
        d.district,
        d.show_clinic,
      ],
    )
    slug = saved.slug
    await tx.query('DELETE FROM directory_education WHERE slug=$1', [slug])
    for (const [pos, e] of d.education.entries())
      await tx.query(
        'INSERT INTO directory_education(slug,position,level,title,year) VALUES($1,$2,$3,$4,$5)',
        [slug, pos, e.level, e.title, e.year],
      )
  }
  await tx.query(
    `INSERT INTO directory_events(slug,revision,actor_id,action,photo_consent,policy_version,clinic_consent)
    SELECT slug,revision,professional_id,$2,authorized AND photo_revision IS NOT NULL,1,authorized AND show_clinic FROM directory_profiles WHERE slug=$1`,
    [slug, input.action],
  )
  return (await settings(tx, actor, dates)).data
}
function searchQuery(input: z.infer<typeof filters>, dates: [string, Date]) {
  const args: unknown[] = [...dates]
  const param = (v: unknown) => '$' + args.push(v)
  const tests: string[] = []
  for (const k of Object.keys(options) as (keyof typeof options)[]) {
    if (input[k]?.length) tests.push('d.' + k + ' && ' + param(input[k]) + '::text[]')
  }
  if (input.areas?.length) tests.push('terms.codes && ' + param(input.areas) + '::text[]')
  if (input.favorites) tests.push('d.slug=ANY(' + param(input.favorites) + '::uuid[])')
  if (input.ufs?.length) tests.push('city.uf=ANY(' + param(input.ufs) + '::text[])')
  if (input.cities?.length) tests.push('city.code=ANY(' + param(input.cities) + '::text[])')
  if (input.districts?.length) tests.push('d.district=ANY(' + param(input.districts) + '::text[])')
  if (input.q) {
    const labels = (['approaches', 'topics', 'languages', 'audiences'] as const).map(
      (k) =>
        '(SELECT string_agg(' +
        param(JSON.stringify(directoryLabels[k])) +
        "::jsonb->>code, ' ') FROM unnest(d." +
        k +
        ') code)',
    )
    const haystack = searchText(
      `concat_ws(' ',p.display_name,terms.area_names,city.name,city.uf,d.district,${labels.join(',')})`,
    )
    tests.push(
      `NOT EXISTS (SELECT 1 FROM unnest(string_to_array(${searchText(param(input.q) + '::text')},' ')) word WHERE strpos(${haystack},word)=0)`,
    )
  }
  // Filtrar e contar no banco; a busca pública nunca inclui telefone, e-mail ou texto da ficha.
  const where = tests.length ? ' AND ' + tests.join(' AND ') : ''
  const text = `WITH matched AS MATERIALIZED (
    SELECT ${projection} ${visible} ${where}
  ) SELECT (SELECT count(*)::int FROM matched) AS total,
    coalesce((SELECT json_agg(slice ORDER BY name,slug) FROM
      (SELECT * FROM matched ORDER BY name,slug LIMIT ${param(input.limit)} OFFSET ${param(input.offset)}) slice),'[]') AS items`
  return { text, values: args }
}
export function directoryRoutes(
  app: FastifyInstance,
  db: Pool,
  today: () => string,
  clock: () => Date,
) {
  const dates = (): [string, Date] => [today(), clock()]
  const priv = <T>(
    req: FastifyRequest,
    reply: FastifyReply,
    work: (tx: PoolClient, actor: Self) => Promise<T>,
  ) => {
    empty.parse(req.query)
    return transaction(db, async (tx) => {
      const actor = await self(tx, req)
      if (!actor) return reply.code(403).send({ message: 'Acesso restrito ao profissional.' })
      return work(tx, actor)
    })
  }
  const base = '/api/directory'
  app.get(base + '/me', async (req, reply) =>
    priv(req, reply, async (tx, a) => (await settings(tx, a, dates())).data),
  )
  app.put(base + '/me', { ...limits(30), bodyLimit: 24000 }, async (req, reply) =>
    priv(req, reply, (tx, a) => saveProfile(tx, a, dates(), edit.parse(req.body), reply)),
  )
  app.get(base + '/cities/:uf', limits(90), async (req, reply) =>
    priv(req, reply, async (tx) => {
      const { uf } = z.strictObject({ uf: z.enum(ufs) }).parse(req.params)
      return (
        await tx.query(
          'SELECT code,name AS label FROM directory_cities WHERE uf=$1 ORDER BY name',
          [uf],
        )
      ).rows
    }),
  )
  app.get(base + '/options', limits(120), async (req) => {
    empty.parse(req.query)
    const {
      rows: [r],
    } = await db.query(
      `SELECT
   (SELECT coalesce(json_agg(areas ORDER BY label),'[]') FROM (SELECT code,label FROM professional_specialty_catalog WHERE active) areas) AS areas,
   (SELECT coalesce(json_agg(loc ORDER BY uf,city,district),'[]') FROM (SELECT DISTINCT city.code AS city_code,city.name AS city,city.uf,d.district ${visible} AND 'in_person'=ANY(d.modes)) loc) AS locations`,
      dates(),
    )
    return r
  })
  app.post(base + '/search', { ...limits(150), bodyLimit: 24000 }, async (req) => {
    empty.parse(req.query)
    const {
      rows: [r],
    } = await db.query(searchQuery(filters.parse(req.body), dates()))
    return { total: r.total, items: r.items.map((row: QueryResultRow) => entry(row)) }
  })
  const profile = base + '/profiles/:slug'
  app.get(profile, limits(120), async (req, reply) => {
    empty.parse(req.query)
    const { slug } = slugParam.parse(req.params)
    const {
      rows: [r],
    } = await db.query(`SELECT ${projection} ${visible} AND d.slug=$3`, [...dates(), slug])
    return r ? entry(r) : unavailable(reply)
  })
  app.get(profile + '/photo', limits(240), async (req, reply) => {
    empty.parse(req.query)
    const { slug } = slugParam.parse(req.params)
    const {
      rows: [r],
    } = await db.query(
      `SELECT a.photo ${visible} AND d.slug=$3 AND d.photo_revision=a.profile_revision`,
      [...dates(), slug],
    )
    const photo = /^data:image\/webp;base64,([a-zA-Z0-9+/]+=*)$/.exec(r?.photo ?? '')
    if (!photo) return unavailable(reply)
    return reply.type('image/webp').send(Buffer.from(photo[1], 'base64'))
  })
  // Primeiro obter apenas a chave para serialização; depois reler a elegibilidade sob o lock.
  function withTarget(
    req: FastifyRequest,
    reply: FastifyReply,
    work: (
      tx: PoolClient,
      r: { organization_id: string; professional_id: string; slug: string; revision: number },
    ) => Promise<unknown>,
  ) {
    empty.parse(req.query)
    const { slug } = slugParam.parse(req.params)
    return transaction(db, async (tx) => {
      const org = (
        await tx.query(
          'SELECT organization_id FROM directory_profiles WHERE slug=$1 AND authorized',
          [slug],
        )
      ).rows[0]?.organization_id
      if (!org || !(await lockOffice(tx, org))) return unavailable(reply)
      const {
        rows: [r],
      } = await tx.query(
        `SELECT d.organization_id,d.professional_id,d.slug,d.revision ${visible} AND d.slug=$3 AND d.organization_id=$4 FOR SHARE OF d,a,p,m,v`,
        [...dates(), slug, org],
      )
      if (!r) return unavailable(reply)
      return work(tx, r)
    })
  }
  app.post(profile + '/contact', limits(15), async (req, reply) => {
    const data = contactInput.parse(req.body)
    const accepted = await withTarget(req, reply, async (tx, r) => {
      if (r.revision !== data.revision) return conflict(reply)
      // Sob o lock do consultório, o mesmo envio é idempotente mesmo após uma resposta perdida.
      const name = data.name.replace(/\s+/g, ' ')
      const {
        rows: [previous],
      } = await tx.query(
        `SELECT q.name,q.email,q.phone,s.reasons,s.profile_revision FROM directory_submissions s
      JOIN directory_requests q ON q.slug=s.slug AND q.id=s.request_id WHERE s.slug=$1 AND s.submission_id=$2`,
        [r.slug, data.submission_id],
      )
      if (previous) {
        if (
          previous.name.toLowerCase() !== name.toLowerCase() ||
          previous.email !== (data.email ?? null) ||
          previous.phone !== data.phone ||
          previous.profile_revision !== data.revision ||
          previous.reasons.join() !== data.reasons.sort().join()
        )
          return conflict(reply)
        return true
      }
      const {
        rows: [saved],
      } = await tx.query(
        `INSERT INTO directory_requests AS q(slug,profile_revision,name,phone,email,reasons)
      VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT(slug,phone,lower(name),coalesce(email,'')) DO UPDATE SET
      profile_revision=EXCLUDED.profile_revision,reasons=EXCLUDED.reasons,
      received_at=clock_timestamp(),updated_at=clock_timestamp(),revision=q.revision+1,status='open'
      RETURNING id`,
        [r.slug, r.revision, name, data.phone, data.email ?? null, data.reasons.sort()],
      )
      await tx.query(
        'INSERT INTO directory_submissions(slug,submission_id,request_id,reasons,profile_revision) VALUES($1,$2,$3,$4,$5)',
        [r.slug, data.submission_id, saved.id, data.reasons, r.revision],
      )
      return true
    })
    if (accepted === true) return reply.code(201).send({ received: true })
    return accepted
  })
  app.post(profile + '/report', limits(4), async (req, reply) => {
    const data = report.parse(req.body)
    const result = await withTarget(req, reply, async (tx, r) => {
      await saveReport(tx, r, 'public', data, clock())
      return true
    })
    if (result === true) return reply.code(202).send({ received: true })
    return result
  })
  app.get(base + '/requests/count', async (req, reply) =>
    priv(
      req,
      reply,
      async (tx, a) =>
        (
          await tx.query(
            `SELECT count(*)::int AS total FROM directory_requests r JOIN directory_profiles d USING(slug)
     WHERE d.organization_id=$1 AND d.professional_id=$2`,
            [a.org, a.id],
          )
        ).rows[0],
    ),
  )
  app.post(base + '/requests/page', async (req, reply) =>
    priv(req, reply, async (tx, a) => {
      const { limit, cursor } = cursorPageInput.parse(req.body)
      const session = req.cookies.psique!,
        context = { purpose: 'directory', ...a, limit }
      const after = readCursor(session, context, cursor)
      const args = [a.org, a.id, after?.order ?? null, after?.id ?? null, limit + 1]
      const { rows } = await tx.query(
        `SELECT r.id,r.name,r.phone,r.email,r.reasons,r.created_at,r.received_at,
     EXISTS (SELECT 1 FROM directory_requests sibling WHERE sibling.slug=r.slug AND sibling.id<>r.id
       AND (sibling.phone=r.phone OR sibling.email=r.email)) AS review_channels,r.status,r.revision,r.updated_at::text AS sort_key
    FROM directory_requests r JOIN directory_profiles d USING(slug)
    WHERE d.organization_id=$1 AND d.professional_id=$2
     AND ($3::timestamptz IS NULL OR (r.updated_at,r.id)<($3,$4::uuid))
     ORDER BY r.updated_at DESC,r.id DESC LIMIT $5`,
        args,
      )
      const total = (
        await tx.query(
          'SELECT count(*)::int AS n FROM directory_requests JOIN directory_profiles d USING(slug) WHERE d.organization_id=$1 AND d.professional_id=$2',
          [a.org, a.id],
        )
      ).rows[0].n
      const last = rows[limit - 1]
      return {
        items: rows.slice(0, limit).map(({ sort_key, ...item }) => item),
        total,
        next_cursor:
          rows.length > limit
            ? pageCursor(session, context, { id: last.id, order: last.sort_key })
            : null,
      }
    }),
  )
  app.put(base + '/requests/:id', async (req, reply) =>
    priv(req, reply, async (tx, a) => {
      const { id } = z.strictObject({ id: z.uuid() }).parse(req.params)
      const { status, revision } = z
        .strictObject({ status: z.enum(['open', 'contacted']), revision: positive })
        .parse(req.body)
      const changed = await tx.query(
        `UPDATE directory_requests r SET status=$4,revision=r.revision+1,updated_at=clock_timestamp()
     FROM directory_profiles d WHERE d.slug=r.slug AND d.organization_id=$1 AND d.professional_id=$2 AND r.id=$3 AND r.revision=$5`,
        [a.org, a.id, id, status, revision],
      )
      if (!changed.rowCount) return conflict(reply)
      return { updated: true }
    }),
  )
}
