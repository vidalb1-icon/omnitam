import type { ChoiceList, Field } from './description.ts'

export type Value = string | boolean | null
export type ValueError = 'required' | 'invalid' | 'too_many_decimals' | 'not_allowed'

// The same patterns are used in the database checks.
export const EMAIL = '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
export const WEB_ADDRESS = '^https?://[^[:space:]]+$'
const js = (pattern: string, flags = '') => new RegExp(pattern.replaceAll('[:space:]', '\\s'), flags)

/**
 * Turns input from a form, a default or the command line into the value to store.
 * Numbers stay text, so that large numbers and decimals are never rounded.
 */
export function parseValue(field: Field, lists: ChoiceList[], input: unknown): { value: Value } | { error: ValueError } {
  if (input === undefined || input === null || (typeof input === 'string' && input.trim() === '')) {
    return field.required ? { error: 'required' } : { value: null }
  }
  if (field.type === 'yes_no') {
    if (input === true || input === 'true') return { value: true }
    if (input === false || input === 'false') return { value: false }
    return { error: 'invalid' }
  }
  if (typeof input !== 'string' && typeof input !== 'number') return { error: 'invalid' }
  const text = String(input).trim()
  if (text.includes('\0')) return { error: 'invalid' }

  switch (field.type) {
    case 'text':
      return { value: text }
    case 'long_text':
      return { value: String(input) }
    case 'email':
      return js(EMAIL).test(text) ? { value: text } : { error: 'invalid' }
    case 'web_address':
      return js(WEB_ADDRESS, 'i').test(text) ? { value: text } : { error: 'invalid' }
    case 'whole_number': {
      if (!/^-?\d{1,19}$/.test(text)) return { error: 'invalid' }
      const n = BigInt(text)
      return BigInt.asIntN(64, n) === n ? { value: String(n) } : { error: 'invalid' }
    }
    case 'decimal': {
      const decimals = field.decimals ?? 0
      const match = /^-?(\d+)(?:\.(\d+))?$/.exec(text)
      if (!match || match[1]!.replace(/^0+/, '').length > 18 - decimals) return { error: 'invalid' }
      return (match[2] ?? '').replace(/0+$/, '').length > decimals ? { error: 'too_many_decimals' } : { value: text }
    }
    case 'date': {
      const date = /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00Z`) : new Date(NaN)
      return !isNaN(date.getTime()) && date.toISOString().startsWith(text) ? { value: text } : { error: 'invalid' }
    }
    case 'choice':
      return lists.find((l) => l.id === field.list)?.options.some((o) => o.code === text)
        ? { value: text }
        : { error: 'not_allowed' }
  }
}
