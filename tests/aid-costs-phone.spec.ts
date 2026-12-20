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
import { COST_ROW_NAMES } from '../src/app/aid-copy'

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

async function openAid(page: Page, member: typeof membership = membership) {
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
    if (path.endsWith('/workspace_members')) return json(route, one ? member : [member])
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

  test('the School column draws no edge line where nothing scrolls under it (#157)', async ({ page }) => {
    await openAid(page)
    const lines = await edgeLines(page)
    expect(lines.length).toBeGreaterThan(SCHOOLS.length)
    expect(lines).toEqual(Array(lines.length).fill(false))
  })
})

/* ---- #157: every control in a cost row is named after its school, and the
   School column stays in view while the other columns scroll under it. ---- */

/** A supporting adult who may see money and schools but not edit them. */
const supporter = {
  ...membership,
  role: 'supporter',
  perms: { finance: 'view', schools: 'view' },
  workspace: { ...membership.workspace, owner_id: '00000000-0000-4000-8000-0000000000ff' },
} as unknown as typeof membership

/**
 * For each School-column cell, whether a line is painted on its right edge:
 * the cell's last pixel column is darker than a pixel 4px in, which is still
 * inside the cell's 12px padding, so it is background, never text.
 */
async function edgeLines(page: Page): Promise<boolean[]> {
  const cells = await costTable(page).locator('th:first-child, td:first-child').all()
  const out: boolean[] = []
  for (const c of cells) {
    const b = (await c.boundingBox())!
    const png = await page.screenshot({ clip: { x: Math.ceil(b.x + b.width) - 5, y: Math.floor(b.y + b.height / 2), width: 5, height: 1 } })
    const px = await page.evaluate(async (s) => {
      const i = new Image()
      i.src = `data:image/png;base64,${s}`
      await i.decode()
      const cv = document.createElement('canvas')
      cv.width = i.width
      cv.height = 1
      const x = cv.getContext('2d')!
      x.drawImage(i, 0, 0)
      const d = x.getImageData(0, 0, i.width, 1).data
      return Array.from({ length: i.width }, (_, k) => (d[k * 4] + d[k * 4 + 1] + d[k * 4 + 2]) / 3)
    }, png.toString('base64'))
    out.push(px[0] - Math.min(...px.slice(-2)) > 6)
  }
  return out
}

