/**
 * The app masthead fits a 320px screen (work item #66, WCAG 1.4.10 Reflow).
 *
 * At 320x640 the top row (brand, workspace switcher, bell, avatar) was 7px
 * wider than the viewport: nothing in it could shrink, so every /app page
 * scrolled sideways and the Account button sat partly off-screen. The
 * workspace name is what gives way now (it ellipsizes); the bell and avatar
 * keep their size. The section rail still scrolls inside itself.
 *
 * Backend: stubbed (pattern: schools-sort-menu-fit.spec.ts). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'masthead-reflow@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'

const SHORT_NAME = 'Reflow Test Workspace'
// At least 40 characters, so the switcher has to give way at 320px.
const LONG_NAME = 'The Extraordinarily Long Workspace Name For Reflow Testing'

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600
const ACCESS_TOKEN = [
  b64url({ alg: 'HS256', typ: 'JWT' }),
  b64url({ sub: USER_ID, email: EMAIL, role: 'authenticated', aud: 'authenticated', exp }),
  'sig',
].join('.')

const user = {
  id: USER_ID,
  aud: 'authenticated',
  role: 'authenticated',
  email: EMAIL,
  app_metadata: { provider: 'email' },
  user_metadata: { name: 'Reflow Tester' },
  identities: [],
  created_at: NOW,
}

const profile = {
  id: USER_ID,
  name: 'Reflow Tester',
  email: EMAIL,
  role_hint: 'student',
  onboarded: true,
  created_at: NOW,
}

const membershipFor = (wsName: string) => ({
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'owner',
  perms: {},
  created_at: NOW,
  profile,
  workspace: { id: WS_ID, name: wsName, owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW },
})

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

async function stubBackend(page: Page, wsName: string) {
  const membership = membershipFor(wsName)
  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, {
        access_token: ACCESS_TOKEN,
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: exp,
        refresh_token: 'refresh-token',
        user,
      })
    if (url.includes('/user')) return json(route, user)
    return json(route, {})
  })

  await page.route('**/rest/v1/**', (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (req.method() === 'HEAD') return route.fulfill({ status: 200, headers: { 'content-range': '*/0' }, body: '' })
    if (req.method() === 'POST') return route.fulfill({ status: 201, body: '' })
    return json(route, one ? null : [], 200, { 'content-range': '*/0' })
  })

  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})
}

async function signIn(page: Page, wsName: string, path: string) {
  await stubBackend(page, wsName)
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  if (new URL(page.url()).pathname !== path) await page.goto(path)
  await expect(page.locator('.mast-ws .name')).toHaveText(wsName)
  await expect(page.getByRole('button', { name: 'Account' })).toBeVisible()
  // Fonts and the rail's edge fades settle before measuring.
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(200)
}

const overflowX = (page: Page) =>
  page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }))

type Box = { x: number; y: number; width: number; height: number }
async function boxOf(page: Page, name: RegExp | string): Promise<Box> {
  const b = await page.getByRole('button', { name }).first().boundingBox()
  expect(b, `${name} has a box`).not.toBeNull()
  return b as Box
}

const PHONE = { width: 320, height: 640 }

for (const path of ['/app/schools', '/app']) {
  for (const wsName of [SHORT_NAME, LONG_NAME]) {
    test(`320x640 ${path} (${wsName.length}-char workspace): no sideways scroll, bell and Account on screen`, async ({
      page,
    }) => {
      await page.setViewportSize(PHONE)
      await signIn(page, wsName, path)

      const { scroll, inner } = await overflowX(page)
      expect(scroll, 'document scrollWidth vs innerWidth').toBeLessThanOrEqual(inner)

      for (const name of ['Account', /^Notifications/]) {
        const b = await boxOf(page, name)
        expect(b.x, `${name} left`).toBeGreaterThanOrEqual(0)
        expect(b.x + b.width, `${name} right`).toBeLessThanOrEqual(PHONE.width)
      }
      // The switcher gives way rather than spilling over the bell.
      const ws = await boxOf(page, 'Switch workspace')
      const bell = await boxOf(page, /^Notifications/)
      expect(ws.x + ws.width, 'switcher right edge vs bell left edge').toBeLessThanOrEqual(bell.x)
    })
  }
}

test('320x640: the long workspace name is what gives way, cut with an ellipsis', async ({ page }) => {
  // Bell and avatar sizes at a width where nothing is squeezed.
  await page.setViewportSize({ width: 1280, height: 800 })
  await signIn(page, LONG_NAME, '/app/schools')
  const wideBell = await boxOf(page, /^Notifications/)
  const wideAvatar = await boxOf(page, 'Account')

  await page.setViewportSize(PHONE)
  await page.waitForTimeout(200)
  const name = page.locator('.mast-ws .name')
  const cut = await name.evaluate((el) => ({
    scroll: el.scrollWidth,
    client: el.clientWidth,
    ellipsis: getComputedStyle(el).textOverflow,
  }))
  expect(cut.scroll, 'name is cut short').toBeGreaterThan(cut.client)
  expect(cut.ellipsis).toBe('ellipsis')
  // The cut name is still the whole name in the DOM, for a screen reader.
  await expect(name).toHaveText(LONG_NAME)

  const bell = await boxOf(page, /^Notifications/)
  const avatar = await boxOf(page, 'Account')
  expect(Math.abs(bell.width - wideBell.width)).toBeLessThanOrEqual(0.5)
  expect(Math.abs(bell.height - wideBell.height)).toBeLessThanOrEqual(0.5)
  expect(Math.abs(avatar.width - wideAvatar.width)).toBeLessThanOrEqual(0.5)
  expect(Math.abs(avatar.height - wideAvatar.height)).toBeLessThanOrEqual(0.5)
})

test('320x640: the section rail scrolls inside itself, not the page', async ({ page }) => {
  await page.setViewportSize(PHONE)
  await signIn(page, SHORT_NAME, '/app/schools')
  const rail = await page.locator('.mast-rail').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
  expect(rail.scroll, 'rail has more than fits').toBeGreaterThan(rail.client)
  const { scroll, inner } = await overflowX(page)
  expect(scroll).toBeLessThanOrEqual(inner)
})

test('320x640: the Switch workspace and Account menus still open and close', async ({ page }) => {
  await page.setViewportSize(PHONE)
  await signIn(page, LONG_NAME, '/app/schools')

  for (const name of ['Switch workspace', 'Account']) {
    const trigger = page.getByRole('button', { name, exact: true })
    await trigger.click()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const menu = page.locator('.menu')
    await expect(menu).toBeVisible()
    await trigger.click()
    await expect(menu).toHaveCount(0)
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  }
})

for (const vp of [
  { width: 1280, height: 800 },
  { width: 375, height: 812 },
]) {
  test(`${vp.width}x${vp.height}: the switcher keeps its own cap, as before`, async ({ page }) => {
    await page.setViewportSize(vp)
    await signIn(page, LONG_NAME, '/app/schools')
    const ws = await boxOf(page, 'Switch workspace')
    // 260px wide above 900px, 46vw below: the cap, not a squeeze.
    const cap = vp.width > 900 ? 260 : vp.width * 0.46
    expect(Math.abs(ws.width - cap), `switcher width ${ws.width} vs cap ${cap}`).toBeLessThanOrEqual(1)
    const { scroll, inner } = await overflowX(page)
    expect(scroll).toBeLessThanOrEqual(inner)
  })
}
