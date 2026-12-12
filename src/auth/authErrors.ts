import { isAuthError, isAuthRetryableFetchError } from '@supabase/supabase-js'

/**
 * What the sign-in / sign-up banner says. Every message says what happened and
 * what to do next. Quad has no password-reset flow, so nothing here offers one.
 */
export const AUTH_MESSAGES = {
  network: 'We couldn’t reach Quad. Check your connection and try again.',
  invalidCredentials: 'That email and password don’t match. Check them and try again.',
  alreadyRegistered: 'There’s already an account with that email. Sign in instead.',
  generic: 'We couldn’t do that right now. Wait a moment and try again.',
  /** Sign-up without the 13+ box ticked, by email or by Google. */
  ageRequired: 'Please confirm you are 13 or older to continue.',
} as const

/**
 * Turn any error from Supabase auth (or fetch) into one of AUTH_MESSAGES.
 * The raw message is never returned, so backend wording never reaches the UI.
 */
export function friendlyAuthError(err: unknown): string {
  // No response at all (offline, blocked, DNS). auth-js also uses this class for
  // 5xx replies, but those reached Quad, so they get the generic line instead.
  if (isAuthRetryableFetchError(err) && !err.status) return AUTH_MESSAGES.network
  if (err instanceof TypeError && /fetch|network/i.test(err.message)) return AUTH_MESSAGES.network

  if (isAuthError(err)) {
    if (err.code === 'invalid_credentials') return AUTH_MESSAGES.invalidCredentials
    // The same fact the backend already reports for this email, in Quad's words.
    if (err.code === 'user_already_exists' || err.code === 'email_exists') {
      return AUTH_MESSAGES.alreadyRegistered
    }
  }
  return AUTH_MESSAGES.generic
}
