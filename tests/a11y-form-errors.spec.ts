/**
 * #9: sign-in and invite-link errors must reach screen readers.
 *
 * The auth error lives in an always-present role="alert" region so a screen
 * reader speaks it, and repeating the same error is announced again. The email
 * and password inputs point at it with aria-describedby while it shows.
 * The onboarding paste-invite error is an alert too, wired to its input.
 *
 * Supabase is stubbed with page.route throughout, so no real account is touched
 * and the spec runs without a backend.
 */
import { test, expect, type Page } from '@playwright/test'
import { AUTH_MESSAGES } from '../src/auth/authErrors'
import { PASSWORD_HINT } from '../src/lib/auth-copy'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const PASSWORD = 'quadtest123'

/** Count text added inside the alert region, so a repeat announcement is visible to the test. */
async function watchAlert(page: Page, selector = 'form > [role="alert"]') {
  await page.evaluate((selector) => {
    const el = document.querySelector(selector)!
    const w = window as unknown as { __alertAdds: number }
    w.__alertAdds = 0
    new MutationObserver((records) => {
      for (const r of records) {
        for (const n of Array.from(r.addedNodes)) if (n.textContent?.trim()) w.__alertAdds++
        if (r.type === 'characterData' && r.target.textContent?.trim()) w.__alertAdds++
      }
    }).observe(el, { childList: true, subtree: true, characterData: true })
  }, selector)
}
const alertAdds = (page: Page) =>
  page.evaluate(() => (window as unknown as { __alertAdds: number }).__alertAdds)

test('login: a wrong password is announced, again on repeat, and described on the inputs', async ({ page }) => {
  await page.route('**/auth/v1/token**', (route) =>
    route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({
        code: 400,
        error: 'invalid_grant',
        error_code: 'invalid_credentials',
        msg: 'Invalid login credentials',
        error_description: 'Invalid login credentials',
      }),
    }),
  )
  await page.goto('/login')

  // The live region exists before any error, so the first message is announced reliably.
  const alert = page.locator('form [role="alert"]')
  await expect(alert).toHaveCount(1)
  await expect(alert).toHaveText('')
  const emailInput = page.getByPlaceholder('you@example.com')
  const pwInput = page.getByLabel('Password', { exact: true })
  await expect(emailInput).not.toHaveAttribute('aria-describedby', /.+/)
  await expect(pwInput).not.toHaveAttribute('aria-describedby', /.+/)
  // Nothing new shows on screen while there is no error.
  await expect(page.locator('form .auth-error')).toHaveCount(0)

  await watchAlert(page)
  await emailInput.fill('someone@quadtest.dev')
  await pwInput.fill('wrong-password')
  await page.getByRole('button', { name: 'Sign in' }).click()

  // The backend's raw text is translated into Quad's words (src/auth/authErrors.ts).
  await expect(alert).toHaveText(AUTH_MESSAGES.invalidCredentials)
  await expect(alert).toHaveClass(/auth-error/)
  await expect(alert).toBeVisible()
  const id = await alert.getAttribute('id')
  expect(id).toBeTruthy()
  await expect(emailInput).toHaveAttribute('aria-describedby', id!)
  await expect(pwInput).toHaveAttribute('aria-describedby', id!)
  await expect.poll(() => alertAdds(page)).toBe(1)

  // Same wrong password again: the same text must be announced again.
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect.poll(() => alertAdds(page)).toBe(2)
  await expect(alert).toHaveText(AUTH_MESSAGES.invalidCredentials)
})

test('signup: the 13+ age-gate error is announced each time', async ({ page }) => {
  await page.goto('/signup')
  // #51: the age message has its own live region under the box; the banner never holds it.
  const AGE_SLOT = 'form .field-check + [role="alert"]'
  const alert = page.locator(AGE_SLOT)
  await expect(alert).toHaveCount(1)
  await expect(alert).toHaveText('')
  // The age box is `required`. Skip native validation so the app's own age gate
  // is what answers. (The Google path is covered by signup-google-age.spec.ts.)
  await page.locator('form').evaluate((f) => ((f as HTMLFormElement).noValidate = true))
  await watchAlert(page, AGE_SLOT)

  const create = page.getByRole('button', { name: 'Create account' })
  const age = page.getByRole('checkbox')
  await create.click()
  await expect(alert).toHaveText(AUTH_MESSAGES.ageRequired)
  await expect.poll(() => alertAdds(page)).toBe(1)
  const id = await alert.getAttribute('id')
  await expect(age).toBeFocused()
  await expect(age).toHaveAttribute('aria-describedby', id!)
  await expect(age).toHaveAccessibleDescription(AUTH_MESSAGES.ageRequired)
  // Email and password aren't described by the (empty) banner; the password keeps its rule (#11).
  await expect(page.locator('form > [role="alert"]')).toHaveText('')
  await expect(page.getByPlaceholder('you@example.com')).not.toHaveAttribute('aria-describedby', /.+/)
  await expect(page.getByLabel('Password', { exact: true })).toHaveAccessibleDescription(PASSWORD_HINT)

  // The same message again is announced again.
  await create.click()
  await expect.poll(() => alertAdds(page)).toBe(2)
})

