/**
 * The shared login() helper used by the backend specs (bug #46).
 *
 * The local auth server sometimes holds the password grant for 15s or more.
 * The helper must wait long enough to ride that out, and when it still times
 * out it must say whether that was an auth stall (still on /login, Sign in
 * busy, no error) or a real sign-in failure. It must never turn a real failure
 * into a pass, and never click Sign in twice.
 *
 * The token request is stubbed with page.route, so no backend is needed.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { AUTH_MESSAGES } from '../src/auth/authErrors'
import { login, LOGIN_TIMEOUT_MS } from './support/login'

const EMAIL = 'helper-student@quadtest.dev'
const PASSWORD = 'quadtest123'

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** Counts password-grant requests, so a test can prove there was only one click. */
function countTokenRequests(page: Page) {
  const seen = { n: 0 }
  page.on('request', (req) => {
    if (req.url().includes('/auth/v1/token')) seen.n += 1
  })
  return seen
}

async function failureOf(p: Promise<unknown>): Promise<string> {
  try {
    await p
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
  throw new Error('expected login() to fail, but it passed')
}

test('waits 45s by default, inside the test timeout', () => {
  expect(LOGIN_TIMEOUT_MS).toBe(45_000)
  expect(LOGIN_TIMEOUT_MS).toBeLessThan(test.info().timeout)
})

test('a token request that never answers fails as an auth stall, with the role and seconds, after one click', async ({
  page,
}) => {
  const tokens = countTokenRequests(page)
  // Never fulfilled: the password grant stays pending, like the real stall.
  await page.route('**/auth/v1/token**', () => {})

  const msg = await failureOf(login(page, { email: EMAIL, password: PASSWORD, role: 'student', timeoutMs: 3_000 }))

  expect(msg).toContain('auth stall')
  expect(msg).toContain('student')
  expect(msg).toMatch(/\b3s\b/)
  expect(msg).not.toContain(EMAIL)
  expect(new URL(page.url()).pathname).toBe('/login')
  expect(tokens.n).toBe(1)
})

test('a rejected sign-in (400) fails with the app error, not as a stall, without waiting out the timeout', async ({
  page,
}) => {
  const tokens = countTokenRequests(page)
  // The local auth server's real reply to a wrong password.
  await page.route('**/auth/v1/token**', (route) =>
    json(
      route,
      {
        code: 400,
        error: 'invalid_grant',
        error_code: 'invalid_credentials',
        msg: 'Invalid login credentials',
        error_description: 'Invalid login credentials',
      },
      400,
    ),
  )

  const started = Date.now()
  const msg = await failureOf(login(page, { email: EMAIL, password: PASSWORD, role: 'student' }))

  expect(msg).not.toContain('stall')
  expect(msg).toContain(AUTH_MESSAGES.invalidCredentials)
  expect(msg).toContain('student')
  expect(msg).not.toContain(EMAIL)
  expect(Date.now() - started).toBeLessThan(20_000)
  expect(tokens.n).toBe(1)
})

test('timing out somewhere other than /login is reported with where it ended, not as a stall', async ({ page }) => {
  // The grant stays pending, but the page has moved off /login, so it is not
  // the "still on /login, Sign in busy" stall. The message says where it ended.
  await page.route('**/auth/v1/token**', () => {})
  const tokenSent = page.waitForRequest('**/auth/v1/token**')

  const attempt = failureOf(login(page, { email: EMAIL, password: PASSWORD, role: 'editor', timeoutMs: 3_000 }))
  await tokenSent
  await page.evaluate(() => history.pushState({}, '', '/elsewhere'))
  const msg = await attempt

  expect(msg).not.toContain('stall')
  expect(msg).toContain('editor')
  expect(msg).toContain('ended on /elsewhere')
})
