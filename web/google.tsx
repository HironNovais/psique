import { useEffect, useState } from 'react'
import { CalendarDays, Link2, Plug, Video, Wallet } from 'lucide-react'
import type { Appointment, Connection, CalendarState } from '../contracts.ts'
import { api, Feedback, Load, message, Modal, useData, useForm } from './common.tsx'

const integrations = '/painel/integracoes'
const states = {
  connected: 'Conectado',
  disabled: 'Não configurado',
  expired: 'Acesso expirado',
  disconnected: 'Desconectado',
}
export const meetingLabels: Record<CalendarState, string> = {
  none: 'Sem link',
  queued: 'Na fila do Calendar',
  pending: 'Conferência em criação',
  failed: 'Falha na criação',
  expired: 'Reconecte o Google',
  manual: 'Link manual',
  ready: 'Link criado pelo Calendar',
}

export function GoogleReturn() {
  const [error, setError] = useState('')
  useEffect(() => {
    const query = new URLSearchParams(location.search)
    history.replaceState(null, '', location.pathname)
    const state = query.get('state')
    if (!state) {
      setError('Autorização incompleta. Inicie uma nova conexão.')
      return
    }
    api('google/callback', {
      state,
      code: query.has('error') ? undefined : (query.get('code') ?? undefined),
    })
      .then(() => location.replace(integrations))
      .catch((e) => setError(message(e)))
  }, [])
  return (
    <main className="center">
      <section className="login card">
        <h1>Google Calendar</h1>
        {error ? (
          <>
            <Feedback error={error} />
            <a href={integrations}>Voltar às integrações</a>
          </>
        ) : (
          <p role="status">Verificando autorização…</p>
        )}
      </section>
    </main>
  )
}

