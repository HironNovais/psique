import { hostedMethods, receiptMethods } from './server/payment-options.ts'
import { parsePhoneNumberFromString } from 'libphonenumber-js/max'
import { z } from 'zod'
import { educationLevels, maritalStatuses } from './server/patient-options.ts'
import { validTaxId } from './server/tax-id.ts'

const name = z.string().trim().min(2, 'Informe seu nome.').max(100, 'Use até 100 caracteres.').refine((v) => !v.includes('\0'), 'Informe um nome válido.')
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
export const factor = z.string().trim().max(40).optional().default('')
export const staffLogin = credentials.extend({ factor })
export const apiErrorCode = z.enum(['validation','unauthenticated','factor_required','forbidden','not_found','conflict','payload_too_large','unsupported_media','provider_refused','rate_limited','provider_unavailable','unavailable','internal','invalid_request','session_changed','duplicate','immutable_identity','already_converted','linked_history','slot_conflict','confirmation_pending'])
export type ApiErrorCode=z.infer<typeof apiErrorCode>
export const apiError=z.strictObject({message:z.string().min(1),code:apiErrorCode,request_id:z.uuid(),fields:z.record(z.string(),z.array(z.string())).optional()})
export const status = z.strictObject({ active: z.boolean() })
// CFP: 24 regionais. A validade formal do número não confirma a situação do registro.
export const crpNumber = z.string().trim().regex(/^(0[1-9]|1[0-9]|2[0-4])\/[0-9]{1,8}$/, 'Informe a região de 01 a 24 e o número do CRP (ex. 12/12345).').refine((v) => /[1-9]/.test(v.split('/')[1] ?? ''), 'Informe um número de CRP positivo.')
export const activityCode = z.enum(['psychology', 'other'], 'Escolha a atividade.')
export const psychologist = credentials.extend({
  name,
  crp: crpNumber,
  plan: z.literal('monthly', 'O MVP possui apenas o plano mensal.'),
  active: z.enum(['active', 'suspended'], 'Escolha uma situação.'),
})
const optionalChannel = (value: unknown) =>
  typeof value === 'string' && !value.trim() ? undefined : value
const phone = z
  .string()
  .trim()
  .max(40, 'Use até 40 caracteres.')
  .transform((raw, ctx) => {
    const digits = raw.replace(/[ ().-]/g, '')
    if (/^\+[1-9]\d{1,14}$/.test(digits)) {
      const parsed = parsePhoneNumberFromString(digits, { extract: false })
      if (parsed?.isValid() && parsed.number === digits) return digits
    }
    ctx.addIssue({
      code: 'custom',
      message: 'Informe um número válido com +, código do país e DDD.',
    })
    return z.NEVER
  })
export const lead = z
  .strictObject({
    name: name.refine((value) => !value.includes('\0'), 'Informe seu nome.'),
    email: z.preprocess(optionalChannel, email.optional()),
    phone: z.preprocess(optionalChannel, phone.optional()),
    message: z
      .string()
      .trim()
      .max(500, 'Use até 500 caracteres.')
      .refine((value) => !value.includes('\0'), 'Confira a mensagem.')
      .optional(),
    psychologist_id: z.uuid('Escolha um profissional.'),
  })
  .refine((v) => v.email || v.phone, {
    path: ['email'],
    message: 'Informe o e-mail ou o telefone.',
  })

export type Profile = {
  profile_incomplete?: boolean
  appearance?: Appearance
  trial?: Trial | null
  grace_until: string | null
  simulation: boolean
  role: 'admin' | 'psychologist' | 'staff'
  organization_id: string | null
  organization_name: string | null
  membership_role: 'owner' | 'professional' | 'manager' | 'secretary' | null
  activity: string | null
  billing_blocked: boolean
  name: string
  psychologist_id: string | null
  crp: string | null
  plan: string | null
}
export type Professional = { psychologist_id: string; name: string; crp: string | null }
export type Account = Professional & {
  activation_pending?: boolean
  trial?: Trial | null
  email: string
  plan: string
  active: boolean
  billing_blocked: boolean
}
type ContactChannels = { id: string; name: string; email: string | null; phone: string | null }
export type Contact = ContactChannels & {
  message: string | null
  converted: boolean
  created_at: string
  last_contact_at: string
  revision: number
  legacy_review: boolean
}
export type LeadReview = ContactChannels & {
  message: string | null
  received_at: string
  candidates: ContactChannels[]
}

