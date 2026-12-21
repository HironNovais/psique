import { z } from 'zod'

const name = z.string().trim().min(2, 'Informe seu nome.').max(100, 'Use até 100 caracteres.')
const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, 'Use até 254 caracteres.')
  .pipe(z.email('Informe um e-mail válido.'))
const password = z
  .string()
  .min(12, 'Use pelo menos 12 caracteres.')
  .max(128, 'Use até 128 caracteres.')
export const credentials = z.strictObject({ email, password })
export const status = z.strictObject({ active: z.boolean() })
export const psychologist = credentials.extend({
  name,
  crp: z
    .string()
    .trim()
    .regex(/^\d{2}\/\d{1,8}$/, 'Use o formato 00/12345.'),
  plan: z.string().trim().min(1, 'Informe o plano.').max(60, 'Use até 60 caracteres.'),
  active: z.enum(['active', 'suspended'], 'Escolha uma situação.'),
})
export const lead = z.strictObject({
  name,
  email,
  psychologist_id: z.uuid('Escolha um profissional.'),
})

export type Profile = {
  role: 'admin' | 'psychologist'
  name: string
  psychologist_id: string | null
  crp: string | null
  plan: string | null
}
export type Professional = { psychologist_id: string; name: string; crp: string }
export type Account = Professional & { email: string; plan: string; active: boolean }
export type Contact = { id: string; name: string; email: string; created_at: string }
