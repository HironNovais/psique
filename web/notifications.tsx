import { useState } from 'react'
import { Bell, Check, Clock3, CreditCard, ArrowRight, CalendarClock } from 'lucide-react'
import { api, Feedback, Load, message, useData } from './common.tsx'

export type Inbox = {
  unread: number
  items?: {
    id: string
    subject: string
    text: string
    category: string
    read: string | null
    created: string
  }[]
}
export function Notifications({ feed }: { feed: ReturnType<typeof useData<Inbox>> }) {
  const [filter, select] = useState('Todas')
  const [busy, setBusy] = useState('')
  const [error, fail] = useState('')
  const [notice, notify] = useState('')
  async function read(id: string) {
    if (busy) return
    setBusy(id)
    fail('')
    notify('')
    try {
      const result = await api<{ read: string }>('notifications/read', { id })
      feed.setData((previous) => {
        if (!previous?.items) return previous
        const items = previous.items.map((n) => (n.id === id ? { ...n, read: result.read } : n))
        return { items, unread: items.filter((i) => !i.read).length }
      })
      notify('Aviso marcado como lido.')
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy('')
    }
  }
  if (!feed.data?.items) return <Load error={feed.error} />
  const list = feed.data.items.filter(
    (n) => filter === 'Todas' || (filter === 'Lidas') === !!n.read,
  )
  return (
    <>
      <div className="row billHead">
        <div className="agendaTabs" role="group" aria-label="Filtrar notificações">
          {['Todas', 'Não lidas', 'Lidas'].map((f) => (
            <button
              key={f}
              aria-pressed={filter === f}
              onClick={() => {
                select(f)
                notify('')
              }}
            >
              {f}
            </button>
          ))}
        </div>
        <a className="button secondary" href="/painel/assinatura">
          <CreditCard />
          Minha Assinatura
        </a>
      </div>
      <Feedback error={error || feed.error} />
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <section className="card inbox" aria-label="Avisos da conta">
        {!list.length && (
          <p className="empty">
            {filter === 'Todas' ? 'Você ainda não recebeu avisos.' : 'Nenhum aviso neste filtro.'}
          </p>
        )}
        {list.map((n) => {
          const Icon =
            n.category === 'trial'
              ? Clock3
              : n.category === 'price'
                ? Bell
                : n.category === 'late'
                  ? CalendarClock
                  : CreditCard
          const action =
            n.category === 'late'
              ? 'Regularizar assinatura'
              : n.category === 'price'
                ? 'Conferir reajuste'
                : n.category === 'trial'
                  ? 'Ver plano'
                  : 'Conferir faturas'
          return (
            <article className="compact inboxItem" key={n.id}>
              <span className="icon">
                <Icon />
              </span>
              <div>
                <div className="inboxHeading">
                  <h3>{n.subject}</h3>
                  <span className={'badge ' + (n.read ? '' : 'scheduled')}>
                    {n.read ? 'Lido' : 'Não lido'}
                  </span>
                </div>
                <time dateTime={n.created}>
                  {new Date(n.created).toLocaleString('pt-BR', {
                    dateStyle: 'short',
                    timeStyle: 'short',
                  })}
                </time>
                <p>{n.text}</p>
                <a href="/painel/assinatura">
                  {action}
                  <ArrowRight size={14} />
                </a>
              </div>
              {!n.read && (
                <button className="secondary" disabled={!!busy} onClick={() => read(n.id)}>
                  <Check />
                  {busy === n.id ? 'Salvando…' : 'Marcar como lido'}
                </button>
              )}
            </article>
          )
        })}
      </section>
    </>
  )
}
