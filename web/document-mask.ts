export const formatCpf = (value = '') =>
  value
    .replace(/\D/g, '')
    .slice(0, 11)
    .replace(/^(\d{3})(\d)/, '$1.$2')
    .replace(/^(\d{3}\.\d{3})(\d)/, '$1.$2')
    .replace(/(\d{3})(\d{1,2})$/, '$1-$2')

export function formatCnpj(value: string) {
  const raw = value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase()
  const base = raw.slice(0, 12)
  const digits = raw.slice(12).replace(/\D/g, '').slice(0, 2)
  return (
    [base.slice(0, 2), base.slice(2, 5), base.slice(5, 8)].filter(Boolean).join('.') +
    (base.length > 8 ? '/' + base.slice(8) : '') +
    (digits ? '-' + digits : '')
  )
}

export function maskDocument(
  input: HTMLInputElement,
  event: Event,
  format: (value: string) => string = formatCpf,
) {
  const formatted = format(input.value)
  if (input.value === formatted) return
  const prefix = input.value.slice(0, input.selectionStart ?? input.value.length)
  let caret = format(prefix).length
  if (
    event instanceof InputEvent &&
    event.inputType === 'deleteContentForward' &&
    /[./-]/.test(formatted[caret] ?? '')
  )
    caret++
  input.value = formatted
  input.setSelectionRange(caret, caret)
}
