import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Inbox, LogOut, Menu, ShieldCheck, UserPlus, Users, X } from 'lucide-react'
import { api, Brand, Feedback, Load, message, useData, useForm } from './common.tsx'
import type { Profile, Contact, Account } from '../contracts.ts'

const accountsPath = 'admin/psychologists'

function initials(name: string) {
  const parts = name.split(/\s+/)
  return (parts[0][0] + (parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '')).toUpperCase()
}

function Sidebar({
  profile,
  title,
  close,
}: {
  profile: Profile
  title: string
  close?: () => void
}) {
  const admin = profile.role === 'admin'
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  async function logout() {
    setPending(true)
    try {
      await api('logout', {})
      location.replace('/entrar')
    } catch (e) {
      setError(message(e))
      setPending(false)
    }
  }
  return (
    <div className="sidebar">
      <div className="row">
        <Brand subtitle={admin ? 'Super Admin' : 'Painel Clínico'} />
        {close && (
          <button aria-label="Fechar menu" onClick={close}>
            <X size={20} />
          </button>
        )}
      </div>
      <nav>
        <h3>Menu</h3>
        <a className="button" aria-current="page" href="/painel">
          {admin ? <Users /> : <Inbox />}
          {title}
        </a>
      </nav>
      <div className="profile">
        <Feedback error={error} />
        <button className="secondary" onClick={logout} disabled={pending}>
          <LogOut />
          {pending ? 'Saindo…' : 'Sair'}
        </button>
        <div className="person">
          <span className="avatar">{initials(profile.name)}</span>
          <div>
            <strong>{profile.name}</strong>
            <small>{admin ? 'Administração' : 'CRP ' + profile.crp + ' · ' + profile.plan}</small>
          </div>
        </div>
      </div>
    </div>
  )
}

function NewAccount({ close, save }: { close: () => void; save: (account: Account) => void }) {
  const { field, pending, submit, error } = useForm<Account>(accountsPath, save)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  return (
    <dialog
      aria-labelledby="new-title"
      ref={dialog}
      onCancel={(e) => {
        if (pending) e.preventDefault()
      }}
      onClose={close}
    >
      <div className="row sectionTitle">
        <div>
          <h2 id="new-title">Novo psicólogo</h2>
          <p>Dados de acesso e do plano no Psique.</p>
        </div>
        <button disabled={pending} aria-label="Fechar" onClick={() => dialog.current?.close()}>
          <X />
        </button>
      </div>
      <form noValidate onSubmit={submit} autoComplete="off">
        {field('name', 'Nome completo')}
        {field('email', 'E-mail profissional', { type: 'email' })}
        {field('password', 'Senha de acesso', {
          type: 'password',
          autoComplete: 'new-password',
          placeholder: 'Mínimo de 12 caracteres',
        })}
        <div className="pair">
          {field('crp', 'CRP', { placeholder: '00/12345' })}
          {field('plan', 'Plano')}
        </div>
        {field('active', 'Situação', {
          choices: (
            <>
              <option value="active">Ativo</option>
              <option value="suspended">Suspenso</option>
            </>
          ),
        })}
        <div className="notice">
          <ShieldCheck />
          Quando a conta está ativa, nome e CRP aparecem no formulário público.
        </div>
        <Feedback error={error} />
        <div className="actions">
          <button type="button" disabled={pending} onClick={() => dialog.current?.close()}>
            Cancelar
          </button>
          <button className="primary" disabled={pending}>
            {pending ? 'Salvando…' : 'Cadastrar'}
          </button>
        </div>
      </form>
    </dialog>
  )
}

function Records({
  title,
  columns,
  children,
}: {
  title: string
  columns: string[]
  children: ReactNode
}) {
  return (
    <section className="card">
      <h2 className="sectionTitle">{title}</h2>
      {children ? (
        <table>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      ) : (
        <p className="empty">Nenhum registro até o momento.</p>
      )}
    </section>
  )
}

function Contacts() {
  const { data, error } = useData<Contact[]>('leads')
  if (!data) return <Load error={error} />
  return (
    <Records title="Contatos recebidos" columns={['Nome', 'E-mail', 'Recebido em']}>
      {data.length > 0 &&
        data.map((c) => (
          <tr key={c.id}>
            <td>
              <strong>{c.name}</strong>
            </td>
            <td>{c.email}</td>
            <td>
              <time dateTime={c.created_at}>
                {new Date(c.created_at).toLocaleString('pt-BR', {
                  dateStyle: 'short',
                  timeStyle: 'short',
                })}
              </time>
            </td>
          </tr>
        ))}
    </Records>
  )
}