export const requestReset = z.strictObject({ email })
export const resetPassword = z.strictObject({
  token: z.string().regex(/^[0-9a-f]{64}$/),
  password,
})

const fee = z
  .string()
  .trim()
  .regex(/^\d{1,7}([.,]\d{1,2})?$/, 'Informe um valor válido em reais.')
  .transform((value) => Math.round(Number(value.replace(',', '.')) * 100))
export const patient = z.strictObject({
  name,
  email,
  frequency: z.enum(['weekly', 'biweekly', 'single']),
  fee: z.union(
    [z.literal('').transform(() => null), fee],
    'Informe um valor em reais ou deixe em branco.',
  ),
})
export type Patient = Pick<z.output<typeof patient>, 'name' | 'email' | 'frequency'> & {
  additional_care?: boolean
  id: string
  has_mobile?: boolean
  access: 'inactive' | 'invited' | 'active' | 'expired' | 'revoked'
  fee_cents: number | null
}

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Informe um horário válido.')
function minutes(time: string) {
  const [h, m] = time.split(':').map(Number)
  return h * 60 + m
}
export const workingHours = z
  .strictObject({
    days: z
      .array(z.number().int().min(1).max(7))
      .min(1, 'Escolha ao menos um dia.')
      .max(7)
      .refine((days) => new Set(days).size === days.length, 'Dia repetido.'),
    starts_at: clock,
    ends_at: clock,
    duration: z
      .string()
      .regex(/^[1-9]\d{0,3}$/, 'Informe os minutos da sessão.')
      .transform(Number),
  })
  .refine((data) => minutes(data.ends_at) - minutes(data.starts_at) >= data.duration, {
    path: ['ends_at'],
    message: 'O intervalo precisa comportar uma sessão.',
  })
export const availability = workingHours.safeExtend({ fee })
const civilDate = z.iso
  .date('Informe uma data válida.')
  .refine((value) => !value.startsWith('0000-'), 'Informe uma data válida.')
const count = z
  .union([
    z
      .string()
      .regex(/^(0|[1-9]\d{0,3})$/)
      .transform(Number),
    z.number().int(),
  ])
  .pipe(z.number().min(0).max(1440))
const lengthMinutes = count.refine((n) => n > 0, 'Informe uma duração positiva.')
const periods = z.array(z.strictObject({ start: clock, end: clock })).max(12)
export type Period = z.infer<typeof periods>[number]
const exception = z.strictObject({ from: civilDate, to: civilDate, windows: periods })
export type Exception = z.infer<typeof exception>
export const advancedHours = z
  .strictObject({
    weekly: z.record(z.string().regex(/^[1-7]$/), periods),
    exceptions: z.array(exception).max(120),
    duration: lengthMinutes,
    gap: count,
    rules_version: z.number().int().nonnegative(),
    expected_zone: z.string().min(1).max(100),
  })
  .superRefine((data, ctx) => {
    const issue = (field: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [field], message })
    function check(windows: Period[], field: string) {
      let last = ''
      for (const { start, end } of [...windows].sort((a, b) => a.start.localeCompare(b.start))) {
        if (start < last) issue(field, 'Os períodos não podem se sobrepor.')
        if (minutes(end) - minutes(start) < data.duration + data.gap)
          issue(field, 'Cada período precisa comportar uma sessão e o intervalo.')
        last = end
      }
    }
    for (const windows of Object.values(data.weekly)) check(windows, 'weekly')
    let last = ''
    for (const item of [...data.exceptions].sort((a, b) => a.from.localeCompare(b.from))) {
      if (item.from > item.to || item.from <= last)
        issue('exceptions', 'Revise a ordem e a sobreposição das datas especiais.')
      check(item.windows, 'exceptions')
      last = item.to
    }
  })
