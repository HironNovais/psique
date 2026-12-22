import { z } from 'zod'
import { patient, patientDetails, type PatientDetails } from '../contracts.ts'
import { raster } from './preferences.ts'

export const recordOptions = { bodyLimit: 720000 }
export const staleRecord = { message: 'O cadastro mudou. Reabra a ficha antes de salvar.' }
const version = z.int().positive()
const changes = { ...patientDetails.shape }
export const ownerRecord = patient.extend(changes)
export const initialRecord = patient.omit({ fee: true }).extend(changes)
export const ownerEdit = ownerRecord.extend({ profile_revision: version })
export const professionalRecord = patient.pick({ name: true, frequency: true }).extend({ ...changes, profile_revision: version })
export const personalRecord = patient
  .pick({ name: true })
  .extend({ ...changes, profile_revision: version })

function invalid(field: string, message: string): never {
  throw new z.ZodError([{ code: 'custom', path: [field], message }])
}

// Campos ausentes são preservados. Campo vazio explícito remove o valor anterior.
export async function registrationPatch(
  input: PatientDetails & { profile_revision?: number },
  today: string,
  editing: boolean,
) {
  const patch: Record<string, string | null> = {}
  for (const key of Object.keys(patientDetails.shape) as (keyof PatientDetails)[]) {
    if (input[key] !== undefined) patch[key] = input[key] || null
  }
  if (editing && !input.profile_revision)
    invalid('profile_revision', 'Reabra o cadastro antes de salvar.')
  if (input.birth_date && (input.birth_date > today || input.birth_date.startsWith('0000-')))
    invalid('birth_date', 'Confira a data de nascimento.')
  for (const prefix of ['emergency', 'secondary']) {
    const name = prefix + '_name',
      phone = prefix + '_phone'
    if (!(name in patch || phone in patch)) continue
    if (patch[name] && !patch[phone]) invalid(phone, 'Informe o telefone do contato.')
    if (patch[phone] && !patch[name]) invalid(name, 'Informe o nome do contato.')
    if (!patch[name]) patch[name] = patch[phone] = null
  }
  if (input.photo) {
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(input.photo)
    const file =
      match &&
      (await raster({
        type: match[1] as 'image/png' | 'image/jpeg' | 'image/webp',
        content: match[2],
      }))
    if (!file)
      invalid('photo', 'Escolha uma foto PNG, JPEG ou WebP de até 512 KiB e 2048 × 2048 px.')
    patch.photo = 'data:image/webp;base64,' + file.toString('base64')
  }
  return patch
}