function Admin({ creating, close }: { creating: boolean; close: () => void }) {
  const { data, setData, error } = useData<Account[]>(accountsPath)
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  const [pending, setPending] = useState('')
  function saved(account: Account) {
    setData((items) => [account, ...(items ?? [])])
    close()
    setFailure('')
    setNotice('Cadastro de ' + account.name + ' confirmado.')
  }
  async function toggle(account: Account) {
    setPending(account.psychologist_id)
    setNotice('')
    setFailure('')
    try {
      const updated = await api<Account>(
        accountsPath + '/' + account.psychologist_id,
        { active: !account.active },
        'PATCH',
      )
      setData((items) =>
        items?.map((item) => (item.psychologist_id === updated.psychologist_id ? updated : item)),
      )
      setNotice('Conta de ' + updated.name + (updated.active ? ' ativada.' : ' suspensa.'))
    } catch (e) {
      setFailure(message(e))
    } finally {
      setPending('')
    }
  }
  if (!data) return <Load error={error} />
  return (
    <>
      {creating && <NewAccount close={close} save={saved} />}
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <Feedback error={failure} />
      <Records
        title="Lista de psicólogos"
        columns={['Profissional', 'CRP', 'Plano', 'Situação', 'Ação']}
      >
        {data.length > 0 &&
          data.map((a) => (
            <tr key={a.psychologist_id}>
              <td>
                <div className="person">
                  <span className="avatar">{initials(a.name)}</span>
                  <div>
                    <strong>{a.name}</strong>
                    <small>{a.email}</small>
                  </div>
                </div>
              </td>
              <td data-label="CRP">{a.crp}</td>
              <td data-label="Plano">{a.plan}</td>
              <td>
                <span className={a.active ? 'badge' : 'badge off'}>
                  {a.active ? 'Ativo' : 'Suspenso'}
                </span>
              </td>
              <td>
                <button disabled={!!pending} className="secondary" onClick={() => toggle(a)}>
                  {pending === a.psychologist_id ? 'Salvando…' : a.active ? 'Suspender' : 'Ativar'}
                </button>
              </td>
            </tr>
          ))}
      </Records>
    </>
  )
}

export function Panel() {
  const { data: profile, error } = useData<Profile>('me')
  const drawer = useRef<HTMLDialogElement>(null)
  const add = useRef<HTMLButtonElement>(null)
  const [creating, setCreating] = useState(false)
  useEffect(() => {
    if (!profile) return
    const check = () =>
      api<Profile>('me')
        .then((next) => {
          if (next.psychologist_id !== profile.psychologist_id) location.reload()
        })
        .catch(() => {})
    const timer = setInterval(check, 60000)
    window.addEventListener('focus', check)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', check)
    }
  }, [profile])
  if (!profile)
    return (
      <main className="center">
        <Load error={error} />
      </main>
    )
  const admin = profile.role === 'admin'
  const title = admin ? 'Psicólogos' : 'Contatos'
  return (
    <div className="layout">
      <aside>
        <Sidebar profile={profile} title={title} />
      </aside>
      <dialog
        className="drawer"
        ref={drawer}
        aria-label="Menu"
        onClick={(e) => {
          if (e.target === drawer.current) drawer.current.close()
        }}
      >
        <Sidebar profile={profile} title={title} close={() => drawer.current?.close()} />
      </dialog>
      <div className="page">
        <header>
          <div className="top">
            <div className="heading">
              <button
                className="mobile"
                aria-label="Abrir menu"
                onClick={() => drawer.current?.showModal()}
              >
                <Menu size={20} />
              </button>
              <div>
                <h1>{title}</h1>
                <p>
                  {admin
                    ? 'Gerencie o acesso dos profissionais ao Psique.'
                    : 'Solicitações enviadas pelo formulário público.'}
                </p>
              </div>
            </div>
            {admin && (
              <button ref={add} className="primary" onClick={() => setCreating(true)}>
                <UserPlus />
                Novo psicólogo
              </button>
            )}
          </div>
        </header>
        <main>
          {admin ? (
            <Admin
              creating={creating}
              close={() => {
                setCreating(false)
                add.current?.focus()
              }}
            />
          ) : (
            <Contacts />
          )}
        </main>
      </div>
    </div>
  )
}
