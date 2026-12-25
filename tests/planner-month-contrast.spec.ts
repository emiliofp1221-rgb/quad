/**
 * Work item #252: words in Planner > Month are never faded.
 *
 * Done entries and everything in the "spill-over" days (`.dim`: days from last
 * or next month that fill out the grid) were drawn with an opacity or a border
 * colour, 1.4:1 to 2.4:1. The numbers below are what the plan promises:
 * - every text in every day measures at least 4.5:1 as drawn, opacity counted,
 *   at rest, on hover and on the selected day;
 * - no element from a text up to its day's button has an opacity below 1;
 * - done is still struck and quieter than open; spill-over day numbers still
 *   differ from this month's in colour and in weight.
 *
 * Signed-in stub (pattern: planner-add-date.spec.ts), no backend. The clock is
 * fixed, so December 2026 runs 30 November to 10 January.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { PLANNER_LINKS } from '../src/lib/deadlines-shape'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`

const USER_ID = '11111111-1111-4111-8111-111111111252'
const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000252'
const NOW = '2026-12-11T00:00:00.000Z'
const AA = 4.5

/* Both months on screen get every mix: an open and a done task, a pile of three
   open applications and a pile of three submitted ones. */
const TASK_DAYS = ['2026-11-30', '2026-12-03', '2026-12-29', '2027-01-07']
const PILES = [
  ['2026-12-01', 'submitted'],
  ['2026-12-15', 'applying'],
  ['2027-01-01', 'applying'],
  ['2027-01-05', 'submitted'],
] as const
const CROWDED = '2026-12-10' // five tasks: three lines, then "+2 more"

const task = (id: string, due_date: string, status: 'todo' | 'done') => ({
  id, workspace_id: WS, title: `${status === 'done' ? 'Sent' : 'Send'} form ${id}`, notes: '', assigned_to: USER_ID,
  due_date, status, list_school_id: null, position: 0, created_by: USER_ID, created_at: NOW, updated_at: NOW,
})
const TASKS = [
  ...TASK_DAYS.flatMap((d, i) => [task(`o${i}`, d, 'todo'), task(`d${i}`, d, 'done')]),
  ...[0, 1, 2, 3, 4].map((i) => task(`c${i}`, CROWDED, 'todo')),
]
const SCHOOLS = PILES.flatMap(([round_date, app_status], p) =>
  [0, 1, 2].map((i) => ({
    id: `dddddddd-dddd-4ddd-8ddd-0000000000${p}${i}`, workspace_id: WS, name: `College ${p}${i}`,
    round: 'rd', round_date, app_status, position: i, created_at: NOW, updated_at: NOW,
  })),
)