export const ownerHours = advancedHours.safeExtend({ fee, zone: z.string().min(1).max(100) })
export type Availability = {
  weekly: Record<string, Period[]>
  exceptions: Exception[]
  gap: number
  duration: number
  rules_version: number
  fee_cents?: number | null
}
export type Summary = {
  patients: number
  outstanding: number
  contacts: number
  pending_invites: number
  availability: Availability | null
}

const slot = z.strictObject({
  date: z.iso
    .date('Informe uma data válida.')
    .refine((value) => !value.startsWith('0000-'), 'Informe uma data válida.'),
  time: clock,
  duration: lengthMinutes.optional(),
  expected_zone: z.string().max(100).optional(),
  rules_version: z.number().int().nonnegative().optional(),
  mode: z.enum(['online', 'in_person'], 'Escolha a modalidade.'),
})
export const booking = slot.extend({
  patient_id: z.uuid('Escolha um paciente.'),
  repeat: z
    .strictObject({
      weeks: z.union([z.literal(1), z.literal(2)]),
      count: z.number().int().min(2).max(52),
    })
    .optional(),
})
const revision = z.number().int().positive()
export const rescheduling = slot.extend({ revision })
export const transition = z.strictObject({ status: z.enum(['completed', 'cancelled']), revision })
export type Appointment = {
  id: string
  patient_id: string
  patient: string
  date: string
  time: string
  duration: number
  mode: z.infer<typeof slot>['mode']
  status: 'scheduled' | 'completed' | 'cancelled'
  revision: number
  ended: boolean
  request_status: 'pending' | 'declined' | 'rescheduled' | null
  requested_date: string | null
  requested_time: string | null
  request_note: string | null
  call_access: CallAccess
  conference: CalendarState
  review?: string | null
  this_week: boolean
}
export type CalendarData = { today: string; zone: string; items: Appointment[] }
export const agendaFilters = ['today', 'upcoming', 'completed', 'cancelled', 'past', 'requests', 'review'] as const
export type AgendaFilter = (typeof agendaFilters)[number]
export type Page<T> = { items: T[]; next_cursor: string | null }
export const notificationFilters = ['all', 'unread', 'read'] as const
export type NotificationFilter = (typeof notificationFilters)[number]
export type NotificationItem = {
  id: string
  subject: string
  text: string
  category: string
  read: string | null
  created: string
}
export type NotificationPage = Page<NotificationItem> & { unread: number }

export type CountedPage<T> = Page<T> & { total: number; matching: number }
export const patientListFilters = ['all','active','pending'] as const
export type PatientListFilter = (typeof patientListFilters)[number]
export const leadFilters = ['all','converted','unconverted','legacy_review'] as const
export type LeadFilter = (typeof leadFilters)[number]
export type AgendaPage = CalendarData & Page<Appointment>
export type PatientChoice = Pick<Patient, 'id' | 'name' | 'email'>

export const portalLogin = credentials.extend({ psychologist_id: lead.shape.psychologist_id.optional() })
export const portalRecovery = portalLogin.omit({ password: true })
export const linkCheck = resetPassword.pick({ token: true })
export const confirmLink = resetPassword
  .extend({ confirmation: z.string() })
  .refine((data) => data.password === data.confirmation, {
    path: ['confirmation'],
    message: 'As senhas precisam ser iguais.',
  })
export const sessionRequest = slot.pick({ date: true, time: true, expected_zone: true }).extend({
  revision,
  note: z.string().trim().max(300, 'Use até 300 caracteres.').optional(),
})
export const declineRequest = z.strictObject({ revision, status: z.literal('declined') })
type PortalOrigin = {
  office_id?: string
  office_name?: string
  professional?: string
  professional_id?: string
  professional_active?: boolean
  zone?: string
}
export type PortalSession = PortalOrigin & Omit<
  Appointment,
  'patient' | 'patient_id' | 'this_week' | 'request_note' | 'conference'
