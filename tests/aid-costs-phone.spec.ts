/**
 * /app/aid, "Application fees & yearly costs" table at phone and desktop widths.
 *
 * History: #72 gave the table a 720px floor so it scrolled instead of squeezing,
 * and #157 pinned the School column so a scrolled row still said which school it
 * was. At 375px that still left Yearly cost and Net price off-screen on arrival
 * and cut the totals rows off (#178). Since #178 each row at ≤767px is a stacked
 * block: school name, then Yearly cost across the full width, then App fee,
 * Fee waived and Net price on one line. Nothing scrolls sideways, and every
 * value sits inside its own school's block. At ≥768px the table is unchanged.
 *
 * Backend: stubbed (pattern: school-req-actions.spec.ts). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { stickerCost } from '../src/lib/tuition'
import { COST_CELL_LABELS, COST_ROW_NAMES } from '../src/app/aid-copy'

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
// Home state NY, so every CA school is out-of-state with its in-state rate on a
// sub-line: the widest Yearly cost cell there is.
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
  app_fee: null as number | null,
  fee_waived: false,
  net_price: null,
})

// The tester's four CA schools (#178). Since #180 the UCs leave "Application
// fees due": it covers the two CSUs (one priced, one not tracked) and ends with
// the UC pointer, its longest note. The two UCs (one waived) bring the UC row.
const SCHOOLS = [
  { ...school(1, 'University of California, Los Angeles', 'CA', 68000, 38000, null), app_fee: 80, fee_waived: true },
  { ...school(2, 'University of California, Davis', 'CA', 70500, 40200, 'coa'), app_fee: 80 },
  { ...school(3, 'California State University, Long Beach', 'CA', 31600, 7400, 'tuition_fees'), app_fee: 70 },
  school(4, 'California Polytechnic State University, San Luis Obispo', 'CA', 62300, 33900, 'coa'),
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

/** The Aid costs table. By class: at phone widths its header row is hidden. */
const costTable = (page: Page) => page.locator('table.aid-costs')
const scroller = (page: Page) => page.locator('.table-scroll').filter({ has: costTable(page) })
/** One school's row, found by its name. */
const rowOf = (page: Page, name: string) =>
  costTable(page).locator('tbody tr').filter({ has: page.getByText(name, { exact: true }) })
/** The two totals rows ("Application fees due", "UC application (estimate)"): the rows after the schools. */
const totalRows = (page: Page) => costTable(page).locator('tbody tr').filter({ hasNot: page.locator('input') })

/**
 * Mean brightness of a 1px column of the scroller's own background, `dx` px
 * from its left edge, with the table hidden so only the background (and so the
 * scroll shadows) is painted. Sampled from a real screenshot, decoded in the
 * page's canvas.
 */
async function edgeBrightness(page: Page): Promise<{ left: number; mid: number; right: number }> {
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

test('the fixture: every school shows an out-of-state figure with the in-state one beneath', () => {
  for (const s of SCHOOLS) {
    const sc = stickerCost(s, HOME_STATE)
    expect(sc?.residency).toBe('out_of_state')
    expect(sc?.other?.residency).toBe('in_state')
  }
})

for (const width of [320, 375, 430]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } })

    test('no Yearly cost note or figure wraps onto a second line', async ({ page }) => {
      await openAid(page)
      const rows = costTable(page).locator('tbody tr').filter({ has: page.locator('td:nth-child(4) > span') })
      await expect(rows).toHaveCount(SCHOOLS.length)
      // Each text node in the cost cell (the figure, "out-of-state", "$38,000",
      // "in-state", "cost of attendance"…) must lay out as one line box.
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

    test('nothing scrolls sideways: not the page, not the table card (#178)', async ({ page }) => {
      await openAid(page)
      const m = await scroller(page).evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        docWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }))
      expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth)
      expect(m.docWidth).toBeLessThanOrEqual(m.innerWidth)
    })
  })
}

/** Every rendered line box of an element's text, as viewport rectangles. */
const textRects = (page: Page, sel: ReturnType<Page['locator']>) =>
  sel.evaluate((el) => {
    const r = document.createRange()
    r.selectNodeContents(el)
    return [...r.getClientRects()].filter((q) => q.width > 0).map((q) => ({ left: q.left, right: q.right }))
  })

