import type { PoolClient } from 'pg'
import type { z } from 'zod'
import type { lead } from '../contracts.ts'

export const contactCount = `SELECT count(*)::int AS contacts FROM leads
  WHERE psychologist_id=$1 AND merged_into IS NULL`

// withCreationAccess serializa as escritas do mesmo consultório antes desta leitura.
// Os índices exclusivos são a segunda proteção. A busca nunca consulta pacientes.
export async function receiveLead(tx: PoolClient, data: z.output<typeof lead>, clock: () => Date) {
  const { psychologist_id: owner, name, email, phone } = data
  const message = data.message || null
  const { rows } = await tx.query(
    `SELECT id,name,email,phone,legacy_review FROM leads
     WHERE psychologist_id=$1 AND merged_into IS NULL AND (email=$2 OR phone=$3)
     ORDER BY id FOR UPDATE`,
    [owner, email, phone],
  )
  const now = clock()
  const match = rows[0]
  if (rows.length > 1 || match?.legacy_review) {
    // Preserve o que o profissional precisa comparar, mesmo se os contatos mudarem.
    await tx.query(
      `INSERT INTO lead_events(psychologist_id,name,email,phone,received_at,kind,candidates,message)
     VALUES ($1,$2,$3,$4,$5,'conflict',$6,$7)`,
      [owner, name, email, phone, now, JSON.stringify(rows), message],
    )
    return true
  }
  const saved = await tx.query(
    match
      ? `UPDATE leads SET name=$2,email=coalesce($3,email),phone=coalesce($4,phone),
     last_contact_at=greatest(last_contact_at,$5),revision=revision+1
     WHERE psychologist_id=$1 AND id=$6 RETURNING id`
      : `INSERT INTO leads(psychologist_id,name,email,phone,created_at,last_contact_at)
     VALUES($1,$2,$3,$4,$5,$5) RETURNING id`,
    match ? [owner, name, email, phone, now, match.id] : [owner, name, email, phone, now],
  )
  await tx.query(
    `INSERT INTO lead_events(psychologist_id,lead_id,name,email,phone,received_at,kind,message)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [owner, saved.rows[0].id, name, email, phone, now, match ? 'updated' : 'created', message],
  )
  return true
}

// Repetições idênticas aparecem uma vez. Uma nova mensagem após abrir a
// revisão permanece pendente, mesmo se a confirmação anterior chegar depois.
export const pendingReviews = `SELECT id,name,email,phone,message,received_at,candidates FROM (
 SELECT DISTINCT ON (email,phone,name,candidates,message) id,name,email,phone,message,received_at,candidates,sequence
 FROM lead_events WHERE psychologist_id=$1 AND kind='conflict' AND reviewed_at IS NULL
 ORDER BY email,phone,name,candidates,message,sequence DESC
) pending ORDER BY sequence DESC`

// A revisão é a única mutação delegada à equipe. Revalidar e bloquear o
// vínculo até confirmar a escrita, inclusive se uma revogação estava em curso.
export const keepSeparate = `WITH reviewer AS MATERIALIZED (
 SELECT m.organization_id,m.account_id FROM memberships m JOIN organizations o ON o.id=m.organization_id
 JOIN accounts a ON a.id=m.account_id
 JOIN sessions s ON s.account_id=m.account_id AND s.organization_id=m.organization_id
 WHERE m.organization_id=$1 AND s.token_hash=$3 AND s.version=a.session_version
 AND s.expires_at>clock_timestamp() AND a.active AND m.active AND o.active
 AND m.role IN ('owner','secretary','manager') FOR SHARE OF m,o,a,s
)
UPDATE lead_events e SET reviewed_at=clock_timestamp(),reviewed_by=(SELECT account_id FROM reviewer)
 FROM lead_events r
 WHERE r.psychologist_id IN (SELECT organization_id FROM reviewer) AND r.id=$2 AND r.kind='conflict' AND r.reviewed_at IS NULL
 AND e.psychologist_id=r.psychologist_id AND e.kind='conflict' AND e.reviewed_at IS NULL
 AND e.sequence<=r.sequence AND e.name=r.name AND e.candidates=r.candidates
 AND e.message IS NOT DISTINCT FROM r.message
 AND e.email IS NOT DISTINCT FROM r.email AND e.phone IS NOT DISTINCT FROM r.phone`
