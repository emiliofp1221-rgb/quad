/**
 * Screen-reader names for the controls in each Aid & costs scholarship row
 * (work item #81). The copywriter owns these words; one edit here changes
 * every row. Each name carries the scholarship's own name, so a list of
 * links, buttons or form fields tells the rows apart.
 */
export const SCHOLARSHIP_ROW_NAMES = {
  status: (name: string) => `Status for ${name}`,
  link: (name: string) => `Open ${name} website (opens in a new tab)`,
  remove: (name: string) => `Delete ${name}`,
} as const

/**
 * Screen-reader names for the controls in each Aid & costs cost row (work item
 * #157). The App fee and net price inputs had no name at all, so a screen
 * reader heard an unnamed spin button in every row. Each name carries the
 * school's name, because at phone widths the School column may be the only
 * thing on screen that says which row this is.
 */
export const COST_ROW_NAMES = {
  appFee: (school: string) => `Application fee for ${school}`,
  waived: (school: string) => `Fee waived for ${school}`,
  netPrice: (school: string) => `Net price estimate for ${school}`,
} as const

/**
 * The owner's prompt under the Aid costs table when the list has a school with
 * two published rates and no home state is set. The link opens Settings on the
 * Workspace tab with focus on Home state (#95).
 */
export const HOME_STATE_PROMPT = {
  link: 'Say where you live',
} as const