> & {
  started: boolean
  end_time: string
}
export type PortalData = {
  appearance: Appearance | null
  reminders: boolean
  office_reminders: boolean
  reminder_minutes: number
  simulation: boolean
  name: string
  email: string
  professional: string
  professional_active: boolean
  crp: string | null
  frequency: Patient['frequency']
  zone: string
  today: string
  charges: Charge[]
  items: PortalSession[]
}
export const portalSessionFilters = ['upcoming','completed','cancelled','previous'] as const
export type PortalSessionFilter = typeof portalSessionFilters[number]
export type PortalOffice = Omit<PortalData,'items'|'charges'|'simulation'> & {
  office_id: string
  office_name: string
  clinic_slug: string|null
  professional_id: string
  professionals: {professional_id:string;name:string;crp:string|null;last_date:string;completed:number;slug:string|null;photo:string|null}[]
}
export type PortalSummary = Omit<PortalData,'items'|'charges'> & {
  office_name: string
  offices: PortalOffice[]
  next: PortalSession|null
  activity: PortalSession[]
  counts: Record<PortalSessionFilter,number>
  finance: {outstanding:number; cents:number; late:number; reviewing:boolean; total:number; asaas:boolean}
}
export type LinkDetails = Pick<PortalData, 'email' | 'professional'> & { psychologist_id: string; office_name:string; has_account:boolean }

export type Connection = {
  stored: boolean
  status: 'disabled' | 'connected' | 'expired' | 'disconnected'
  cleanup: number
}
export type CallAccess = 'open' | 'early' | 'closed' | 'unavailable'
export type CalendarState =
  'none' | 'manual' | 'queued' | 'pending' | 'failed' | 'expired' | 'ready'

// CPF numérico ou CNPJ alfanumérico. No cadastro público, somente o HMAC é persistido.
export const taxId = z
  .string()
  .trim()
  .max(20)
  .regex(/^[A-Za-z0-9.\/-]+$/, 'Use números no CPF e letras ou números no CNPJ.')
  .transform((s) => s.replace(/[.\/-]/g, '').toUpperCase())
  .refine(validTaxId, 'Confira o CPF ou CNPJ.')

const contactNumber = z
  .string()
  .trim()
  .max(40)
  .transform((value, ctx) => {
    if (!value) return ''
    const parsed = parsePhoneNumberFromString(value, { defaultCountry: 'BR', extract: false })
    if (parsed?.isValid() && !parsed.ext) return parsed.number
    ctx.addIssue({ code: 'custom', message: 'Confira o telefone com DDD.' })
    return z.NEVER
  })
const detail = z.string().trim().max(120, 'Use até 120 caracteres.').refine((v) => !v.includes('\0'), 'Confira o texto.')
export const patientDetails = z
  .strictObject({
    cpf: z
      .string()
      .trim()
      .max(16)
      .transform((v) => v.replace(/[.\s-]/g, ''))
      .refine(
        (v) => !v || (/^\d{11}$/.test(v) && validTaxId(v)),
        'Confira os dígitos do CPF ou deixe em branco.',
      ),
    birth_date: z.union([z.literal(''), z.iso.date()], 'Informe uma data válida.'),
    mobile: contactNumber,
    landline: contactNumber,
    address: z.string().trim().max(350, 'Use até 350 caracteres.').refine((v) => !v.includes('\0'), 'Confira o endereço.'),
    marital_status: z.enum(['', ...maritalStatuses], 'Escolha o estado civil.'),
    partner: detail,
    father: detail,
    mother: detail,
    education: z.enum(['', ...educationLevels], 'Escolha a escolaridade.'),
    occupation: detail,
    workplace: detail,
    emergency_name: detail,
    emergency_phone: contactNumber,
    secondary_name: detail,
    secondary_phone: contactNumber,
    photo: z.string().max(700000, 'A foto é muito grande.'),
  })
  .partial()
