/**
 * Work item #187: counselor Today "Past due" row put the newest late item's
 * title beside the OLDEST item's age ("Send SAT scores past its date +1 more ·
 * 9d late"). With 2+ late items the age must say it is the oldest one's.
 *
 * - (1) Jordan Kim, 2 late items, oldest 9 days: the row reads
 *   PAST_DUE_AGE.oldest(9) and never PAST_DUE_AGE.one(9).
 * - (2) Exactly 1 late item, 4 days: PAST_DUE_AGE.one(4), unchanged.
 * - (3) No age (overdue_oldest null): PAST_DUE_AGE.noAge whatever the count.
 * - (4) Invariant: no path where count > 1 prints an age without "oldest".
 *   pastDueAgeLabel() is the one helper; count 1/2/5 × age null/0/9.
 * - (5) Title, "+N more" and order (oldest first) unchanged.
 *
 * Signed-in stub (pattern: counselor-planner-row.spec.ts). Copy comes from
 * PAST_DUE_AGE, never a literal; the only literal word is "oldest", which the
 * plan names as the invariant's key fact.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { PAST_DUE_AGE } from '../src/lib/brief-copy'
import { pastDueAgeLabel, type CaseloadRow } from '../src/lib/caseload-signals'

test.describe('pastDueAgeLabel (logic)', () => {
  const COUNTS = [1, 2, 5]
  const AGES: Array<number | null> = [null, 0, 9]

  for (const n of COUNTS) {
    for (const age of AGES) {
      test(`count ${n} age ${age}`, () => {
        const label = pastDueAgeLabel(n, age)
        if (age === null) {
          expect(label).toBe(PAST_DUE_AGE.noAge)
          expect(label).not.toMatch(/\d/)
        } else if (n > 1) {
          expect(label).toBe(PAST_DUE_AGE.oldest(age))
          expect(label).toMatch(/\boldest\b/)
          expect(label).toContain(String(age))
          expect(label).not.toBe(PAST_DUE_AGE.one(age))
        } else {
          expect(label).toBe(PAST_DUE_AGE.one(age))
          expect(label).toContain(String(age))
        }
      })
    }
  }

  test('the copy constants keep the facts the invariant relies on', () => {
    expect(PAST_DUE_AGE.oldest(9)).toMatch(/\boldest\b/)
    expect(PAST_DUE_AGE.oldest(9)).toContain('9')
    expect(PAST_DUE_AGE.one(4)).not.toMatch(/\boldest\b/)
    expect(PAST_DUE_AGE.one(4)).toContain('4')
  })
})

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111187'
const NOW = new Date(Date.now() - 86_400_000).toISOString()
const WS_KEY = 'quad:ws'

const daysAgo = (d: number) => {
  const t = new Date()
  t.setDate(t.getDate() - d)
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}

type Seed = { first: string; last: string; k: number; late: number; oldest: number | null; title: string | null }
const JORDAN: Seed = { first: 'Jordan', last: 'Kim', k: 1, late: 2, oldest: 9, title: 'Send SAT scores' }
const MAYA: Seed = { first: 'Maya', last: 'Cruz', k: 2, late: 1, oldest: 4, title: 'Finish Common App activities' }
const OMAR: Seed = { first: 'Omar', last: 'Diaz', k: 3, late: 3, oldest: null, title: 'Ask for a teacher rec' }
const SEEDS = [MAYA, OMAR, JORDAN]

const wsOf = (s: Seed) => `aaaaaaaa-aaaa-4aaa-8aaa-0000000001${s.k}7`
const ownerOf = (s: Seed) => `22222222-2222-4222-8222-0000000001${s.k}7`

function caseloadRow(s: Seed): CaseloadRow {
  return {
    workspace_id: wsOf(s), workspace_name: s.first, grad_year: 2027,
    student_id: ownerOf(s), student_name: `${s.first} ${s.last}`, student_email: null,
    my_role: 'advisor', schools_total: 3, schools_submitted: 0, reqs_total: 0, reqs_done: 0, reqs_overdue: 0,
    overdue_total: s.late, overdue_oldest: s.oldest === null ? null : daysAgo(s.oldest), overdue_title: s.title,
    essays_total: 2, essays_not_started: 0, essays_drafting: 1, essays_in_review: 0, essays_final: 1,
    drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0, tasks_assigned_to_me: 0,
    next_deadline: null, next_deadline_title: null, next_deadline_kind: null,
    last_activity_at: NOW, net_price_total: null,
  } as unknown as CaseloadRow
}

async function setup(page: Page) {
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'ortiz-187@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Luis Ortiz', email: user.email, role_hint: 'counselor', onboarded: true, created_at: NOW }
  const workspaceOf = (s: Seed) => ({ id: wsOf(s), name: `${s.first}'s College App`, owner_id: ownerOf(s), grad_year: 2027, home_state: null, created_at: NOW })
  const mineIn = (ws: string) => ({ workspace_id: ws, user_id: USER_ID, role: 'advisor', perms: {}, title: null, created_at: NOW })
  const memberships = SEEDS.map((s) => ({ ...mineIn(wsOf(s)), workspace: workspaceOf(s) }))
  const membersOf = (ws: string) => {
    const s = SEEDS.find((x) => wsOf(x) === ws)
    if (!s) return []
    return [
      { ...mineIn(ws), profile },
      {
        workspace_id: ws, user_id: ownerOf(s), role: 'owner', perms: {}, title: null, created_at: NOW,
        profile: { id: ownerOf(s), name: `${s.first} ${s.last}`, email: null, role_hint: 'student', onboarded: true, created_at: NOW },
      },
    ]
  }
  const caseload = SEEDS.map(caseloadRow)
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(
    ([key, value, wsKey, ws]) => {
      if (sessionStorage.getItem('zz-seeded')) return
      sessionStorage.setItem('zz-seeded', '1')
      localStorage.setItem(key, value)
      localStorage.setItem(wsKey, ws)
    },
    [STORAGE_KEY, JSON.stringify(session), WS_KEY, wsOf(JORDAN)] as const,
  )
  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
  await page.routeWebSocket(/realtime/, () => {})
  await page.route(`${SUPABASE_URL}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const method = req.method()
    const eqWs = (url.searchParams.get('workspace_id') ?? '').replace(/^eq\./, '')
    if (method === 'OPTIONS') return route.fulfill({ status: 204 })
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})
    if (path === '/rest/v1/rpc/caseload_summary') return json(route, 200, caseload)
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, [])
    if (path.startsWith('/rest/v1/')) {
      const table = path.slice('/rest/v1/'.length)
      if (method !== 'GET' && method !== 'HEAD') return route.fulfill({ status: 204, body: '' })
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') rows = url.searchParams.has('user_id') ? memberships : membersOf(eqWs)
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

const pastDueRows = (page: Page) =>
  page.locator('section.sec', { has: page.locator('.rule-head', { hasText: /^Past due/ }) }).locator('.row-line')
const rowFor = (page: Page, s: Seed) => pastDueRows(page).filter({ hasText: `${s.first} ${s.last}` })

test.describe('counselor Today Past due rows (screen)', () => {
  test.beforeEach(async ({ page }) => {
    await setup(page)
    await page.goto('/app')
    await expect(pastDueRows(page)).toHaveCount(3)
  })

  test('(1) 2 late items: the age says oldest, never "Nd late"', async ({ page }) => {
    const row = rowFor(page, JORDAN)
    await expect(row.locator('.req-overdue')).toHaveText(PAST_DUE_AGE.oldest(9))
    await expect(row).not.toContainText(PAST_DUE_AGE.one(9))
    // textContent joins cells with no space ("+1 moreoldest 9d"), so check the age cell.
    await expect(row.locator('.req-overdue')).toContainText(/\boldest\b/)
  })

  test('(2) exactly 1 late item keeps its own age', async ({ page }) => {
    const row = rowFor(page, MAYA)
    await expect(row.locator('.req-overdue')).toHaveText(PAST_DUE_AGE.one(4))
    await expect(row).not.toContainText(/\boldest\b/)
  })

  test('(3) no age reads past due, even with 3 items', async ({ page }) => {
    const row = rowFor(page, OMAR)
    await expect(row.locator('.req-overdue')).toHaveText(PAST_DUE_AGE.noAge)
  })

  test('(5) title, +N more and oldest-first order are unchanged', async ({ page }) => {
    await expect(rowFor(page, JORDAN).locator('.u-truncate')).toContainText(JORDAN.title!)
    await expect(rowFor(page, JORDAN).locator('.rsub')).toHaveText('+1 more')
    await expect(rowFor(page, MAYA).locator('.rsub')).toHaveCount(0)
    await expect(rowFor(page, OMAR).locator('.rsub')).toHaveText('+2 more')
    // Sorted by oldest age first: Jordan (9d), Maya (4d), Omar (no age).
    await expect(pastDueRows(page).locator('strong').first()).toHaveText('Jordan Kim')
    await expect(pastDueRows(page).nth(1).locator('strong').first()).toHaveText('Maya Cruz')
  })
})
