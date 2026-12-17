/**
 * Aid & costs: a scholarship row fits a phone (work item #71).
 *
 * Each Scholarships row (.card.sch-row) was one flex line with no wrap. The
 * name block shared it with a 130px status select and the edit and delete
 * icon buttons, so at 375px a long name broke one word per line, and the
 * external-link icon floated apart from the name. Below the narrow-width
 * breakpoint the row now wraps: name, amount and due date on top at full
 * width, the controls on one line under them. 1360px is unchanged.
 *
 * Backend: stubbed (pattern: masthead-reflow.spec.ts). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'aid-sch-row@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'

const LONG = 'Coca-Cola Scholars Program Scholarship for Community Leadership'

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
  user_metadata: { name: 'Aid Tester' },
  identities: [],
  created_at: NOW,
}

const profile = {
  id: USER_ID,
  name: 'Aid Tester',
  email: EMAIL,
  role_hint: 'student',
  onboarded: true,
  created_at: NOW,
}

const membershipFor = (perms: Record<string, string>) => ({
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'owner',
  perms,
  created_at: NOW,
  profile,
  workspace: { id: WS_ID, name: 'Aid Row Test', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW },
})

const sch = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  workspace_id: WS_ID,
  name,
  amount: 20000,
  deadline: '2027-10-31',
  status: 'applying',
  url: 'https://example.org/scholarship',
  notes: '',
  created_by: USER_ID,
  created_at: NOW,
  updated_at: NOW,
  ...extra,
})

const SCHOLARSHIPS = [
  sch('00000000-0000-4000-8000-0000000000b1', LONG),
  sch('00000000-0000-4000-8000-0000000000b2', 'Elks Most Valuable Student', { amount: 4000 }),
]

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

async function stubBackend(page: Page, perms: Record<string, string>) {
  const membership = membershipFor(perms)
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
    if (req.method() === 'GET' && path.endsWith('/scholarships')) return json(route, SCHOLARSHIPS)
    if (req.method() === 'POST') return route.fulfill({ status: 201, body: '' })
    return json(route, one ? null : [], 200, { 'content-range': '*/0' })
  })

  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})
}

async function openAid(page: Page, width: number, perms: Record<string, string> = {}) {
  await page.setViewportSize({ width, height: 800 })
  await stubBackend(page, perms)
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/aid')
  await expect(page.locator('.sch-row').filter({ hasText: LONG })).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(150)
}

type Rect = { left: number; right: number; top: number; bottom: number; width: number }

/** Geometry of the long scholarship's row, measured in the page. */
function measure(page: Page) {
  return page.locator('.sch-row').filter({ hasText: LONG }).evaluate((row) => {
    const r = (el: Element | null): Rect | null => {
      if (!el) return null
      const b = el.getBoundingClientRect()
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width }
    }
    const cs = getComputedStyle(row)
    const inner = row.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
    const text = row.firstElementChild as HTMLElement
    const strong = row.querySelector('strong') as HTMLElement
    // One rect per rendered line of the name.
    const range = document.createRange()
    range.selectNodeContents(strong)
    const byTop = new Map<number, Rect>()
    for (const b of Array.from(range.getClientRects())) {
      const key = Math.round(b.top)
      const prev = byTop.get(key)
      byTop.set(key, {
        left: Math.min(prev?.left ?? b.left, b.left),
        right: Math.max(prev?.right ?? b.right, b.right),
        top: b.top,
        bottom: b.bottom,
        width: 0,
      })
    }
    const lines = [...byTop.values()].sort((a, b) => a.top - b.top)
    return {
      inner,
      text: r(text)!,
      lines,
      link: r(row.querySelector('a[href]')),
      select: r(row.querySelector('select'))!,
      edit: r(row.querySelector('button[aria-label^="Edit"]')),
      del: r(row.querySelector('button[aria-label^="Delete"]')),
    }
  })
}

for (const width of [320, 375, 430]) {
  test(`${width}px: the name gets the full width and the controls share one line under it`, async ({ page }) => {
    await openAid(page, width)
    const m = await measure(page)

    // 1. The text block spans the card's content width.
    expect(m.text.width, 'text block width vs card inner width').toBeGreaterThanOrEqual(0.9 * m.inner)
    if (width === 375) expect(m.lines.length, 'name lines at 375px').toBeLessThanOrEqual(3)

    // 2. Select, edit and delete sit on one line, below the text block.
    const controls = [m.select, m.edit!, m.del!]
    expect(m.edit && m.del, 'owner sees edit and delete').toBeTruthy()
    for (const c of controls) expect(c.top, 'control top vs text bottom').toBeGreaterThanOrEqual(m.text.bottom)
    const tops = controls.map((c) => c.top)
    expect(Math.max(...tops) - Math.min(...tops), 'controls share a top').toBeLessThanOrEqual(4)

    // 4. The link icon sits by the name's last word, not at the row's far edge.
    const last = m.lines[m.lines.length - 1]
    const link = m.link!
    const sameLine = link.top < last.bottom && link.bottom > last.top
    expect(sameLine, 'link icon on the name’s last line').toBe(true)
    expect(link.left - last.right, 'gap between name end and link icon').toBeLessThanOrEqual(8)

    // 3. No sideways scroll.
    const { scroll, inner } = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      inner: window.innerWidth,
    }))
    expect(scroll, 'document scrollWidth vs innerWidth').toBeLessThanOrEqual(inner)
  })
}

test('1360px: text, select, edit and delete stay on one line; the select stays 130px', async ({ page }) => {
  await openAid(page, 1360)
  const m = await measure(page)
  expect(Math.round(m.select.width)).toBe(130)
  // Controls sit to the right of the text block, on the same line.
  for (const c of [m.select, m.edit!, m.del!]) {
    expect(c.left, 'control right of the text').toBeGreaterThanOrEqual(m.text.right)
    expect(c.top, 'control within the row line').toBeLessThan(m.text.bottom)
  }
  // The link icon still follows the name.
  const last = m.lines[m.lines.length - 1]
  expect(m.link!.left - last.right).toBeLessThanOrEqual(8)
})

test('375px, view-only finance: the name has the full width and the disabled select sits below it', async ({
  page,
}) => {
  await openAid(page, 375, { finance: 'view' })
  const m = await measure(page)
  expect(m.edit, 'no edit button').toBeNull()
  expect(m.del, 'no delete button').toBeNull()
  await expect(page.locator('.sch-row').filter({ hasText: LONG }).locator('select')).toBeDisabled()
  expect(m.text.width).toBeGreaterThanOrEqual(0.9 * m.inner)
  expect(m.select.top).toBeGreaterThanOrEqual(m.text.bottom)
})
