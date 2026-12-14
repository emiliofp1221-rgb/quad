/**
 * #11: the a11y audit fixes on /login, /signup and /onboarding.
 *
 * 1. The "or" divider and every input placeholder reach 4.5:1 contrast.
 * 2. The sign-in error box text reaches 4.5:1 on its tint.
 * 3. In-sentence links and text buttons are underlined (not told apart by colour
 *    alone), and the onboarding ones share one class with no inline colour.
 * 4. The sign-up password rule is visible text tied to the field, not a placeholder.
 * 5. Each screen has its own tab title, and leaving restores the default.
 * 6. No horizontal scroll at 320 px.
 *
 * Contrast is computed from the browser's computed colours with the WCAG formula
 * (axe isn't a dependency of Quad). Supabase is stubbed, so no backend is needed.
 */
import { test, expect, type Page, type Locator, type Route } from '@playwright/test'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_TITLE, PAGE_TITLES, PASSWORD_HINT } from '../src/lib/auth-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

const SUPABASE_URL = process.env.VITE_SUPABASE_URL!
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '00000000-0000-4000-8000-000000000011'

/**
 * Contrast of an element's text (or its ::placeholder) against the first opaque
 * background behind it. Colours are composited over that background if translucent.
 */
async function contrast(el: Locator, pseudo: '::placeholder' | null = null): Promise<number> {
  // Measure the settled screen, not the middle of the card's fade-in.
  await el.page().waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'))
  return el.evaluate((node, pseudo) => {
    const parse = (c: string) => {
      const m = c.match(/rgba?\(([^)]+)\)/)
      if (!m) throw new Error(`unparsed colour ${c}`)
      const [r, g, b, a = '1'] = m[1].split(/[,\s/]+/).filter(Boolean)
      return { r: +r, g: +g, b: +b, a: +a }
    }
    let bg = { r: 255, g: 255, b: 255, a: 1 }
    for (let n: Element | null = node; n; n = n.parentElement) {
      const c = parse(getComputedStyle(n).backgroundColor)
      if (c.a > 0) {
        bg = c
        break
      }
    }
    const style = getComputedStyle(node, pseudo)
    const fg = parse(style.color)
    // Opacity on the element dims its text too.
    let alpha = fg.a
    for (let n: Element | null = node; n; n = n.parentElement) alpha *= +getComputedStyle(n).opacity
    const mix = (f: number, b: number) => f * alpha + b * (1 - alpha)
    const lum = (r: number, g: number, b: number) => {
      const ch = (v: number) => {
        const s = v / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)
    }
    const L1 = lum(mix(fg.r, bg.r), mix(fg.g, bg.g), mix(fg.b, bg.b))
    const L2 = lum(bg.r, bg.g, bg.b)
    return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05)
  }, pseudo)
}

const underlined = (el: Locator) => el.evaluate((n) => getComputedStyle(n).textDecorationLine)

async function noHorizontalScroll(page: Page) {
  const { sw, cw } = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
  }))
  expect(sw).toBeLessThanOrEqual(cw)
}

for (const path of ['/login', '/signup'] as const) {
  test(`${path}: divider and placeholders reach 4.5:1, switch link is underlined`, async ({ page }) => {
    await page.goto(path)
    await expect(page.locator('form .auth-or')).toBeVisible()
    expect(await contrast(page.locator('form .auth-or'))).toBeGreaterThanOrEqual(4.5)

    const withPlaceholder = page.locator('form input[placeholder]')
    const n = await withPlaceholder.count()
    expect(n).toBeGreaterThan(0)
    for (let i = 0; i < n; i++) {
      expect(await contrast(withPlaceholder.nth(i), '::placeholder')).toBeGreaterThanOrEqual(4.5)
    }

    const sw = page.locator('.auth-switch a')
    await expect(sw).toHaveCount(1)
    expect(await underlined(sw)).toContain('underline')
    expect(await contrast(sw)).toBeGreaterThanOrEqual(4.5)
  })
}

test('/login: a wrong password shows its error at 4.5:1 on the error box', async ({ page }) => {
  await page.route('**/auth/v1/token**', (route) =>
    route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({ code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' }),
    }),
  )
  await page.goto('/login')
  await page.getByLabel('Email').fill('someone@quadtest.dev')
  await page.getByLabel('Password', { exact: true }).fill('wrongpassword')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  const box = page.locator('form .auth-error')
  await expect(box).toBeVisible()
  expect(await contrast(box)).toBeGreaterThanOrEqual(4.5)
  expect(await contrast(box.locator('span'))).toBeGreaterThanOrEqual(4.5)
})

test('/signup: the password rule is visible, stays while typing, and describes the field', async ({ page }) => {
  await page.goto('/signup')
  const pw = page.getByLabel('Password', { exact: true })
  const hint = page.getByText(PASSWORD_HINT, { exact: true })

  await expect(hint).toBeVisible()
  await expect(pw).toHaveAccessibleDescription(PASSWORD_HINT)
  // Not only a placeholder any more.
  await expect(pw).not.toHaveAttribute('placeholder', /.+/)
  expect(await contrast(hint)).toBeGreaterThanOrEqual(4.5)

  await pw.fill('abc')
  await expect(hint).toBeVisible()
  await expect(pw).toHaveAccessibleDescription(PASSWORD_HINT)
  // The hint is not part of the field's name.
  await expect(pw).toHaveAccessibleName('Password')
})

