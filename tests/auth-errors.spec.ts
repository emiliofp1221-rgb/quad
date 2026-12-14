/**
 * Sign-in / sign-up error copy (work item #3).
 *
 * AuthForm (src/auth/AuthPage.tsx) is shared by /login, /signup and both invite
 * join pages, so every case runs through AuthForm on /login or /signup. The
 * Supabase auth endpoints are stubbed with page.route, so no account is created
 * and no backend is needed: each test decides exactly what the backend "says".
 */
import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { friendlyAuthError, AUTH_MESSAGES } from '../src/auth/authErrors'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const RAW = 'ZZ_RAW_BACKEND_DETAIL_do_not_show'

function stubAuth(page: Page, path: 'token' | 'signup', status: number, body: object) {
  return page.route(`**/auth/v1/${path}**`, (route) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }),
  )
}

async function fillLogin(page: Page) {
  await page.getByPlaceholder('you@example.com').fill('someone@quadtest.dev')
  await page.getByLabel('Password', { exact: true }).fill('wrongpassword')
  await page.getByRole('button', { name: 'Sign in' }).click()
}

async function fillSignup(page: Page, ageOk = true) {
  await page.getByPlaceholder('Jordan Rivera').fill('Test Student')
  await page.getByPlaceholder('you@example.com').fill('taken@quadtest.dev')
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  if (ageOk) await page.getByRole('checkbox').check()
}

test('login: unreachable backend shows the network message, never "Failed to fetch"', async ({ page }) => {
  await page.route('**/auth/v1/token**', (route) => route.abort('internetdisconnected'))
  await page.goto('/login')
  await fillLogin(page)
  const banner = page.locator('.auth-error')
  await expect(banner).toHaveText(AUTH_MESSAGES.network)
  await expect(banner).toContainText(/couldn.t reach Quad/i)
  await expect(banner).toContainText(/connection/i)
  await expect(page.locator('body')).not.toContainText('Failed to fetch')
})

test('login: wrong email/password shows the mismatch message, with no reset promise', async ({ page }) => {
  await stubAuth(page, 'token', 400, {
    code: 'invalid_credentials',
    error_code: 'invalid_credentials',
    msg: 'Invalid login credentials',
  })
  await page.goto('/login')
  await fillLogin(page)
  const banner = page.locator('.auth-error')
  await expect(banner).toHaveText(AUTH_MESSAGES.invalidCredentials)
  await expect(banner).toContainText(/don.t match/i)
  await expect(banner).toContainText(/try again/i)
  await expect(banner).not.toContainText(/reset/i)
  await expect(page.locator('body')).not.toContainText('Invalid login credentials')
})

test('signup: an already-registered email suggests signing in', async ({ page }) => {
  await stubAuth(page, 'signup', 422, {
    code: 'user_already_exists',
    error_code: 'user_already_exists',
    msg: 'User already registered',
  })
  await page.goto('/signup')
  await fillSignup(page)
  await page.getByRole('button', { name: 'Create account' }).click()
  const banner = page.locator('.auth-error')
  await expect(banner).toHaveText(AUTH_MESSAGES.alreadyRegistered)
  await expect(banner).toContainText(/sign in/i)
  await expect(page.locator('body')).not.toContainText('User already registered')
})

test('signup and login: an unknown backend error shows the generic line, never the raw text', async ({ page }) => {
  await stubAuth(page, 'signup', 500, { code: 'unexpected_failure', msg: RAW })
  // 500 goes through auth-js's retryable-fetch path; 400 with an unknown code
  // goes through its API-error path. Neither may leak RAW.
  await stubAuth(page, 'token', 400, { code: 'some_new_code', error_code: 'some_new_code', msg: RAW })

  await page.goto('/signup')
  await fillSignup(page)
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.locator('.auth-error')).toHaveText(AUTH_MESSAGES.generic)
  await expect(page.locator('body')).not.toContainText(RAW)

  await page.goto('/login')
  await fillLogin(page)
  await expect(page.locator('.auth-error')).toHaveText(AUTH_MESSAGES.generic)
  await expect(page.locator('body')).not.toContainText(RAW)
})

test('signup: the 13+ age message is unchanged when the box is unchecked', async ({ page }) => {
  await page.goto('/signup')
  await fillSignup(page, false)
  // The browser's own `required` check stops a normal submit, so submit the
  // form directly to reach AuthForm's own gate, as before this change.
  await page.locator('form').evaluate((f: HTMLFormElement) =>
    f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  )
  // #51: shown under the age box, which gets focus; the top banner stays empty.
  await expect(page.locator('form .field-error')).toHaveText(AUTH_MESSAGES.ageRequired)
  await expect(page.getByRole('checkbox')).toBeFocused()
  await expect(page.locator('.auth-error')).toHaveCount(0)
})

test('the mapper never passes a raw message through (covers Google too)', () => {
  // Plain errors, non-errors and unknown auth errors all become the generic line.
  expect(friendlyAuthError(new Error(RAW))).toBe(AUTH_MESSAGES.generic)
  expect(friendlyAuthError(RAW)).toBe(AUTH_MESSAGES.generic)
  expect(friendlyAuthError(undefined)).toBe(AUTH_MESSAGES.generic)
  expect(friendlyAuthError(new TypeError('Failed to fetch'))).toBe(AUTH_MESSAGES.network)
  for (const m of Object.values(AUTH_MESSAGES)) expect(m).not.toMatch(/reset/i)

  // AuthForm routes every backend error (email and Google) through the mapper,
  // and the invite join pages render that same AuthForm.
  const authPage = readFileSync(resolve(root, 'src/auth/AuthPage.tsx'), 'utf8')
  expect(authPage).not.toMatch(/setError\(\s*(err|error)\.message/)
  expect(authPage.match(/setError\(friendlyAuthError\(/g)?.length).toBe(2)
  for (const f of ['src/auth/JoinPage.tsx', 'src/auth/CounselorJoinPage.tsx']) {
    expect(readFileSync(resolve(root, f), 'utf8')).toMatch(/<AuthForm\b/)
  }
})
