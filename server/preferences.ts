import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { image, raster } from './raster.ts'
import { clinicProfileRoutes, ownerIdentity, officeTitle } from './clinic-profile.ts'
export { raster } from './raster.ts'
import { z } from 'zod'
import { palettes, type OfficeSettings } from '../contracts.ts'
import { ownerWrite } from './owner-access.ts'
import { type Owner } from './portal-access.ts'

const form = z.strictObject({
  title: officeTitle,
  owner_brand: z.strictObject({
    name: z.boolean(),
    photo: z.boolean(),
    revision: z.int().positive(),
  }).optional(),
  palette: z.enum(palettes),
  portal_brand: z.boolean(),
  reminders: z.boolean(),
  minutes: z.number().int().min(1).max(10080).nullable(),
  revision: z.number().int().nonnegative(),
  logo: image.nullable().optional(),
})
const options = { bodyLimit: 710000, config: { rateLimit: { max: 24, timeWindow: '1 minute' } } }
const invalid = {
  message: 'Logotipo inválido. Use PNG, JPEG ou WebP estático de até 512 KiB e 2048 × 2048 px.',
}

const projection = "title,palette,replace(encode(logo,'base64'),E'\\n','') AS logo"
export const portalBrand = `(SELECT row_to_json(brand) FROM (SELECT ${projection} FROM office_preferences WHERE organization_id=v.psychologist_id AND portal_brand) brand)`
export async function appearance(db: Pool, org: string) {
  return (
    await db.query('SELECT ' + projection + ' FROM office_preferences WHERE organization_id=$1', [
      org,
    ])
  ).rows[0]
}
export function preferenceRoutes(
  app: FastifyInstance,
  db: Pool,
  owner: Owner,
  minutes: number,
  today: () => string,
  clock: () => Date,
  syntheticAdmission = false,
) {
  const settings = projection + ',portal_brand,reminders,minutes,revision'
  clinicProfileRoutes(app, db, owner, today, clock)
  app.get(
    '/api/professionals/:id/appearance',
    { config: { rateLimit: { max: 80, timeWindow: '1 minute' } } },
    async (req, reply) => {
      z.strictObject({}).parse(req.query)
      const { id } = z.strictObject({ id: z.uuid() }).parse(req.params)
      const {
        rows: [result],
      } = await db.query(
        `SELECT ${projection} FROM office_directory o LEFT JOIN office_preferences s ON s.organization_id=o.psychologist_id
   WHERE o.psychologist_id=$1 AND active AND NOT billing_restricted(billing_blocked,billing_grace_until,$2,trial_expired(o.psychologist_id,$3)) AND ($4::boolean OR professional_can_admit(o.psychologist_id,(SELECT account_id FROM memberships WHERE organization_id=o.psychologist_id AND role='owner')))`,
        [id, today(), clock(), syntheticAdmission],
      )
      if (!result) return reply.code(404).send({ message: 'Consultório indisponível.' })
      return { appearance: result.palette ? result : null }
    },
  )
  app.get('/api/settings', async (req, reply) => {
    const org = await owner(req, reply)
    if (!org) return
    z.strictObject({}).parse(req.query)
    const {
      rows: [entry],
    } = await db.query('SELECT ' + settings + ' FROM office_preferences WHERE organization_id=$1', [
      org,
    ])
    return {
      default_minutes: minutes,
      ...(entry ?? {
        title: '',
        palette: 'lilac',
        logo: null,
        portal_brand: true,
        reminders: true,
        minutes: null,
        revision: 0,
      }),
    } satisfies OfficeSettings
  })
  app.post('/api/settings/preview', options, async (req, reply) => {
    if (!(await owner(req, reply))) return
    z.strictObject({}).parse(req.query)
    const input = image.safeParse(req.body)
    const logo = input.success && (await raster(input.data))
    if (!logo) return reply.code(400).send(invalid)
    return { logo: logo.toString('base64') }
  })
  app.put('/api/settings', options, async (req, reply) => {
    const org = await owner(req, reply)
    if (!org) return
    z.strictObject({}).parse(req.query)
    const input = form.parse(req.body)
    if (input.owner_brand?.photo && input.logo !== undefined) return reply.code(400).send(invalid)
    const logo = input.logo && (await raster(input.logo))
    if (input.logo && !logo) return reply.code(400).send(invalid)
    const updated = await ownerWrite(
      db,
      org,
      req,
      async (tx, actor) => {
        const {
          rows: [existing],
        } = await tx.query('SELECT revision FROM office_preferences WHERE organization_id=$1', [
          org,
        ])
        if ((existing?.revision ?? 0) !== input.revision) return
        let title = input.title
        let brand = logo
        const copy = input.owner_brand
        if (copy) {
          const source = await ownerIdentity(tx, org, actor.id)
          if (copy.revision !== source.revision) return
          if (copy.name) {
            if (!source.name) return
            title = source.name
          }
          if (copy.photo) {
            if (!source.photo) return
            brand = Buffer.from(source.photo, 'base64')
          }
        }
        const {
          rows: [entry],
        } = await tx.query(
          `INSERT INTO office_preferences(organization_id,title,palette,portal_brand,logo,reminders,minutes)
     VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (organization_id) DO UPDATE
     SET title=$2,palette=$3,portal_brand=$4,logo=CASE WHEN $8 THEN $5 ELSE office_preferences.logo END,
     reminders=$6,minutes=$7,revision=office_preferences.revision+1 RETURNING ${settings}`,
          [
            org,
            title,
            input.palette,
            input.portal_brand,
            brand ?? null,
            input.reminders,
            input.minutes,
            input.logo !== undefined || !!copy?.photo,
          ],
        )
        return entry
      },
      true,
    )
    if (!updated)
      return reply
        .code(409)
        .send({ message: 'As configurações mudaram. Recarregue a página antes de salvar.' })
    return { default_minutes: minutes, ...updated }
  })
}
