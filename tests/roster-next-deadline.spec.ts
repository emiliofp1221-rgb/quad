/**
 * Work item #77: the roster's "Next deadline" cell said "no date set" for a
 * student whose only dated commitments had passed. `next_deadline` is
 * filtered to `>= current_date`, so a null means "nothing upcoming" — which is
 * a different fact from "never picked a date" when the row also counts as late.
 *
 * Invariant: no path where a row that counts as late (overdueCount > 0) shows
 * the "no date set" wording, in either roster (Today, /app/students) or on the
 * public counselors page's replica of it.
 *
 * Pure logic, a source scan of the three renderers (each must draw its empty
 * cell from nextDeadlineEmpty() + ROSTER_NEXT_DEADLINE and hold no literal
 * "no date set"), and both rosters rendered against a stubbed caseload
 * (page.route, pattern from today-headline-fit.spec.ts; no backend).
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { nextDeadlineEmpty, overdueCount } from '../src/lib/caseload-signals'
import { ROSTER_NEXT_DEADLINE } from '../src/lib/brief-copy'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const RENDERERS = [
  'src/app/dash/parts.tsx',
  'src/app/dash/CounselorDashboard.tsx',
  'src/marketing/CounselorsMarketing.tsx',
]

/** Source with comments removed, so a comment that quotes the copy doesn't count. */
function code(path: string): string {
  return readFileSync(resolve(root, path), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

const row = (over: { next_deadline?: string | null; reqs_overdue?: number; overdue_total?: number }) => ({
  next_deadline: null as string | null,
  reqs_overdue: 0,
  ...over,
})

test.describe('nextDeadlineEmpty', () => {
  test('the two wordings are different', () => {
    expect(ROSTER_NEXT_DEADLINE.noneUpcoming).not.toBe(ROSTER_NEXT_DEADLINE.noDate)
    expect(ROSTER_NEXT_DEADLINE.noneUpcoming.toLowerCase()).not.toBe(
      ROSTER_NEXT_DEADLINE.noDate.toLowerCase(),
    )
  })

  test('a late row with no upcoming date reads "none upcoming", never "no date set"', () => {
    const cases = [
      row({ overdue_total: 1 }),
      row({ overdue_total: 4 }),
      // client ahead of migration 20260729000048: falls back to reqs_overdue
      row({ reqs_overdue: 2 }),
      // overdue_total wins over a stale reqs_overdue of 0
      row({ overdue_total: 3, reqs_overdue: 0 }),
    ]
    for (const r of cases) {
      expect(overdueCount(r)).toBeGreaterThan(0)
      expect(nextDeadlineEmpty(r)).toBe('noneUpcoming')
      expect(ROSTER_NEXT_DEADLINE[nextDeadlineEmpty(r)!]).toBe(ROSTER_NEXT_DEADLINE.noneUpcoming)
    }
  })

  test('a row with no dates and nothing late still reads "no date set"', () => {
    expect(nextDeadlineEmpty(row({}))).toBe('noDate')
    expect(nextDeadlineEmpty(row({ overdue_total: 0 }))).toBe('noDate')
    // overdue_total 0 is the real count; a stale reqs_overdue does not override it
    expect(nextDeadlineEmpty(row({ overdue_total: 0, reqs_overdue: 2 }))).toBe('noDate')
  })

  test('a row with an upcoming date has no empty wording (date and title show)', () => {
    expect(nextDeadlineEmpty(row({ next_deadline: '2027-01-02' }))).toBeNull()
    expect(nextDeadlineEmpty(row({ next_deadline: '2027-01-02', overdue_total: 4 }))).toBeNull()
  })
})

test.describe('every roster renderer uses the shared wording', () => {
  for (const path of RENDERERS) {
    test(`${path} has no literal "no date set" and uses the helper`, () => {
      const src = code(path)
      expect(src.match(/no date set/i)?.[0]).toBeUndefined()
      expect(src).toMatch(/nextDeadlineEmpty\(/)
      expect(src).toMatch(/ROSTER_NEXT_DEADLINE\b/)
    })
  }
})

/* ---------------- both rosters, rendered ---------------- */

const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111111'
const NOW = '2026-12-01T00:00:00.000Z'

const isoDaysFromToday = (d: number) => {
  const t = new Date()
  t.setDate(t.getDate() + d)
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}

/** Three students: only late, nothing dated, and late but with an upcoming date. */
const STUDENTS = [
  { name: 'Cara Late', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', late: 1, next: null as string | null },
  { name: 'Ned Undated', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002', late: 0, next: null as string | null },
  { name: 'Una Upcoming', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003', late: 2, next: isoDaysFromToday(20) },
]
const UPCOMING_TITLE = 'Tufts University — Regular Decision'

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
    overdue_total: s.late, overdue_oldest: s.late ? isoDaysFromToday(-46) : null,
    overdue_title: s.late ? 'Stanford University' : null,
    essays_total: 2, essays_not_started: 0, essays_drafting: 2, essays_in_review: 0, essays_final: 0,
    drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0, tasks_assigned_to_me: 0,
    next_deadline: s.next, next_deadline_title: s.next ? UPCOMING_TITLE : null,
    next_deadline_kind: s.next ? 'round' : null,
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

/** Case-insensitive: Today's ledger lowercases the first letter. */
const phrase = (s: string) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')

for (const where of ['/app', '/app/students']) {
  test(`${where}: a late student with nothing upcoming never reads "no date set"`, async ({ page }) => {
    await page.setViewportSize({ width: 1360, height: 900 })
    await setup(page)
    await page.goto(where)
    const rowOf = (name: string) => page.locator('table tbody tr', { hasText: name }).first()

    const cara = rowOf('Cara Late')
    await expect(cara).toBeVisible()
    await expect(cara).toContainText(phrase(ROSTER_NEXT_DEADLINE.noneUpcoming))
    await expect(cara).not.toContainText(phrase(ROSTER_NEXT_DEADLINE.noDate))

    const ned = rowOf('Ned Undated')
    await expect(ned).toContainText(phrase(ROSTER_NEXT_DEADLINE.noDate))
    await expect(ned).not.toContainText(phrase(ROSTER_NEXT_DEADLINE.noneUpcoming))

    const una = rowOf('Una Upcoming')
    await expect(una).toContainText(UPCOMING_TITLE)
    await expect(una).not.toContainText(phrase(ROSTER_NEXT_DEADLINE.noDate))
    await expect(una).not.toContainText(phrase(ROSTER_NEXT_DEADLINE.noneUpcoming))
  })
}
