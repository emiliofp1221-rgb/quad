/**
 * #161: the sticky masthead must not cover a control that keyboard focus
 * scrolls into view (WCAG 2.4.11 Focus Not Obscured).
 *
 * Moving backwards (Shift+Tab) up a long page, the browser scrolls each newly
 * focused control to the top edge of the scrollport. Without a
 * scroll-padding-top that counts the masthead (`--chrome-h`), that edge is
 * behind the masthead.
 *
 * - done 1: while the app shell is mounted, html's scroll-padding-top is
 *   --chrome-h plus a gap (read from the token, so the check reads the token).
 * - done 2, 3: on /app/aid at 375×812, 320×640 and 1280×800, and on
 *   /app/profile at 375×812: focus the last control on the page, then
 *   Shift+Tab back up to the masthead. After every press the focused control
 *   is the element hit at its own centre, and its top is at or below the
 *   masthead's bottom.
 * - done 5: on the marketing site html has no scroll-padding-top, so its own
 *   scroll-margin-top anchors land where they did (checked on /for-counselors #desk).
 *
 * Backend: stubbed (pattern: aid-costs-phone.spec.ts). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'masthead-focus@quadtest.dev'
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
  user_metadata: { name: 'Focus Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Focus Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }
const membership = {
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'owner',
  perms: {},
  created_at: NOW,
  profile,
  workspace: { id: WS_ID, name: 'Focus Test Workspace', owner_id: USER_ID, grad_year: 2027, home_state: 'NY', created_at: NOW },
}

// Enough schools that the Aid page is long even on a desktop window.
const SCHOOLS = Array.from({ length: 14 }, (_, i) => ({
  id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`,
  workspace_id: WS_ID,
  catalog_id: null,
  name: `Quadtest College ${i + 1}`,
  category: null,
  position: i,
  hidden_at: null,
  notes: null,
  created_at: NOW,
  state: i % 2 ? 'CA' : 'MA',
  cost: 60000 + i * 1000,
  cost_in_state: i % 2 ? 30000 : null,
  residency: null,
  cost_basis: null,
  app_fee: null,
  fee_waived: false,
  net_price: null,
}))

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function signIn(page: Page) {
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
    if (path.endsWith('/list_schools') && req.method() === 'GET') return json(route, one ? SCHOOLS[0] : SCHOOLS)
    if (path.endsWith('/list_schools') && req.method() === 'HEAD')
      return route.fulfill({ status: 200, headers: { 'content-range': `*/${SCHOOLS.length}` }, body: '' })
    return json(route, one ? null : [])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
}

/** Wait until the window has stopped scrolling (base.css scrolls smoothly). */
async function settle(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        let last = -1
        let still = 0
        const tick = () => {
          const y = window.scrollY
          still = y === last ? still + 1 : 0
          last = y
          if (still >= 4) done()
          else requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }),
  )
}

/** Focus the last tabbable control below the masthead and bring it into view. */
async function focusLastControl(page: Page) {
  await page.evaluate(() => {
    const all = Array.from(
      document.querySelectorAll<HTMLElement>('.main a[href], .main button, .main input, .main select, .main textarea, .main [tabindex]'),
    ).filter(
      (el) =>
        !el.closest('.masthead') &&
        el.tabIndex >= 0 &&
        !(el as HTMLButtonElement).disabled &&
        el.getClientRects().length > 0 &&
        getComputedStyle(el).visibility !== 'hidden',
    )
    const last = all[all.length - 1]
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })
    last.focus()
  })
  await settle(page)
}

type Sight = {
  label: string
  inMasthead: boolean
  tiny: boolean
  hitIsControl: boolean
  top: number
  mastBottom: number
  scrollY: number
}

/** What the focused control looks like on screen. */
const sight = (page: Page): Promise<Sight> =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement
    const mast = document.querySelector('.masthead')!.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    // Sample the centre of the part of the control that its scrolling boxes
    // let through: a wide input cut off sideways by a table scroller is a
    // separate (horizontal) matter. Vertically this is the control's centre
    // unless a scroller clips it, and the top check below is unclipped.
    let left = Math.max(r.left, 0)
    let right = Math.min(r.right, window.innerWidth)
    for (let p = el.parentElement; p; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX
      if (o === 'visible') continue
      const pr = p.getBoundingClientRect()
      left = Math.max(left, pr.left)
      right = Math.min(right, pr.right)
    }
    const hit = right > left ? document.elementFromPoint((left + right) / 2, r.top + r.height / 2) : null
    return {
      label: `${el.tagName.toLowerCase()} "${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40) ?? ''}" at x ${r.left.toFixed(0)}–${r.right.toFixed(0)}, hit ${hit ? hit.tagName.toLowerCase() + '.' + hit.className : 'nothing'}`,
      inMasthead: !!el.closest('.masthead'),
      tiny: r.width < 2 || r.height < 2,
      hitIsControl: !!hit && (hit === el || el.contains(hit)),
      top: r.top,
      mastBottom: mast.bottom,
      scrollY: window.scrollY,
    }
  })

/** Shift+Tab from the last control up to the masthead, checking every stop. */
async function walkUp(page: Page) {
  await focusLastControl(page)
  const start = await sight(page)
  expect(start.scrollY, 'the page is long enough to scroll').toBeGreaterThan(200)

  const covered: string[] = []
  let checked = 0
  for (let i = 0; i < 400; i++) {
    await page.keyboard.press('Shift+Tab')
    await settle(page)
    const s = await sight(page)
    if (s.inMasthead) break
    if (s.tiny) continue
    checked++
    if (!s.hitIsControl || s.top < s.mastBottom - 0.5)
      covered.push(`${s.label}: top ${s.top.toFixed(1)} vs masthead ${s.mastBottom.toFixed(1)}, hit itself: ${s.hitIsControl}`)
  }
  expect(checked, 'walked past several controls').toBeGreaterThan(3)
  expect(covered, 'controls focused under the masthead').toEqual([])
  expect((await sight(page)).inMasthead, 'reached the masthead').toBe(true)
}

const PAGES: { path: string; ready: (page: Page) => Promise<void>; sizes: [number, number][] }[] = [
  {
    path: '/app/aid',
    ready: (page) => expect(page.getByText(SCHOOLS[SCHOOLS.length - 1].name).first()).toBeVisible(),
    sizes: [
      [375, 812],
      [320, 640],
      [1280, 800],
    ],
  },
  {
    path: '/app/profile',
    ready: (page) => expect(page.locator('.main input').first()).toBeVisible(),
    sizes: [[375, 812]],
  },
]

for (const { path, ready, sizes } of PAGES)
  for (const [width, height] of sizes)
    test.describe(`${path} at ${width}×${height}`, () => {
      test.use({ viewport: { width, height } })

      test('Shift+Tab up the page never lands a control under the masthead (done 2, 3)', async ({ page }) => {
        await signIn(page)
        await page.goto(path)
        await ready(page)
        await walkUp(page)
      })
    })

test.describe('the scroll padding comes from the token (done 1)', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  test('app shell: html scroll-padding-top is --chrome-h plus a small gap', async ({ page }) => {
    await signIn(page)
    await page.goto('/app/aid')
    await expect(page.locator('.masthead')).toBeVisible()
    const s = await page.evaluate(() => {
      const html = document.documentElement
      const before = parseFloat(getComputedStyle(html).scrollPaddingTop)
      const chrome = parseFloat(getComputedStyle(html).getPropertyValue('--chrome-h'))
      // Change the token: the padding must follow it.
      html.style.setProperty('--chrome-h', '150px')
      const after = parseFloat(getComputedStyle(html).scrollPaddingTop)
      html.style.removeProperty('--chrome-h')
      return { before, chrome, after }
    })
    expect(s.chrome).toBeGreaterThan(0)
    expect(s.before - s.chrome, 'gap above the control').toBeGreaterThanOrEqual(8)
    expect(s.before - s.chrome, 'gap above the control').toBeLessThanOrEqual(24)
    expect(s.after - 150, 'follows the token').toBe(s.before - s.chrome)
  })
})

test.describe('marketing site is unchanged (done 5)', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('html has no scroll-padding-top, and #desk still lands at its own 86px margin', async ({ page }) => {
    await page.goto('/for-counselors')
    const pricing = page.locator('section.ed-sec#desk')
    await expect(pricing).toBeAttached()
    const pad = await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingTop)
    expect(pad).toBe('auto')
    await pricing.evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }))
    await settle(page)
    const top = await pricing.evaluate((el) => el.getBoundingClientRect().top)
    const margin = await pricing.evaluate((el) => parseFloat(getComputedStyle(el).scrollMarginTop))
    expect(Math.abs(top - margin), `lands at its scroll-margin-top (${margin}px)`).toBeLessThanOrEqual(2)
  })
})
