import { test, expect, type Page } from '@playwright/test'

// #5: on /signup, "Continue with Google" stays a normal button. Pressing it before
// the 13+ box is ticked explains what's missing under the box, moves focus there,
// and never goes to Google. The COPPA gate still blocks both sign-up paths.
// These run through AuthForm on /signup; JoinPage and CounselorJoinPage render the
// same AuthForm in signup mode.

const AGE_MESSAGE = 'Please confirm you are 13 or older to continue.'

/** Records any call that would start Google OAuth or create an account. */
async function watchAuth(page: Page) {
  const calls = { authorize: 0, signup: 0 }
  await page.route('**/auth/v1/authorize**', (route) => {
    calls.authorize++
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<p>google stub</p>' })
  })
  await page.route('**/auth/v1/signup**', (route) => {
    calls.signup++
    return route.fulfill({ status: 400, contentType: 'application/json', body: '{"msg":"stub"}' })
  })
  return calls
}

async function fillSignup(page: Page) {
  await page.getByLabel('Your name').fill('Test Student')
  await page.getByLabel('Email').fill('student@example.com')
  await page.getByLabel('Password').fill('correct-horse-battery')
}

const googleButton = (page: Page) => page.getByRole('button', { name: 'Continue with Google' })
const ageBox = (page: Page) => page.getByRole('checkbox', { name: /13 years or older/ })

test.describe('signup 13+ gate on Continue with Google', () => {
  test('the Google button is a normal, focusable button while the box is unticked', async ({ page }) => {
    await page.goto('/signup')
    await expect(ageBox(page)).not.toBeChecked()
    await expect(googleButton(page)).toBeEnabled()
    // Reachable with Tab, right after "Create account".
    await page.getByRole('button', { name: 'Create account' }).focus()
    await page.keyboard.press('Tab')
    await expect(googleButton(page)).toBeFocused()
    // No message before anything is pressed.
    await expect(page.getByText(AGE_MESSAGE)).toHaveCount(0)
  })

  for (const how of ['click', 'Enter', 'Space'] as const) {
    test(`pressing Google (${how}) with the box unticked explains, focuses the box, and stays put`, async ({ page }) => {
      const calls = await watchAuth(page)
      await page.goto('/signup')
      if (how === 'click') {
        await googleButton(page).click()
      } else {
        await googleButton(page).focus()
        await page.keyboard.press(how)
      }

      const box = ageBox(page)
      await expect(box).toBeFocused()
      await expect(box).toHaveAttribute('aria-invalid', 'true')
      await expect(box).toHaveAccessibleDescription(AGE_MESSAGE)
      const message = page.getByText(AGE_MESSAGE)
      await expect(message).toHaveCount(1)
      await expect(message).toBeVisible()
      // Shown under the box, not in the top banner.
      await expect(page.locator('.auth-error')).toHaveCount(0)
      await expect(page).toHaveURL(/\/signup/)
      expect(calls.authorize).toBe(0)

      // Pressing again keeps exactly one message and refocuses the box.
      await googleButton(page).click()
      await expect(page.getByText(AGE_MESSAGE)).toHaveCount(1)
      await expect(box).toBeFocused()
      expect(calls.authorize).toBe(0)
    })
  }

  test('message stays in view next to the focused box at 375 px', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 })
    await watchAuth(page)
    await page.goto('/signup')
    await googleButton(page).click()
    await expect(ageBox(page)).toBeFocused()
    await expect(ageBox(page)).toBeInViewport()
    await expect(page.getByText(AGE_MESSAGE)).toBeInViewport()
  })

  test('ticking the box clears the message, then Google sign-in starts', async ({ page }) => {
    const calls = await watchAuth(page)
    await page.goto('/signup')
    await googleButton(page).click()
    await expect(page.getByText(AGE_MESSAGE)).toBeVisible()

    await ageBox(page).check()
    await expect(page.getByText(AGE_MESSAGE)).toHaveCount(0)
    await expect(ageBox(page)).not.toHaveAttribute('aria-invalid', 'true')

    await googleButton(page).click()
    await page.waitForURL(/\/auth\/v1\/authorize/)
    expect(calls.authorize).toBe(1)
    expect(page.url()).toContain('provider=google')
  })

  test('Create account with the box unticked still refuses (browser validation)', async ({ page }) => {
    const calls = await watchAuth(page)
    await page.goto('/signup')
    await fillSignup(page)
    await page.getByRole('button', { name: 'Create account' }).click()
    await expect(page).toHaveURL(/\/signup/)
    expect(await ageBox(page).evaluate((el: HTMLInputElement) => el.validity.valueMissing)).toBe(true)
    expect(calls.signup).toBe(0)
  })

  test("Create account with the box unticked still refuses (app's own gate)", async ({ page }) => {
    const calls = await watchAuth(page)
    await page.goto('/signup')
    await fillSignup(page)
    await page.locator('form').evaluate((f: HTMLFormElement) => (f.noValidate = true))
    await page.getByRole('button', { name: 'Create account' }).click()
    const message = page.getByText(AGE_MESSAGE)
    await expect(message).toBeVisible()
    await expect(ageBox(page)).toHaveAccessibleDescription(AGE_MESSAGE)
    await expect(page.locator('.auth-error')).toHaveCount(0)
    await expect(page).toHaveURL(/\/signup/)
    expect(calls.signup).toBe(0)
  })

  test('/login is unchanged: no age box, Google button enabled', async ({ page }) => {
    await page.goto('/login')
    await expect(ageBox(page)).toHaveCount(0)
    await expect(googleButton(page)).toBeEnabled()
  })
})