test('/login: the password field has no hint and no dots placeholder', async ({ page }) => {
  await page.goto('/login')
  const pw = page.getByLabel('Password', { exact: true })
  await expect(pw).toBeVisible()
  await expect(pw).not.toHaveAttribute('placeholder', /.+/)
  await expect(page.getByText(PASSWORD_HINT, { exact: true })).toHaveCount(0)
})

test('auth tab titles differ per page and leaving restores the default', async ({ page }) => {
  await page.goto('/login')
  await expect(page).toHaveTitle(PAGE_TITLES.login)
  await page.locator('.auth-switch a').click()
  await expect(page).toHaveURL(/\/signup/)
  await expect(page).toHaveTitle(PAGE_TITLES.signup)
  await page.locator('.auth-card .auth-mobile-brand, .auth-brand-word').first().click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page).toHaveTitle(DEFAULT_TITLE)
})

test('320 px: no horizontal scroll on /login and /signup', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  for (const path of ['/login', '/signup']) {
    await page.goto(path)
    await expect(page.locator('form')).toBeVisible()
    await noHorizontalScroll(page)
  }
})

/* ---------------- onboarding (stubbed session) ---------------- */

function fakeJwt() {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const exp = Math.floor(Date.now() / 1000) + 3600
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: USER_ID, role: 'authenticated', exp })}.sig`
}

async function stubSignedIn(page: Page) {
  const user = {
    id: USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    email: 'a11y@quadtest.dev',
    app_metadata: { provider: 'email' },
    user_metadata: {},
    created_at: new Date().toISOString(),
  }
  const profile = { id: USER_ID, name: 'Ash Audit', role_hint: null, onboarded: false }
  const session = {
    access_token: fakeJwt(),
    refresh_token: 'stub-refresh',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user,
  }
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, value),
    [STORAGE_KEY, JSON.stringify(session)] as const,
  )
  const json = (route: Route, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(body) })
  await page.route(
    (u) => u.href.startsWith(SUPABASE_URL),
    async (route) => {
      const req = route.request()
      const { pathname } = new URL(req.url())
      if (pathname.startsWith('/auth/v1/user')) return json(route, user)
      if (pathname.startsWith('/auth/v1/')) return json(route, {})
      if (pathname === '/rest/v1/profiles') {
        if (req.method() === 'PATCH') {
          Object.assign(profile, req.postDataJSON())
          return route.fulfill({ status: 204 })
        }
        const wantsObject = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
        return json(route, wantsObject ? profile : [profile])
      }
      // An email sign-up with the box ticked is recorded as 13+ (#13).
      if (pathname === '/rest/v1/rpc/age_confirmed') return json(route, true)
      if (pathname.startsWith('/rest/v1/')) return json(route, [], { 'content-range': '*/0' })
      return route.abort()
    },
  )
}

/** The in-sentence button: shared class, no inline style, underlined, readable. */
async function expectInlineLink(page: Page, name: string | RegExp) {
  const btn = page.getByRole('button', { name })
  await expect(btn).toBeVisible()
  await expect(btn).toHaveClass(/(^|\s)inline-link(\s|$)/)
  await expect(btn).not.toHaveAttribute('style', /.*/)
  await expect(btn).toHaveAttribute('type', 'button')
  expect(await underlined(btn)).toContain('underline')
  expect(await contrast(btn)).toBeGreaterThanOrEqual(4.5)
}

test('/onboarding: inline text buttons are underlined and share one class; title is set', async ({ page }) => {
  await stubSignedIn(page)
  await page.goto('/onboarding')
  await expect(page.getByRole('heading', { level: 1, name: 'Welcome to Quad' })).toBeVisible()
  await expect(page).toHaveTitle(PAGE_TITLES.onboarding)

  await page.getByRole('button', { name: /Counselor/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Bring a student onto Quad' })).toBeVisible()
  await expectInlineLink(page, 'Paste their link')

  await page.getByRole('button', { name: 'Paste their link' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Join your student' })).toBeVisible()
  await expectInlineLink(page, 'skip for now')
  await expectInlineLink(page, 'go back to inviting a student')
  // Placeholder on this step reaches 4.5:1 too.
  expect(await contrast(page.getByLabel('Invite link'), '::placeholder')).toBeGreaterThanOrEqual(4.5)

  await page.getByRole('button', { name: 'skip for now' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Nothing to open yet' })).toBeVisible()
  await expectInlineLink(page, 'Sign out')
  await expect(page).toHaveTitle(PAGE_TITLES.onboarding)

  // No in-sentence button anywhere in the flow keeps an inline colour.
  await expect(page.locator('.flow-card button[style]')).toHaveCount(0)
})

test('/onboarding: 320 px has no horizontal scroll', async ({ page }) => {
  await stubSignedIn(page)
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/onboarding')
  await expect(page.getByRole('heading', { level: 1, name: 'Welcome to Quad' })).toBeVisible()
  await noHorizontalScroll(page)
})
