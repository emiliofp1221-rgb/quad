import type { Essay } from './types'

/**
 * Essay type names, as the New essay / Essay info dialog's Type options show
 * them. No Supabase import, so specs can load it.
 */
export const ESSAY_KIND_LABELS: Record<Exclude<Essay['kind'], 'activity'>, string> = {
  personal: 'Personal statement',
  supplement: 'Supplement',
  scholarship: 'Scholarship',
  other: 'Other',
}

/**
 * The Title the empty Essays page's "Start your personal statement" opener
 * prefills (#168). Same words as the Type option, never a second spelling.
 */
export const PERSONAL_STATEMENT_TITLE = ESSAY_KIND_LABELS.personal
