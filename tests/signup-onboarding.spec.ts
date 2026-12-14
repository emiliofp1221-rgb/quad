/**
 * Sign-up → onboarding hand-off (work item #19).
 *
 * The backend journeys (e2e, notes, essay-*) sign up for real and then click the
 * onboarding "Student" button. When the local Supabase is unreachable they time
 * out there, because sign-up shows "We couldn't reach Quad" and never leaves
 * /signup. This spec pins the app's own behaviour with Supabase stubbed in the
 * browser, so it runs with or without a backend: a successful sign-up must land
 * on /onboarding with the role choice, with no reload and no second sign-in.
 */
import { test, expect, type Page, type Route } from '@playwright/test'

const USER_ID = '00000000-0000-4000-8000-000000000019'
const EMAIL = 'handoff@quadtest.dev'

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

/** Stubs auth + REST. Returns the list of sign-up request bodies seen. */
async function stubBackend(page: Page) {
  const signups: unknown[] = []
  const user = {
    id: USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    email: EMAIL,
    app_metadata: { provider: 'email' },
    user_metadata: { name: 'Hana Handoff' },
    created_at: new Date().toISOString(),
  }
  const profile = {
    id: USER_ID,
    name: 'Hana Handoff',
    email: EMAIL,
    role_hint: null,
    onboarded: false,
  }

  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/auth/v1/signup')) {
      signups.push(route.request().postDataJSON())
      // Email confirmation off (the local Supabase default): sign-up returns a session.
      return json(route, {
        access_token: 'stub-access-token',
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        refresh_token: 'stub-refresh-token',
        user,
      })
    }
    if (url.includes('/auth/v1/user')) return json(route, user)
    return json(route, {})
  })

  await page.route('**/rest/v1/**', (route) => {
    const req = route.request()
    const url = req.url()
    const single = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    // An email sign-up with the box ticked is recorded as 13+ (#13).
    if (url.includes('/rest/v1/rpc/age_confirmed')) return json(route, true)
    if (url.includes('/rest/v1/profiles')) {
      if (req.method() !== 'GET') return route.fulfill({ status: 204, body: '' })
      return json(route, single ? profile : [profile])
    }
    // No workspaces, memberships or entitlements yet for a brand-new account.
    if (single) return route.fulfill({ status: 406, contentType: 'application/json', body: '{}' })
    return json(route, [])
  })

  return signups
}

async function fillSignup(page: Page, ageOk: boolean) {
  await page.getByPlaceholder('Jordan Rivera').fill('Hana Handoff')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  if (ageOk) await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Create account' }).click()
}

test('signup lands on /onboarding with the role choice, no reload or second sign-in', async ({ page }) => {
  const signups = await stubBackend(page)
  await page.goto('/signup')
  // A full reload would wipe this; a client-side hand-off keeps it.
  await page.evaluate(() => { (window as unknown as { __handoffMarker?: number }).__handoffMarker = 1 })
  await fillSignup(page, true)

  await expect(page).toHaveURL(/\/onboarding$/)
  await expect(page.locator('.auth-error')).toHaveCount(0)
  expect(signups).toHaveLength(1)
  expect(await page.evaluate(() => (window as unknown as { __handoffMarker?: number }).__handoffMarker)).toBe(1)

  await page.getByRole('button', { name: /Student/ }).first().click()
  await expect(page.getByRole('button', { name: 'Create workspace' })).toBeVisible()
})

test('signup without the 13+ box ticked never calls sign-up', async ({ page }) => {
  const signups = await stubBackend(page)
  await page.goto('/signup')
  const ageBox = page.getByRole('checkbox')

  // Layer 1: the browser's own form validation. The unticked 13+ box is invalid,
  // so pressing "Create account" never submits the form.
  await fillSignup(page, false)
  expect(await ageBox.evaluate((el) => (el as HTMLInputElement).validity.valueMissing)).toBe(true)
  await expect(page).toHaveURL(/\/signup/)

  // Layer 2: the app's own gate in submit(), for browsers or scripts that skip
  // native validation. Turn validation off and submit again: the app must stop
  // the sign-up and say why. With the gate gone the stubbed sign-up succeeds,
  // no error shows and the page leaves /signup, so this fails.
  await page.locator('form').evaluate((f) => { (f as HTMLFormElement).noValidate = true })
  await page.getByRole('button', { name: 'Create account' }).click()
  // #51: the reason shows under the age box, which gets focus.
  await expect(page.locator('form .field-error')).toBeVisible()
  await expect(ageBox).toBeFocused()
  await expect(page).toHaveURL(/\/signup/)

  // Give any sign-up request time to reach the stub before checking none came.
  await page.waitForTimeout(500)
  expect(signups).toHaveLength(0)
})
