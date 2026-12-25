/**
 * Work item #232: on a phone the widest Status chip on the Students roster lost
 * its icon. `max-width: 100%` on every svg (base.css) made the table leave the
 * icon out when it sized the column, and the chip's flex row then squeezed the
 * icon to nothing. `flex-shrink: 0` alone brings the icon back but pushes the
 * words out of the chip, so both the icon and the space after the words are
 * measured here. Chromium lays the half fix out correctly and Firefox does not,
 * so the lifted cap is also asserted directly: this suite runs in Chromium.
 *
 * /app/students rendered against a stubbed caseload (page.route, pattern from
 * roster-next-deadline.spec.ts; no backend).
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111111'
const NOW = '2026-12-01T00:00:00.000Z'

const isoDaysFromToday = (d: number) => {
  const t = new Date()
  t.setDate(t.getDate() + d)
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}

/** One row per chip. The first three are the red labels the item names; the
    last two carry the other icons (Clock, CircleCheck). */
const STUDENTS = [
  { name: 'Cara Late', late: 2, lateBy: 1, next: isoDaysFromToday(3), essays: 3, final: 0 },
  { name: 'Theo Soon', late: 0, lateBy: 0, next: isoDaysFromToday(3), essays: 3, final: 0 },
  { name: 'Nia Blank', late: 0, lateBy: 0, next: isoDaysFromToday(0), essays: 0, final: 0 },
  { name: 'Wes Watch', late: 0, lateBy: 0, next: isoDaysFromToday(15), essays: 3, final: 0 },
  { name: 'Ona Track', late: 0, lateBy: 0, next: isoDaysFromToday(40), essays: 1, final: 1 },
].map((s, k) => ({ ...s, ws: `aaaaaaaa-aaaa-4aaa-8aaa-00000000000${k + 1}` }))

async function setup(page: Page) {
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'someone@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Dana Rivera', email: user.email, role_hint: 'counselor', onboarded: true, created_at: NOW }
  const ws0 = STUDENTS[0].ws
  const workspace = { id: ws0, name: 'Cara', owner_id: '22222222-2222-4222-8222-222222222222', grad_year: 2027, home_state: null, created_at: NOW }
  const mine = { workspace_id: ws0, user_id: USER_ID, role: 'advisor', perms: {}, title: null, created_at: NOW }
  const caseload = STUDENTS.map((s, k) => ({
    workspace_id: s.ws, workspace_name: s.name.split(' ')[0], grad_year: 2027,
    student_id: `22222222-2222-4222-8222-00000000000${k}`, student_name: s.name, student_email: null,
    my_role: 'advisor', schools_total: 1, schools_submitted: 0, reqs_total: 0, reqs_done: 0, reqs_overdue: 0,
    overdue_total: s.late, overdue_oldest: s.late ? isoDaysFromToday(-s.lateBy) : null,
    overdue_title: s.late ? 'Stanford University' : null,
    essays_total: s.essays, essays_not_started: 0, essays_drafting: s.essays - s.final, essays_in_review: 0, essays_final: s.final,
    drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0, tasks_assigned_to_me: 0,
    next_deadline: s.next, next_deadline_title: 'Tufts University',
    next_deadline_kind: 'round',
    last_activity_at: new Date().toISOString(), net_price_total: null,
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
    const method = req.method()
    if (method === 'OPTIONS') return route.fulfill({ status: 204 })
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})
    if (path === '/rest/v1/rpc/caseload_summary') return json(route, 200, caseload)
    // A confirmed 13+ account (#13), so /app skips the age gate.
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, [])
    if (path.startsWith('/rest/v1/')) {
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      const table = path.slice('/rest/v1/'.length)
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') {
        rows = url.searchParams.has('user_id') ? [{ ...mine, workspace }] : [{ ...mine, profile }]
      }
      if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
        if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    return json(route, 404, {})
  })
}

/** Each Status chip's icon width, and the space between its words and its right edge. */
const measureChips = (page: Page) =>
  page.locator('table.roster .chip:has(svg)').evaluateAll((chips) =>
    chips.map((chip) => {
      const words = document.createRange()
      words.setStartAfter(chip.querySelector('svg')!)
      words.setEndAfter(chip.lastChild!)
      const box = chip.getBoundingClientRect()
      return {
        label: chip.textContent!.trim(),
        icon: chip.querySelector('svg')!.getBoundingClientRect().width,
        iconCap: getComputedStyle(chip.querySelector('svg')!).maxWidth,
        width: box.width,
        after: box.right - words.getBoundingClientRect().right,
        padding: parseFloat(getComputedStyle(chip).paddingRight),
      }
    }),
  )

async function openRoster(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 })
  await setup(page)
  await page.goto('/app/students')
  await expect(page.locator('table.roster .chip:has(svg)')).toHaveCount(STUDENTS.length)
  await page.evaluate(() => document.fonts.ready)
}

for (const width of [320, 375, 1360]) {
  test(`${width}px: every Status chip keeps its icon, and its words stay inside`, async ({ page }) => {
    await openRoster(page, width)
    const chips = await measureChips(page)
    // The stub really draws the three red labels, not three "On track" chips.
    for (const label of [/2 past due.* 1d/, /3d .*3 open/, /under a day/]) {
      expect(chips.filter((c) => label.test(c.label)), String(label)).toHaveLength(1)
    }
    for (const c of chips) {
      expect.soft(c.icon, `icon in "${c.label}"`).toBeCloseTo(11, 1)
      expect.soft(c.iconCap, `max-width of the icon in "${c.label}" (Firefox needs it lifted)`).toBe('none')
      expect.soft(c.padding, `padding of "${c.label}"`).toBeGreaterThanOrEqual(9)
      expect.soft(c.after, `space after "${c.label}"`).toBeGreaterThanOrEqual(c.padding - 0.5)
    }
  })
}

for (const width of [320, 375]) {
  test(`${width}px: scrolled right, the longest chip shows whole and the page stays put`, async ({ page }) => {
    await openRoster(page, width)
    const seen = await page.locator('.table-scroll:has(table.roster)').evaluate((box) => {
      box.scrollTo({ left: box.scrollWidth, behavior: 'instant' })
      const frame = box.getBoundingClientRect()
      const chips = [...box.querySelectorAll('.chip:has(svg)')].map((c) => c.getBoundingClientRect())
      const longest = chips.reduce((a, b) => (b.width > a.width ? b : a))
      return {
        scrolled: box.scrollLeft,
        left: longest.left - Math.max(frame.left, 0),
        right: Math.min(frame.right, innerWidth) - longest.right,
        pageOverflow: document.documentElement.scrollWidth - innerWidth,
      }
    })
    expect(seen.scrolled).toBeGreaterThan(0)
    expect(seen.left).toBeGreaterThanOrEqual(0)
    expect(seen.right).toBeGreaterThanOrEqual(0)
    expect(seen.pageOverflow).toBeLessThanOrEqual(0)
  })
}
