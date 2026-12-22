// Recebe o documento sem pontuação, com letras do CNPJ em maiúsculas.
export function validTaxId(value: string) {
  if (!/^(?:[0-9]{11}|[A-Z0-9]{12}[0-9]{2})$/.test(value)) return false
  const digits = Array.from(value, (char) => char.charCodeAt(0) - 48)
  if (![11, 14].includes(digits.length) || new Set(digits).size === 1) return false
  return [digits.length - 2, digits.length - 1].every((end) => {
    const sum = digits
      .slice(0, end)
      .reduce(
        (total, d, i) => total + d * (digits.length === 11 ? end + 1 - i : ((end - 1 - i) % 8) + 2),
        0,
      )
    const mod = sum % 11
    return digits[end] === (mod < 2 ? 0 : 11 - mod)
  })
}
