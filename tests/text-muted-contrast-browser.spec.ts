/**
 * #107, done statement 4, in a browser: hints and secondary text read at
 * 4.5:1 or more where they really render. axe is not installed, so this walks
 * every element that owns text, takes its computed colour, composites the
 * backgrounds behind it, and computes the WCAG ratio (3:1 for large text).
 *
 * It asserts on the classes #107 covers (.field-hint, .u-faint, .meta, .rsub,
 * .clane .eyebrow, .mk-tabs a, .ed-fine). Every other low-contrast node found
 * is printed (not asserted), so the a11y check can list what is left.
 *
 * Backend: stubbed with page.route (patterns from recommender-uc-chips and
 * roster-next-deadline specs). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { RECOMMENDER_UC_NO_LETTERS } from '../src/app/materials-copy'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`

const COVERED = ['.field-hint', '.u-faint', '.meta', '.rsub', '.clane .eyebrow', '.mk-tabs a', '.ed-fine']

type Low = { sel: string; text: string; ratio: number; need: number; fg: string; bg: string; covered: boolean }

/** Every visible text-owning element under 4.5:1 (3:1 if large). */
async function lowContrast(page: Page): Promise<{ low: Low[]; coveredSeen: number }> {
  return page.evaluate((covered) => {
    const parse = (c: string): [number, number, number, number] => {
      const s = c.match(/color\(srgb ([^)]+)\)/)
      if (s) {
        const p = s[1].split(/[ /]+/).filter(Boolean).map(Number)
        return [p[0] * 255, p[1] * 255, p[2] * 255, p.length > 3 ? p[3] : 1]
      }
      const m = c.match(/rgba?\(([^)]+)\)/)
      if (!m) return [0, 0, 0, 0]
      const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number)
      return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]
    }
    const over = (top: number[], under: number[]) => {
      const a = top[3]
      return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1)
    }
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => {
        v /= 255
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    const bgBehind = (el: Element | null): number[] => {
      const stack: number[][] = []
      for (let e = el; e; e = e.parentElement) {
        const c = parse(getComputedStyle(e).backgroundColor)
        if (c[3] > 0) stack.push(c)
        if (c[3] >= 1) break
      }
      let out = [255, 255, 255, 1]
      for (const c of stack.reverse()) out = over(c, out)
      return out
    }
    const low: Low[] = []
    let coveredSeen = 0
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      const own = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent!.trim())
      if (!own) continue
      const cs = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0 || cs.visibility !== 'visible' || Number(cs.opacity) === 0) continue
      if (el.closest('[aria-hidden="true"], .sr-only, .u-sr')) continue
      const isCovered = covered.some((s) => el.matches(s))
      if (isCovered) coveredSeen++
      const bg = bgBehind(el)
      const fg = over(parse(cs.color), bg)
      const [a, b] = [lum(fg), lum(bg)]
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
      const px = parseFloat(cs.fontSize)
      const large = px >= 24 || (px >= 18.66 && Number(cs.fontWeight) >= 700)
      const need = large ? 3 : 4.5
      if (ratio + 0.005 < need)
        low.push({
          sel: el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : ''),
          text: el.textContent!.trim().slice(0, 50),
          ratio: Math.round(ratio * 100) / 100,
          need,
          fg: cs.color,
          bg: `rgb(${bg.slice(0, 3).map(Math.round).join(',')})`,
          covered: isCovered,
        })
    }
    return { low, coveredSeen }
  }, COVERED)
}

async function expectCoveredPass(page: Page, where: string, minCovered = 1) {
  const { low, coveredSeen } = await lowContrast(page)
  const others = low.filter((l) => !l.covered)
  if (others.length) console.log(`[${where}] other low-contrast text (out of scope):\n` + others.map((l) => `  ${l.ratio}:1 ${l.sel} "${l.text}" ${l.fg} on ${l.bg}`).join('\n'))
  expect(coveredSeen, `${where}: covered classes rendered`).toBeGreaterThanOrEqual(minCovered)
  expect(low.filter((l) => l.covered), where).toEqual([])
}

