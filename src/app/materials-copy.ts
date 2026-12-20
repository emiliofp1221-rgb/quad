/* Words on Materials that specs assert. No Supabase import, so specs can load it.
   The copywriter owns these. */

/** Under "Writing for" in the recommender dialog, once, when the list has a UC
    campus (#102). UC asks for no letters (src/lib/uc-facts.ts). */
export const RECOMMENDER_UC_NO_LETTERS = 'UC campuses don’t take letters of recommendation.'

/** Body of the Recommenders empty state on Materials (#177). Names only what
    Quad stores (Asked, Agreed, Submitted). No promise of nudges or reminders:
    Quad sends none for recommenders. Each version is one whole string. */
export const RECOMMENDER_EMPTY_BODY = {
  student: 'Track who you’ve asked, who agreed, and who has submitted.',
  supportingAdult: 'Track who’s been asked, who agreed, and who has submitted.',
} as const

/** "Humanities brag sheet" stays as is; "Debate team" becomes "Debate team brag sheet".
    Never "brag sheet brag sheet". Empty name falls back to "brag sheet". (#147) */
export function bragSheetName(name: string): string {
  const n = name.trim()
  if (!n) return 'brag sheet'
  return /brag sheet$/i.test(n) ? n : `${n} brag sheet`
}

const forWhom = (recommender?: string | null) =>
  recommender?.trim() ? ` for ${recommender.trim()}` : ''

/** Accessible names for the brag-sheet controls on Materials (#147). Visible
    text stays as it is; each name begins with the visible word (WCAG 2.5.3)
    and names its card or sheet (WCAG 2.4.6). */
export const BRAG_CONTROL_NAMES = {
  /** Template card button. Visible "Start". */
  start: (templateName: string) => `Start ${bragSheetName(templateName)}`,
  /** Draft/submitted row link. Visible "Continue" or "View". */
  open: (verb: 'Continue' | 'View', title: string, recommender?: string | null) =>
    `${verb} ${bragSheetName(title)}${forWhom(recommender)}`,
  /** Draft row trash icon. */
  deleteSheet: (title: string, recommender?: string | null) =>
    `Delete ${bragSheetName(title)}${forWhom(recommender)}`,
  /** Custom format card icons. */
  editFormat: (formatName: string) => `Edit format, ${formatName.trim() || 'untitled'}`,
  deleteFormat: (formatName: string) => `Delete format, ${formatName.trim() || 'untitled'}`,
}

/** Under "Brag sheets" on Materials (#185). Neutral: the vault is the student's,
    and an adult reads this too. */
export const BRAG_SHEETS_BLURB =
  'A short reflection your recommender turns into a specific letter. Fill one out, come back to it anytime, then submit to save a PDF in the vault.'

/** Delete-confirm message for a brag sheet on Materials (#185). */
export const BRAG_DELETE_SHEET_MESSAGE =
  'This removes the brag sheet and its answers. Any PDF already saved in the vault stays.'

/** Submitted banner on a brag sheet (#185). "document vault" is the link text
    when the viewer can see the vault, plain text otherwise. The ending is a
    whole sentence: only a viewer who can edit Planner & Materials can reopen. */
export const BRAG_SUBMITTED_BANNER = {
  before: 'A PDF is saved in the ',
  vault: 'document vault',
  after: '. ',
  endingViewer: 'You can download it again.',
  endingEditor: 'You can download it again or reopen to make edits.',
} as const

export const bragBannerEnding = (canEditPlanning: boolean) =>
  canEditPlanning ? BRAG_SUBMITTED_BANNER.endingEditor : BRAG_SUBMITTED_BANNER.endingViewer
