/**
 * Shared sign-in for the backend specs (bug #46).
 *
 * The local auth server the engine runs sometimes holds the password grant for
 * 15s or more. A bare waitForURL timeout made that look like an app failure, so
 * this helper waits longer and, when it still fails, says which it was:
 *
 * - an auth stall: still on /login, Sign in busy (disabled), no error shown;
 * - a real failure: the app showed an error, or the page went somewhere else.
 *
 * It clicks Sign in once and never retries, so a real sign-in failure can never
 * become a pass. Messages name the account's role, never its email.
 */
import type { Page } from '@playwright/test'

/** How long to wait to leave /login. Must stay under the 60s test timeout. */
export const LOGIN_TIMEOUT_MS = 45_000

const POLL_MS = 250

export type LoginOptions = {
  email: string
  password: string
  /** Who this account plays in the spec ("student", "editor"…), used in failure messages. */
  role: string
  /** Only for the helper's own spec; backend specs use the default. */
  timeoutMs?: number
}

const signedIn = (page: Page) => new URL(page.url()).pathname.startsWith('/app')

export async function login(page: Page, { email, password, role, timeoutMs = LOGIN_TIMEOUT_MS }: LoginOptions) {
  await page.goto('/login')
  const form = page.locator('form.auth-form')
  await form.getByPlaceholder('you@example.com').fill(email)
  await form.getByLabel('Password', { exact: true }).fill(password)
  await form.getByRole('button', { name: 'Sign in' }).click()

  // The app's own error region; it is always mounted and empty until an error lands.
  const alert = form.locator('[role="alert"]')
  // Busy is read from behaviour (the submit button is disabled while the
  // request is pending), not from the busy label's words.
  const submit = form.locator('button[type="submit"]')

  const started = Date.now()
  for (;;) {
    if (signedIn(page)) return
    const shown = (await alert.textContent().catch(() => null))?.trim()
    if (shown) throw new Error(`login(${role}): sign-in failed; the app showed: "${shown}"`)
    if (Date.now() - started >= timeoutMs) break
    await page.waitForTimeout(POLL_MS)
  }

  const secs = Math.round((Date.now() - started) / 1000)
  const path = new URL(page.url()).pathname
  const busy = path === '/login' && (await submit.isDisabled().catch(() => false))
  if (busy) {
    throw new Error(
      `login(${role}): auth stall: the password grant was still pending after ${secs}s ` +
        `(still on /login, Sign in busy, no error). This is the local auth server, not the app; see bug #46.`,
    )
  }
  throw new Error(
    `login(${role}): did not reach /app within ${secs}s; ended on ${path} with no error shown.`,
  )
}