async function openMonth(page: Page, opts: { width?: number; now?: string } = {}) {
  await page.clock.setFixedTime(new Date(opts.now ?? '2026-12-27T12:00:00'))
  await page.setViewportSize({ width: opts.width ?? 1360, height: 1000 })
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'student-252@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Test Person', email: user.email, role_hint: 'student', onboarded: true, created_at: NOW }
  const workspace = { id: WS, name: 'My applications', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW }
  const mine = { workspace_id: WS, user_id: USER_ID, role: 'owner', perms: {}, title: null, created_at: NOW }
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.UTC(2030, 0, 1) / 1000), user,
  }
  await page.addInitScript(([k, v]) => localStorage.setItem(k, v), [STORAGE_KEY, JSON.stringify(session)] as const)
  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
  await page.routeWebSocket(/realtime/, () => {})
  await page.route(`${SUPABASE_URL}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204 })
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path.startsWith('/rest/v1/')) {
      const table = path.slice('/rest/v1/'.length)
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') rows = url.searchParams.has('user_id') ? [{ ...mine, workspace }] : [{ ...mine, profile }]
      else if (table === 'tasks') rows = TASKS
      else if (table === 'list_schools') rows = SCHOOLS
      if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
        if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    return json(route, 404, {})
  })
  await page.goto(PLANNER_LINKS.month)
  await expect(page.locator('.cal-cell')).toHaveCount(42)
  await expect(page.locator('.cal-entry').first()).toBeAttached()
}

type Text = {
  text: string; kind: 'num' | 'entry' | 'other'; dim: boolean; today: boolean; done: boolean; lead: boolean
  ratio: number; minOpacity: number; color: string; weight: string; size: string; struck: boolean
}

/** Every visible text in the days matched by `selector`, as drawn: each opacity from the text up to
    the day's button is composited, over the backgrounds from the page up to the text. */
const texts = (page: Page, selector = '.cal-cell') =>
  page.evaluate((sel) => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const rgba = (c: string) => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = c
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
      return { rgb: [r, g, b], a: a / 255 }
    }
    const over = (top: number[], a: number, under: number[]) => top.map((v, i) => v * a + under[i] * (1 - a))
    const lum = (c: number[]) => {
      const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const out: Text[] = []
    for (const cell of document.querySelectorAll<HTMLElement>(sel)) {
      // What is behind the button: the nearest ancestors' backgrounds, over white.
      const behind: HTMLElement[] = []
      for (let e = cell.parentElement; e; e = e.parentElement) behind.unshift(e)
      let page = [255, 255, 255]
      for (const e of behind) {
        const b = rgba(getComputedStyle(e).backgroundColor)
        page = over(b.rgb, b.a, page)
      }
      for (const el of cell.querySelectorAll<HTMLElement>('*')) {
        const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())
        if (!own || el.getClientRects().length === 0) continue
        const chain: HTMLElement[] = []
        for (let e: HTMLElement | null = el; e; e = e === cell ? null : e.parentElement) chain.unshift(e)
        // Paint outermost first; a group's opacity fades its own background and everything inside it.
        const paint = (i: number, under: number[], withText: boolean): number[] => {
          const s = getComputedStyle(chain[i])
          const b = rgba(s.backgroundColor)
          let c = over(b.rgb, b.a, under)
          if (i < chain.length - 1) c = paint(i + 1, c, withText)
          else if (withText) {
            const t = rgba(s.color)
            c = over(t.rgb, t.a, c)
          }
          return over(c, Number(s.opacity), under)
        }
        const fg = lum(paint(0, page, true))
        const bg = lum(paint(0, page, false))
        const s = getComputedStyle(el)
        const entry = el.closest('.cal-entry')
        out.push({
          text: `${cell.getAttribute('aria-label')!.split(' — ')[0]}: ${el.textContent}`,
          kind: el.classList.contains('cal-num') ? 'num' : entry ? 'entry' : 'other',
          dim: cell.classList.contains('dim'),
          today: cell.classList.contains('today'),
          done: !!entry?.classList.contains('done'),
          lead: !!entry?.classList.contains('lead'),
          ratio: (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05),
          minOpacity: Math.min(...chain.map((e) => Number(getComputedStyle(e).opacity))),
          color: s.color, weight: s.fontWeight, size: s.fontSize,
          struck: chain.some((e) => getComputedStyle(e).textDecorationLine.includes('line-through')),
        })
      }
    }
    return out
  }, selector)

/** The computed colour of a token, for comparing with getComputedStyle. */
const tokenColor = (page: Page, name: string) =>
  page.evaluate((n) => {
    const el = document.body.appendChild(document.createElement('i'))
    el.style.color = `var(${n})`
    const c = getComputedStyle(el).color
    el.remove()
    return c
  }, name)

const unreadable = (list: Text[]) =>
  list
    .filter((t) => t.ratio < AA || t.minOpacity < 1)
    .map((t) => `${t.text} ${t.ratio.toFixed(2)}:1, opacity ${t.minOpacity}`)

/** Every mix must be on screen in both months, or the checks below prove nothing. */
function expectEveryMix(list: Text[]) {
  for (const dim of [false, true])
    for (const done of [false, true])
      for (const lead of [false, true])
        expect(
          list.filter((t) => t.kind === 'entry' && t.dim === dim && t.done === done && t.lead === lead).length,
          `entries with dim=${dim} done=${done} lead=${lead}`,
        ).toBeGreaterThan(0)
}

const busy = '.cal-cell:has(.cal-entry)'

test.describe('#252 the month grid is readable', () => {
  test('at rest, every entry and day number is at least 4.5:1 and unfaded (1360)', async ({ page }) => {
    await openMonth(page)
    const list = await texts(page)
    expectEveryMix(list)
    expect(list.filter((t) => t.kind === 'num')).toHaveLength(42)
    expect(unreadable(list)).toEqual([])
  })

  test('at rest, every day number is at least 4.5:1 and unfaded (375)', async ({ page }) => {
    await openMonth(page, { width: 375 })
    const list = await texts(page)
    expect(list.filter((t) => t.kind === 'num' && t.dim)).toHaveLength(11)
    expect(list.filter((t) => t.kind === 'entry')).toHaveLength(0)
    expect(unreadable(list)).toEqual([])
  })

  for (const width of [1360, 375]) {
    test(`on hover and on the selected day, the same holds (${width})`, async ({ page }) => {
      await openMonth(page, { width })
      const hoverBg = await tokenColor(page, '--surface-sunken')
      const selectedBg = await tokenColor(page, '--surface-brand-tint')
      const cells = page.locator(busy)
      const n = await cells.count()
      expect(n).toBe(TASK_DAYS.length + PILES.length + 1)
      const bad: string[] = []
      const seen: Text[] = []
      for (let i = 0; i < n; i++) {
        const cell = cells.nth(i)
        await cell.hover()
        await expect(cell).toHaveCSS('background-color', hoverBg)
        const label = (await cell.getAttribute('aria-label'))!
        const sel = `.cal-cell[aria-label=${JSON.stringify(label)}]`
        const hovered = await texts(page, sel)
        bad.push(...unreadable(hovered).map((t) => `hover ${t}`))

        // A day is selected only while its sheet is open.
        await cell.click()
        await expect(page.getByRole('dialog')).toBeVisible()
        await expect(page.locator('.cal-cell.selected')).toHaveAttribute('aria-label', label)
        await expect(page.locator('.cal-cell.selected')).toHaveCSS('background-color', selectedBg)
        const selected = await texts(page, '.cal-cell.selected')
        bad.push(...unreadable(selected).map((t) => `selected ${t}`))
        seen.push(...selected)
        await page.keyboard.press('Escape')
        await expect(page.getByRole('dialog')).toHaveCount(0)
      }
      if (width === 1360) expectEveryMix(seen)
      expect(seen.some((t) => t.kind === 'num' && t.dim)).toBe(true)
      expect(bad).toEqual([])
    })
  }

  test('done is struck and quieter than open in the same month; in spill-over days the strike tells', async ({ page }) => {
    await openMonth(page)
    const entries = (await texts(page)).filter((t) => t.kind === 'entry')
    expectEveryMix(entries)
    for (const t of entries) expect(t.struck, t.text).toBe(t.done)
    const mine = entries.filter((t) => !t.dim)
    for (const lead of [false, true]) {
      const quietest = Math.min(...mine.filter((t) => !t.done && t.lead === lead).map((t) => t.ratio))
      const loudest = Math.max(...mine.filter((t) => t.done && t.lead === lead).map((t) => t.ratio))
      // More than a rounding difference: the two greys are 6.57 and 5.21.
      expect(quietest - loudest, `lead=${lead}`).toBeGreaterThan(1)
    }
  })

  for (const width of [1360, 375]) {
    test(`spill-over day numbers differ from this month's in colour and weight (${width})`, async ({ page }) => {
      await openMonth(page, { width })
      const nums = (await texts(page)).filter((t) => t.kind === 'num' && !t.today)
      const uniq = (dim: boolean, k: 'color' | 'weight') => [...new Set(nums.filter((t) => t.dim === dim).map((t) => t[k]))]
      for (const k of ['color', 'weight'] as const) {
        expect(uniq(true, k)).toHaveLength(1)
        expect(uniq(false, k)).toHaveLength(1)
        expect(uniq(true, k), k).not.toEqual(uniq(false, k))
      }
      expect(Number(uniq(false, 'weight')[0])).toBeGreaterThan(Number(uniq(true, 'weight')[0]))
    })
  }

  test('today keeps its marker, in this month and in a spill-over day', async ({ page }) => {
    await openMonth(page, { now: '2026-12-29T12:00:00' })
    const marker = async () => {
      const num = page.locator('.cal-cell.today .cal-num')
      await expect(num).toHaveText('29')
      await expect(num).toHaveCSS('background-color', await tokenColor(page, '--brand'))
      await expect(num).toHaveCSS('color', await tokenColor(page, '--on-brand'))
      await expect(num).toHaveCSS('font-weight', '600')
    }
    await expect(page.locator('.cal-cell.today.dim')).toHaveCount(0)
    await marker()
    await page.getByRole('button', { name: 'Next month' }).click()
    await expect(page.locator('.cal-cell.today.dim')).toHaveCount(1)
    await marker()
    expect(unreadable(await texts(page))).toEqual([])
  })

  test('open entries of this month, text sizes and row heights are as before', async ({ page }) => {
    await openMonth(page)
    const open = (await texts(page)).filter((t) => t.kind === 'entry' && !t.dim && !t.done)
    const secondary = await tokenColor(page, '--text-secondary')
    const primary = await tokenColor(page, '--text-primary')
    for (const t of open) {
      expect(t.color, t.text).toBe(t.lead ? primary : secondary)
      expect(t.weight, t.text).toBe(t.lead ? '600' : '400')
    }
    const all = (await texts(page)).filter((t) => t.kind !== 'other')
    expect([...new Set(all.map((t) => t.size))]).toHaveLength(1)
    const heights = await page.locator('.cal-cell').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))
    // Six weeks; only the one with "+2 more" (7 to 13 December) is taller than the 116px minimum.
    const weeks = [0, 1, 2, 3, 4, 5].map((w) => heights[w * 7])
    expect(weeks.filter((h) => h === 116)).toHaveLength(5)
    expect(weeks[1]).toBeGreaterThan(116)
    expect(weeks[1]).toBeLessThan(122)
  })
})
