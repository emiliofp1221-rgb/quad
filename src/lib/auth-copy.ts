/** Words on the sign-in, sign-up and onboarding screens (#11). No Supabase import, so specs can load it. */

/** Shown under the password field on sign-up, and read with it by screen readers. */
export const PASSWORD_HINT = 'At least 8 characters.'

/** The browser tab title when no screen sets its own. Same as index.html. */
export const DEFAULT_TITLE = 'Quad — Apply together'

/** Toast on onboarding when "Create workspace" fails (the owned-workspace check or the create itself). */
export const WORKSPACE_CREATE_FAILED = 'We couldn’t create your workspace. Check your connection and try again.'

/** Browser tab titles for the auth and onboarding screens. */
export const PAGE_TITLES = {
  login: 'Sign in · Quad',
  signup: 'Create your account · Quad',
  onboarding: 'Welcome · Quad',
} as const
