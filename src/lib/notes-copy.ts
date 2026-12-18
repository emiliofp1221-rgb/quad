/**
 * Words on the Notes page that specs assert. No Supabase import, so a spec can
 * load this module directly.
 */
export const NOTES_COPY = {
  /** Accessible name of a checklist row's text input; n counts from 1. */
  checklistItemLabel: (n: number) => `Checklist item ${n}`,
} as const
