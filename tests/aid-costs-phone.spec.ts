/**
 * /app/aid, "Application fees & yearly costs" table at phone widths (work item #72).
 *
 * Before the fix the table had no floor width, so inside its `.table-scroll`
 * card it squeezed to the phone instead of scrolling: the Yearly cost notes
 * wrapped one word at a time ("out- / of- / state") and Net price est. sat
 * off-screen behind a shadow too thin to notice.
 *
 * Backend: stubbed (pattern: school-req-actions.spec.ts). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { stickerCost } from '../src/lib/tuition'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'aid-costs-phone@quadtest.dev'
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
  user_metadata: { name: 'Aid Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Aid Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }
// Home state NY, so UCLA (CA, two published rates) is out-of-state.
const HOME_STATE = 'NY'
const membership = {
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'owner',
  perms: {},
  created_at: NOW,
  profile,
  workspace: { id: WS_ID, name: 'Aid Test Workspace', owner_id: USER_ID, grad_year: 2027, home_state: HOME_STATE, created_at: NOW },
}

const school = (i: number, name: string, state: string, cost: number, costIn: number | null, basis: string | null) => ({
  id: `00000000-0000-4000-8000-0000000000b${i}`,
  workspace_id: WS_ID,
  catalog_id: null,
  name,
  category: null,
  position: i,
  hidden_at: null,
  notes: null,
  created_at: NOW,
  state,
  cost,
  cost_in_state: costIn,
  residency: null,
  cost_basis: basis,
  app_fee: null,
  fee_waived: false,
  net_price: null,
})

const SCHOOLS = [
  school(1, 'University of California, Los Angeles', 'CA', 68000, 38000, null),
  school(2, 'Quadtest Hill College', 'MA', 82730, null, null),
  school(3, 'University of Michigan', 'MI', 86405, 35450, 'coa'),
]

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function openAid(page: Page) {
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
  await page.goto('/app/aid')
  await expect(costTable(page).getByText(SCHOOLS[0].name)).toBeVisible()
}

/** The Aid costs table: the one whose header row names the Yearly cost column. */
const costTable = (page: Page) => page.locator('table').filter({ has: page.getByRole('columnheader', { name: 'Yearly cost' }) })
const scroller = (page: Page) => page.locator('.table-scroll').filter({ has: costTable(page) })

/**
 * Mean brightness of a 1px column of the scroller's own background, `dx` px
 * from its left edge, with the table hidden so only the background (and so the
 * scroll shadows) is painted. Sampled from a real screenshot, decoded in the
 * page's canvas.
 */
async function edgeBrightness(page: Page): Promise<{ left: number; mid: number; right: number }> {
  // Pin the element first: getByRole skips hidden nodes, so the filtered
  // locator stops matching once the table is hidden.
  const box = await scroller(page).elementHandle()
  await box!.evaluate((el) => (el.querySelector('table')!.style.visibility = 'hidden'))
  const png = await box!.screenshot()
  await box!.evaluate((el) => (el.querySelector('table')!.style.visibility = ''))
  return page.evaluate(async (b64) => {
    const img = new Image()
    img.src = `data:image/png;base64,${b64}`
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.width
    c.height = img.height
    const ctx = c.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    const col = (x: number) => {
      const d = ctx.getImageData(x, Math.floor(img.height * 0.25), 1, Math.floor(img.height * 0.5)).data
      let sum = 0
      for (let i = 0; i < d.length; i += 4) sum += (d[i] + d[i + 1] + d[i + 2]) / 3
      return sum / (d.length / 4)
    }
    // 3px in: past the card's 1px border, well inside the 11px shadow.
    return { left: col(3), mid: col(Math.floor(img.width / 2)), right: col(img.width - 4) }
  }, png.toString('base64'))
}

test('the UCLA fixture really shows an out-of-state figure with the in-state one beneath', () => {
  const sc = stickerCost(SCHOOLS[0], HOME_STATE)
  expect(sc?.residency).toBe('out_of_state')
  expect(sc?.other?.residency).toBe('in_state')
})

for (const width of [320, 375, 430]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } })

    test('no Yearly cost note or figure wraps onto a second line', async ({ page }) => {
      await openAid(page)
      const rows = costTable(page).locator('tbody tr').filter({ has: page.locator('td:nth-child(4) > span') })
      await expect(rows).toHaveCount(SCHOOLS.length)
      // Each text node in the cost cell (the figure, "out-of-state", "$38,000",
      // "in-state", "basis unknown"…) must lay out as one line box.
      const broken = await rows.evaluateAll((trs) =>
        trs.flatMap((tr) => {
          const cell = tr.querySelector('td:nth-child(4)')!
          const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
          const out: string[] = []
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            if (!n.textContent?.trim()) continue
            const r = document.createRange()
            r.selectNodeContents(n)
            const lines = new Set([...r.getClientRects()].filter((q) => q.width > 0).map((q) => Math.round(q.top)))
            if (lines.size !== 1) out.push(`${n.textContent} (${lines.size} lines)`)
          }
          return out
        }),
      )
      expect(broken).toEqual([])
    })

    test('the table scrolls inside its card, and the page does not scroll sideways', async ({ page }) => {
      await openAid(page)
      const m = await scroller(page).evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        docWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }))
      expect(m.scrollWidth).toBeGreaterThan(m.clientWidth)
      expect(m.docWidth).toBeLessThanOrEqual(m.innerWidth)
    })
  })
}

test.describe('at 375px', () => {
  test.use({ viewport: { width: 375, height: 800 } })

  test('a right-edge scroll shadow shows before scrolling, and Net price can be reached and typed into', async ({ page }) => {
    await openAid(page)
    const before = await edgeBrightness(page)
    // The shadow darkens the right edge; the left edge stays the card's colour.
    expect(before.mid - before.right).toBeGreaterThan(8)
    expect(Math.abs(before.mid - before.left)).toBeLessThan(2)

    await scroller(page).evaluate((el) => (el.scrollLeft = el.scrollWidth))
    const after = await edgeBrightness(page)
    expect(Math.abs(after.mid - after.right)).toBeLessThan(2)
    expect(after.mid - after.left).toBeGreaterThan(8)

    const net = costTable(page).locator('tbody tr').first().locator('td:nth-child(5) input')
    const [inBox, wrap] = await Promise.all([net.boundingBox(), scroller(page).boundingBox()])
    expect(inBox!.x).toBeGreaterThanOrEqual(wrap!.x)
    expect(inBox!.x + inBox!.width).toBeLessThanOrEqual(wrap!.x + wrap!.width)
    await net.fill('31000')
    await expect(net).toHaveValue('31000')
  })
})

test.describe('at 1360px', () => {
  test.use({ viewport: { width: 1360, height: 900 } })

  test('the table fits with no sideways scroll and no shadow', async ({ page }) => {
    await openAid(page)
    const m = await scroller(page).evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }))
    expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth)
    const b = await edgeBrightness(page)
    expect(Math.abs(b.mid - b.right)).toBeLessThan(2)
    expect(Math.abs(b.mid - b.left)).toBeLessThan(2)
  })
})
