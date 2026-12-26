import type { WorkerCycle } from './runtime-health.ts'
import { holdActiveOffice } from './owner-access.ts'
import { dispatcher, NotPublished } from './mail-dispatch.ts'
export { NotPublished } from './mail-dispatch.ts'
import type { Receiving } from './receiver.ts'
import { payable } from './receiver-invoice.ts'
import { noticeLetter, trialNotices } from './notifications.ts'
import type { Platform } from './asaas.ts'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { link, mkdir, open, unlink, lstat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { tokenHash } from './auth.ts'

type Kind =
  | 'account_notice'
  | 'account_email_change'
  | 'signup'
  | 'team_invite'
  | 'account_reset'
  | 'patient_invite'
  | 'patient_reset'
  | 'patient_charge'
  | 'session_reminder'
export type Job = {
  id: string
  kind: Kind | 'portal_recovery'
  notice_epoch: number
  team_invite_id: string
  psychologist_id: string
  patient_id: string
  account_id: string
  appointment_id: string
  charge_id: string
  contact_revision: number | null
  session_start: Date
  created_at: Date
}
export type Letter = {
  type: Kind
  email: string
  created_at: Date
  path: string
  professional?: string
  expires_at?: Date
  simulation?: boolean
  starts_at?: Date
  zone?: string
  subject: string
  text: string
}
export type Delivery = {
  channel?: 'zeptomail' | 'zoho-smtp' | 'zeptomail-smtp'
  route?: string
  idempotent?: true
  publish: (
    id: string,
    letter: Letter,
  ) => Promise<void | { requestId?: string; duplicate?: boolean }>
}
export type MailSetup = { key: Buffer; delivery: Delivery; minutes?: number }

async function directory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const info = await lstat(path)
  if (!info.isDirectory() || (info.mode & 0o077) !== 0)
    throw new Error('Use um diretório privado para a caixa local.')
}
async function syncDir(path: string) {
  const dir = await open(path, 'r')
  try {
    await dir.sync()
  } finally {
    await dir.close()
  }
}
// Publicação sem sobrescrita. Se cair depois do link e antes do COMMIT,
// o mesmo arquivo completo comprova a entrega na próxima tentativa.
async function publishFile(dir: string, name: string, data: Buffer) {
  try {
    await directory(dir)
  } catch {
    throw new NotPublished()
  }
  const target = join(dir, name)
  const temp = join(dir, '.' + randomUUID() + '.tmp')
  const file = await open(temp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(data)
      await file.sync()
    } finally {
      await file.close()
    }
    try {
      await link(temp, target)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      const existing = await lstat(target)
      if (!existing.isFile() || (existing.mode & 0o777) !== 0o600 || !existing.size)
        throw new Error('Arquivo de entrega inválido.')
      if (name !== '.mail-key') {
        const prior = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW)
        try {
          if (!(await prior.readFile()).equals(data))
            throw new Error('Publicação local divergente.')
        } finally {
          await prior.close()
        }
      }
    }
    await syncDir(dir)
  } finally {
    await unlink(temp)
  }
}
export function localDelivery(dir: string): Delivery {
  return {
    idempotent: true,
    publish: (id, letter) => publishFile(dir, id + '.json', Buffer.from(JSON.stringify(letter))),
  }
}
export async function localSetup(dir: string, create = true): Promise<MailSetup> {
  if (!create) await directory(dir)
  if (create) await publishFile(dir, '.mail-key', randomBytes(32))
  const file = await open(join(dir, '.mail-key'), constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size !== 32 || (info.mode & 0o777) !== 0o600)
      throw new Error('Chave da caixa local inválida.')
    const key = await file.readFile()
    if (key.length !== 32) throw new Error('Chave da caixa local inválida.')
    return { key, delivery: localDelivery(dir) }
  } finally {
    await file.close()
  }
}

