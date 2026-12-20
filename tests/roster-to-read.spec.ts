/**
 * Work item #169: the counselor roster's "to read" number added two signals
 * that overlap (drafts_awaiting + my_pending_requests), so one essay that was
 * both awaiting feedback and asked of me counted twice, and an essay I had
 * already marked reviewed kept the student in "Waiting on me".
 *
 * review_queue() is the source of truth: one row per essay (asked of me OR
 * awaiting feedback), none I've signed off. Every to-read use reads
 * toReadCount() after withToRead() merged the queue in by workspace_id:
 * Today's TO READ cell, Students' ESSAYS cell, the 'waiting' filter and the
 * 'waiting' sort.
 *
 * Logic tests run in node with no DB. The screen tests stub Supabase
 * (template: today-roster-lane.spec.ts); review_queue's own rules (RLS,
 * sign-offs) are unchanged by this item (migration 000063).
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import {
  filterCaseload,
  sortCaseload,
  toReadCount,
  withToRead,
  type CaseloadRow,
  type ReviewQueueRow,
} from '../src/lib/caseload-signals'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const NOW = new Date(Date.now() - 86_400_000).toISOString()

const ws = (n: number) => `00000000-0000-4000-8000-0000001690${String(n).padStart(2, '0')}`

const row = (n: number, name: string, over: Partial<CaseloadRow>): CaseloadRow => ({
  workspace_id: ws(n), workspace_name: name, grad_year: 2027, student_id: `11111111-0000-4000-8000-0000001690${String(n).padStart(2, '0')}`,
  student_name: name, student_email: null, my_role: 'advisor',
  schools_total: 3, schools_submitted: 0, reqs_total: 0, reqs_done: 0, reqs_overdue: 0,
  essays_total: 2, essays_not_started: 0, essays_drafting: 2, essays_in_review: 0, essays_final: 0,
  drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0, tasks_assigned_to_me: 0,
  next_deadline: null, next_deadline_title: null, next_deadline_kind: null,
  last_activity_at: NOW, student_last_active_at: NOW, net_price_total: null,
  overdue_total: 0, overdue_oldest: null, overdue_title: null,
  ...over,
})

const q = (n: number, essay: string, over: Partial<ReviewQueueRow> = {}): ReviewQueueRow => ({
  essay_id: `22222222-0000-4000-8000-0000001690${essay}`, workspace_id: ws(n), workspace_name: `S${n}`,
  student_name: `Student ${n}`, title: `Essay ${essay}`, prompt: '', kind: 'personal',
  word_limit: 650, word_count: 400, school_name: null,
  draft_id: `33333333-0000-4000-8000-0000001690${essay}`, draft_number: 1, draft_status: 'awaiting_feedback',
  requested: false, requested_at: null, requested_note: null, open_comments: 0,
  last_edited_at: NOW, due_date: null,
  ...over,
})

/* The fixtures the plan names (done 3), plus done 4's two separate essays. */
const ASK_ONLY = row(1, 'Ana Askonly', { my_pending_requests: 1 })
const AWAIT_ONLY = row(2, 'Ben Awaitonly', { drafts_awaiting: 1 })
const BOTH = row(3, 'Maya Both', { drafts_awaiting: 1, my_pending_requests: 1 })
// Mark reviewed closed the ask; the draft stays awaiting_feedback (the student's to change).
const SIGNED_OFF = row(4, 'Sid Signedoff', { drafts_awaiting: 1, my_pending_requests: 0 })
const TWO_ESSAYS = row(5, 'Theo Twoessays', { drafts_awaiting: 1, my_pending_requests: 1 })
const NOTHING = row(6, 'Nia Nothing', {})
const ROWS = [ASK_ONLY, AWAIT_ONLY, BOTH, SIGNED_OFF, TWO_ESSAYS, NOTHING]
const QUEUE = [
  q(1, '01', { requested: true, draft_status: 'drafting' }),
  q(2, '02'),
  q(3, '03', { requested: true }), // one essay, asked AND awaiting: one row
  // ws 4: signed off, so review_queue returns nothing for it
  q(5, '05', { requested: true, draft_status: 'drafting' }),
  q(5, '06'),
]
/* Hard-coded, not derived from the helper under test. */
const WANT: Record<string, number> = { [ws(1)]: 1, [ws(2)]: 1, [ws(3)]: 1, [ws(4)]: 0, [ws(5)]: 2, [ws(6)]: 0 }