export function Integrations({
  simulation,
  personalOnly,
}: {
  simulation: boolean
  personalOnly?: boolean
}) {
  const [version, reload] = useState(0)
  const { data, error } = useData<Connection>('google', version, true)
  const [confirm, setConfirm] = useState(false)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  async function run(action: 'start' | 'disconnect' | 'cleanup') {
    setPending(true)
    setFailure('')
    setNotice('')
    try {
      if (action === 'start') {
        const { url } = await api<{ url: string }>('google/start', {})
        location.assign(url)
        return
      }
      const result = await api<{ revoked?: boolean }>('google/' + action, {})
      setConfirm(false)
      setNotice(
        action === 'cleanup'
          ? 'Limpeza recolocada na fila.'
          : result.revoked
            ? 'Conexão removida e autorização revogada.'
            : 'Conexão local removida. Confira e remova a autorização na sua conta Google.',
      )
      reload((n) => n + 1)
    } catch (e) {
      setFailure(message(e))
    } finally {
      setPending(false)
    }
  }
  if (!data) return <Load error={error} />
  const connected = data.status === 'connected'
  return (
    <>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {!confirm && <Feedback error={failure || error} />}
      <section className="card integration">
        <div className="sectionTitle row">
          <div className="person">
            <span className="icon">
              <CalendarDays />
            </span>
            <div>
              <h2>Google Calendar e Meet</h2>
              <p>Conta Google ou Workspace</p>
            </div>
          </div>
          <span className={'badge' + (connected ? '' : ' off')}>{states[data.status]}</span>
        </div>
        <div className="integrationBody">
          <p>
            Ao conectar, o Psique cria eventos privados para as sessões online agendadas, inclusive
            as próximas já cadastradas. Envia os horários e o título “Sessão”, sem identificar o
            paciente ou enviar convites. Para reconectar, use a mesma conta Google.
          </p>
          {data.status === 'disabled' && (
            <p className="notice">
              A configuração do Google ainda não está disponível. Cadastre um link manual na Agenda.
            </p>
          )}
          {data.status === 'expired' && (
            <p className="notice">
              Autorize novamente com a mesma conta para retomar a sincronização.
            </p>
          )}
          {data.cleanup > 0 && (
            <p role="alert">
              Não foi possível remover {data.cleanup} evento(s). Confira o calendário e tente
              novamente.
            </p>
          )}
          <div className="actions">
            <a className="button secondary" href="/painel/agenda">
              <Video />
              Abrir agenda
            </a>
            {connected && data.cleanup > 0 && (
              <button disabled={pending} onClick={() => run('cleanup')}>
                Repetir limpeza
              </button>
            )}
            {data.stored && (
              <button disabled={pending} onClick={() => setConfirm(true)}>
                Desconectar
              </button>
            )}
            {!connected && data.status !== 'disabled' && (
              <button disabled={pending} className="primary" onClick={() => run('start')}>
                <Plug />
                {data.status === 'expired' ? 'Reconectar Google' : 'Conectar Google'}
              </button>
            )}
          </div>
        </div>
      </section>
      {!personalOnly && (
        <section className="card integration">
          <div className="sectionTitle person">
            <span className="icon">
              <Wallet />
            </span>
            <div>
              <h2>Asaas</h2>
              <p>
                {simulation
                  ? 'Cobranças de pacientes em simulação local.'
                  : 'Cobranças de pacientes indisponíveis.'}{' '}
                Integração Asaas indisponível para pacientes.
              </p>
            </div>
          </div>
        </section>
      )}
      {confirm && (
        <Modal
          title="Desconectar Google?"
          subtitle="O acesso automático às chamadas será removido."
          pending={pending}
          close={() => setConfirm(false)}
        >
          <div className="integrationBody">
            <p>
              O Psique excluirá a credencial local e pedirá ao Google que revogue as permissões
              deste aplicativo. Eventos anteriores podem permanecer no Google. Confira seu
              calendário. Links manuais continuam disponíveis.
            </p>
            <Feedback error={failure} />
            <div className="actions">
              <button disabled={pending} onClick={() => setConfirm(false)}>
                Cancelar
              </button>
              <button className="danger" disabled={pending} onClick={() => run('disconnect')}>
                Confirmar desconexão
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}

export function MeetingDialog({
  item,
  close,
  saved,
}: {
  item: Appointment
  close: () => void
  saved: (msg: string) => void
}) {
  const { data } = useData<Connection>('google')
  const [working, busy] = useState(false)
  const [error, setError] = useState('')
  const path = 'appointments/' + item.id + '/call'
  const form = useForm(path, () => saved('Link manual salvo.'), 'PUT', {
    revision: item.revision,
    action: 'manual',
  })
  const pending = working || form.pending
  async function update(action: 'generate' | 'clear') {
    busy(true)
    setError('')
    try {
      await api(path, { revision: item.revision, action }, 'PUT')
      saved(action === 'clear' ? 'Link removido.' : 'Criação solicitada ao Google Calendar.')
    } catch (e) {
      setError(message(e))
    } finally {
      busy(false)
    }
  }
  const available = ['manual', 'ready'].includes(item.conference)
  return (
    <Modal
      title="Google Meet"
      subtitle={
        item.patient + ' · ' + item.date.split('-').reverse().join('/') + ' às ' + item.time
      }
      close={close}
      pending={pending}
    >
      <form noValidate onSubmit={form.submit}>
        <div className="notice">
          <Video />
          {meetingLabels[item.conference]}
        </div>
        {item.call_access === 'early' && <p>A entrada será liberada perto do horário da sessão.</p>}
        {item.call_access === 'open' && (
          <a className="button secondary" href={'/api/' + path} target="_blank" rel="noreferrer">
            Entrar na Chamada
          </a>
        )}
        {data?.status === 'connected' ? (
          <button
            type="button"
            className="secondary"
            disabled={pending || item.conference === 'pending' || item.conference === 'queued'}
            onClick={() => update('generate')}
          >
            <CalendarDays />
            {available ? 'Substituir pelo Calendar' : 'Gerar pelo Calendar'}
          </button>
        ) : (
          <a href={integrations}>Ver integração com o Google</a>
        )}
        {form.field('url', 'Link manual do Google Meet', {
          type: 'url',
          autoComplete: 'off',
          placeholder: 'https://meet.google.com/abc-defg-hij',
        })}
        <p>
          Use uma sala exclusiva desta consulta. Salvar substitui o link anterior. O link manual
          permanece ao reagendar online e é removido ao cancelar ou mudar para presencial.
        </p>
        <Feedback error={error || form.error} />
        <div className="actions">
          {item.conference !== 'none' && (
            <button
              type="button"
              className="error"
              disabled={pending}
              onClick={() => update('clear')}
            >
              Remover link
            </button>
          )}
          <button className="primary" disabled={pending}>
            <Link2 />
            {pending ? 'Salvando…' : 'Salvar link'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