/* ---------------- student stub ---------------- */

const SID = '00000000-0000-4000-8000-000000000001'
const WS = '00000000-0000-4000-8000-0000000000aa'
const NOW = '2026-01-01T00:00:00.000Z'

const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

async function signIn(page: Page, who: 'student' | 'counselor') {
  const id = who === 'student' ? SID : '11111111-1111-4111-8111-111111111111'
  const user = { id, aud: 'authenticated', role: 'authenticated', email: `${who}@quadtest.dev`, app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW }
  const profile = { id, name: who === 'student' ? 'Sam Student' : 'Dana Rivera', email: user.email, role_hint: who, onboarded: true, created_at: NOW }
  const workspace = { id: WS, name: 'Sam', owner_id: who === 'student' ? id : SID, grad_year: 2027, home_state: 'CA', created_at: NOW }
  const mine = { workspace_id: WS, user_id: id, role: who === 'student' ? 'owner' : 'advisor', perms: {}, title: null, created_at: NOW }
  const school = (sid: string, name: string, position: number) => ({
    id: sid, workspace_id: WS, catalog_id: null, name, category: null, position, hidden_at: null, notes: null, created_at: NOW,
    state: 'CA', cost: 40000, cost_in_state: null, residency: null, cost_basis: null, app_fee: null, fee_waived: false, net_price: null,
  })
  const schools = [
    school('00000000-0000-4000-8000-0000000000b1', 'University of California-San Diego', 1),
    school('00000000-0000-4000-8000-0000000000b3', 'San Diego State University', 2),
  ]
  const daysAgo = (d: number) => new Date(Date.now() - d * 864e5).toISOString()
  const caseload = [
    { name: 'Stale Student', seen: daysAgo(20) },
    { name: 'Fresh Student', seen: daysAgo(2) },
    { name: 'Never Student', seen: null },
  ].map((s, k) => ({
    workspace_id: `aaaaaaaa-aaaa-4aaa-8aaa-00000000000${k}`, workspace_name: s.name.split(' ')[0], grad_year: 2027,
    student_id: `22222222-2222-4222-8222-00000000000${k}`, student_name: s.name, student_email: null,
    my_role: 'advisor', schools_total: 1, schools_submitted: 0, reqs_total: 0, reqs_done: 0, reqs_overdue: 0,
    overdue_total: 0, overdue_oldest: null, overdue_title: null,
    essays_total: 2, essays_not_started: 0, essays_drafting: 2, essays_in_review: 0, essays_final: 0,
    drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0, tasks_assigned_to_me: 0,
    next_deadline: null, next_deadline_title: null, next_deadline_kind: null,
    last_activity_at: s.seen, student_last_active_at: s.seen, net_price_total: null,
  }))
  const session = { access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 86400, user }
  await page.addInitScript(([k, v]) => localStorage.setItem(k, v), [STORAGE_KEY, JSON.stringify(session)] as const)
  await page.route(`${SUPABASE_URL}/**`, (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const method = req.method()
    if (method === 'OPTIONS') return route.fulfill({ status: 204 })
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})
    if (path.startsWith('/storage/v1/')) return json(route, 200, [])
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path === '/rest/v1/rpc/caseload_summary') return json(route, 200, who === 'counselor' ? caseload : [])
    if (path === '/rest/v1/rpc/list_schools') return json(route, 200, schools)
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, [])
    if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
    const table = path.slice('/rest/v1/'.length)
    let rows: unknown[] = []
    if (table === 'profiles') rows = [profile]
    else if (table === 'workspace_members') rows = url.searchParams.has('user_id') ? [{ ...mine, workspace }] : [{ ...mine, profile }]
    else if (table === 'list_schools' || table === 'schools') rows = schools
    if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
      if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
      return json(route, 200, rows[0])
    }
    return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
  })
  await page.routeWebSocket(/realtime/, () => {})
}

