/**
 * #229: warning yellow and danger red used as words where they are too pale.
 * The Students roster's near date and stat number use --warning-text; words on
 * the red tint use --danger-text.
 *
 * The first half reads the CSS (and the Calendar's inline style) and does the
 * WCAG 1.4.3 maths, helpers as in contrast-108.spec.ts. The second half
 * measures /app/students in a browser against a stubbed caseload (page.route,
 * as in roster-next-deadline.spec.ts; no backend).
 */
import { test, expect, type Locator, type Page, type Route } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p: string) => readFileSync(resolve(root, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const UI = 'src/styles/ui.css'
const APP = 'src/styles/app.css'
const tokens = read('src/styles/tokens.css')

/** A plain hex, or a var() followed through tokens.css to one. */
function hexOf(value: string, depth = 0): string {
  if (depth > 8) throw new Error(`${value} loops`)
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase()
  const name = value.match(/^var\((--[\w-]+)\)$/)?.[1]
  const next = name && tokens.match(new RegExp(`${name}\\s*:\\s*([^;]+);`))?.[1].trim()
  if (!next) throw new Error(`${value} is not a hex or a known token`)
  return hexOf(next, depth + 1)
}

function ratio(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [x, y] = [lum(a), lum(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

function rules(file: string): Array<{ selectors: string[]; body: string }> {
  return [...read(file).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: m[1].split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
    body: m[2],
  }))
}

const decl = (body: string, prop: string) =>
  body.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`))?.[1].trim()

/** The last value `prop` gets for exactly `selector` (later rules win). */
function lastDecl(file: string, selector: string, prop: string): string {
  const vals = rules(file)
    .filter((r) => r.selectors.includes(selector))
    .map((r) => decl(r.body, prop))
    .filter(Boolean) as string[]
  expect(vals.length, `${selector} sets ${prop} in ${file}`).toBeGreaterThan(0)
  return vals.at(-1)!
}

// Hard-coded so a change can't move both sides of a ratio.
const PAGE = '#faf8f3'
const WHITE = '#ffffff'
const RED_TINT = '#f8dcd6'

test.describe('#229 the maths', () => {
  test('the surfaces are the ones the ratios assume', () => {
    expect(hexOf('var(--stone-50)')).toBe(PAGE)
    expect(hexOf('var(--surface-card)')).toBe(WHITE)
    expect(hexOf('var(--danger-tint)')).toBe(RED_TINT)
    expect(hexOf('var(--danger-bg)')).toBe(RED_TINT)
  })

  test('the near date reads at 4.5:1 on the page and on a hovered row', () => {
    const fg = hexOf(lastDecl(APP, '.roster-soon', 'color'))
    const hover = hexOf(lastDecl(UI, '.table-hover tbody tr:hover', 'background'))
    expect(ratio(fg, PAGE)).toBeGreaterThanOrEqual(4.5)
    expect(ratio(fg, hover), `hovered row ${hover}`).toBeGreaterThanOrEqual(4.5)
  })

  test('the "due this week" number reads at 4.5:1 on its white card', () => {
    expect(ratio(hexOf(lastDecl(APP, '.kpi-warn strong', 'color')), WHITE)).toBeGreaterThanOrEqual(4.5)
  })

  // [file, selector that sets the words' colour, selector that sets the tint]
  const onTint: Array<[string, string, string]> = [
    [UI, '.chip-danger', '.chip-danger'],
    [UI, '.btn-danger:hover', '.btn-danger:hover'],
    [APP, '.next-date.late', '.next-date.late'],
    [APP, '.word-diff del', '.word-diff del'],
    [APP, '.set-impact-danger .set-impact-head', '.set-impact-danger'],
  ]
  for (const [file, words, tint] of onTint) {
    test(`${words} reads at 4.5:1 on the red tint`, () => {
      const bg = hexOf(lastDecl(file, tint, 'background'))
      expect(bg).toBe(RED_TINT)
      expect(ratio(hexOf(lastDecl(file, words, 'color')), bg)).toBeGreaterThanOrEqual(4.5)
    })
  }

  test('the Calendar\'s "both Early Decision" note reads at 4.5:1', () => {
    const notes = [
      ...read('src/app/CalendarPage.tsx').matchAll(
        /className="balance-note" style=\{\{ background: '([^']+)', color: '([^']+)' \}\}/g,
      ),
    ]
    expect(notes).toHaveLength(1)
    expect(hexOf(notes[0][1])).toBe(RED_TINT)
    expect(ratio(hexOf(notes[0][2]), RED_TINT)).toBeGreaterThanOrEqual(4.5)
  })

  test('no rule puts words in --danger or --warning on the red tint', () => {
    // An icon-only delete button: icons need 3:1, and it has 4.20:1.
    const ICON_ONLY = ['.row-del:hover']
    const bad: string[] = []
    let tinted = 0
    for (const file of [UI, APP]) {
      for (const { selectors, body } of rules(file)) {
        const bg = decl(body, 'background') ?? decl(body, 'background-color')
        if (!bg || !/^var\(--danger-(tint|bg)\)$/.test(bg)) continue
        tinted++
        if (selectors.every((s) => ICON_ONLY.includes(s))) continue
        if (/^var\(--(danger|warning)\)$/.test(decl(body, 'color') ?? '')) bad.push(`${file} ${selectors.join(', ')}`)
      }
    }
    expect(tinted, 'rules on the red tint').toBeGreaterThanOrEqual(6)
    expect(bad).toEqual([])
  })
})

/* ---------------- /app/students, rendered ---------------- */

const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111111'
const NOW = '2026-12-01T00:00:00.000Z'

const isoDaysFromToday = (d: number) => {
  const t = new Date()
  t.setDate(t.getDate() + d)
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}

/** One student due soon, one due soon and already late. */
const STUDENTS = [
  { name: 'Sol Soon', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', late: 0, next: isoDaysFromToday(3) },
  { name: 'Lee Late', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002', late: 2, next: isoDaysFromToday(5) },
]

async function setup(page: Page) {
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'someone@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Dana Rivera', email: user.email, role_hint: 'counselor', onboarded: true, created_at: NOW }
  const ws0 = STUDENTS[0].ws
  const workspace = { id: ws0, name: 'Sol', owner_id: '22222222-2222-4222-8222-222222222222', grad_year: 2027, home_state: null, created_at: NOW }
  const mine = { workspace_id: ws0, user_id: USER_ID, role: 'advisor', perms: {}, title: null, created_at: NOW }
  const caseload = STUDENTS.map((s, k) => ({
    workspace_id: s.ws, workspace_name: s.name.split(' ')[0], grad_year: 2027,
    student_id: `22222222-2222-4222-8222-00000000000${k}`, student_name: s.name, student_email: null,
    my_role: 'advisor', schools_total: 1, schools_submitted: 0, reqs_total: 3, reqs_done: 2, reqs_overdue: 0,
    overdue_total: s.late, overdue_oldest: s.late ? isoDaysFromToday(-1) : null,
    overdue_title: s.late ? 'Stanford University' : null,
    essays_total: 2, essays_not_started: 0, essays_drafting: 2, essays_in_review: 0, essays_final: 0,
    drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0, tasks_assigned_to_me: 0,
    next_deadline: s.next, next_deadline_title: 'Tufts University', next_deadline_kind: 'round',
    last_activity_at: NOW, net_price_total: null,
  }))
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(
    ([key, value]) => localStorage.setItem(key, value),
    [STORAGE_KEY, JSON.stringify(session)] as const,
  )
  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
  await page.route(`${SUPABASE_URL}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204 })
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})
    if (path === '/rest/v1/rpc/caseload_summary') return json(route, 200, caseload)
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, [])
    if (path.startsWith('/rest/v1/')) {
      let rows: unknown[] = []
      if (path === '/rest/v1/profiles') rows = [profile]
      else if (path === '/rest/v1/workspace_members')
        rows = url.searchParams.has('user_id') ? [{ ...mine, workspace }] : [{ ...mine, profile }]
      if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
        if (!rows.length) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    return json(route, 404, {})
  })
}

