import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import sharp from 'sharp'
import { z } from 'zod'
import { palettes, type OfficeSettings } from '../contracts.ts'
import { ownerWrite } from './owner-access.ts'
import { type Owner } from './portal-access.ts'

const image = z.strictObject({
  type: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  content: z.string().min(12).max(699052).base64(),
})
const form = z.strictObject({
  title: z
    .string()
    .trim()
    .normalize()
    .max(60)
    .regex(/^[\p{L}\p{M}\p{N} &'’.,()\-]*$/u),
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

// Só o resultado da decodificação e recodificação pode sair do servidor.
// Não repassar caminhos, metadados, perfis, animações ou a imagem de origem.
export async function raster(input: z.infer<typeof image>) {
  const bytes = Buffer.from(input.content, 'base64')
  if (bytes.length > 524288 || bytes.toString('base64') !== input.content) return
  const sig = bytes.subarray(0, 12).toString('hex')
  const format =
    sig.startsWith('89504e470d0a1a0a') &&
    bytes.subarray(-12).toString('hex') === '0000000049454e44ae426082'
      ? 'png'
      : sig.startsWith('ffd8ff') && bytes.subarray(-2).toString('hex') === 'ffd9'
        ? 'jpeg'
        : sig.startsWith('52494646') &&
            sig.endsWith('57454250') &&
            bytes.readUInt32LE(4) + 8 === bytes.length
          ? 'webp'
          : null
  if (!format || input.type !== 'image/' + format) return
  if (format === 'png') {
    for (let at = 8; at < bytes.length;) {
      if (at + 12 > bytes.length) return
      const type = bytes.toString('latin1', at + 4, at + 8)
      at += bytes.readUInt32BE(at) + 12
      if (at > bytes.length || type === 'acTL' || (type === 'IEND' && at !== bytes.length)) return
    }
  }
  try {
    const file = sharp(bytes, { failOn: 'warning', limitInputPixels: 2048 * 2048 })
    const meta = await file.metadata()
    if (
      meta.format !== format ||
      (meta.pages ?? 1) !== 1 ||
      !meta.width ||
      !meta.height ||
      meta.width > 2048 ||
      meta.height > 2048
    )
      return
    const logo = await file
      .rotate()
      .resize(256, 256, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 90 })
      .toBuffer()
    if (logo.length <= 262144) return logo
  } catch {
    return
  }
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
    const logo = input.logo && (await raster(input.logo))
    if (input.logo && !logo) return reply.code(400).send(invalid)
    const updated = await ownerWrite(
      db,
      org,
      req,
      async (tx) => {
        const {
          rows: [existing],
        } = await tx.query('SELECT revision FROM office_preferences WHERE organization_id=$1', [
          org,
        ])
        if ((existing?.revision ?? 0) !== input.revision) return
        const {
          rows: [entry],
        } = await tx.query(
          `INSERT INTO office_preferences(organization_id,title,palette,portal_brand,logo,reminders,minutes)
     VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (organization_id) DO UPDATE
     SET title=$2,palette=$3,portal_brand=$4,logo=CASE WHEN $8 THEN $5 ELSE office_preferences.logo END,
     reminders=$6,minutes=$7,revision=office_preferences.revision+1 RETURNING ${settings}`,
          [
            org,
            input.title,
            input.palette,
            input.portal_brand,
            logo ?? null,
            input.reminders,
            input.minutes,
            input.logo !== undefined,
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