test.describe('#107 secondary text contrast, rendered', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('Materials, Add recommender dialog with a UC campus on the list', async ({ page }) => {
    await signIn(page, 'student')
    await page.goto('/app/materials')
    await page.getByRole('button', { name: 'Add recommender' }).click()
    const hint = page.getByRole('dialog').getByText(RECOMMENDER_UC_NO_LETTERS, { exact: true })
    await expect(hint).toBeVisible()
    await expect(hint).toHaveClass(/field-hint/)
    await expectCoveredPass(page, '/app/materials + dialog')
  })

  test('Today (student)', async ({ page }) => {
    await signIn(page, 'student')
    await page.goto('/app')
    await expect(page.locator('main')).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expectCoveredPass(page, '/app student', 0)
  })

  test('Settings', async ({ page }) => {
    await signIn(page, 'student')
    await page.goto('/app/settings')
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
    await expect(page.locator('.field-hint').first()).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expectCoveredPass(page, '/app/settings')
  })

  for (const where of ['/app', '/app/students']) {
    test(`counselor ${where} with a student last seen 20 days ago`, async ({ page }) => {
      await signIn(page, 'counselor')
      await page.goto(where)
      await expect(page.getByText('Stale Student').first()).toBeVisible()
      await page.waitForLoadState('networkidle')
      if (where === '/app') {
        // The counselor dashboard's "last seen" cell (CounselorDashboard.tsx LastSeen).
        const stale = page.locator('tr', { hasText: 'Stale Student' }).locator('.meta.is-stale')
        await expect(stale).toBeVisible()
        await expect(stale).toHaveCSS('font-style', 'italic')
        await expect(page.locator('tr', { hasText: 'Fresh Student' }).locator('.meta')).toHaveCSS('font-style', 'normal')
      }
      await expectCoveredPass(page, `counselor ${where}`)
    })
  }

  test('marketing home', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('.mk-foot')).toBeVisible()
    await expectCoveredPass(page, 'marketing home')
  })
})

/* #108, done statement 4: no visible text under 4.5:1 (3:1 if large) at all on
   these pages. Stands in for axe's color-contrast rule, which is not installed. */
async function expectNoLowContrast(page: Page, where: string, mustRender: string[]) {
  for (const sel of mustRender) await expect(page.locator(sel).first(), `${where}: ${sel}`).toBeVisible()
  const { low } = await lowContrast(page)
  expect(low.map((l) => `${l.ratio}:1 ${l.sel} "${l.text}" ${l.fg} on ${l.bg}`), where).toEqual([])
}

test.describe('#108 every text node on the page reaches 4.5:1, rendered', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('marketing home: hero CTA, previews, brief foot, Accept', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('.mk-foot')).toBeVisible()
    await expectNoLowContrast(page, '/', ['.btn-accent', '.brief-foot', '.quiet', '.ed-ava', 'button.btn-accent'])
  })

  test('Today (student)', async ({ page }) => {
    await signIn(page, 'student')
    await page.goto('/app')
    await expect(page.locator('main')).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expectNoLowContrast(page, '/app student', ['.brief-foot'])
  })

  test('Today (counselor)', async ({ page }) => {
    await signIn(page, 'counselor')
    await page.goto('/app')
    await expect(page.getByText('Stale Student').first()).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expectNoLowContrast(page, '/app counselor', ['.brief-foot', '.cfig-warn .n', '.rstat.st-watch', '.avatar'])
  })

  test('counselor students table with "Not tracked" students', async ({ page }) => {
    await signIn(page, 'counselor')
    await page.goto('/app/students')
    await expect(page.getByText('Stale Student').first()).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expectNoLowContrast(page, '/app/students', ['.table th', '.quiet', '.avatar'])
  })
})