test.describe('#169 logic: one to-read number per student, from review_queue', () => {
  const merged = withToRead(ROWS, QUEUE)

  test('done 1, 3, 4: toReadCount equals the queue rows for that workspace', () => {
    for (const r of merged) expect(toReadCount(r), r.student_name).toBe(WANT[r.workspace_id])
    // and equals a plain count of the queue, so the cell and the KPI can't drift
    for (const r of merged) expect(toReadCount(r)).toBe(QUEUE.filter((x) => x.workspace_id === r.workspace_id).length)
  })

  test('done 2, 3: "Waiting on me" lists exactly the students with queue rows', () => {
    const listed = filterCaseload(merged, 'waiting').map((r) => r.workspace_id).sort()
    expect(listed).toEqual([ws(1), ws(2), ws(3), ws(5)])
    expect(listed).not.toContain(SIGNED_OFF.workspace_id)
    // an empty queue for a workspace excludes it, whatever the caseload rpc says
    const cleared = withToRead(ROWS, QUEUE.filter((x) => x.workspace_id !== ws(3)))
    expect(filterCaseload(cleared, 'waiting').map((r) => r.workspace_id)).not.toContain(ws(3))
    expect(filterCaseload(cleared, 'waiting')).toHaveLength(3)
  })

  test('done 5: the to-read sort puts the most queue rows first, and agrees with the count', () => {
    const sorted = sortCaseload(merged, 'waiting')
    expect(sorted[0].workspace_id).toBe(ws(5))
    const counts = sorted.map(toReadCount)
    expect(counts).toEqual([...counts].sort((a, b) => b - a))
    expect(counts).toEqual([2, 1, 1, 1, 0, 0])
  })

  test('a queue that has not landed (or failed) counts nothing; rows are not mutated', () => {
    expect(withToRead(ROWS, []).map(toReadCount)).toEqual([0, 0, 0, 0, 0, 0])
    expect(filterCaseload(withToRead(ROWS, []), 'waiting')).toHaveLength(0)
    expect(ROWS.every((r) => r.to_read === undefined)).toBe(true)
  })

  test('done 3: no screen adds the two caseload signals any more (source scan, comments stripped)', () => {
    const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    for (const f of ['src/app/dash/parts.tsx', 'src/app/dash/CounselorDashboard.tsx', 'src/lib/caseload-signals.ts', 'src/app/students/StudentsPage.tsx']) {
      const src = strip(readFileSync(resolve(root, f), 'utf8'))
      expect(src, f).not.toMatch(/drafts_awaiting\s*\+|\+\s*\w+\.drafts_awaiting|my_pending_requests\s*\+\s*\w+\.drafts_awaiting/)
    }
    for (const f of ['src/app/dash/parts.tsx', 'src/app/dash/CounselorDashboard.tsx']) {
      expect(strip(readFileSync(resolve(root, f), 'utf8')), f).toMatch(/toReadCount\(r\)/)
    }
  })
})

/* ---------- the screens, stubbed ---------- */

const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111169'

