import type { FastifyInstance } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { clinicAbout, type ClinicSettings, type PublicClinicPage } from '../directory-contract.ts'
import { visible } from './directory.ts'
import { ownerWrite } from './owner-access.ts'
import type { Owner } from './portal-access.ts'
import { image, raster } from './raster.ts'

export const officeTitle = z
  .string()
  .trim()
  .normalize()
  .max(60)
  .regex(/^[\p{L}\p{M}\p{N} &'’.,()\-]*$/u)
const empty = z.strictObject({})
const identity = z.strictObject({ slug: z.uuid() })
const revision = z.int().nonnegative()
const change = z.union([
  z.strictObject({ action: z.literal('hide') }),
  z.strictObject({
    action: z.enum(['draft', 'publish']),
    about: z.union([z.literal(''), z.enum(Object.keys(clinicAbout))]),
    cover: image.nullable().optional(),
    revision,
    settings_revision: revision,
  }),
])
const limits = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } })
const pageSize = 12
const invalidCover = {
  message: 'Capa inválida. Escolha PNG, JPEG ou WebP estático de até 512 KiB e 2048 × 2048 px.',
}
const unavailable = { message: 'Página do consultório indisponível.' }

// A foto do próprio titular já passou pelo rasterizador dos dados pessoais.
// A cópia para a marca só ocorre sob confirmação explícita e com a mesma revisão.
export async function ownerIdentity(
  tx: PoolClient,
  org: string,
  id: string,
): Promise<ClinicSettings['personal']> {
  const {
    rows: [actor],
  } = await tx.query(
    `SELECT p.display_name,a.photo,a.profile_revision FROM memberships m
     JOIN professional_profiles p USING (organization_id,account_id)
     JOIN accounts a ON a.id=m.account_id
     WHERE m.organization_id=$1 AND m.account_id=$2 AND m.active AND m.role='owner' AND a.active`,
    [org, id],
  )
  const name = officeTitle.safeParse(actor.display_name)
  const photo = /^data:image\/webp;base64,([A-Za-z0-9+/]+=*)$/.exec(actor.photo ?? '')?.[1]
  return {
    name: name.success && name.data ? name.data : null,
    photo: photo && Buffer.byteLength(photo, 'base64') <= 262144 ? photo : null,
    revision: actor.profile_revision,
  }
}

type Dates = [string, Date]
const listedTeam = visible + ' AND d.show_clinic'
async function readSettings(
  tx: PoolClient,
  org: string,
  id: string,
  dates: Dates,
): Promise<ClinicSettings> {
  const {
    rows: [profile],
  } = await tx.query(
    `SELECT c.slug,coalesce(c.revision,0) AS revision,coalesce(c.about,'') AS about,
     c.cover,coalesce(c.published,false) AS published,coalesce(s.revision,0) AS settings_revision,
     (SELECT count(*)::int ${listedTeam} AND d.organization_id=$3) AS team_count
     FROM organizations org LEFT JOIN clinic_profiles c ON c.organization_id=org.id
     LEFT JOIN office_preferences s ON s.organization_id=org.id WHERE org.id=$3`,
    [...dates, org],
  )
  return {
    ...profile,
    cover: profile.cover?.toString('base64') ?? null,
    personal: await ownerIdentity(tx, org, id),
  }
}