export async function queueCharge(
  tx: PoolClient,
  row: { id: string; psychologist_id: string; patient_id: string },
  resend: boolean,
) {
  const result = await tx.query<{ id: string }>(
    `INSERT INTO mail_outbox(kind,psychologist_id,patient_id,charge_id,resend,contact_revision)
 SELECT 'patient_charge',$1,$2,$3,$4,p.contact_revision FROM patients p
 WHERE p.psychologist_id=$1 AND p.id=$2 AND p.portal_password IS NOT NULL
 ON CONFLICT DO NOTHING RETURNING id`,
    [row.psychologist_id, row.patient_id, row.id, resend],
  )
  return result.rows[0]?.id
}

export type Mail = ReturnType<typeof createMail>

export function createMail(
  db: Pool,
  setup: MailSetup,
  clock: () => Date,
  zone: string,
  simulation: boolean,
  mode: Platform['mode'] | null = null,
  receiving: Receiving | null = null,
) {
  const minutes = z.coerce
    .number()
    .int()
    .min(1)
    .max(10080)
    .parse(setup.minutes ?? process.env.REMINDER_MINUTES ?? 1440)

  const token = (id: string) =>
    createHmac('sha256', setup.key)
      .update('psique/mail/' + id)
      .digest('hex')
  function issue() {
    const id = randomUUID()
    return { id, hash: tokenHash(token(id)) }
  }

  async function reminders() {
    // A chave é o horário efetivo. Alterar uma solicitação sem mudar o horário não gera novo aviso.
    return (
      await db.query(
        `INSERT INTO mail_outbox(kind,psychologist_id,patient_id,appointment_id,session_start,contact_revision)
   SELECT 'session_reminder',ap.psychologist_id,ap.patient_id,ap.id,ap.starts_at,recipient.contact_revision
   FROM appointments ap JOIN account_access pro ON pro.organization_id=ap.psychologist_id AND pro.id=ap.professional_id
   JOIN patients recipient ON recipient.psychologist_id=ap.psychologist_id
     AND recipient.id=ap.patient_id AND recipient.portal_password IS NOT NULL
   LEFT JOIN office_preferences o ON o.organization_id=ap.psychologist_id
   LEFT JOIN patient_preferences p ON p.psychologist_id=ap.psychologist_id AND p.patient_id=ap.patient_id
   CROSS JOIN LATERAL (SELECT make_interval(mins=>coalesce(o.minutes,$2)) AS lead) t
   WHERE ap.status='scheduled' AND pro.membership_role IN ('owner','professional')
   AND coalesce(o.reminders,true) AND coalesce(p.reminders,true)
   AND ap.starts_at>$1::timestamptz+t.lead-least(interval '5 minutes',t.lead/2) AND ap.starts_at<=$1::timestamptz+t.lead
   AND NOT EXISTS(SELECT FROM mail_outbox j WHERE j.psychologist_id=ap.psychologist_id
     AND j.appointment_id=ap.id AND j.session_start=ap.starts_at AND j.state<>'discarded')
   ON CONFLICT (psychologist_id,appointment_id,session_start) DO UPDATE
     SET state='pending',retry_at='-infinity',attempts=0,contact_revision=excluded.contact_revision
     WHERE mail_outbox.state='discarded' AND mail_outbox.delivery_route=excluded.delivery_route AND mail_outbox.payload_tag IS NULL`,
        [clock(), minutes],
      )
    ).rowCount
  }
  async function render(tx: PoolClient, j: Job): Promise<Letter | undefined | 'busy'> {
    if (j.kind === 'portal_recovery') {
      const {rows:[account]} = await tx.query(
        'SELECT email,reset_until AS expires_at FROM portal_accounts WHERE reset_hash=$1 AND reset_until>clock_timestamp() FOR SHARE',
        [tokenHash(token(j.id))],
      )
      if (!account) return
      return {...account,type:'patient_reset',created_at:j.created_at,subject:'Redefinição de senha do paciente',
        text:'Use o link privado para alterar a senha da sua conta pessoal em todos os consultórios. Se não solicitou, ignore esta mensagem.',
        path:'/portal/redefinir#'+token(j.id)}
    }
    const base = { type: j.kind, created_at: j.created_at }
    if (j.kind === 'account_notice') {
      const notice = await noticeLetter(tx, j, mode, clock, zone)
      return notice === 'busy' ? notice : notice ? { ...base, ...notice } : undefined
    }
    const reset = {
      subject: 'Redefinição de senha',
      text: 'Abra o link privado para definir uma nova senha. Se você não solicitou a alteração, ignore esta mensagem.',
    }
    if (j.kind === 'signup') {
      const {
        rows: [entry],
      } = await tx.query(
        'SELECT email,expires_at FROM signup_requests WHERE id=$1 AND token_hash=$2 FOR SHARE',
        [j.id, tokenHash(token(j.id))],
      )
      if (!entry || entry.expires_at <= clock()) return
      return {
        ...base,
        ...entry,
        path: '/cadastro/confirmar#' + token(j.id),
        subject: 'Confirme seu e-mail no Psique',
        text: 'Continue o cadastro de um consultório pelo link privado. Se não solicitou, ignore esta mensagem. O link não altera contas existentes.',
      }
    }
    if (j.kind === 'team_invite') {
      await tx.query(
        'SELECT FROM memberships m JOIN accounts a ON a.id=m.account_id JOIN team_invites i ON i.target_id=m.account_id AND i.organization_id=m.organization_id WHERE i.id=$1 AND m.organization_id=$2 FOR SHARE OF m,a',
        [j.team_invite_id, j.psychologist_id],
      )
      const {
        rows: [invite],
      } = await tx.query(
        `SELECT email,expires_at FROM eligible_team_invites
          WHERE organization_id=$1 AND id=$2 AND token_hash=$3 FOR SHARE`,
        [j.psychologist_id, j.team_invite_id, tokenHash(token(j.id))],
      )
      if (!invite || invite.expires_at <= clock()) return
      return {
        ...base,
        ...invite,
        path: '/equipe/aceitar#' + token(j.id),
        subject: 'Convite para a equipe do Psique',
        text: 'Confira o consultório e a função antes de aceitar. Se não reconhecer o convite, ignore esta mensagem.',
      }
    }
    if (j.kind === 'account_email_change') {
      const {
        rows: [a],
      } = await tx.query(
        `SELECT c.email,c.expires_at FROM account_email_changes c JOIN accounts a ON a.id=c.account_id JOIN account_access v ON v.id=a.id WHERE c.account_id=$1 AND c.job_id=$2 AND c.token_hash=$3 AND c.previous_email=a.email AND c.version=a.session_version AND c.expires_at>$4 FOR SHARE OF c,a`,
        [j.account_id, j.id, tokenHash(token(j.id)), clock()],
      )
      if (!a) return
      return {
        ...base,
        ...a,
        path: '/confirmar-email#' + token(j.id),
        subject: 'Confirme o e-mail do Psique',
        text: 'Confirme este endereço para usá-lo em sua conta. Se não solicitou a mudança, ignore a mensagem.',
      }
    }
    if (j.kind === 'account_reset') {
      const role = (
        await tx.query('SELECT role FROM accounts WHERE id=$1 AND active', [j.account_id])
      ).rows[0]?.role
      if (
        !role ||
        (role !== 'admin' &&
          !(
            await tx.query(
              'SELECT FROM memberships m JOIN organizations o ON o.id=m.organization_id WHERE m.account_id=$1 AND m.active AND o.active FOR SHARE OF m,o',
              [j.account_id],
            )
          ).rowCount)
      )
        return
      const {
        rows: [a],
      } = await tx.query(
        `SELECT email,reset_expires_at AS expires_at,activation_pending FROM accounts
     WHERE id=$1 AND active AND id IN (SELECT id FROM account_access) AND reset_hash=$2 AND reset_expires_at>clock_timestamp() FOR SHARE`,
        [j.account_id, tokenHash(token(j.id))],
      )
      if (a) {
        const { activation_pending, ...entry } = a
        return {
          ...base,
          ...entry,
          ...(activation_pending
            ? {
                subject: 'Ative sua conta profissional no Psique',
                text: 'Seu consultório foi cadastrado. Confirme seu endereço e defina sua primeira senha pelo link privado. Se não reconhecer o cadastro, ignore a mensagem.',
              }
            : reset),
          path: '/redefinir#' + token(j.id),
        }
      }
      return
    }
    const keys = [j.psychologist_id, j.patient_id]
    // Mesma ordem de locks da agenda e das configurações.
    if (j.kind === 'session_reminder' && !(await holdActiveOffice(tx, j.psychologist_id))) return
    const recipient = ` FROM patients p JOIN organizations a ON a.id=p.psychologist_id JOIN professional_profiles pr ON pr.organization_id=p.psychologist_id AND pr.account_id=p.professional_id
    WHERE p.psychologist_id=$1 AND p.id=$2 AND a.active`
    if (j.kind === 'patient_invite' || j.kind === 'patient_reset') {
      const invite = j.kind === 'patient_invite'
      const {
        rows: [p],
      } = await tx.query(
        `SELECT p.email,pr.display_name AS professional,p.link_expires_at AS expires_at ` +
          recipient +
          `
     AND p.link_hash=$3 AND p.link_expires_at>clock_timestamp() AND p.link_clinic_version=a.portal_version
     AND (p.portal_password IS NULL)=$4 FOR SHARE OF p,a`,
        [...keys, tokenHash(token(j.id)), invite],
      )
      if (!p) return
      return {
        ...base,
        ...p,
        ...(invite
          ? {
              subject: 'Convite para o Psique',
              text: 'Confira o consultório e aceite o convite com sua conta pessoal. No primeiro acesso, crie uma senha.',
            }
          : reset),
        path: (invite ? '/portal/ativar#' : '/portal/redefinir#') + token(j.id),
      }
    }
    let attending: string
    if (j.kind === 'patient_charge') {
      if (!simulation) {
        if (
          !receiving ||
          !(await payable(tx, receiving, j.psychologist_id, j.patient_id, j.charge_id, clock, zone))
        )
          return
        const who = (
          await tx.query(
            'SELECT p.email ' +
              recipient +
              ' AND p.portal_password IS NOT NULL AND p.contact_revision=$3 FOR SHARE OF p',
            [...keys, j.contact_revision],
          )
        ).rows[0]
        if (!who) return
        return {
          ...base,
          ...who,
          subject: 'Fatura disponível no portal',
          text: 'Entre no portal e confira o extrato antes de pagar.',
          path: '/portal/financeiro',
        }
      }
      const {
        rows: [c],
      } = await tx.query(
        `SELECT c.id,ap.professional_id FROM patient_charges c JOIN appointments ap
     ON ap.psychologist_id=c.psychologist_id AND ap.patient_id=c.patient_id AND ap.id=c.appointment_id
     WHERE c.psychologist_id=$1 AND c.patient_id=$2 AND c.id=$3 AND c.source='simulation' AND c.state IN ('open','late')
     AND ap.status<>'cancelled' FOR UPDATE OF c FOR SHARE OF ap`,
        [...keys, j.charge_id],
      )
      if (!c) return
      attending = c.professional_id
    } else {
      const { rows: [appointment] } = await tx.query(
        `SELECT ap.professional_id FROM appointments ap JOIN memberships m ON m.organization_id=ap.psychologist_id AND m.account_id=ap.professional_id
    JOIN accounts u ON u.id=m.account_id WHERE ap.psychologist_id=$1 AND ap.patient_id=$2
    AND ap.id=$3 AND ap.starts_at=$4 AND ap.status='scheduled' AND m.role IN ('owner','professional')
    AND m.active AND u.active FOR SHARE OF ap,m,u`,
        [...keys, j.appointment_id, j.session_start],
      )
      if (!appointment) return
      attending = appointment.professional_id
    }
    const {
      rows: [p],
    } = await tx.query(
      `SELECT p.email,pr.display_name AS professional,a.calendar_zone
        FROM patients p JOIN organizations a ON a.id=p.psychologist_id
        JOIN professional_profiles pr ON pr.organization_id=a.id AND pr.account_id=$3
        WHERE p.psychologist_id=$1 AND p.id=$2 AND a.active
          AND ($4::int IS NULL OR p.contact_revision=$4)
          AND p.portal_password IS NOT NULL FOR SHARE OF p`,
      [...keys, attending, j.contact_revision],
    )
    if (!p) return
    if (j.kind === 'patient_charge')
      return {
        ...base,
        ...p,
        simulation: true,
        subject: 'Cobrança simulada',
        text: 'Confira a simulação no extrato do portal. Nenhum pagamento real é necessário.',
        path: '/portal/financeiro#simulacao-' + j.charge_id,
      }
    // O lock do paciente protege o destinatário. A suspensão usa bloqueio separado da agenda.
    // Ler novamente após a espera inclusive quando ainda não havia preferências.
    const {
      rows: [prefs],
    } = await tx.query(
      `SELECT coalesce(o.minutes,$3) AS minutes FROM (VALUES (1)) seed(n)
       LEFT JOIN office_preferences o ON o.organization_id=$1
       LEFT JOIN patient_preferences p ON p.psychologist_id=$1 AND p.patient_id=$2
       WHERE coalesce(p.reminders,true) AND coalesce(o.reminders,true)`,
      [...keys, minutes],
    )
    if (!prefs) return
    const lead = prefs.minutes * 60000
    const grace = Math.min(300000, lead / 2)
    const delay = clock().getTime() + lead - j.session_start.getTime()
    if (delay < 0 || delay >= grace) return
    const localZone = p.calendar_zone ?? zone
    delete p.calendar_zone
    const date = j.session_start.toLocaleString('pt-BR', {
      timeZone: localZone,
      dateStyle: 'short',
      timeStyle: 'short',
    })
    return {
      ...base,
      ...p,
      starts_at: j.session_start,
      zone: localZone,
      path: '/portal/sessoes',
      subject: 'Lembrete de horário',
      text:
        'Seu horário está marcado para ' +
        date +
        ' (' +
        localZone +
        '). Confira os detalhes no portal.',
    }
  }

  const run = dispatcher(db, setup, clock, render)
  const local = !setup.delivery.channel
  async function flush(id?: string) {
    if (local && id)
      try {
        await run(id)
      } catch {
        console.error('Mensagem pendente na fila local.')
      }
  }
  const notices = () => trialNotices(db, clock())
  function start(cycle?: WorkerCycle) {
    let stopped = false
    let timer: NodeJS.Timeout
    async function work() {
      await reminders()
      await notices()
      for (let n = 0; !stopped && n < 50; n++) if (!(await run())) break
    }
    async function tick() {
      try {
        if (cycle) await cycle.run(work)
        else await work()
      } catch {
        console.error('Falha ao processar a fila de mensagens.')
      }
      if (!stopped) timer = setTimeout(tick, 5000)
    }
    void tick()
    return () => {
      stopped = true
      cycle?.stop()
      clearTimeout(timer)
    }
  }
  return {
    local,
    issue,
    run,
    flush,
    start,
    reminders,
    notices,
    simulation,
    minutes,
    receiverMode: receiving?.config.webhook ? receiving.config.mode : null,
  }
}
