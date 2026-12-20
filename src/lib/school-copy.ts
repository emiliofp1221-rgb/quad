/**
 * Words on the Schools list and the School page that screen readers need in
 * the DOM, not only in a data-tip tooltip (#86). No Supabase import, so specs
 * can load it.
 */

/** Labels for the figures on an Add-school search result. Also the tooltip text. */
export const SCHOOL_RESULT_STAT_LABELS = {
  acceptance: 'Acceptance rate',
  sat: 'SAT mid-50%',
} as const

/** Accessible name of the button that opens a requirement for editing. */
export const editRequirementLabel = (title: string) => `Edit ${title}`

/** Tooltip on that button (visual only; the accessible name comes from editRequirementLabel). */
export const EDIT_REQUIREMENT_TIP = 'Edit this requirement'

/** Hint under "No catalog match for “<q>”." in the Add and Suggest dialogs (#143). Same in both modes. */
export const SCHOOL_NO_MATCH_HINT = 'Try the school’s full name, like “California State University Long Beach”.'

/** Suggest a school, pick first and then send (#184). The school's name after
    `send` is data, added in a visually hidden span so the button's accessible
    name is "Suggest <school>". */
export const SUGGEST_COPY = {
  noteLabel: 'Why this school? (optional)',
  change: 'Change',
  send: 'Suggest',
} as const