/** Wait until the page has stopped scrolling (two animation frames in a row at the same scrollY). */
const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        let last = -1
        let still = 0
        const tick = () => {
          still = window.scrollY === last ? still + 1 : 0
          last = window.scrollY
          if (still >= 3) done()
          else requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }),
  )

for (const [width, height] of [
  [375, 812],
  [320, 568],
] as const) {
  test.describe(`on arrival at ${width}x${height} (#178)`, () => {
    test.use({ viewport: { width, height } })

    test('every school name and its Yearly cost, sub-lines included, are inside the viewport', async ({ page }) => {
      await openAid(page)
      for (const s of SCHOOLS) {
        const row = rowOf(page, s.name)
        await expect(row).toHaveCount(1)
        for (const [what, cell] of [
          ['name', row.locator('td').first()],
          ['yearly cost', row.locator('td:nth-child(4)')],
        ] as const) {
          const rects = await textRects(page, cell)
          expect(rects.length, `${s.name} ${what} has text`).toBeGreaterThan(0)
          for (const q of rects) {
            expect(q.left, `${s.name} ${what} starts on screen`).toBeGreaterThanOrEqual(0)
            expect(q.right, `${s.name} ${what} ends on screen`).toBeLessThanOrEqual(width)
          }
        }
        // The cost the student came for sits under the name, above the controls.
        const [nameBox, costBox, feeBox] = await Promise.all([
          row.locator('td').first().boundingBox(),
          row.locator('td:nth-child(4)').boundingBox(),
          row.getByRole('spinbutton', { name: COST_ROW_NAMES.appFee(s.name), exact: true }).boundingBox(),
        ])
        expect(costBox!.y).toBeGreaterThanOrEqual(nameBox!.y + nameBox!.height - 0.5)
        expect(feeBox!.y).toBeGreaterThanOrEqual(costBox!.y + costBox!.height - 0.5)
      }
    })

    test('each value in a block says what it is: the cell labels show', async ({ page }) => {
      await openAid(page)
      for (const s of SCHOOLS) {
        const row = rowOf(page, s.name)
        for (const label of Object.values(COST_CELL_LABELS)) {
          await expect(row.getByText(label, { exact: true })).toBeVisible()
        }
      }
    })

    test('the totals rows show their whole text on screen, with nothing clipped', async ({ page }) => {
      await openAid(page)
      const rows = totalRows(page)
      // "Application fees due" and the UC row (two UCs on the list).
      await expect(rows).toHaveCount(2)
      const cells = await rows.locator('td').all()
      expect(cells.length).toBe(4)
      for (const c of cells) {
        const m = await c.evaluate((el) => ({ text: el.textContent, sw: el.scrollWidth, cw: el.clientWidth }))
        expect(m.sw, `"${m.text}" is not clipped`).toBeLessThanOrEqual(m.cw)
        for (const q of await textRects(page, c)) {
          expect(q.left, `"${m.text}" starts on screen`).toBeGreaterThanOrEqual(0)
          expect(q.right, `"${m.text}" ends on screen`).toBeLessThanOrEqual(width)
        }
      }
    })

    test('Tab and Shift+Tab reach every control, each fully on screen and on top, keeping its name', async ({ page }) => {
      await openAid(page)
      const order = SCHOOLS.flatMap((s) => [
        COST_ROW_NAMES.appFee(s.name),
        COST_ROW_NAMES.waived(s.name),
        COST_ROW_NAMES.netPrice(s.name),
      ])
      await costTable(page).getByRole('spinbutton', { name: order[0], exact: true }).focus()
      const seen: string[] = []
      const check = async () => {
        // The page scrolls smoothly (base.css), so judge where focus comes to rest.
        await settle(page)
        const f = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement
          const r = el.getBoundingClientRect()
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
          return {
            name: el.getAttribute('aria-label') ?? el.tagName,
            inside: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
            onTop: !!hit && (hit === el || el.contains(hit)),
          }
        })
        seen.push(f.name)
        expect(f.inside, `${f.name} is fully inside the viewport`).toBe(true)
        expect(f.onTop, `${f.name} is not covered`).toBe(true)
      }
      await check()
      for (let i = 1; i < order.length; i++) {
        await page.keyboard.press('Tab')
        await check()
      }
      for (let i = 1; i < order.length; i++) {
        await page.keyboard.press('Shift+Tab')
        await check()
      }
      expect(seen).toEqual([...order, ...order.slice(0, -1).reverse()])

      // And they still work: type a net price, flip a waiver.
      const net = costTable(page).getByRole('spinbutton', { name: COST_ROW_NAMES.netPrice(SCHOOLS[3].name), exact: true })
      await net.fill('31000')
      await expect(net).toHaveValue('31000')
      const sw = costTable(page).getByRole('switch', { name: COST_ROW_NAMES.waived(SCHOOLS[3].name), exact: true })
      await sw.click()
      await expect(sw).toHaveAttribute('aria-checked', 'true')
    })
  })
}

