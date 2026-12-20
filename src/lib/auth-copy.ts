/** Words on the sign-in, sign-up and onboarding screens (#11). No Supabase import, so specs can load it. */

/** Shown under the password field on sign-up, and read with it by screen readers. */
export const PASSWORD_HINT = 'At least 8 characters.'

/** The browser tab title when no screen sets its own. Same as index.html. */
export const DEFAULT_TITLE = 'Quad — Apply together'

/** Toast on onboarding when "Create workspace" fails (the owned-workspace check or the create itself). */
export const WORKSPACE_CREATE_FAILED = 'We couldn’t create your workspace. Check your connection and try again.'

/**
 * Counselor onboarding step 1: the optional name on each student invite link (#78).
 * The name is the invite's label, which only the counselor who made it sees.
 */
export const COUNSELOR_INVITE_NAME = {
  label: 'Who is this link for? (optional)',
  hint: 'A first name or initials is enough. Only you see this.',
  /** The chip on a link with no name. */
  fallback: 'Student',
  copyLink: 'Copy link',
  copyLinkFor: (name: string) => `Copy link for ${name}`,
} as const

/**
 * Student onboarding step 1: the grade select (#87). Nothing is pre-selected;
 * each option names the grade and the class year it maps to.
 */
export const GRADE_COPY = {
  label: 'What grade are you in?',
  placeholder: 'Choose your grade',
  option: (grade: number, classYear: number) => `${grade}th grade · Class of ${classYear}`,
  error: 'Choose your grade so we can set your deadlines.',
} as const

/** Browser tab titles for the auth and onboarding screens. */
export const PAGE_TITLES = {
  login: 'Sign in · Quad',
  signup: 'Create your account · Quad',
  onboarding: 'Welcome · Quad',
  classYear: 'Your grade · Quad',
} as const

/**
 * The one-question step a student sees after joining from a counselor invite
 * (#170), when their workspace has no class year yet. The field itself is
 * GRADE_COPY, the same as self-signup.
 */
export const CLASS_YEAR_STEP = {
  heading: 'One last question',
  sub: 'We use your grade to set your deadlines. Your counselor sees your class year on their list.',
  submit: 'Continue to Quad',
  saving: 'Saving…',
  saveFailed: 'We couldn’t save your grade. Check your connection and try again.',
  /** The way out on a shared computer: "Signed in as <email>. Sign out". */
  signedInAs: 'Signed in as',
  signOut: 'Sign out',
} as const
