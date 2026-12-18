/**
 * Work item #121, slice 1: the counselor can see deferrals from the student file.
 *
 * - The student file (/app/students/:wsId) shows one line counting that
 *   student's outcomes, deferred first, from DECISION_COPY.fileLine. No
 *   outcomes: no line.
 * - The line links to /app/students/:wsId/decisions, which adopts a member
 *   wsId and lands on that student's Decisions. Invariant: no path where that
 *   route adopts, or shows Decisions for, a wsId the user is not a member of.
 * - setOutcome writes exactly one activity row (entity 'decision') per outcome
 *   set to a new value; clearing or repeating writes none. Accepted keeps its
 *   confetti and notification, and still writes one row, not two.
 *
 * Signed-in stub (pattern: student-chat-link.spec.ts), stateful: decisions
 * POSTs update what later GETs return, and every activity/notification insert
 * is recorded. Asserts DECISION_COPY and studentDecisionsPath, never literal copy.
 * The live refresh (realtime) is proven against the backend in
 * decisions-file-line-db.spec.ts.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { DECISION_COPY, FILE_LINE_ORDER, countOutcomes, outcomeLabel, type Outcome } from '../src/app/decisions-copy'
import { studentDecisionsPath } from '../src/lib/caseload-signals'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111121'
const NOW = new Date().toISOString()
const WS_KEY = 'quad:ws'

const BEN = { name: 'Ben Park', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000121', owner: '22222222-2222-4222-8222-000000000121' }
const ANA = { name: 'Ana Ruiz', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000122', owner: '22222222-2222-4222-8222-000000000122' }
const STRANGER_WS = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000121'
const SCHOOLS = {
  [BEN.ws]: [
    { id: 'cccccccc-cccc-4ccc-8ccc-000000000001', name: 'Northeastern University' },
    { id: 'cccccccc-cccc-4ccc-8ccc-000000000002', name: 'Tufts University' },
  ],
  [ANA.ws]: [{ id: 'cccccccc-cccc-4ccc-8ccc-000000000003', name: 'Rice University' }],
} as Record<string, Array<{ id: string; name: string }>>
const NEU = SCHOOLS[BEN.ws][0]

type Seed = { current: string; outcomes?: Record<string, Outcome | null> }

async function setup(page: Page, seed: Seed) {
  const activity: Array<Record<string, unknown>> = []
  const notifications: Array<Record<string, unknown>> = []
  const outcomes: Record<string, Outcome | null> = { ...(seed.outcomes ?? {}) }
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'ortiz-121@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Luis Ortiz', email: user.email, role_hint: 'counselor', onboarded: true, created_at: NOW }
  const students = [BEN, ANA]
  const workspaceOf = (s: typeof BEN) => ({ id: s.ws, name: `${s.name}'s College App`, owner_id: s.owner, grad_year: 2027, home_state: null, created_at: NOW })
  const mineIn = (ws: string) => ({ workspace_id: ws, user_id: USER_ID, role: 'advisor', perms: { decisions: 'edit' }, title: null, created_at: NOW })
  const memberships = students.map((s) => ({ ...mineIn(s.ws), workspace: workspaceOf(s) }))
  const membersOf = (ws: string) => {
    const s = students.find((x) => x.ws === ws)
    if (!s) return []
    return [
      { ...mineIn(ws), profile },
      {
        workspace_id: ws, user_id: s.owner, role: 'owner', perms: {}, title: null, created_at: NOW,
        profile: { id: s.owner, name: s.name, email: null, role_hint: 'student', onboarded: true, created_at: NOW },
      },
    ]
  }
  const schoolRows = (ws: string) =>
    (SCHOOLS[ws] ?? []).map((s, i) => ({
      id: s.id, workspace_id: ws, catalog_id: null, name: s.name, city: null, state: null, category: null,
      position: i, round: 'EA', round_date: null, app_status: 'submitted', app_platform: null, created_at: NOW,
    }))
  const decisionRows = (ws: string) =>
    (SCHOOLS[ws] ?? [])
      .filter((s) => s.id in outcomes)
      .map((s) => ({
        list_school_id: s.id, workspace_id: ws, outcome: outcomes[s.id], decided_on: null,
        deposit_deadline: null, committed: false, notes: '', updated_at: NOW,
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
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, [])
    if (path.startsWith('/rest/v1/')) {
      const table = path.slice('/rest/v1/'.length)
      if (method === 'POST' && table === 'decisions') {
        const body = req.postDataJSON()
        const row = Array.isArray(body) ? body[0] : body
        outcomes[row.list_school_id] = row.outcome ?? null
        return route.fulfill({ status: 201, body: '' })
      }
      if (method === 'POST' && table === 'activity') {
        const body = req.postDataJSON()
        activity.push(...(Array.isArray(body) ? body : [body]))
        return route.fulfill({ status: 201, body: '' })
      }
      if (method === 'POST' && table === 'notifications') {
        const body = req.postDataJSON()
        notifications.push(...(Array.isArray(body) ? body : [body]))
        return route.fulfill({ status: 201, body: '' })
      }
      if (method !== 'GET' && method !== 'HEAD') return route.fulfill({ status: 204, body: '' })
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') rows = url.searchParams.has('user_id') ? memberships : membersOf(eqWs)
      else if (table === 'list_schools') rows = schoolRows(eqWs)
      else if (table === 'decisions') rows = decisionRows(eqWs)
      if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
        if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    return json(route, 404, {})
  })
  return { activity, notifications, outcomes }
}

const fileLine = (page: Page) => page.locator('section', { has: page.getByRole('heading', { name: 'Where they are' }) }).getByRole('link')
const outcomeBtn = (page: Page, school: string, o: Outcome) =>
  page.locator('.decision-card', { hasText: school }).getByRole('button', { name: outcomeLabel(o), exact: true })
const storedWs = (page: Page) => page.evaluate((k) => localStorage.getItem(k), WS_KEY)

async function openDecisions(page: Page) {
  await page.goto('/app/decisions')
  await expect(page.getByText(NEU.name, { exact: true })).toBeVisible()
}

test.describe('#121 pure: the line counts per outcome, deferred first', () => {
  test('countOutcomes: FILE_LINE_ORDER, zero counts and null outcomes left out', () => {
    expect(FILE_LINE_ORDER[0]).toBe('deferred')
    expect(countOutcomes([])).toEqual([])
    expect(countOutcomes([{ outcome: null }])).toEqual([])
    expect(
      countOutcomes([{ outcome: 'accepted' }, { outcome: 'deferred' }, { outcome: null }, { outcome: 'deferred' }, { outcome: 'denied' }]),
    ).toEqual([
      { outcome: 'deferred', n: 2 },
      { outcome: 'denied', n: 1 },
      { outcome: 'accepted', n: 1 },
    ])
  })

  test('fileLine and activity use #117 labels; bad news carries no emoji', () => {
    const line = DECISION_COPY.fileLine([{ outcome: 'deferred', n: 1 }, { outcome: 'accepted', n: 1 }])
    expect(line).toContain(`1 ${outcomeLabel('deferred').toLowerCase()}`)
    expect(line.indexOf(outcomeLabel('deferred').toLowerCase())).toBeLessThan(line.indexOf(outcomeLabel('accepted').toLowerCase()))
    for (const o of ['deferred', 'waitlisted', 'denied'] as const) {
      const s = DECISION_COPY.activity(o, NEU.name)
      expect(s).toContain(NEU.name)
      expect(s).toContain(outcomeLabel(o).toLowerCase())
      expect(s).not.toMatch(/\p{Extended_Pictographic}/u)
    }
  })

  test('wiring: the student file refetches when the decisions table changes', () => {
    const src = readFileSync(resolve(root, 'src/app/students/StudentDetailPage.tsx'), 'utf8')
    const call = src.match(/useTableVersion\(([^)]*)\)/)?.[1] ?? ''
    expect(call).toContain("'decisions'")
  })
})

test.describe('#121 student file line', () => {
  test('(1) Deferred pressed on Decisions shows on the file line and adds one activity row', async ({ page }) => {
    const { activity } = await setup(page, { current: BEN.ws, outcomes: { [SCHOOLS[BEN.ws][1].id]: 'accepted' } })
    await openDecisions(page)
    await outcomeBtn(page, NEU.name, 'deferred').click()
    await expect.poll(() => activity.length).toBe(1)
    expect(activity[0]).toMatchObject({
      workspace_id: BEN.ws, actor_id: USER_ID, verb: 'deferred', entity_type: 'decision', entity_id: NEU.id,
      summary: DECISION_COPY.activity('deferred', NEU.name),
    })

    await page.goto(`/app/students/${BEN.ws}`)
    const link = fileLine(page)
    await expect(link).toHaveText(DECISION_COPY.fileLine(countOutcomes([{ outcome: 'deferred' }, { outcome: 'accepted' }])))
    await expect(link).toHaveAttribute('href', studentDecisionsPath(BEN.ws))
  })

  test('no outcomes recorded: no line', async ({ page }) => {
    await setup(page, { current: BEN.ws })
    await page.goto(`/app/students/${BEN.ws}`)
    await expect(page.getByRole('heading', { name: 'Where they are' })).toBeVisible()
    await expect(fileLine(page)).toHaveCount(0)
  })

  test('the line opens that student\'s Decisions, not the current student\'s', async ({ page }) => {
    await setup(page, { current: ANA.ws, outcomes: { [NEU.id]: 'deferred' } })
    await page.goto(`/app/students/${BEN.ws}`)
    await fileLine(page).click()
    await page.waitForURL(/\/app\/decisions$/)
    expect(await storedWs(page)).toBe(BEN.ws)
    await expect(outcomeBtn(page, NEU.name, 'deferred')).toHaveClass(/\bon\b/)
  })
})

test.describe('#121 activity row per new outcome', () => {
  test('(2) Deferred pressed twice (set, then clear) gives one row', async ({ page }) => {
    const { activity, outcomes } = await setup(page, { current: BEN.ws })
    await openDecisions(page)
    await outcomeBtn(page, NEU.name, 'deferred').click()
    await expect.poll(() => outcomes[NEU.id]).toBe('deferred')
    await outcomeBtn(page, NEU.name, 'deferred').click()
    await expect.poll(() => outcomes[NEU.id]).toBeNull()
    await page.waitForTimeout(300)
    expect(activity).toHaveLength(1)
  })

  test('a switch to another outcome writes one more row; denied is neutral', async ({ page }) => {
    const { activity } = await setup(page, { current: BEN.ws })
    await openDecisions(page)
    await outcomeBtn(page, NEU.name, 'waitlisted').click()
    await expect.poll(() => activity.length).toBe(1)
    await outcomeBtn(page, NEU.name, 'denied').click()
    await expect.poll(() => activity.length).toBe(2)
    expect(activity.map((a) => a.summary)).toEqual([
      DECISION_COPY.activity('waitlisted', NEU.name),
      DECISION_COPY.activity('denied', NEU.name),
    ])
  })

  test('Accepted: one row (entity decision), notification unchanged', async ({ page }) => {
    const { activity, notifications } = await setup(page, { current: BEN.ws })
    await openDecisions(page)
    await outcomeBtn(page, NEU.name, 'accepted').click()
    await expect.poll(() => notifications.length).toBe(1)
    await page.waitForTimeout(300)
    expect(activity).toHaveLength(1)
    expect(activity[0]).toMatchObject({ verb: 'accepted', entity_type: 'decision', summary: DECISION_COPY.activity('accepted', NEU.name) })
  })

  test('pressing the saved outcome (seeded deferred) clears it and writes no row', async ({ page }) => {
    const { activity } = await setup(page, { current: BEN.ws, outcomes: { [NEU.id]: 'deferred' } })
    await openDecisions(page)
    await outcomeBtn(page, NEU.name, 'deferred').click()
    await page.waitForTimeout(400)
    expect(activity).toHaveLength(0)
  })
})

test.describe('#121 /app/students/:wsId/decisions guard', () => {
  test('(3) a non-member wsId redirects to /app/students and adopts nothing', async ({ page }) => {
    await setup(page, { current: ANA.ws })
    await page.goto(`/app/students/${STRANGER_WS}/decisions`)
    await page.waitForURL(/\/app\/students$/)
    expect(await storedWs(page)).toBe(ANA.ws)
    await page.reload()
    await page.waitForURL(/\/app\/students$/)
    expect(await storedWs(page)).toBe(ANA.ws)
  })

  test('a member wsId is adopted and lands on Decisions', async ({ page }) => {
    await setup(page, { current: ANA.ws })
    await page.goto(studentDecisionsPath(BEN.ws))
    await page.waitForURL(/\/app\/decisions$/)
    expect(await storedWs(page)).toBe(BEN.ws)
    await expect(page.getByText(NEU.name, { exact: true })).toBeVisible()
  })
})
