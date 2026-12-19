/**
 * Work item #152: the counselor Today row "Planner · N tasks on you" counts
 * tasks across the caseload, so it must open the Planner of a student who
 * holds them, never the current student's plain /app/planner.
 *
 * - (1) Tasks in exactly one student's workspace (Priya), Jamal current: the
 *   row links to studentPlannerPath(Priya); clicking lands on the To-dos view
 *   with Priya current and her task listed.
 * - (2) Tasks across 2+ students: the row names them (COUNSELOR_PLANNER_ROW),
 *   first-named = most tasks, ties in roster order, and opens that student.
 * - (3) No tasks: "nothing on you" and plain /app/planner, unchanged.
 * - (4) Invariant: no path where /app/students/:wsId/planner makes a
 *   workspace current that the user is not a member of.
 *
 * Signed-in stub (pattern: decisions-file-line.spec.ts, today-roster-lane.spec.ts).
 * Copy comes from COUNSELOR_PLANNER_ROW, never a literal.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { COUNSELOR_PLANNER_ROW } from '../src/lib/brief-copy'
import { studentPlannerPath, taskHolders, type CaseloadRow } from '../src/lib/caseload-signals'
import { PLANNER_LINKS } from '../src/lib/deadlines-shape'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111152'
const NOW = new Date(Date.now() - 86_400_000).toISOString()
const WS_KEY = 'quad:ws'

const S = (first: string, last: string, k: number) => ({
  first, name: `${first} ${last}`,
  ws: `aaaaaaaa-aaaa-4aaa-8aaa-00000000015${k}`,
  owner: `22222222-2222-4222-8222-00000000015${k}`,
})
const JAMAL = S('Jamal', 'Reed', 1)
const LUCIA = S('Lucia', 'Vega', 2)
const PRIYA = S('Priya', 'Shah', 3)
const BEN = S('Ben', 'Park', 4)
const STUDENTS = [JAMAL, LUCIA, PRIYA, BEN]
const STRANGER_WS = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000152'

type Task = { ws: string; title: string }
const MIDYEAR: Task = { ws: PRIYA.ws, title: 'Send mid-year report to Stanford' }
const MIDYEAR_2: Task = { ws: PRIYA.ws, title: 'Send first-quarter grades to Rice' }
const DUKE: Task = { ws: LUCIA.ws, title: 'Write Duke counselor rec' }
const BEN_TASK: Task = { ws: BEN.ws, title: 'Check Ben fee waiver' }

function caseloadRow(s: typeof JAMAL, tasks: number): CaseloadRow {
  return {
    workspace_id: s.ws, workspace_name: s.first, grad_year: 2027,
    student_id: s.owner, student_name: s.name, student_email: null,
    my_role: 'advisor', schools_total: 3, schools_submitted: 0, reqs_total: 0, reqs_done: 0, reqs_overdue: 0,
    overdue_total: 0, overdue_oldest: null, overdue_title: null,
    essays_total: 2, essays_not_started: 0, essays_drafting: 1, essays_in_review: 0, essays_final: 1,
    drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0, tasks_assigned_to_me: tasks,
    next_deadline: null, next_deadline_title: null, next_deadline_kind: null,
    last_activity_at: NOW, net_price_total: null,
  } as unknown as CaseloadRow
}

async function setup(page: Page, seed: { current: string; tasks: Task[] }) {
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'ortiz-152@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Luis Ortiz', email: user.email, role_hint: 'counselor', onboarded: true, created_at: NOW }
  const workspaceOf = (s: typeof JAMAL) => ({ id: s.ws, name: `${s.first}'s College App`, owner_id: s.owner, grad_year: 2027, home_state: null, created_at: NOW })
  const mineIn = (ws: string) => ({ workspace_id: ws, user_id: USER_ID, role: 'advisor', perms: { tasks: 'edit' }, title: null, created_at: NOW })
  const memberships = STUDENTS.map((s) => ({ ...mineIn(s.ws), workspace: workspaceOf(s) }))
  const membersOf = (ws: string) => {
    const s = STUDENTS.find((x) => x.ws === ws)
    if (!s) return []
    return [
      { ...mineIn(ws), profile },
      {
        workspace_id: ws, user_id: s.owner, role: 'owner', perms: {}, title: null, created_at: NOW,
        profile: { id: s.owner, name: s.name, email: null, role_hint: 'student', onboarded: true, created_at: NOW },
      },
    ]
  }
  const caseload = STUDENTS.map((s) => caseloadRow(s, seed.tasks.filter((t) => t.ws === s.ws).length))
  const taskRows = (ws: string) =>
    seed.tasks
      .filter((t) => t.ws === ws)
      .map((t, i) => ({
        id: `cccccccc-cccc-4ccc-8ccc-0000000001${String(i).padStart(2, '0')}`, workspace_id: ws, title: t.title, notes: '',
        assigned_to: USER_ID, due_date: '2026-12-22', status: 'todo', list_school_id: null, position: i,
        created_by: USER_ID, created_at: NOW, updated_at: NOW,
      }))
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
    [STORAGE_KEY, JSON.stringify(session), WS_KEY, seed.current] as const,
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
      else if (table === 'tasks') rows = taskRows(eqWs)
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

const plannerRow = (page: Page) => page.locator('.brief-index a', { has: page.locator('.mod', { hasText: /^Planner$/ }) })
const storedWs = (page: Page) => page.evaluate((k) => localStorage.getItem(k), WS_KEY)

async function openToday(page: Page) {
  await page.setViewportSize({ width: 1360, height: 900 })
  await page.goto('/app')
  await expect(plannerRow(page)).toHaveCount(1)
}

async function followRowTo(page: Page, s: typeof JAMAL, task: Task) {
  await plannerRow(page).click()
  await page.waitForURL((u) => u.pathname + u.search === PLANNER_LINKS.todos)
  expect(await storedWs(page)).toBe(s.ws)
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText(s.first)
  await expect(page.getByText(task.title, { exact: true })).toBeVisible()
}

test.describe('#152 pure: who holds the tasks, and the row text', () => {
  const rows = (counts: number[]) => STUDENTS.map((s, k) => caseloadRow(s, counts[k]))

  test('taskHolders: most tasks first, ties in roster order, zeros left out', () => {
    // Seed facts, independent of the helper: Priya holds 2, Lucia 1.
    const h = taskHolders(rows([0, 1, 2, 0]))
    expect(h.map((x) => [x.row.workspace_id, x.n])).toEqual([[PRIYA.ws, 2], [LUCIA.ws, 1]])
    // A tie keeps the roster order (all four rows triage the same, so it is the fetched order).
    expect(taskHolders(rows([0, 1, 1, 1])).map((x) => x.row.workspace_id)).toEqual([LUCIA.ws, PRIYA.ws, BEN.ws])
    expect(taskHolders(rows([0, 0, 0, 0]))).toEqual([])
  })

  test('COUNSELOR_PLANNER_ROW names 2+ holders, two names then "and N more"', () => {
    const one = COUNSELOR_PLANNER_ROW.fact(2, [PRIYA.first])
    expect(one).not.toContain(PRIYA.first)
    const two = COUNSELOR_PLANNER_ROW.fact(2, [PRIYA.first, LUCIA.first])
    expect(two).toContain(`${PRIYA.first}, ${LUCIA.first}`)
    expect(two.startsWith(COUNSELOR_PLANNER_ROW.fact(2, []))).toBe(true)
    const three = COUNSELOR_PLANNER_ROW.fact(3, [LUCIA.first, PRIYA.first, BEN.first])
    expect(three).toContain(`${LUCIA.first}, ${PRIYA.first}`)
    expect(three).not.toContain(BEN.first)
    expect(three).toMatch(/one more$/)
    expect(COUNSELOR_PLANNER_ROW.fact(1, [])).not.toBe(COUNSELOR_PLANNER_ROW.fact(2, []))
  })
})

test.describe('#152 the Today Planner row opens the student holding the tasks', () => {
  test('(1) one holder (Priya), Jamal current: lands on Priya\'s To-dos with the task', async ({ page }) => {
    await setup(page, { current: JAMAL.ws, tasks: [MIDYEAR] })
    await openToday(page)
    await expect(plannerRow(page).locator('.fact')).toHaveText(COUNSELOR_PLANNER_ROW.fact(1, [PRIYA.first]))
    await expect(plannerRow(page)).toHaveAttribute('href', studentPlannerPath(PRIYA.ws))
    expect(await storedWs(page)).toBe(JAMAL.ws)
    await followRowTo(page, PRIYA, MIDYEAR)
  })

  test('(2) two holders: the row names both, most tasks first, and opens her', async ({ page }) => {
    await setup(page, { current: JAMAL.ws, tasks: [DUKE, MIDYEAR, MIDYEAR_2] })
    await openToday(page)
    await expect(plannerRow(page).locator('.fact')).toHaveText(COUNSELOR_PLANNER_ROW.fact(3, [PRIYA.first, LUCIA.first]))
    await expect(plannerRow(page)).toContainText(`${PRIYA.first}, ${LUCIA.first}`)
    await expect(plannerRow(page)).toHaveAttribute('href', studentPlannerPath(PRIYA.ws))
    await followRowTo(page, PRIYA, MIDYEAR)
  })

  test('(2) a tie (Lucia 1, Priya 1) opens the first in roster order', async ({ page }) => {
    await setup(page, { current: JAMAL.ws, tasks: [MIDYEAR, DUKE] })
    await openToday(page)
    await expect(plannerRow(page).locator('.fact')).toHaveText(COUNSELOR_PLANNER_ROW.fact(2, [LUCIA.first, PRIYA.first]))
    await expect(plannerRow(page)).toHaveAttribute('href', studentPlannerPath(LUCIA.ws))
    await followRowTo(page, LUCIA, DUKE)
  })

  test('(2) three holders: two names and "one more"', async ({ page }) => {
    await setup(page, { current: JAMAL.ws, tasks: [BEN_TASK, DUKE, MIDYEAR, MIDYEAR_2] })
    await openToday(page)
    await expect(plannerRow(page).locator('.fact')).toHaveText(COUNSELOR_PLANNER_ROW.fact(4, [PRIYA.first, LUCIA.first, BEN.first]))
    await expect(plannerRow(page)).not.toContainText(BEN.first)
    await expect(plannerRow(page)).toHaveAttribute('href', studentPlannerPath(PRIYA.ws))
  })

  test('(3) no tasks: "nothing on you" and the plain Planner, current student kept', async ({ page }) => {
    await setup(page, { current: JAMAL.ws, tasks: [] })
    await openToday(page)
    await expect(plannerRow(page).locator('.fact')).toHaveText(COUNSELOR_PLANNER_ROW.none)
    await expect(plannerRow(page)).toHaveAttribute('href', '/app/planner')
  })
})

test.describe('#152 /app/students/:wsId/planner guard', () => {
  test('(4) a non-member wsId lands on /app/students and adopts nothing, even after reload', async ({ page }) => {
    await setup(page, { current: JAMAL.ws, tasks: [MIDYEAR] })
    await page.goto(studentPlannerPath(STRANGER_WS))
    await page.waitForURL(/\/app\/students$/)
    expect(await storedWs(page)).toBe(JAMAL.ws)
    await page.reload()
    await page.waitForURL(/\/app\/students$/)
    expect(await storedWs(page)).toBe(JAMAL.ws)
  })

  test('a member wsId is adopted and lands on that student\'s To-dos', async ({ page }) => {
    await setup(page, { current: JAMAL.ws, tasks: [MIDYEAR] })
    await page.goto(studentPlannerPath(PRIYA.ws))
    await page.waitForURL((u) => u.pathname + u.search === PLANNER_LINKS.todos)
    expect(await storedWs(page)).toBe(PRIYA.ws)
    await expect(page.getByText(MIDYEAR.title, { exact: true })).toBeVisible()
  })
})