test.describe('at 1280px the table is as it was before #178', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('five column headers in order, no cell labels, no sideways scroll, column widths as measured on main', async ({ page }) => {
    await openAid(page)
    const heads = costTable(page).locator('thead th')
    await expect(heads).toHaveText(['School', 'App fee', 'Waived?', 'Yearly cost', 'Your net price est.'])
    for (const h of await heads.all()) await expect(h).toBeVisible()
    // The phone labels are display:none here, so they are not read either.
    const labels = costTable(page).locator('.aid-cell-label')
    await expect(labels).toHaveCount(SCHOOLS.length * 4)
    for (const l of await labels.all()) await expect(l).toBeHidden()
    const m = await scroller(page).evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }))
    expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth)
    // The fixed columns keep their widths (110 / 80 / 130 before #178), and
    // every school row is one line of five cells side by side.
    const row = rowOf(page, SCHOOLS[1].name)
    const boxes = await row.locator('td').evaluateAll((tds) => tds.map((td) => td.getBoundingClientRect().toJSON()))
    expect(boxes).toHaveLength(5)
    expect(Math.round(boxes[1].width)).toBe(WIDE_WIDTHS.fee)
    expect(Math.round(boxes[2].width)).toBe(WIDE_WIDTHS.waived)
    expect(Math.round(boxes[4].width)).toBe(WIDE_WIDTHS.net)
    for (let i = 1; i < 5; i++) {
      expect(Math.round(boxes[i].top)).toBe(Math.round(boxes[0].top))
      expect(boxes[i].left).toBeGreaterThanOrEqual(boxes[i - 1].right - 0.5)
    }
  })

  test('the table fits with no scroll shadow', async ({ page }) => {
    await openAid(page)
    const b = await edgeBrightness(page)
    expect(Math.abs(b.mid - b.right)).toBeLessThan(2)
    expect(Math.abs(b.mid - b.left)).toBeLessThan(2)
  })
})

/** Measured (not declared) rendered widths of the fixed columns at 1280 on main 5964368, before #178. */
const WIDE_WIDTHS = { fee: 110, waived: 80, net: 147 }

/* ---- #157: every control in a cost row is named after its school. ---- */

/** A supporting adult who may see money and schools but not edit them. */
const supporter = {
  ...membership,
  role: 'supporter',
  perms: { finance: 'view', schools: 'view' },
  workspace: { ...membership.workspace, owner_id: '00000000-0000-4000-8000-0000000000ff' },
} as unknown as typeof membership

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
      for (const s of SCHOOLS) {
        const fee = costTable(page).getByRole('spinbutton', { name: COST_ROW_NAMES.appFee(s.name), exact: true })
        const net = costTable(page).getByRole('spinbutton', { name: COST_ROW_NAMES.netPrice(s.name), exact: true })
        const sw = costTable(page).getByRole('switch', { name: COST_ROW_NAMES.waived(s.name), exact: true })
        await expect(fee).toHaveCount(1)
        await expect(net).toHaveCount(1)
        await expect(sw).toHaveCount(1)
        if (member === supporter) {
          await expect(fee).toBeDisabled()
          await expect(net).toBeDisabled()
          await expect(sw).toBeDisabled()
        }
      }
      await expect(costTable(page).getByRole('spinbutton')).toHaveCount(SCHOOLS.length * 2)
      await expect(costTable(page).getByRole('switch')).toHaveCount(SCHOOLS.length)
      expect(await unnamedControls(page)).toEqual([])
    })
  })
}