export type PatientDetails = z.output<typeof patientDetails>
export type PatientRecord = {
  name: string
  email: string
  frequency: Patient['frequency']
  registration: PatientDetails
  cpf_locked?: boolean
  profile_revision: number
}
export const subscriptionPayer = z.strictObject({
  payer_name: name.refine((v) => !/[\x00-\x1f]/.test(v), 'Confira o nome legal do pagador.'),
  payer_email: email,
  payer_phone: contactNumber.refine((v) => !v || v.startsWith('+55'), 'Informe um telefone brasileiro com DDD.').optional(),
})
export const subscriptionOrder = z.strictObject({
  document: taxId,
  amount: fee.refine((c) => c > 0, 'Informe um valor maior que zero.'),
  due: z.iso.date('Informe o primeiro vencimento.'),
})
export type InvoiceReview = 'competence' | 'amount' | 'duplicate' | 'state_conflict' | 'unknown_status' | 'missing'
export type Bill = {
  refunded_cents?: number
  refund_pending?: boolean
  refund_state?: 'partial'|'full'|'pending'|null
  review_reason?: InvoiceReview | null
  recorded_state?: 'paid' | 'open' | 'late' | 'other' | 'removed' | null
  contracted_method?: 'PIX' | 'BOLETO' | 'CREDIT_CARD' | null
  settlement_method?: 'PIX' | 'BOLETO' | 'CREDIT_CARD' | null
  id: string
  initial: boolean
  viewable: boolean
  cents: number
  due: string
  previous: boolean
  state: 'paid' | 'open' | 'late' | 'other' | 'removed' | 'review'
  payable: boolean
}
export type BillingPolicy = {
  version: number
  starts_on: string | null
  grace_days: number
  threshold: number
  cycles: number
  reduced_days: number | null
}
export type Price = { version: number; cents: number }
export type Adjustment = Price & {
  starts: string
  old_cents: number
  first_due: string
  stage: 'offered' | 'waiting' | 'reserved' | 'processed' | 'failed' | 'review'
  accepted_at: string | null
  can_accept: boolean
}
export type PriceNotice = Pick<
  Adjustment,
  'version' | 'cents' | 'old_cents' | 'first_due' | 'starts'
> & {
  id: string
  event: string
  delivered_at: string
  read_at: string | null
  withdrawn: boolean
  ended: boolean
}
export type InvoiceHistoryItem = Bill & { person: string; crp: string|null }
export type BillingInvoicePage = { items: InvoiceHistoryItem[]; next_cursor: string|null; totals: Record<Bill['state'], number>; counts: Record<Bill['state'],number> }
export type AdminDirectoryPage = { items: Account[]; next_cursor: string|null; totals: { all:number; active:number; suspended:number; restricted:number } }
export type Membership = {
  adjustment: Adjustment | null
  ticket: string | null
  cancellable: 'subscription' | 'checkout' | null
  renewable: boolean
  renewal?: {
    id: string
    due: string
    cents: number
    method: 'BOLETO' | 'PIX' | 'CREDIT_CARD'
    retrying: boolean
  } | null
  can_schedule?: boolean
  billing_today?: string | null
  paid_until: string | null
  cutoff: string | null
  balance: number
  stopping: 'requested' | 'stopped' | 'review' | null
  stop_kind: 'subscription' | 'checkout' | null
  review_reference: string | null
  review_checkout: string | null
  review: { action: string; note: string; date: string } | null
  method: 'PIX' | 'BOLETO' | 'CREDIT_CARD' | null
  payer_name?: string | null
  payer_type?: string | null
  converted: boolean
  checkout: string | null
  checkout_state: string | null
  checkout_expires: string | null
  trial?: Trial | null
  grace_until: string | null
  late_count: number
  recurring: boolean
  anchor: string | null
  psychologist_id: string
  name: string
  crp: string | null
  plan: string
  active: boolean
  billing_blocked: boolean
  phase: 'customer' | 'prepared' | 'confirming' | 'rejected' | 'linked' | null
  status: 'ACTIVE' | 'INACTIVE' | 'DELETED' | 'EXPIRED' | null
  cents: number | null
  next_due: string | null
  failed: boolean
  synced_at: string | null
  invoices: Bill[]
  invoices_truncated?: boolean
  initial_invoice?: Bill | null
  current_has_other?: boolean
}
export type Finance = {
  directPix: boolean
  payerDefaults?: { name: string; email: string }
  sandbox: boolean
  price: Price | null
  notices: PriceNotice[]
  history?: (Price & {
    starts: string | null
    notice: number
    cadence: number
    created_at: string | null
    withdrawn: string | null
    cancelled_by: string | null
    cancel_reason: string | null
    effective_at: string
    reason: string
    author: string
  })[]
  card: boolean
  policy?: BillingPolicy
  enabled: boolean
  today: string
  accounts: Membership[]
  mrr?: number
  accounts_cursor?: string|null
  totals?: { all:number; active:number; inactive:number; restricted:number }
}

