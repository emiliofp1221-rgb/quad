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