const toHex = (rgb: string) => {
  const p = rgb.match(/^rgb\((\d+), (\d+), (\d+)\)$/)
  if (!p) throw new Error(`not an opaque rgb colour: ${rgb}`)
  return '#' + p.slice(1).map((n) => Number(n).toString(16).padStart(2, '0')).join('')
}

/** The element's computed colour against the first painted background behind it. */
async function measured(el: Locator): Promise<number> {
  const { fg, bg } = await el.evaluate((node) => {
    let e: Element | null = node
    let bg = 'rgb(255, 255, 255)'
    for (; e; e = e.parentElement) {
      const c = getComputedStyle(e).backgroundColor
      if (c !== 'rgba(0, 0, 0, 0)') { bg = c; break }
    }
    const cs = getComputedStyle(node)
    return { fg: node instanceof SVGElement ? cs.stroke : cs.color, bg }
  })
  return ratio(toHex(fg), toHex(bg))
}

for (const width of [1360, 375]) {
  test(`#229 rendered at ${width}px: near date, stat number and red chip read at 4.5:1`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await setup(page)
    await page.goto('/app/students')
    const rowOf = (name: string) => page.locator('table tbody tr', { hasText: name }).first()
    const date = rowOf('Sol Soon').locator('.roster-soon')
    const chip = rowOf('Lee Late').locator('.chip-danger')
    const stat = page.locator('.kpi-warn strong')
    await expect(date).toBeVisible()
    await expect(chip).toBeVisible()
    await expect(stat).toBeVisible()

    const got: Record<string, number> = {
      date: await measured(date),
      stat: await measured(stat),
      'chip text': await measured(chip),
      'chip icon': await measured(chip.locator('svg')),
    }
    // Retried: smooth scrolling can slide the row from under the first hover.
    await expect(async () => {
      await date.hover()
      expect(await date.evaluate((n) => n.closest('tr')!.matches(':hover'))).toBe(true)
      // The hover colour fades in: wait until it is fully painted.
      toHex(await date.evaluate((n) => getComputedStyle(n.closest('tr')!).backgroundColor))
      got['date, row hovered'] = await measured(date)
    }).toPass()

    console.log(`[${width}px] ` + Object.entries(got).map(([k, v]) => `${k} ${v.toFixed(2)}:1`).join(', '))
    for (const [what, r] of Object.entries(got)) expect.soft(r, what).toBeGreaterThanOrEqual(4.5)
  })
}
