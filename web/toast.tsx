import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { CircleCheck, Info, X } from 'lucide-react'

type Tone = 'success' | 'info'
type Notify = (text: string, tone?: Tone) => void
const ToastContext = createContext<Notify | null>(null)

export function useToast() {
  const notify = useContext(ToastContext)
  if (!notify) throw new Error('ToastProvider ausente.')
  return notify
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ text: string; tone: Tone; id: number }>()
  const [hover, setHover] = useState(false)
  const [focus, setFocus] = useState(false)
  const notify = useCallback<Notify>((text, tone = 'success') => {
    setToast((last) => ({ text, tone, id: (last?.id ?? 0) + 1 }))
  }, [])
  const dismiss = useCallback(() => {
    setToast(undefined)
    setHover(false)
    setFocus(false)
  }, [])
  useEffect(() => {
    if (!toast || hover || focus) return
    const timer = window.setTimeout(dismiss, 4000)
    return () => window.clearTimeout(timer)
  }, [toast, hover, focus, dismiss])
  const Icon = toast?.tone === 'info' ? Info : CircleCheck
  return (
    <ToastContext.Provider value={notify}>
      {children}
      <div
        className="toast"
        onPointerEnter={(event) => setHover(event.pointerType === 'mouse')}
        onPointerLeave={() => setHover(false)}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
      >
        {toast && <Icon aria-hidden="true" size={21} />}
        <div role="status" aria-atomic="true">
          {toast && <span key={toast.id}>{toast.text}</span>}
        </div>
        {toast && (
          <button type="button" aria-label="Fechar notificação" onClick={dismiss}>
            <X size={17} aria-hidden="true" />
          </button>
        )}
      </div>
    </ToastContext.Provider>
  )
}