export const chargeOrder = z.strictObject({
  appointment_id: z.uuid('Escolha uma consulta.'),
  patient_id: z.uuid('Escolha um paciente.'),
  revision: z.int().positive(),
  method: z.enum(hostedMethods, 'Escolha o meio de pagamento.'),
  amount: fee.refine((c) => c > 0, 'Informe um valor maior que zero.'),
  due: z.iso.date('Informe o vencimento.'),
})
export const manualCharge = chargeOrder.extend({
  due: chargeOrder.shape.due.refine((d) => !d.startsWith('0000-'), 'Confira a data de vencimento.'),
  method: z.enum(receiptMethods),
  state: z.enum(['open', 'paid']),
})
export type ChargeMethod = z.infer<typeof chargeOrder>['method']
export type Charge = PortalOrigin & {
  professional_name?: string
  refunded_cents?: number | null
  refund_pending?: boolean | null
  shared?: boolean
  id: string
  source: 'manual' | 'simulation' | 'asaas'
  environment?: 'sandbox' | 'production'
  settlement_method?: ChargeMethod | null
  method: z.infer<typeof manualCharge>['method']
  cents: number
  due: string
  session: string
  mode: Appointment['mode']
  state:
    | 'open'
    | 'late'
    | 'paid'
    | 'cancelled'
    | 'confirming'
    | 'review'
    | 'stopping'
    | 'refunded'
    | 'dispute'
    | 'confirmed'
}
export type ClinicCharge = Charge & {
  patient_id: string
  contact_revision: number
  resume?: boolean
  activated?: boolean
  connected?: boolean
  name: string
  sent: number
  history: { state: 'open' | 'paid'; author: string; at: string }[]
}
export const hostedOrder = chargeOrder.extend({
  payer: z.string().trim().min(2, 'Informe o nome civil ou razão social do pagador.').max(100, 'Use até 100 caracteres.').refine(v=>!/\p{Cc}/u.test(v),'Confira o nome do pagador.'),
  document: taxId,
  version: z.int().positive(),
  environment: z.enum(['sandbox', 'production']),
  contact_revision: revision,
  consent: z.literal('issue-and-share-v1'),
})
export type ChargeTotals = Record<'paid' | 'open' | 'late', { cents: number; count: number }>
export type ChargeDashboard = {
  simulation: boolean
  totals: ChargeTotals
  preview: Pick<ClinicCharge, 'id' | 'name' | 'due' | 'cents' | 'state'>[]
}
export type ChargeList = Page<ClinicCharge> & {
  totals: ChargeTotals
  receiver?: { version: number; environment: 'sandbox' | 'production' }
  simulation: boolean
  today: string
  choices_next_cursor: string | null
  choices: ChargeChoice[]
}
export type ChargeChoice = {
  professional_name?: string
  id: string
  appointment_id: string
  patient_id: string
  contact_revision: number
  revision: number
  name: string
  session: string
  fee_cents: number | null
}

export const teamRole = z.enum(['professional', 'secretary', 'manager'], 'Escolha uma função.')
export type TeamRole = z.infer<typeof teamRole>
const assignment = {
  role: teamRole,
  activity: activityCode.optional(),
  crp: psychologist.shape.crp.optional(),
}
function validAssignment(
  data: { role: TeamRole; activity?: string; crp?: string },
  ctx: z.RefinementCtx,
) {
  if ((data.role === 'professional') !== !!data.activity)
    ctx.addIssue({
      code: 'custom',
      path: ['activity'],
      message: 'Informe a atividade apenas para profissionais.',
    })
  if ((data.activity === 'psychology') !== !!data.crp)
    ctx.addIssue({
      code: 'custom',
      path: ['crp'],
      message: 'O CRP é obrigatório somente para psicologia.',
    })
}
const teamDetails = patientDetails.omit({
  emergency_name: true,
  emergency_phone: true,
  secondary_name: true,
  secondary_phone: true,
})
export type TeamRegistration = z.output<typeof teamDetails> & {
  fee_cents?: number
  frequency?: Patient['frequency']
}
export const teamInvite = z
  .strictObject({
    ...teamDetails.shape,
    fee: patient.shape.fee.optional(),
    frequency: z.union([z.literal(''), patient.shape.frequency]).optional(),
    name: name.refine((n) => !n.includes('\0'), 'Informe um nome válido.'),
    email,
    ...assignment,
  })
  .superRefine(validAssignment)
