import { useState } from 'react'
import { Wallet, Plug } from 'lucide-react'
import { Feedback, Load, Modal, useData, useForm } from './common.tsx'

const states = {
  absent: 'Não conectada',
  connected: 'Conta verificada',
  revoked: 'Acesso removido',
  review: 'Verificação necessária',
}
type ReceiverState = {
  state: keyof typeof states
  mode: 'sandbox' | 'production' | null
  version: number
  enabled: boolean
  automation?: 'ready' | 'setup' | null
  suffix?: string
  checked?: string
}
const actions = {
  webhook: 'Configurar webhook',
  connect: 'Conectar Asaas',
  rotate: 'Trocar chave',
  verify: 'Verificar conexão',
  revoke: 'Desconectar Asaas',
}
type Action = keyof typeof actions
function Edit({
  data,
  action,
  close,
  done,
}: {
  data: ReceiverState
  action: Action
  close: () => void
  done: () => void
}) {
  const form = useForm('receiver/' + action, done, 'POST', {
    mode: data.mode,
    version: data.version,
  })
  const credentials = action === 'connect' || action === 'rotate'
  return (
    <Modal
      title={actions[action]}
      subtitle={(data.mode === 'sandbox' ? 'Sandbox' : 'Produção') + ' · Conta do consultório'}
      close={close}
      pending={form.pending}
    >
      <form noValidate onSubmit={form.submit} autoComplete="off">
        {credentials ? (
          <>
            <p>
              Use uma chave dedicada da conta recebedora. Permita leitura da conta para validar a
              identidade. Não conceda saques, transferências nem pagamento de contas.
            </p>
            {form.field('document', 'CPF ou CNPJ do titular no Asaas', {
              autoComplete: 'off',
              placeholder: 'Ex. 12.ABC.345/01DE-35',
            })}
            {form.field('key', 'Chave de API dedicada', {
              type: 'password',
              autoComplete: 'new-password',
            })}
            <label className="check">
              <input type="checkbox" name="consent" value="dedicated" />
              Confirmo que esta conta pertence ao consultório e que conferi as permissões da chave.
            </label>
            {form.errors.consent && (
              <span className="error">Confirme a titularidade e as permissões.</span>
            )}
            <small>
              Após a primeira conexão, somente chaves novas da mesma conta serão aceitas. O
              documento é usado para verificar o titular.
            </small>
          </>
        ) : action === 'webhook' ? (
          <p>
            Receber atualizações de cobranças nesta conta? O Psique verificará o webhook reservado
            ao consultório. Em caso de falha, volte aqui para conciliar a configuração.
          </p>
        ) : action === 'revoke' ? (
          <p>
            O Psique apagará a credencial local e manterá o histórico. Revogue a chave também no
            Asaas. A conta continuará vinculada ao consultório.
          </p>
        ) : (
          <p>Conferir novamente a identidade da conta no Asaas com a chave armazenada?</p>
        )}
        <Feedback error={form.error} />
        <div className="actions">
          <button type="button" className="secondary" disabled={form.pending} onClick={close}>
            Voltar
          </button>
          <button className="primary" disabled={form.pending}>
            {form.pending ? 'Aguarde…' : actions[action]}
          </button>
        </div>
      </form>
    </Modal>
  )
}
export function Receiver({ simulation }: { simulation: boolean }) {
  const [revision, reload] = useState(0)
  const [action, set] = useState<Action>()
  const [notice, notify] = useState('')
  const { data, error } = useData<ReceiverState>('receiver', revision)
  if (!data) return <Load error={error} />
  const stored = data.state === 'connected' || data.state === 'review'
  function close() {
    set(undefined)
    reload((n) => n + 1)
  }
  function done() {
    notify(
      action === 'webhook'
        ? 'Webhook verificado.'
        : action === 'revoke'
          ? 'Acesso local removido. Revogue a chave no Asaas.'
          : action === 'rotate'
            ? 'Chave substituída. Revogue a chave anterior no Asaas.'
            : 'Conta verificada no Asaas.',
    )
    close()
  }
  const button = (key: Action, primary = false) => (
    <button
      className={primary ? 'primary' : 'secondary'}
      onClick={() => {
        notify('')
        set(key)
      }}
    >
      {primary && <Plug />}
      {actions[key]}
    </button>
  )
  return (
    <section className="card integration receiver">
      <div className="sectionTitle person">
        <span className="icon">
          <Wallet />
        </span>
        <div>
          <h2>Asaas</h2>
          <p>
            Recebimentos do consultório
            {data.mode ? ' · ' + (data.mode === 'sandbox' ? 'Sandbox' : 'Produção') : ''}
          </p>
        </div>
      </div>
      <div className="integrationBody">
        <div>
          <span className={'badge ' + (data.enabled && data.state === 'connected' ? '' : 'off')}>
            {!data.enabled ? 'Integração indisponível' : states[data.state]}
          </span>
          {data.suffix && (
            <p>
              Carteira final {data.suffix} · Última atualização em{' '}
              {new Date(data.checked!).toLocaleString('pt-BR')}
            </p>
          )}
        </div>
        {notice && (
          <p role="status" className="notice">
            {notice}
          </p>
        )}
        {simulation ? (
          <p>Cobranças de pacientes em simulação local.</p>
        ) : stored ? (
          <p>
            {data.automation === 'ready'
              ? 'Webhook verificado. Emita faturas em Cobranças.'
              : data.automation === 'setup'
                ? 'Configure o webhook para emitir faturas e acompanhar os recebimentos.'
                : 'Emissão indisponível. Confira a configuração do servidor e a conexão.'}
          </p>
        ) : (
          <p>
            Use sua própria conta Asaas. Se precisar, crie a conta diretamente no site do Asaas e
            gere uma chave de API para clientes, cobranças e webhooks.
          </p>
        )}
        <div className="actions">
          <a className="button secondary" href="/painel/cobrancas">
            {simulation ? 'Ver cobranças' : 'Ver lançamentos'}
          </a>
          {stored && button('revoke')}
          {data.enabled &&
            (stored ? (
              <>
                {data.automation === 'setup' && button('webhook')}
                {button('rotate')}
                {button('verify', true)}
              </>
            ) : (
              button('connect', true)
            ))}
        </div>
      </div>
      {action && <Edit data={data} action={action} close={close} done={done} />}
    </section>
  )
}
