import { z } from 'zod'
import { searchText } from './paging.ts'

const paging = {
  limit: z.string().regex(/^(?:[1-9]|[1-9][0-9]|100)$/).transform(Number).optional().default(50),
  cursor: z.string().max(1024).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/).optional(),
  search: z.string().trim().max(254).refine(v => !v.includes('\0')).default(''),
}
export const directoryPage = z.strictObject({...paging, filter:z.enum(['all','active','suspended','restricted']).default('all')})
export const subscriptionsPage = z.strictObject({...paging, filter:z.enum(['all','active','inactive','restricted']).default('all')})
export const invoicesPage = z.strictObject({...paging, filter:z.enum(['all','paid','open','late','other','removed','review']).default('all')})
export const officeMatch=(alias:string,param:string)=> `strpos(${searchText(`${alias}.name || ' ' || ${alias}.email || ' ' || coalesce(${alias}.crp,'')`)},${searchText(param)})>0`
