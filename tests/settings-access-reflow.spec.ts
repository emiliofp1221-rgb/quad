/**
 * Settings > Workspace reflows at 320 and 375 px (work item #99, WCAG 1.4.10).
 *
 * The Access card's action row ("Manage access on People" / "See who else is
 * here" and "Join another workspace") was a non-wrapping `.u-row` of nowrap
 * `.btn`s, so the page was 482 px wide on a phone. Focusing Home state (what
 * the Aid & costs "Say where you live" link does since #95) then scrolled the
 * page sideways and hid the field's label.
 *
 * The fix is scoped to that row (`.set-access-actions` in app.css), so other
 * buttons keep `white-space: nowrap`.
 *
 * Backend: stubbed (pattern: app-pages-reflow.spec.ts). No database.
 * Copy is not asserted: the row is found by its link to /app/people.
 */
import { test, expect, type Page, type Route, type Locator } from '@playwright/test'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const OWNER_ID = '00000000-0000-4000-8000-000000000002'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'settings-access-reflow@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'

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

type Who = 'owner' | 'collaborator'

function fixtures(who: Who) {
  const profile = {
    id: USER_ID,
    name: 'Reflow Tester',
    email: EMAIL,
    role_hint: who === 'owner' ? 'student' : 'parent',
    onboarded: true,
    created_at: NOW,
  }
  const membership = {
    workspace_id: WS_ID,
    user_id: USER_ID,
    role: who === 'owner' ? 'owner' : 'supporter',
    perms: {},
    created_at: NOW,
    profile,
    workspace: {
      id: WS_ID,
      name: 'Reflow Test Workspace',
      owner_id: who === 'owner' ? USER_ID : OWNER_ID,
      grad_year: 2027,
      home_state: null,
      created_at: NOW,
    },
  }
  return { profile, membership }
}

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

async function signIn(page: Page, who: Who) {
  const { profile, membership } = fixtures(who)
  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, { access_token: ACCESS_TOKEN, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user })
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

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
}

/** Settings > Workspace, settled. Returns the Access card. */
async function openWorkspace(page: Page): Promise<Locator> {
  await page.goto('/app/settings')
  await page.getByRole('tab', { name: 'Workspace' }).click()
  // The owner's team card also links to People, inline in its text; the Access
  // card's link is a button.
  const card = page.locator('.set-section').filter({ has: page.locator('a.btn[href="/app/people"]') })
  await expect(card).toHaveCount(1)
  await expect(card.locator('.btn')).toHaveCount(2)
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(500)
  return card
}

const PHONES = [
  { width: 375, height: 812 },
  { width: 320, height: 640 },
]

for (const who of ['owner', 'collaborator'] as const) {
  for (const vp of PHONES) {
    test(`${vp.width}px Settings > Workspace as ${who}: no sideways scroll, Access buttons inside the card and whole`, async ({ page }) => {
      await page.setViewportSize(vp)
      await signIn(page, who)
      const card = await openWorkspace(page)

      const widths = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        inner: window.innerWidth,
      }))
      expect(widths.scroll, 'document scrollWidth').toBe(widths.inner)

      const cardBox = (await card.boundingBox())!
      for (const btn of await card.locator('.btn').all()) {
        const b = (await btn.boundingBox())!
        expect(b.x, 'button left edge vs card').toBeGreaterThanOrEqual(cardBox.x - 0.5)
        expect(b.x + b.width, 'button right edge vs card').toBeLessThanOrEqual(cardBox.x + cardBox.width + 0.5)
        // The label reads whole: nothing clipped inside the button, no ellipsis.
        const fit = await btn.evaluate((el) => ({
          scroll: el.scrollWidth,
          client: el.clientWidth,
          scrollH: el.scrollHeight,
          clientH: el.clientHeight,
          ellipsis: getComputedStyle(el).textOverflow,
        }))
        expect(fit.scroll, 'label width fits the button').toBeLessThanOrEqual(fit.client)
        expect(fit.scrollH, 'label height fits the button').toBeLessThanOrEqual(fit.clientH)
        expect(fit.ellipsis).not.toBe('ellipsis')
      }
    })
  }
}

test('320px: after Home state takes focus, the page cannot be scrolled sideways and the field starts on screen', async ({ page }) => {
  // #95's focus-on-arrival is not on main yet, and how far the browser scrolls
  // when it focuses depends on that code. So test the invariant instead: once
  // Home state has focus, nothing (focus, scrollIntoView, a sideways pan) can
  // leave the page scrolled sideways or the field's left edge off-screen.
  await page.setViewportSize({ width: 320, height: 640 })
  await signIn(page, 'owner')
  await openWorkspace(page)
  const select = page.getByLabel('Home state')
  await select.evaluate((el) => (el as HTMLElement).focus())
  await expect(select).toBeFocused()
  await select.evaluate((el) => el.closest('.card')!.scrollIntoView({ behavior: 'instant', block: 'start', inline: 'end' }))
  await page.evaluate(() => window.scrollBy({ left: 200, behavior: 'instant' }))
  expect(await page.evaluate(() => window.scrollX)).toBe(0)
  const b = (await select.boundingBox())!
  expect(b.x).toBeGreaterThanOrEqual(0)
})

test('1280px: the Access row is as before (one line, link first) and other buttons stay nowrap', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await signIn(page, 'owner')
  const card = await openWorkspace(page)
  const btns = card.locator('.btn')
  const [a, b] = [(await btns.nth(0).boundingBox())!, (await btns.nth(1).boundingBox())!]
  expect(await btns.nth(0).evaluate((el) => el.tagName)).toBe('A')
  expect(await btns.nth(1).evaluate((el) => el.tagName)).toBe('BUTTON')
  expect(Math.abs(a.y - b.y), 'same line').toBeLessThan(1)
  expect(a.x + a.width).toBeLessThanOrEqual(b.x)
  // Each label on one line: the buttons keep their 40px height.
  expect(Math.round(a.height)).toBe(40)
  expect(Math.round(b.height)).toBe(40)

  // Done 5: the rule is scoped to this row; every other .btn on the page keeps nowrap.
  const others = await page.evaluate(() =>
    [...document.querySelectorAll('.btn')]
      .filter((el) => !el.closest('.set-access-actions'))
      .map((el) => getComputedStyle(el).whiteSpace),
  )
  expect(others.length).toBeGreaterThan(0)
  expect(new Set(others)).toEqual(new Set(['nowrap']))
})

test.describe('touch screen', () => {
  test.use({ hasTouch: true, isMobile: true })

  test('375px: the Access buttons are as tall as other Settings buttons (finger-sized, 44px)', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await signIn(page, 'owner')
    const card = await openWorkspace(page)
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), 'pointer: coarse emulated').toBe(true)

    // The plain .btn height ui.css gives a coarse pointer, read from the page's
    // other Settings buttons rather than hard-coded.
    const otherHeights = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.btn')]
        .filter((el) => !el.closest('.set-access-actions') && el.offsetParent !== null)
        .filter((el) => !/\bbtn-(sm|lg)\b/.test(el.className))
        .map((el) => Math.round(el.getBoundingClientRect().height)),
    )
    expect(otherHeights.length).toBeGreaterThan(0)
    const target = Math.max(...otherHeights)
    expect(target).toBeGreaterThanOrEqual(44)

    for (const btn of await card.locator('.btn').all()) {
      const h = (await btn.boundingBox())!.height
      expect(Math.round(h), 'Access button height on touch').toBeGreaterThanOrEqual(target)
    }
  })
})