export function clinicProfileRoutes(
  app: FastifyInstance,
  db: Pool,
  owner: Owner,
  today: () => string,
  clock: () => Date,
) {
  const dates = (): Dates => [today(), clock()]
  const path = '/api/settings/clinic'
  const upload = { ...limits(24), bodyLimit: 710000 }
  app.get(path, async (req, reply) => {
    const org = await owner(req, reply)
    if (!org) return
    empty.parse(req.query)
    return ownerWrite(db, org, req, (tx, actor) => readSettings(tx, org, actor.id, dates()))
  })
  app.post(path + '/preview', upload, async (req, reply) => {
    if (!(await owner(req, reply))) return
    empty.parse(req.query)
    const cover = await raster(image.parse(req.body), true)
    if (!cover) return reply.code(400).send(invalidCover)
    return { cover: cover.toString('base64') }
  })
  app.put(path, upload, async (req, reply) => {
    const org = await owner(req, reply)
    if (!org) return
    empty.parse(req.query)
    const input = change.parse(req.body)
    const cover = input.action !== 'hide' && input.cover ? await raster(input.cover, true) : null
    if (input.action !== 'hide' && input.cover && !cover) return reply.code(400).send(invalidCover)
    return ownerWrite(
      db,
      org,
      req,
      async (tx, actor) => {
        const previous = await readSettings(tx, org, actor.id, dates())
        if (input.action === 'hide') {
          // A revogação independe de um rascunho local desatualizado.
          if (!previous.published) return previous
          await tx.query(
            'UPDATE clinic_profiles SET published=false,revision=revision+1 WHERE organization_id=$1',
            [org],
          )
        } else {
          if (
            previous.revision !== input.revision ||
            previous.settings_revision !== input.settings_revision
          )
            return reply
              .code(409)
              .send({ message: 'O perfil ou a marca mudou. Recarregue a página antes de salvar.' })
          if (input.action === 'publish') {
            if (!input.about)
              return reply
                .code(400)
                .send({ message: 'Escolha uma apresentação para o consultório.' })
            if (!previous.team_count)
              return reply
                .code(409)
                .send({
                  message:
                    'Pelo menos um profissional precisa publicar seu perfil e autorizar a participação na equipe.',
                })
            if (
              !(
                await tx.query(
                  "SELECT 1 FROM office_preferences WHERE organization_id=$1 AND btrim(title)<>''",
                  [org],
                )
              ).rowCount
            )
              return reply
                .code(409)
                .send({ message: 'Salve o nome de exibição do consultório antes de publicar.' })
          }
          await tx.query(
            `INSERT INTO clinic_profiles AS c (organization_id,revision,published,about,cover)
           VALUES ($1,1,$2,$3,$4) ON CONFLICT (organization_id) DO UPDATE SET
           revision=c.revision+1,published=EXCLUDED.published,about=EXCLUDED.about,
           cover=CASE WHEN $5 THEN EXCLUDED.cover ELSE c.cover END`,
            [org, input.action === 'publish', input.about, cover, input.cover !== undefined],
          )
        }
        await tx.query(
          `INSERT INTO clinic_profile_events (organization_id,revision,actor_id,action,settings_revision,cover_consent,policy_version)
         SELECT organization_id,revision,$2,$3,$4,published AND cover IS NOT NULL,1
         FROM clinic_profiles WHERE organization_id=$1`,
          [org, actor.id, input.action, previous.settings_revision],
        )
        return readSettings(tx, org, actor.id, dates())
      },
      true,
    )
  })

  // Mesma elegibilidade no perfil, na equipe e na capa. A consulta só projeta
  // o conteúdo público, nunca fichas, e-mails, endereços privados ou IDs internos.
  const publicPath = '/api/directory/clinics/:slug'
  const practice = `FROM clinic_profiles c JOIN office_preferences s ON s.organization_id=c.organization_id
      WHERE c.slug=$3 AND c.published AND btrim(s.title)<>''`
  app.get(publicPath, limits(120), async (req, reply) => {
    const { slug } = identity.parse(req.params)
    const { page } = z
      .strictObject({ page: z.coerce.number().int().min(1).max(10000).default(1) })
      .parse(req.query)
    const {
      rows: [r],
    } = await db.query(
      `WITH team AS MATERIALIZED (
        SELECT d.slug,p.display_name AS name,p.crp,d.modes,terms.areas,
         CASE WHEN city.code IS NOT NULL THEN json_build_object('city_code',city.code,'city',city.name,
           'uf',city.uf,'district',d.district) END AS location,
         CASE WHEN a.photo IS NOT NULL AND d.photo_revision=a.profile_revision
            AND a.photo IS DISTINCT FROM (SELECT 'data:image/webp;base64,'||replace(encode(b.logo,'base64'),E'\\n','')
              FROM office_preferences b WHERE b.organization_id=d.organization_id)
           THEN '/api/directory/profiles/'||d.slug||'/photo' END AS photo
        ${listedTeam}
         AND d.organization_id=(SELECT organization_id FROM clinic_profiles WHERE slug=$3 AND published)
      )
      SELECT c.slug,c.about,c.cover IS NOT NULL AS has_cover,s.title,s.palette,s.logo,
        (SELECT count(*)::int FROM team) AS total,
        coalesce((SELECT json_agg(t ORDER BY t.name,t.slug) FROM
          (SELECT * FROM team ORDER BY name,slug LIMIT $4 OFFSET $5) AS t),'[]') AS team
      ${practice} AND EXISTS(SELECT FROM team)`,
      [...dates(), slug, pageSize, (page - 1) * pageSize],
    )
    if (!r) return reply.code(404).send(unavailable)
    return {
      slug,
      title: r.title,
      palette: r.palette,
      logo: r.logo?.toString('base64') ?? null,
      about: r.about,
      cover: r.has_cover ? '/api/directory/clinics/' + slug + '/cover' : null,
      team: r.team,
      page,
      pages: Math.ceil(r.total / pageSize),
      total: r.total,
    } satisfies PublicClinicPage
  })
  app.get(publicPath + '/cover', limits(180), async (req, reply) => {
    empty.parse(req.query)
    const { slug } = identity.parse(req.params)
    const {
      rows: [r],
    } = await db.query(
      `SELECT c.cover ${practice} AND EXISTS(SELECT 1 ${listedTeam} AND d.organization_id=c.organization_id)`,
      [...dates(), slug],
    )
    if (!r?.cover) return reply.code(404).send(unavailable)
    return reply.type('image/webp').send(r.cover)
  })
}