/** Controls in the cost table whose accessible name is empty. */
async function unnamedControls(page: Page) {
  const snap = await costTable(page).ariaSnapshot()
  // A named control renders as `- spinbutton "Name"`; an unnamed one has no quoted name.
  return snap.split('\n').filter((l) => /^\s*- (spinbutton|switch)\b(?! ")/.test(l))
}

for (const [who, member] of [
  ['the student', membership],
  ['a supporting adult (read-only)', supporter],
] as const) {
  test.describe(`cost row names, as ${who}`, () => {
    test.use({ viewport: { width: 375, height: 812 } })

    test('the App fee and net price inputs are named after their school, and no control is unnamed', async ({ page }) => {
      await openAid(page, member)
      for (const s of [SCHOOLS[0], SCHOOLS[2]]) {
        const fee = costTable(page).getByRole('spinbutton', { name: COST_ROW_NAMES.appFee(s.name), exact: true })
        const net = costTable(page).getByRole('spinbutton', { name: COST_ROW_NAMES.netPrice(s.name), exact: true })
        await expect(fee).toHaveCount(1)
        await expect(net).toHaveCount(1)
        if (member === supporter) {
          await expect(fee).toBeDisabled()
          await expect(net).toBeDisabled()
        }
      }
      await expect(costTable(page).getByRole('spinbutton')).toHaveCount(SCHOOLS.length * 2)
      await expect(costTable(page).getByRole('switch')).toHaveCount(SCHOOLS.length)
      expect(await unnamedControls(page)).toEqual([])
    })

    test('scrolled fully right, the School header and every school name stay in view beside the net price input', async ({ page }) => {
      await openAid(page, member)
      const box = scroller(page)
      await box.evaluate((el) => (el.scrollLeft = el.scrollWidth - el.clientWidth))
      expect(await box.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
      const wrap = (await box.boundingBox())!
      const inside = (r: { x: number; width: number }) => r.x >= wrap.x - 0.5 && r.x + r.width <= wrap.x + wrap.width + 0.5

      const head = (await costTable(page).getByRole('columnheader', { name: 'School' }).boundingBox())!
      expect(inside(head)).toBe(true)

      for (const s of SCHOOLS) {
        const row = costTable(page).getByRole('row').filter({ has: page.getByText(s.name, { exact: true }) })
        const name = row.locator('td').first()
        const net = row.getByRole('spinbutton', { name: COST_ROW_NAMES.netPrice(s.name), exact: true })
        const [nb, ib] = [(await name.boundingBox())!, (await net.boundingBox())!]
        expect(inside(nb), `${s.name} cell inside the scroller`).toBe(true)
        expect(inside(ib), `${s.name} net price inside the scroller`).toBe(true)
        // Beside it, not underneath it.
        expect(ib.x).toBeGreaterThanOrEqual(nb.x + nb.width - 0.5)
        // Nothing from another column is painted over the name: the topmost
        // element at the name's centre is inside the School cell.
        const top = await name.evaluate((td) => {
          const r = td.querySelector('strong')!.getBoundingClientRect()
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
          return !!hit && td.contains(hit)
        })
        expect(top, `${s.name} is the topmost thing in its cell`).toBe(true)
      }
    })

    test('the School column is opaque with an edge line, and the fees total label stays readable', async ({ page }) => {
      await openAid(page, member)
      const box = scroller(page)
      await box.evaluate((el) => (el.scrollLeft = el.scrollWidth - el.clientWidth))
      const firstCells = costTable(page).locator('th:first-child, td:first-child')
      const styles = await firstCells.evaluateAll((els) =>
        els.map((el) => {
          const cs = getComputedStyle(el)
          return { position: cs.position, bg: cs.backgroundColor }
        }),
      )
      expect(styles.length).toBeGreaterThan(SCHOOLS.length)
      // The edge line is painted (not just declared) at the column's right edge.
      expect(await edgeLines(page)).toEqual(Array(styles.length).fill(true))
      for (const st of styles) {
        expect(st.position).toBe('sticky')
        // Opaque: rgb(...) or rgba(..., 1), never transparent.
        expect(st.bg).toMatch(/^rgb\(|rgba\([^)]*,\s*1\)$/)
      }
      // The "Application fees due" label is the first cell of the row after
      // the schools; it stays inside the scroller and on top.
      const total = costTable(page).locator('tbody tr').nth(SCHOOLS.length).locator('td').first()
      const [tb, wrap] = [(await total.boundingBox())!, (await box.boundingBox())!]
      expect(tb.x).toBeGreaterThanOrEqual(wrap.x - 0.5)
      expect(tb.x + tb.width).toBeLessThanOrEqual(wrap.x + wrap.width + 0.5)
      const onTop = await total.evaluate((td) => {
        const r = td.getBoundingClientRect()
        const hit = document.elementFromPoint(r.x + Math.min(20, r.width / 2), r.y + r.height / 2)
        return !!hit && td.contains(hit)
      })
      expect(onTop).toBe(true)
    })
  })
}

/**
 * The focused control, measured against the sticky School column: is any of it
 * underneath the column, and is the control the topmost thing at its own left
 * edge? (WCAG 2.4.11, review #1037.)
 */
async function focusedClearOfSchool(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement
    const head = document.querySelector('.aid-costs th:first-child')!.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    const hit = document.elementFromPoint(r.x + 2, r.y + r.height / 2)
    return {
      name: el.getAttribute('aria-label') ?? el.tagName,
      clear: r.x >= head.right - 0.5,
      onTop: !!hit && (hit === el || el.contains(hit)),
    }
  })
}

for (const width of [320, 375]) {
  test.describe(`keyboard focus stays clear of the School column at ${width} px (#157)`, () => {
    test.use({ viewport: { width, height: 812 } })

    test('Tab and Shift+Tab through a row never leave the focused control under the School column', async ({ page }) => {
      await openAid(page)
      const [first, second] = [SCHOOLS[0].name, SCHOOLS[1].name]
      const forward = [COST_ROW_NAMES.waived(second), COST_ROW_NAMES.netPrice(second)]
      const back = [COST_ROW_NAMES.waived(second), COST_ROW_NAMES.appFee(second)]
      // Start on the row above's net price, so the scroller sits fully right,
      // as it does when a student has just filled that row in.
      await costTable(page).getByRole('spinbutton', { name: COST_ROW_NAMES.netPrice(first), exact: true }).focus()
      await page.keyboard.press('Tab')
      const seen: string[] = []
      const check = async () => {
        const f = await focusedClearOfSchool(page)
        seen.push(f.name)
        expect(f.clear, `${f.name} is not under the School column`).toBe(true)
        expect(f.onTop, `${f.name} is on top at its left edge`).toBe(true)
      }
      await check()
      for (const _ of forward) {
        await page.keyboard.press('Tab')
        await check()
      }
      for (const _ of back) {
        await page.keyboard.press('Shift+Tab')
        await check()
      }
      expect(seen).toEqual([COST_ROW_NAMES.appFee(second), ...forward, ...back])
    })
  })
}
