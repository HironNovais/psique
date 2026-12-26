import { Readable } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { credentials } from '../contracts.ts'
import { tokenHash, verifyPassword } from './auth.ts'
import { officeViewer } from './portal-access.ts'
import { chargeJoins, chargeState } from './charges.ts'
import type { Mail } from './mail.ts'

const confirmation = credentials
  .pick({ password: true })
  .extend({ confirm: z.literal('export-v1') })
const staff = z.discriminatedUnion('scope', [
  confirmation.extend({ scope: z.literal('patient'), patient_id: z.uuid() }),
  confirmation.extend({ scope: z.literal('office') }),
  confirmation.extend({ scope: z.literal('practice') }),
])
const personal = confirmation.extend({ scope: z.literal('self') })
const batch = 200
type Actor = {
  org: string
  id: string
  role: 'patient' | 'owner' | 'professional'
  hash: string
  zone: string | null
}
const member = `SELECT o.id AS org,a.id,m.role,a.password_hash AS hash,o.calendar_zone AS zone
 FROM sessions s JOIN accounts a ON a.id=s.account_id
 JOIN memberships m ON m.organization_id=s.organization_id AND m.account_id=s.account_id
 JOIN professional_profiles pr ON pr.organization_id=m.organization_id AND pr.account_id=m.account_id
 JOIN organizations o ON o.id=m.organization_id
 WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND s.version=a.session_version
 AND o.active AND a.active AND m.active AND m.role IN ('owner','professional')`

async function identity(db: Pool | PoolClient, portal: boolean, hash: string, viewer:string, lock = false) {
  const sql = portal
    ? `SELECT v.psychologist_id AS org,v.id,'patient' AS role,coalesce(u.password_hash,p2.portal_password) AS hash,v.calendar_zone AS zone
 FROM (${viewer} ${lock ? 'FOR SHARE OF p,s' : ''}) v JOIN patients p2 ON p2.psychologist_id=v.psychologist_id AND p2.id=v.id LEFT JOIN portal_accounts u ON u.id=p2.portal_account_id`
    : member + (lock ? ' FOR SHARE OF a,m,s,pr' : '')
  return (await db.query<Actor>(sql, [hash])).rows[0]
}

// Só campos das respectivas telas. A referência numérica une os registros no arquivo,
// sem expor IDs de conta, paciente, cobrança, consulta ou serviços externos.
function records(role: Actor['role'], simulation: boolean) {
  const money = role !== 'professional'
  const individual = role === 'patient'
  const charges = money
    ? `UNION ALL
 SELECT json_build_object('tipo','lancamento','paciente',x.n,'origem',c.source,'ambiente',ro.environment,
 'profissional',attending.display_name,
 'sessao',coalesce(ro.starts_at,ap.starts_at),'modalidade',mode_label_v1(coalesce(ro.mode,ap.mode)),'centavos',c.cents,
 'vencimento',c.due,'meio',payment_label_v1(c.method),'situacao',${chargeState})::text
 FROM patient_charges c ${chargeJoins}
 JOIN professional_profiles attending ON attending.organization_id=ap.psychologist_id AND attending.account_id=ap.professional_id
 JOIN people x ON x.psychologist_id=c.psychologist_id AND x.id=c.patient_id
 WHERE c.source ${simulation ? "='simulation'" : "<>'simulation'"} ${individual ? "AND c.state<>'confirming'" : ''}`
    : ''
  // $2..$4 são os parâmetros compartilhados com a projeção de cobranças.
  return `DECLARE data_copy NO SCROLL CURSOR WITH HOLD FOR
 WITH people AS MATERIALIZED (
 SELECT p.psychologist_id,p.id,p.professional_id,p.name,p.email,p.frequency,
 ${individual ? "registration_export_v1(p.registration) AS details," : ''}
 ${role === 'owner' ? 'p.fee_cents,' : ''}
 pr.display_name,pr.crp,row_number() OVER (ORDER BY p.id) AS n
 FROM patients p JOIN professional_profiles pr ON pr.organization_id=p.psychologist_id AND pr.account_id=p.professional_id
 WHERE p.psychologist_id=$1 AND (${money ? '$5' : '$2'}::uuid IS NULL OR p.id=${money ? '$5' : '$2'})
 ${money ? '' : 'AND p.professional_id=$3::uuid'}
 )
 SELECT json_build_object('tipo','cadastro','paciente',x.n,'nome',x.name,'email',x.email,
 'frequencia',frequency_label_v1(x.frequency),'profissional',x.display_name,'crp',x.crp
 ${individual ? ",'dados_complementares',x.details" : ''}
 ${role === 'owner' ? ",'valor_sessao_centavos',x.fee_cents" : ''}
 ${individual ? `,'lembretes',coalesce((SELECT reminders FROM patient_preferences WHERE psychologist_id=x.psychologist_id AND patient_id=x.id),true)` : ''}
 )::text AS item FROM people x
 UNION ALL
 SELECT json_build_object('tipo','sessao','paciente',x.n,'inicio',ap.starts_at,'fim',ap.ends_at,
 'profissional',attending.display_name,
 'modalidade',mode_label_v1(ap.mode),'situacao',ap.status,'solicitacao',ap.request_status,'horario_solicitado',ap.requested_at)::text
 FROM people x JOIN appointments ap ON ap.psychologist_id=x.psychologist_id AND ap.patient_id=x.id
 ${money ? '' : 'AND ap.professional_id=x.professional_id'}
 JOIN professional_profiles attending ON attending.organization_id=ap.psychologist_id AND attending.account_id=ap.professional_id
 ${charges}`
}

