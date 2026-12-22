import { createHmac, randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { taxId, subscriptionPayer } from '../contracts.ts'
import type { Platform, CustomerIdentity } from './asaas.ts'
export type PayerTag = (value: string) => string
export function platformPayerTag(localKey: Buffer): PayerTag {
  const key = createHmac('sha256', localKey).update('psique/platform-payer/v1').digest()
  return (value) => createHmac('sha256', key).update(value).digest('hex')
}
type PayerInput = {
  payer_name: string
  payer_email: string
  payer_phone?: string
  document: string
}
const fail = () => new Error('Identidade de pagador requer revisão.')
function phone(value?: string | null) {
  if (!value?.trim()) return ''
  if (!/^[+\d() .-]+$/.test(value)) throw fail()
  const digits = value.replace(/[^0-9]/g, '')
  if (digits.length === 10 || digits.length === 11) return '+55' + digits
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) return '+' + digits
  throw fail()
}
export function payerIdentity(tag: PayerTag, org: string, mode: Platform['mode'], d: PayerInput) {
  const p = subscriptionPayer.parse({
    payer_name: d.payer_name,
    payer_email: d.payer_email,
    payer_phone: phone(d.payer_phone),
  })
  return tag(
    JSON.stringify([
      'payer-v1',
      org,
      mode,
      p.payer_name.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase(),
      taxId.parse(d.document),
      p.payer_email,
      p.payer_phone ?? '',
    ]),
  )
}
function remoteInput(r: CustomerIdentity): PayerInput {
  const phones = [...new Set([phone(r.phone), phone(r.mobilePhone)].filter(Boolean))]
  if (phones.length > 1) throw fail()
  return { payer_name: r.name, payer_email: r.email, payer_phone: phones[0], document: r.cpfCnpj }
}
export type Payer = {
  id: string
  organization_id: string
  environment: Platform['mode']
  payer_tag: string
  remote_reference: string
  customer_id: string | null
  state: 'creating' | 'linked' | 'refused'
}
const fp = (tag: PayerTag) => tag('installation-v1')
export async function checkPayerKey(db: Pool | PoolClient, tag: PayerTag) {
  if (!(await db.query('SELECT FROM platform_payer_key WHERE fingerprint=$1', [fp(tag)])).rowCount)
    throw fail()
}
export async function reservePayer(
  tx: PoolClient,
  org: string,
  mode: Platform['mode'],
  tag: PayerTag,
  data: PayerInput,
) {
  await tx.query('INSERT INTO platform_payer_key(fingerprint) VALUES($1) ON CONFLICT DO NOTHING', [
    fp(tag),
  ])
  await checkPayerKey(tx, tag)
  const identity = payerIdentity(tag, org, mode, data)
  const inserted = (
    await tx.query<Payer>(
      'INSERT INTO platform_payers(organization_id,environment,payer_tag,remote_reference) VALUES($1,$2,$3,$4) ON CONFLICT(organization_id,environment,payer_tag) DO NOTHING RETURNING *',
      [org, mode, identity, 'psique-a-customer-' + randomUUID()],
    )
  ).rows[0]
  if (inserted) return { payer: inserted, create: true }
  const {
    rows: [old],
  } = await tx.query<Payer>(
    'SELECT * FROM platform_payers WHERE organization_id=$1 AND environment=$2 AND payer_tag=$3 FOR UPDATE',
    [org, mode, identity],
  )
  if (!old) throw fail()
  if (old.state === 'refused') {
    const {
      rows: [payer],
    } = await tx.query<Payer>(
      "UPDATE platform_payers SET state='creating' WHERE id=$1 AND state='refused' AND customer_id IS NULL RETURNING *",
      [old.id],
    )
    if (!payer) throw fail()
    return { payer, create: true }
  }
  return { payer: old, create: false }
}
export async function orderPayer(
  db: Pool | PoolClient,
  org: string,
  environment: Platform['mode'],
  reference: string,
) {
  return (
    await db.query<Payer>(
      'SELECT p.* FROM platform_orders o JOIN platform_payers p ON p.id=o.payer_id AND p.organization_id=o.psychologist_id AND p.environment=o.environment WHERE o.psychologist_id=$1 AND o.environment=$2 AND o.reference=$3',
      [org, environment, reference],
    )
  ).rows[0]
}
export async function resolvePayer(
  db: Pool | PoolClient,
  provider: Platform,
  tag: PayerTag | undefined,
  payer: Payer,
  posted?: string,
) {
  if (!tag || payer.environment !== provider.mode || payer.state === 'refused') throw fail()
  await checkPayerKey(db, tag)
  const id = payer.customer_id ?? posted
  const r = await provider.customerIdentity(payer.remote_reference, id ?? undefined)
  if (
    r.deleted ||
    r.externalReference !== payer.remote_reference ||
    (id && r.id !== id) ||
    payerIdentity(tag, payer.organization_id, payer.environment, remoteInput(r)) !== payer.payer_tag
  )
    throw fail()
  return r.id
}
// Chamar sob lock org -> subscription -> payer; sem tráfego externo nesta transação.
export async function bindPayer(
  tx: PoolClient,
  org: string,
  environment: Platform['mode'],
  reference: string,
  payer: Payer,
  id: string,
) {
  const {
    rows: [current],
  } = await tx.query<Payer>(
    "SELECT p.* FROM platform_orders o JOIN platform_payers p ON p.id=o.payer_id AND p.organization_id=o.psychologist_id AND p.environment=o.environment JOIN platform_subscriptions s ON s.reference=o.reference WHERE o.psychologist_id=$1 AND o.environment=$2 AND o.reference=$3 AND s.psychologist_id=o.psychologist_id AND s.environment=o.environment AND s.phase='customer' AND s.retired_at IS NULL FOR UPDATE OF p,s",
    [org, environment, reference],
  )
  if (
    !current ||
    current.id !== payer.id ||
    current.payer_tag !== payer.payer_tag ||
    current.remote_reference !== payer.remote_reference ||
    current.state === 'refused'
  )
    throw fail()
  if (current.customer_id) {
    if (current.customer_id !== id) throw fail()
    return
  }
  const owner = await tx.query(
    'INSERT INTO platform_customer_owners(environment,customer_id,organization_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING customer_id',
    [environment, id, org],
  )
  if (!owner.rowCount) throw fail()
  if (
    !(
      await tx.query(
        "UPDATE platform_payers SET customer_id=$2,state='linked',linked_at=clock_timestamp() WHERE id=$1 AND state='creating' AND customer_id IS NULL",
        [current.id, id],
      )
    ).rowCount
  )
    throw fail()
}
