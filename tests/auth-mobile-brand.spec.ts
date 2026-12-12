/**
 * Quad mark and home link on /login and /signup at phone widths (work item #7).
 *
 * Below 861 px the desktop brand panel (.auth-brand) is hidden, so the auth card
 * carries its own compact "Quad" home link. At 861 px and up there is exactly one
 * brand link, the one in the side panel. No backend is needed; the one sign-in
 * case stubs the Supabase token endpoint with page.route.
 */
import { test, expect, type Page } from '@playwright/test'

const PAGES = [
  { path: '/login', heading: 'Welcome back', submit: 'Sign in' },
  { path: '/signup', heading: 'Create your account', submit: 'Create account' },
] as const

/** Links named "Quad" that a person can actually see. */
function visibleQuadLinks(page: Page) {
  return page.getByRole('link', { name: 'Quad', exact: true }).filter({ visible: true })
}

for (const p of PAGES) {
  test.describe(`${p.path}`, () => {
    test('at 375x667 the Quad mark and wordmark sit above the heading, in view', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 })
      await page.goto(p.path)
      const link = page.locator('.auth-card').getByRole('link', { name: 'Quad', exact: true })
      await expect(link).toBeVisible()
      await expect(link).toHaveAttribute('href', '/')
      await expect(link.locator('svg')).toHaveAttribute('aria-hidden', 'true')
      await expect(link).toHaveText('Quad')

      const h1 = page.getByRole('heading', { level: 1, name: p.heading })
      const lb = (await link.boundingBox())!
      const hb = (await h1.boundingBox())!
      expect(lb.y + lb.height).toBeLessThanOrEqual(hb.y)
      expect(lb.y).toBeGreaterThanOrEqual(0)
      expect(lb.y + lb.height).toBeLessThanOrEqual(667)
      await expect(visibleQuadLinks(page)).toHaveCount(1)
    })

    test('tapping the Quad link goes to the home page', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 })
      await page.goto(`${p.path}?next=${encodeURIComponent('/pricing')}`)
      await visibleQuadLinks(page).click()
      await expect(page).toHaveURL(/\/$/)
    })

    for (const width of [320, 600, 860]) {
      test(`shows the home link at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 })
        await page.goto(p.path)
        await expect(visibleQuadLinks(page)).toHaveCount(1)
        await expect(page.locator('.auth-card .auth-mobile-brand')).toBeVisible()
        await expect(page.locator('.auth-brand')).toBeHidden()
      })
    }

    for (const width of [861, 1360]) {
      test(`at ${width}px only the side panel's brand link shows`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 })
        await page.goto(p.path)
        await expect(visibleQuadLinks(page)).toHaveCount(1)
        await expect(page.locator('.auth-brand').getByRole('link', { name: 'Quad', exact: true })).toBeVisible()
        await expect(page.locator('.auth-card .auth-mobile-brand')).toBeHidden()
      })
    }

    test('keyboard: the first Tab reaches the home link, before the form fields', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 })
      await page.goto(p.path)
      await page.keyboard.press('Tab')
      const focused = page.locator(':focus')
      await expect(focused).toHaveAttribute('href', '/')
      await expect(focused).toHaveAccessibleName('Quad')
      await page.keyboard.press('Tab')
      await expect(page.locator(':focus')).toHaveAttribute('class', /input/)
    })

    test('at 375px nothing scrolls sideways and the form stays visible', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 })
      await page.goto(p.path)
      const sw = await page.evaluate(() => document.documentElement.scrollWidth)
      expect(sw).toBeLessThanOrEqual(375)
      for (const input of await page.locator('.auth-card input.input').all()) {
        const b = (await input.boundingBox())!
        expect(b.x).toBeGreaterThanOrEqual(0)
        expect(b.x + b.width).toBeLessThanOrEqual(375)
      }
    })
  })
}

test('/login at 375x667: the submit button is visible without scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await page.goto('/login')
  const b = (await page.getByRole('button', { name: 'Sign in' }).boundingBox())!
  expect(b.y + b.height).toBeLessThanOrEqual(667)
  expect(b.x + b.width).toBeLessThanOrEqual(375)
})

test('/login?next= still lands on the next path after signing in', async ({ page }) => {
  const now = Math.floor(Date.now() / 1000)
  await page.route('**/auth/v1/token**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        access_token: 'stub-access',
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: now + 3600,
        refresh_token: 'stub-refresh',
        user: {
          id: '00000000-0000-4000-8000-000000000007',
          aud: 'authenticated',
          role: 'authenticated',
          email: 'someone@quadtest.dev',
          app_metadata: {},
          user_metadata: {},
          created_at: new Date().toISOString(),
        },
      }),
    }),
  )
  await page.setViewportSize({ width: 375, height: 667 })
  await page.goto(`/login?next=${encodeURIComponent('/pricing')}`)
  await page.getByPlaceholder('you@example.com').fill('someone@quadtest.dev')
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/pricing$/)
})