/** A signed-in guest (parent) with no workspace yet, served entirely by stubs. */
async function stubParentSession(page: Page) {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const userId = '00000000-0000-4000-8000-00000000a119'
  const exp = Math.floor(Date.now() / 1000) + 3600
  const user = {
    id: userId,
    aud: 'authenticated',
    role: 'authenticated',
    email: 'parent@quadtest.dev',
    app_metadata: { provider: 'email' },
    user_metadata: { name: 'Pat Parent' },
    created_at: new Date().toISOString(),
  }
  const jwt = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: userId, exp, role: 'authenticated', aud: 'authenticated' })}.sig`
  await page.route('**/auth/v1/token**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ access_token: jwt, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user }),
    }),
  )
  await page.route('**/auth/v1/user**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(user) }),
  )
  await page.route('**/rest/v1/**', (route) => {
    const req = route.request()
    const url = req.url()
    const single = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    // An email account confirmed 13+ at sign-up (#13).
    if (url.includes('/rest/v1/rpc/age_confirmed')) return route.fulfill({ status: 200, contentType: 'application/json', body: 'true' })
    if (url.includes('/rest/v1/profiles') && req.method() === 'GET') {
      const profile = { id: userId, name: 'Pat Parent', role_hint: 'parent', onboarded: false }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(single ? profile : [profile]) })
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: single ? 'null' : '[]' })
  })
}

test('onboarding: a bad invite link is announced and wired to its input', async ({ page }) => {
  await stubParentSession(page)
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill('parent@quadtest.dev')
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL((u) => !u.pathname.startsWith('/login'))
  await page.goto('/onboarding')
  await expect(page.getByRole('heading', { name: 'Join your student' })).toBeVisible()

  const input = page.getByPlaceholder('https://…/join/abc123')
  await input.fill('not a link')
  await page.getByRole('button', { name: 'Use invite link' }).click()

  const err = page.locator('#paste-error')
  await expect(err).toHaveAttribute('role', 'alert')
  await expect(err).toHaveText('That doesn’t look like a Quad invite link.')
  await expect(err).toHaveClass(/field-error/)
  await expect(input).toHaveAttribute('aria-invalid', 'true')
  await expect(input).toHaveAttribute('aria-describedby', 'paste-error')

  // Editing clears the error and both attributes.
  await input.fill('not a link!')
  await expect(err).toHaveCount(0)
  await expect(input).not.toHaveAttribute('aria-invalid', /.*/)
  await expect(input).not.toHaveAttribute('aria-describedby', /.*/)
})

/** The paste error as written in the source, so the spec never retypes the copy. */
function pasteErrorCopy(): string {
  const src = readFileSync(fileURLToPath(new URL('../src/auth/OnboardingPage.tsx', import.meta.url)), 'utf8')
  const m = src.match(/setPasteError\('([^']+)'\)/)
  if (!m) throw new Error('paste error copy not found in OnboardingPage.tsx')
  return m[1]
}

test('onboarding (#35): the same bad invite link is announced again on every press', async ({ page }) => {
  const copy = pasteErrorCopy()
  await stubParentSession(page)
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill('parent@quadtest.dev')
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL((u) => !u.pathname.startsWith('/login'))
  await page.goto('/onboarding')
  await expect(page.getByRole('heading', { name: 'Join your student' })).toBeVisible()

  const input = page.getByPlaceholder('https://…/join/abc123')
  const use = page.getByRole('button', { name: 'Use invite link' })
  const err = page.locator('#paste-error')
  await input.fill('not a link')

  // Hold the first press's inner content; each later press with the same link
  // must replace it, so the alert's content changes and is spoken again.
  await use.click()
  await expect(err).toHaveText(copy)
  const first = await err.evaluateHandle((el) => el.firstChild!)
  const firstClass = await err.getAttribute('class')
  const firstBox = await err.boundingBox()

  for (let press = 2; press <= 3; press++) {
    const prev = await err.evaluateHandle((el) => el.firstChild!)
    await use.click()
    await expect.poll(() => prev.evaluate((n) => n.isConnected), `press ${press} replaces the alert content`).toBe(false)
    await expect(err).toHaveCount(1)
    await expect(err).toHaveAttribute('role', 'alert')
    await expect(err).toHaveText(copy)
    expect(await err.getAttribute('class')).toBe(firstClass)
    expect(await err.boundingBox()).toEqual(firstBox)
    await expect(input).toHaveAttribute('aria-invalid', 'true')
    await expect(input).toHaveAttribute('aria-describedby', 'paste-error')
  }
  expect(await first.evaluate((n) => n.isConnected)).toBe(false)

  // Editing still clears it; a valid link goes to /join/<token> with no error.
  const token = 'abcdef0123456789abcdef0123456789'
  await input.fill(`https://quad.example/join/${token}`)
  await expect(err).toHaveCount(0)
  await use.click()
  await page.waitForURL((u) => u.pathname === `/join/${token}`)
  await expect(page.locator('#paste-error')).toHaveCount(0)
})