export function exportRoutes(
  app: FastifyInstance,
  db: Pool,
  clock: () => Date,
  zone: string,
  mail: Mail,
) {
  let active = 0
  for (const portal of [true, false]) {
    app.post(
      portal ? '/api/portal/export' : '/api/export',
      { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
      async (req, reply) => {
        z.strictObject({}).parse(req.query)
        const body = (portal ? personal : staff).parse(req.body)
        const cookie = portal ? req.cookies.psique_patient : req.cookies.psique
        const deny = () =>
          reply.code(403).send({ message: 'Confira sua senha e seu acesso aos dados.' })
        if (!cookie || !req.headers['x-psique-context']) return deny()
        const hash = tokenHash(cookie)
        if (active >= 2)
          return reply
            .code(429)
            .send({ message: 'Aguarde uma exportação terminar e tente novamente.' })
        active++
        let tx: PoolClient | undefined
        let reusable = false
        try {
          const actor = await identity(db, portal, hash, portal?officeViewer(req):"")
          if (
            !actor ||
            (body.scope === 'office' && actor.role !== 'owner') ||
            (body.scope === 'practice' && actor.role !== 'professional') ||
            !(await verifyPassword(body.password, actor.hash))
          )
            return deny()
          const patient =
            body.scope === 'self' ? actor.id : body.scope === 'patient' ? body.patient_id : null
          const client = (tx = await db.connect())
          async function authorize() {
            await client.query(
              "BEGIN; SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='12s'; SET LOCAL TIME ZONE 'UTC'",
            )
            if (
              !(
                await client.query('SELECT FROM organizations WHERE id=$1 AND active FOR SHARE', [
                  actor.org,
                ])
              ).rowCount
            )
              return
            const current = await identity(client, portal, hash, portal?officeViewer(req):"", true)
            if (
              current &&
              current.id === actor.id &&
              current.org === actor.org &&
              current.hash === actor.hash &&
              current.role === actor.role
            )
              return current
          }
          const current = await authorize()
          if (!current) return deny()
          const at = clock(),
            timezone = current.zone ?? zone
          if (
            patient &&
            !(
              await client.query(
                `SELECT FROM patients WHERE psychologist_id=$1 AND id=$2
     AND ($3::uuid IS NULL OR professional_id=$3) FOR SHARE`,
                [actor.org, patient, actor.role === 'professional' ? actor.id : null],
              )
            ).rowCount
          )
            return deny()
          await client.query(
            records(actor.role, mail.simulation),
            actor.role === 'professional'
              ? [actor.org, patient, actor.id]
              : [actor.org, timezone, at, mail.receiverMode, patient],
          )
          await client.query(
            'INSERT INTO export_audit(organization_id,actor_id,actor_role,scope,patient_id) VALUES($1,$2,$3,$4,$5)',
            [actor.org, actor.id, actor.role, body.scope, patient],
          )
          // Um único snapshot. Ao confirmar, o PostgreSQL mantém o cursor privado na
          // conexão e libera os locks. Um cliente lento não impede suspensão ou logout.
          await client.query('COMMIT')
          async function* download() {
            const header = JSON.stringify({
              formato: 'psique',
              versao: 1,
              gerado_em: at.toISOString(),
              fuso: timezone,
              escopo: body.scope,
            })
            let separator = header.slice(0, -1) + ',"registros":[\n'
            for (;;) {
              if (!(await authorize())) throw new Error('Acesso encerrado.')
              const { rows } = await client.query<{ item: string }>(
                `FETCH FORWARD ${batch} FROM data_copy`,
              )
              await client.query('COMMIT')
              if (rows.length) {
                yield separator + rows.map((r) => r.item).join(',\n')
                separator = ',\n'
              }
              if (rows.length < batch) break
            }
            await client.query('CLOSE data_copy')
            reusable = true
            yield (separator.startsWith('{') ? separator : '') + '\n]}\n'
          }
          const stream = Readable.from(download(), { objectMode: false })
          const timer = setTimeout(
            () => stream.destroy(new Error('Tempo de exportação excedido.')),
            60000,
          )
          try {
            return await reply
              .type('application/json; charset=utf-8')
              .header(
                'Content-Disposition',
                'attachment; filename="psique-' + body.scope + '-v1.json"',
              )
              .header('Cross-Origin-Resource-Policy', 'same-origin')
              .send(stream)
          } finally {
            clearTimeout(timer)
            stream.destroy()
          }
        } finally {
          tx?.release(!reusable)
          active--
        }
      },
    )
  }
}
