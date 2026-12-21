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

/** Schools subtitle once the list has schools (#185). A supporting adult reads
    it in the third person; "come from the school" because after a name,
    "theirs" would read as the student's facts. Whole strings, no JSX ternary
    mid-sentence. ownerName is the owner's first name, or null. */
export const SCHOOLS_SUBTITLE = {
  student: 'The order is yours. The facts beside each school are theirs.',
  supportingAdult: (ownerName: string | null) =>
    `The order is ${ownerName ?? 'this student'}’s. The facts beside each school come from the school.`,
} as const

export const schoolsSubtitle = (isSupportingAdult: boolean, ownerName: string | null) =>
  isSupportingAdult ? SCHOOLS_SUBTITLE.supportingAdult(ownerName) : SCHOOLS_SUBTITLE.student

/** First whitespace-separated word of a name, upper-cased; null when there is none. */
export function firstNameUpper(name: string | null | undefined): string | null {
  const first = name?.trim().split(/\s+/)[0]
  return first ? first.toUpperCase() : null
}

/** Caps line beside "Suggested for the list" (#185). Follows `editable`: only an
    editor can press Add it / Pass, so only an editor is told "you". */
export const SUGGESTIONS_HEADER = {
  editor: 'NOTHING IS ADDED UNTIL YOU ACCEPT',
  viewer: (ownerName: string | null | undefined) =>
    `NOTHING IS ADDED UNTIL ${firstNameUpper(ownerName) ?? 'THE STUDENT'} ACCEPTS`,
} as const

export const suggestionsHeader = (editable: boolean, ownerName: string | null | undefined) =>
  editable ? SUGGESTIONS_HEADER.editor : SUGGESTIONS_HEADER.viewer(ownerName)

/** Suggest a school, pick first and then send (#184). The school's name after
    `send` is data, added in a visually hidden span so the button's accessible
    name is "Suggest <school>". */
export const SUGGEST_COPY = {
  noteLabel: 'Why this school? (optional)',
  change: 'Change',
  send: 'Suggest',
} as const