/** state.queue / state.caseload are read on every request, so a reload is the refetch. */
async function setup(page: Page, state: { caseload: CaseloadRow[]; queue: ReviewQueueRow[] }) {
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'ortiz@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Luis Ortiz', email: user.email, role_hint: 'counselor', onboarded: true, created_at: NOW }
  const ws0 = state.caseload[0].workspace_id
  const workspace = { id: ws0, name: 'Maya', owner_id: '22222222-2222-4222-8222-222222222222', grad_year: 2027, home_state: null, created_at: NOW }
  const mine = { workspace_id: ws0, user_id: USER_ID, role: 'advisor', perms: {}, title: null, created_at: NOW }
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [STORAGE_KEY, JSON.stringify(session)] as const)
  await page.routeWebSocket(/realtime/, () => {})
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
    if (path === '/rest/v1/rpc/caseload_summary') return json(route, 200, state.caseload)
    if (path === '/rest/v1/rpc/review_queue') return json(route, 200, state.queue)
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
    if (path.startsWith('/storage/')) return json(route, 200, [])
    return json(route, 404, {})
  })
}

const MAYA = (pending: number) =>
  ({ ...BOTH, workspace_name: 'Maya', student_name: 'Maya Lin', essays_total: 1, essays_drafting: 1, my_pending_requests: pending })
const THEO = { ...TWO_ESSAYS, workspace_name: 'Theo', student_name: 'Theo Park' }
const MAYA_Q = q(3, '03', { requested: true, workspace_name: 'Maya', student_name: 'Maya Lin', title: 'Personal statement' })
const THEO_Q = [q(5, '05', { requested: true, draft_status: 'drafting', workspace_name: 'Theo', student_name: 'Theo Park' }),
  q(5, '06', { workspace_name: 'Theo', student_name: 'Theo Park' })]

/** Today's roster: the TO READ column is the 5th (COLS in CounselorDashboard). */
const todayToRead = (page: Page, name: string) =>
  page.locator('table tbody tr', { hasText: name }).locator('td').nth(4)
const studentsRow = (page: Page, name: string) => page.locator('table tbody tr', { hasText: name })

test('#169 screens: one essay reads 1, two essays read 2, and Mark reviewed clears Maya everywhere', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 900 })
  const state = { caseload: [MAYA(1), THEO], queue: [MAYA_Q, ...THEO_Q] }
  await setup(page, state)

  // Before: done 1 and done 4 on Today
  await page.goto('/app')
  await expect(todayToRead(page, 'Maya Lin').locator('.chip')).toHaveText('1')
  await expect(todayToRead(page, 'Theo Park').locator('.chip')).toHaveText('2')

  // ...and on Students, with the KPI agreeing with the cells
  await page.goto('/app/students')
  await expect(studentsRow(page, 'Maya Lin').locator('.chip-sky')).toHaveText(/^1\D/)
  await expect(studentsRow(page, 'Theo Park').locator('.chip-sky')).toHaveText(/^2\D/)
  await expect(page.locator('.kpi', { hasText: 'Essays to read' })).toContainText('3')
  await page.getByRole('group', { name: 'Filter students' }).getByRole('button', { name: 'Waiting on me' }).click()
  await expect(page.locator('table tbody tr')).toHaveCount(2)

  // Mark reviewed: the ask closes; the draft stays awaiting_feedback; the queue drops Maya's essay.
  state.caseload = [MAYA(0), THEO]
  state.queue = [...THEO_Q]

  // After: done 2 on Today (reload = the refetch)
  await page.goto('/app')
  await expect(todayToRead(page, 'Theo Park').locator('.chip')).toHaveText('2')
  await expect(todayToRead(page, 'Maya Lin').locator('.chip')).toHaveCount(0)

  // ...and on Students: no count for Maya, and "Waiting on me" no longer lists her
  await page.goto('/app/students')
  await expect(studentsRow(page, 'Theo Park').locator('.chip-sky')).toHaveText(/^2\D/)
  await expect(studentsRow(page, 'Maya Lin').locator('.chip-sky')).toHaveCount(0)
  await page.getByRole('group', { name: 'Filter students' }).getByRole('button', { name: 'Waiting on me' }).click()
  await expect(page.locator('table tbody tr')).toHaveCount(1)
  await expect(studentsRow(page, 'Maya Lin')).toHaveCount(0)
})
