import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { agendaFilters, leadFilters, patientListFilters } from '../contracts.ts'

const pageFields = {
  limit: z.int().min(1).max(100).default(50),
  cursor: z.string().max(1024).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/).optional(),
  search: z.string().trim().max(254).refine((value) => !value.includes('\0')).default(''),
}
export const cursorPageInput = z.strictObject({ limit: pageFields.limit, cursor: pageFields.cursor })
export const agendaPageInput = z.strictObject({
  ...pageFields,
  filter: z.enum(agendaFilters),
  patient_id: z.uuid().optional(),
})
export const patientPageInput = z.strictObject({
  ...pageFields,
  limit: pageFields.limit.default(25),
  active_only: z.boolean().default(false),
})
export const patientListInput = z.strictObject({ ...pageFields, filter: z.enum(patientListFilters).default('all') })
export const leadPageInput = z.strictObject({ ...pageFields, filter: z.enum(leadFilters).default('all') })
export const reviewPageInput = z.strictObject({ ...pageFields, limit:pageFields.limit.default(25) })
const key = z.strictObject({ id: z.uuid(), order: z.string().min(1).max(254) })
type Key = z.infer<typeof key>
function signature(session: string, context: object, encoded: string) {
  return createHmac('sha256', session)
    .update('psique:pagination:v1\0').update(JSON.stringify(context)).update('\0').update(encoded)
    .digest()
}
export function pageCursor(session: string, context: object, value: Key) {
  const encoded = Buffer.from(JSON.stringify(value)).toString('base64url')
  return encoded + '.' + signature(session, context, encoded).toString('base64url')
}
export function readCursor(session: string, context: object, cursor?: string): Key | null {
  if (!cursor) return null
  try {
    const [encoded, check] = cursor.split('.')
    const actual = Buffer.from(check, 'base64url')
    const expected = signature(session, context, encoded)
    if (actual.toString('base64url')!==check || actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error()
    return key.parse(JSON.parse(Buffer.from(encoded, 'base64url').toString()))
  } catch {
    throw Object.assign(new Error('Cursor inválido. Atualize a lista.'), { statusCode: 400 })
  }
}

// Busca literal, não LIKE: % e _ não viram curingas. NFD + remoção dos
// blocos Unicode de acentos combinantes preserva a busca por nomes em português.
export const searchText = (expression: string) => String.raw`btrim(regexp_replace(regexp_replace(lower(normalize(${expression},NFD)),U&'[\0300-\036f\1ab0-\1aff\1dc0-\1dff\20d0-\20ff\fe20-\fe2f]','','g'),'[[:space:]]+',' ','g'))`
export const patientMatch = (search: string) =>
  `strpos(${searchText("p.name || ' ' || p.email")}, ${searchText(search)})>0`

// A pesquisa usa os canais recebidos, não notas clínicas nem conteúdo da mensagem.
export const contactMatch = (alias:string, search:string) =>
  `(strpos(${searchText(alias+".name || ' ' || coalesce("+alias+".email,'') || ' ' || coalesce("+alias+".phone,'')")}, ${searchText(search)})>0
    OR ( ${search} ~ '^[+0-9(). -]+$' AND length(regexp_replace(${search},'[^0-9]','','g'))>=3
         AND strpos(regexp_replace(coalesce(${alias}.phone,''),'[^0-9]','','g'),regexp_replace(${search},'[^0-9]','','g'))>0))`