export const teamRevision = z.strictObject({ revision })
export const teamChange = teamRevision.extend(assignment).superRefine(validAssignment)
export const teamAcceptance = linkCheck
  .extend({
    role: teamRole,
    consent: z.literal('yes', 'Confirme a função e o consultório.'),
    password: password.optional(),
    confirmation: z.string().optional(),
  })
  .refine((v) => v.password === v.confirmation, {
    path: ['confirmation'],
    message: 'As senhas precisam ser iguais.',
  })
export type TeamDetails = {
  name: string
  email: string
  role: TeamRole
  activity: string | null
  crp: string | null
}
export type TeamOffer = TeamDetails & {
  organization: string
  returning: boolean
  expires_at: string
}
export type TeamEntry = TeamDetails & {
  id: string
  revision: number
  state: 'active' | 'revoked' | 'pending' | 'expired'
  expires_at?: string
}
export type TeamLog = {
  id: string
  name: string
  role: TeamRole
  action: 'invited' | 'resent' | 'cancelled' | 'accepted' | 'revoked'
  occurred_at: string
}
export type TeamList = { members: TeamEntry[]; invites: TeamEntry[]; history: TeamLog[] }

export type Trial = { ends_at: string; days: number; state: 'active' | 'expired' | 'converted' }
export type SignupInfo = { price: Price | null; days: number; hours: number; cooldown: number }
export type SignupCheck = SignupInfo & { email: string; exception: boolean }
export type SignupReview = {
  id: string
  email: string
  name: string
  organization: string
  verified_at: string | null
  reason: 'identity' | 'invite' | 'registry' | 'document'
}
const signupName = name.refine((n) => !n.includes('\0'), 'Informe um nome válido.')
export const signupActivation = resetPassword
  .extend({
    confirmation: z.string(),
    name: signupName,
    organization: signupName,
    document: subscriptionOrder.shape.document,
    activity: assignment.activity.unwrap(),
    crp: assignment.crp,
    without_trial: z.literal('yes').optional(),
    consent: z.literal('yes', 'Confirme o uso do documento.'),
    days: z.int().positive(),
  })
  .superRefine((v, ctx) => {
    validAssignment({ ...v, role: 'professional' }, ctx)
    if (v.confirmation !== v.password)
      ctx.addIssue({
        code: 'custom',
        path: ['confirmation'],
        message: 'As senhas precisam ser iguais.',
      })
  })

export const palettes = ['lilac', 'ocean', 'forest'] as const
export type Appearance = { title: string; palette: (typeof palettes)[number]; logo: string | null }
export type OfficeSettings = Appearance & {
  portal_brand: boolean
  reminders: boolean
  minutes: number | null
  default_minutes: number
  revision: number
}

// Visibilidade operacional do Super Admin; sem IDs, credenciais ou dados clínicos.
export const runtimeWorkers = ['mail', 'billing', 'calendar', 'receiver'] as const
export type RuntimeWorker = (typeof runtimeWorkers)[number]
export const runtimeWorkerStates = [
  'disabled', 'not_started', 'scheduled', 'running', 'cycle_ok', 'degraded', 'stale', 'stopped',
] as const
export type RuntimeWorkerState = (typeof runtimeWorkerStates)[number]
export type RuntimeWorkerReport = {
  worker: RuntimeWorker
  state: RuntimeWorkerState
  last_started_at: string | null
  last_success_at: string | null
  last_failure_at: string | null
  consecutive_failures: number
}
export type RuntimeQueueReport = {
  worker: RuntimeWorker
  waiting: number
  due: number
  review: number
  failed: number
  blocked: number
  oldest_due_seconds: number | null
  pending_events: number
}
export type RuntimeHealthReport = {
  observed_at: string
  heartbeat_scope: 'instance'
  queue_scope: 'installation'
  pool?: {total:number;idle:number;waiting:number}
  workers: RuntimeWorkerReport[]
  queues: RuntimeQueueReport[]
}
