/**
 * #24: on sign-up, "Continue with Google" is never dimmed by the 13+ age gate.
 *
 * Pressed with the age box unticked, it stays on the page, shows the age error
 * in its own announced slot under the box (#51; the top banner stays empty),
 * and moves focus to the checkbox, which is marked invalid and described by it. Ticking clears that error. Ticked, it
 * starts Google sign-in. /login is unchanged. The same form is shared by the
 * student and counselor invite pages, so they are checked too.
 *
 * Supabase is stubbed with page.route: the Google redirect is the browser
 * navigating to /auth/v1/authorize, which the spec counts and answers itself.
 */
import { test, expect, type Page } from '@playwright/test'
import { AUTH_MESSAGES } from '../src/auth/authErrors'

const AGE_ERROR = AUTH_MESSAGES.ageRequired
const GOOGLE = { name: 'Continue with Google' }

/** Count requests that would leave for Google, and answer them with a blank page. */
async function countGoogleRedirects(page: Page) {
  const hits: string[] = []
  await page.route('**/auth/v1/authorize**', (route) => {
    hits.push(route.request().url())
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<p>google</p>' })
  })
  return hits
}

/** #51: the age message's own live region, directly under the 13+ box. */
const ageSlot = (page: Page) => page.locator('form .field-check + [role="alert"]')
/** The top banner, which holds every other error. */
const banner = (page: Page) => page.locator('form > [role="alert"]')

const activeIsAgeBox = (page: Page) =>
  page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.type === 'checkbox')

async function stubInvites(page: Page) {
  await page.route('**/rest/v1/rpc/get_invite_info**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ valid: true, workspace_name: 'Sam’s plan', inviter_name: 'Sam', role: 'viewer' }),
    }),
  )
  await page.route('**/rest/v1/rpc/get_counselor_invite_info**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ valid: true, counselor_name: 'Ms. Lee', student_email: null }),
    }),
  )
}

const SIGNUP_PAGES = [
  { path: '/signup', heading: 'Create your account' },
  { path: '/join/tok-24', heading: 'Join Sam’s plan' },
  { path: '/counselor-invite/tok-24', heading: 'Start your application with Ms. Lee' },
]

for (const { path, heading } of SIGNUP_PAGES) {
  test.describe(`${path} sign-up form`, () => {
    test('Google is enabled and reachable with Tab while the age box is unticked', async ({ page }) => {
      await stubInvites(page)
      await page.goto(path)
      await expect(page.getByRole('heading', { name: heading })).toBeVisible()
      const google = page.getByRole('button', GOOGLE)
      const age = page.getByRole('checkbox')
      await expect(age).not.toBeChecked()
      await expect(google).toBeEnabled()
      await expect(google).not.toHaveAttribute('aria-disabled', /.*/)

      // Tab from the age box: the two legal links (#14), Create account, then Google.
      await age.focus()
      await page.keyboard.press('Tab')
      await expect(page.locator('a[href="/terms"]')).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(page.locator('a[href="/privacy"]')).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(page.getByRole('button', { name: 'Create account' })).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(google).toBeFocused()
    })

    for (const how of ['mouse', 'Enter', 'Space'] as const) {
      test(`unticked ${how} press shows the age error, stays put and focuses the box`, async ({ page }) => {
        await stubInvites(page)
        const hits = await countGoogleRedirects(page)
        await page.goto(path)
        await expect(page.getByRole('heading', { name: heading })).toBeVisible()
        const url = page.url()
        const google = page.getByRole('button', GOOGLE)
        const age = page.getByRole('checkbox')
        const alert = ageSlot(page)

        if (how === 'mouse') await google.click()
        else {
          await google.focus()
          await page.keyboard.press(how)
        }

        await expect(alert).toHaveText(AGE_ERROR)
        await expect(alert).toBeVisible()
        await expect(age).toBeFocused()
        expect(await activeIsAgeBox(page)).toBe(true)
        const id = await alert.getAttribute('id')
        await expect(age).toHaveAttribute('aria-invalid', 'true')
        await expect(age).toHaveAttribute('aria-describedby', id!)
        await expect(age).toHaveAccessibleDescription(AGE_ERROR)
        // Said once: the banner does not repeat it.
        await expect(banner(page)).toHaveText('')
        await expect(page.locator('form .auth-error')).toHaveCount(0)
        expect(page.url()).toBe(url)
        expect(hits).toHaveLength(0)
      })
    }

    test('ticking clears the age error, then Google sign-in starts', async ({ page }) => {
      await stubInvites(page)
      const hits = await countGoogleRedirects(page)
      await page.goto(path)
      await expect(page.getByRole('heading', { name: heading })).toBeVisible()
      const google = page.getByRole('button', GOOGLE)
      const age = page.getByRole('checkbox')
      const alert = ageSlot(page)

      await google.click()
      await expect(alert).toHaveText(AGE_ERROR)

      // Keyboard path from the focused box: Space ticks it.
      await page.keyboard.press('Space')
      await expect(age).toBeChecked()
      await expect(alert).toHaveText('')
      await expect(page.locator('form .field-error')).toHaveCount(0)
      await expect(page.locator('form .auth-error')).toHaveCount(0)
      await expect(age).not.toHaveAttribute('aria-invalid', /.*/)
      await expect(age).not.toHaveAttribute('aria-describedby', /.*/)

      await google.click()
      await expect.poll(() => hits.length).toBe(1)
      expect(new URL(hits[0]).searchParams.get('provider')).toBe('google')
    })
  })
}

test('/login: Google has no age gate and starts sign-in at once', async ({ page }) => {
  const hits = await countGoogleRedirects(page)
  await page.goto('/login')
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  const google = page.getByRole('button', GOOGLE)
  await expect(google).toBeEnabled()
  await google.click()
  await expect.poll(() => hits.length).toBe(1)
  expect(new URL(hits[0]).searchParams.get('provider')).toBe('google')
})

test('/signup: a non-age error stays when the box is ticked', async ({ page }) => {
  // Ticking clears only the age error. An email sign-up the stub rejects shows
  // a different error, and toggling the box must leave it in place.
  await page.goto('/signup')
  const age = page.getByRole('checkbox')
  const alert = banner(page)
  await page.route('**/auth/v1/signup**', (route) =>
    route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({ code: 422, error_code: 'user_already_exists', msg: 'User already registered' }),
    }),
  )
  await page.getByPlaceholder('Jordan Rivera').fill('Sam Student')
  await page.getByPlaceholder('you@example.com').fill('sam@quadtest.dev')
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await age.check()
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(alert).toHaveText(AUTH_MESSAGES.alreadyRegistered)
  await age.uncheck()
  await age.check()
  await expect(alert).toHaveText(AUTH_MESSAGES.alreadyRegistered)
  await expect(age).not.toHaveAttribute('aria-invalid', /.*/)
})
