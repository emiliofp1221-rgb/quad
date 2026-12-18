/* Common App character limits for activity and honor entries, and the note a
 * Profile row shows when a saved field is over one (item #98).
 *
 * Saving an over-limit entry stays allowed (students often write long first
 * and trim later), so the Profile list must say which field is over and by
 * how much. Lengths are counted the same way as the dialog's counters.
 *
 * Pure module with no Supabase import, so specs can load it. The copywriter
 * owns the words. */

export const CA_LIMITS = { title: 50, organization: 100, description: 150 } as const

export type LimitedField = keyof typeof CA_LIMITS

type EntryLike = {
  kind: 'activity' | 'honor' | string
  title?: string | null
  organization?: string | null
  description?: string | null
}

const ORDER: LimitedField[] = ['title', 'organization', 'description']

/** Every field over its limit, in row order, with how many characters over. */
export function overLimitFields(entry: EntryLike): { field: LimitedField; over: number }[] {
  const out: { field: LimitedField; over: number }[] = []
  for (const field of ORDER) {
    const v = entry[field]
    const len = typeof v === 'string' ? v.length : 0
    if (len > CA_LIMITS[field]) out.push({ field, over: len - CA_LIMITS[field] })
  }
  return out
}

export const ENTRY_OVER_LIMIT = {
  /** Field names match the entry dialog's labels. */
  fields: {
    title: { activity: 'Position / role', honor: 'Honor title' },
    organization: 'Organization',
    description: 'Description',
  },
  note: (field: LimitedField, over: number, kind: 'activity' | 'honor') => {
    const name = field === 'title' ? ENTRY_OVER_LIMIT.fields.title[kind] : ENTRY_OVER_LIMIT.fields[field]
    return `${name}: ${over} ${over === 1 ? 'character' : 'characters'} over the Common App limit`
  },
}
