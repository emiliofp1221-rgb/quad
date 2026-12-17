/**
 * Parsing and display for whole-dollar money fields (work item #74).
 *
 * The field shows a "$" prefix of its own, so these functions deal only in the
 * figure. No Supabase import, so a spec can load this module directly.
 */

/** Most digits a figure may have before the decimal point. */
export const MONEY_MAX_DIGITS = 12

/**
 * Is `text` something the field accepts as typed? Digits, with optional
 * thousands commas, spaces, a leading "$", and up to two decimals. Anything
 * else (letters, a minus, a second ".") is refused, so it never reaches a save.
 */
export function acceptMoneyText(text: string): boolean {
  const bare = text.replace(/[\s,]/g, '').replace(/^\$/, '')
  const m = /^(\d*)(\.\d{0,2})?$/.exec(bare)
  return !!m && m[1].length <= MONEY_MAX_DIGITS
}

/**
 * The value to save for accepted `text`: null when it is empty, the number
 * typed when it has digits, and undefined (save nothing) when it has none yet,
 * such as a lone "$" or ".". Never NaN.
 */
export function parseMoneyText(text: string): number | null | undefined {
  if (!acceptMoneyText(text)) return undefined
  if (text.trim() === '') return null
  const bare = text.replace(/[\s,$]/g, '')
  if (!/\d/.test(bare)) return undefined
  const n = Number(bare)
  return Number.isFinite(n) ? n : undefined
}

/** The figure as the field shows it at rest: 57000 → "57,000". Empty for null. */
export function formatMoneyField(n: number | null | undefined): string {
  if (n == null) return ''
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 })
}
