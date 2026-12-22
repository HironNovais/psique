import { useToast } from './toast.tsx'
import { useState } from 'react'
import { Bell, Check, Clock3, CreditCard, ArrowRight, CalendarClock } from 'lucide-react'
import { api, Feedback, Load, message, useData } from './common.tsx'
import { notificationFilters, type NotificationFilter, type NotificationItem, type NotificationPage } from '../contracts.ts'
import { usePages } from './paging.ts'

export type Inbox = { unread:number }
const labels: Record<NotificationFilter,string> = {all:'Todas',unread:'Não lidas',read:'Lidas'}
export function Notifications({ feed, recheckCount }: { feed: ReturnType<typeof useData<Inbox>>; recheckCount:()=>void }) {
  const [filter, select] = useState<NotificationFilter>('all')
  const page=usePages<NotificationItem,NotificationPage>('notifications/page',{filter,limit:50},0,true)
  const [busy, setBusy] = useState('')
  const [error, fail] = useState('')
  const notify = useToast()
  async function read(id: string) {
    if (busy) return
    setBusy(id)
    fail('')
    try {
      const result = await api<{ read: string; unread: number }>('notifications/read', { id })
      page.mutate(previous=>({
        ...previous,
        items: filter==='unread' ? previous.items.filter(n=>n.id!==id) :
          previous.items.map(n=>n.id===id?{...n,read:result.read}:n),
        unread: result.unread,
      }))
      feed.setData({unread:result.unread})
      // Invalidar uma consulta de contagem que possa ter começado antes desta leitura.
      recheckCount()
      notify('Aviso marcado como lido.')
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy('')
    }
  }
  const list = page.data?.items ?? []
  return (
    <>
      <div className="row billHead">
        <div className="agendaTabs" role="group" aria-label="Filtrar notificações">
          {notificationFilters.map((f) => (
            <button key={f} disabled={!!busy} aria-pressed={filter === f} onClick={() => select(f)}>
              {labels[f]}
            </button>
          ))}
        </div>
        <button className="secondary" type="button" disabled={page.pending || !!busy} onClick={page.refresh}>Atualizar avisos</button>
        <a className="button secondary" href="/painel/assinatura">
          <CreditCard />
          Minha Assinatura
        </a>
      </div>
      <Feedback error={error || page.error || feed.error} />
      <section className="card inbox" aria-label="Avisos da conta">
        {!page.data && !page.error && <Load error="" />}
        {page.data && !list.length && (
          <p className="empty">
            {page.data.next_cursor ? 'Nenhum aviso carregado neste filtro. Consulte os próximos.' : filter === 'all' ? 'Você ainda não recebeu avisos.' : 'Nenhum aviso neste filtro.'}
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
                <button className="secondary" disabled={!!busy || page.pending} onClick={() => read(n.id)}>
                  <Check />
                  {busy === n.id ? 'Salvando…' : 'Marcar como lido'}
                </button>
              )}
            </article>
          )
        })}
      </section>
      {page.data?.next_cursor && <button className="secondary" disabled={page.pending || !!busy} type="button" onClick={page.next}>
        {page.pending ? 'Carregando…' : 'Mais avisos'}
      </button>}
    </>
  )
}
