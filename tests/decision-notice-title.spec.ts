/**
 * The bell line for an acceptance or a commitment names the student (#131).
 *
 * "Accepted at Rice University 🎉" didn't say whose acceptance it was. The
 * title now comes from DECISION_COPY.notice and always names the workspace's
 * student (the owner), never the person who pressed the button: a counselor
 * with edit rights pressing Accepted still sends "<student> …". A missing name
 * falls back to DECISION_NOTICE_NO_NAME, never "null"/"undefined"/a blank.
 * The commit body, the commit toast and the un-commit dialog name the place the
 * enrollment tasks are: Planner, To-dos (#198). #153: outcome notices link to that student's
 * Decisions (studentDecisionsPath); the commit notice keeps /app/decisions.
 *
 * Backend: stubbed (pattern: decisions-outcome-pressed.spec.ts); the
 * notifications insert is recorded.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { DECISION_COPY, DECISION_NOTICE_NO_NAME, OUTCOMES, decisionGroupLabel } from '../src/app/decisions-copy'
import { studentDecisionsPath } from '../src/lib/caseload-signals'

const STUDENT_ID = '00000000-0000-4000-8000-000000000001'
const COUNSELOR_ID = '00000000-0000-4000-8000-000000000002'
const PARENT_ID = '00000000-0000-4000-8000-000000000003'
const WS_ID = '00000000-0000-4000-8000-0000000000cc'
const NOW = '2026-01-01T00:00:00.000Z'
const STUDENT_NAME = 'Dev Shah'
const COUNSELOR_NAME = 'Rosa Ortiz'
const PARENT_NAME = 'Priya Shah'
const SCHOOL = { id: '00000000-0000-4000-8000-000000000301', name: 'Rice University' }

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600
const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

type Row = { user_id: string; title: string; body: string | null; link: string | null; actor_id: string }
type Seed = {
  as: 'student' | 'counselor'
  /** The student's profile name; null means no name on the profile. */
  studentName?: string | null
  outcome?: 'accepted' | 'deferred' | null
}

async function open(page: Page, seed: Seed) {
  const actorId = seed.as === 'student' ? STUDENT_ID : COUNSELOR_ID
  const email = `${seed.as}-131@quadtest.dev`
  const studentName = seed.studentName === undefined ? STUDENT_NAME : seed.studentName
  const prof = (id: string, name: string | null, hint: string) => ({
    id, name, email: `${id}@quadtest.dev`, role_hint: hint, onboarded: true, created_at: NOW,
  })
  const profiles: Record<string, ReturnType<typeof prof>> = {
    [STUDENT_ID]: prof(STUDENT_ID, studentName, 'student'),
    [COUNSELOR_ID]: prof(COUNSELOR_ID, COUNSELOR_NAME, 'counselor'),
    [PARENT_ID]: prof(PARENT_ID, PARENT_NAME, 'parent'),
  }
  const workspace = { id: WS_ID, name: 'Shah Workspace', owner_id: STUDENT_ID, grad_year: 2027, home_state: null, created_at: NOW }
  const member = (id: string, role: string, perms: object) => ({
    workspace_id: WS_ID, user_id: id, role, perms, created_at: NOW, profile: profiles[id], workspace,
  })
  const members = [
    member(STUDENT_ID, 'owner', {}),
    member(COUNSELOR_ID, 'advisor', { decisions: 'edit' }),
    member(PARENT_ID, 'parent', { decisions: 'view' }),
  ]
  const mine = members.find((m) => m.user_id === actorId)!
  const user = {
    id: actorId, aud: 'authenticated', role: 'authenticated', email,
    app_metadata: { provider: 'email' }, user_metadata: { name: profiles[actorId].name }, identities: [], created_at: NOW,
  }
  const token = [b64url({ alg: 'HS256', typ: 'JWT' }), b64url({ sub: actorId, email, role: 'authenticated', aud: 'authenticated', exp }), 'sig'].join('.')
  let outcome: string | null = seed.outcome ?? null
  let committed = false
  const notices: Row[] = []

  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, { access_token: token, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user })
    if (url.includes('/user')) return json(route, user)
    return json(route, {})
  })
  await page.route('**/rest/v1/**', (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) {
      const id = (url.searchParams.get('id') ?? '').replace(/^eq\./, '')
      const p = profiles[id] ?? profiles[actorId]
      return json(route, one ? p : [p])
    }
    if (path.endsWith('/workspace_members')) {
      const rows = url.searchParams.has('user_id') ? [mine] : members
      return json(route, one ? rows[0] : rows)
    }
    if (req.method() === 'GET' && path.endsWith('/list_schools'))
      return json(route, [{
        id: SCHOOL.id, workspace_id: WS_ID, catalog_id: null, name: SCHOOL.name, city: null, state: null, category: null,
        position: 1, round: 'RD', round_date: null, app_status: outcome ? 'decided' : 'submitted', app_platform: null, created_at: NOW,
      }])
    if (req.method() === 'PATCH' && path.endsWith('/list_schools')) return route.fulfill({ status: 204, body: '' })
    if (req.method() === 'GET' && path.endsWith('/decisions'))
      return json(route, outcome ? [{
        list_school_id: SCHOOL.id, workspace_id: WS_ID, outcome, decided_on: '2026-12-15', deposit_deadline: null,
        committed, notes: '', updated_at: NOW,
      }] : [])
    if (req.method() === 'POST' && path.endsWith('/decisions')) {
      const body = req.postDataJSON()
      const row = Array.isArray(body) ? body[0] : body
      outcome = row.outcome ?? null
      committed = !!row.committed
      return route.fulfill({ status: 201, body: '' })
    }
    if (req.method() === 'POST' && path.endsWith('/notifications')) {
      const body = req.postDataJSON()
      notices.push(...(Array.isArray(body) ? body : [body]))
      return route.fulfill({ status: 201, body: '' })
    }
    if (req.method() === 'HEAD') return route.fulfill({ status: 200, headers: { 'content-range': '*/0' }, body: '' })
    if (req.method() === 'POST') return route.fulfill({ status: 201, body: '' })
    return json(route, one ? null : [], 200, { 'content-range': '*/0' })
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(email)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/decisions')
  await expect(page.getByText(SCHOOL.name, { exact: true })).toBeVisible()
  return { notices, actorId }
}

const outcomeBtn = (page: Page, value: (typeof OUTCOMES)[number]['value']) =>
  page
    .getByRole('group', { name: decisionGroupLabel(SCHOOL.name), exact: true })
    .getByRole('button', { name: OUTCOMES.find((o) => o.value === value)!.label, exact: true })
const acceptedBtn = (page: Page) => outcomeBtn(page, 'accepted')
const OUTCOME_LINK = studentDecisionsPath(WS_ID)

/** Every row went to the other members (never the actor), with one title. */
function expectRows(notices: Row[], actorId: string, title: string, link = OUTCOME_LINK) {
  const others = [STUDENT_ID, COUNSELOR_ID, PARENT_ID].filter((id) => id !== actorId)
  expect(notices.map((n) => n.user_id).sort()).toEqual(others.sort())
  for (const n of notices) {
    expect(n.title).toBe(title)
    expect(n.link).toBe(link)
    expect(n.actor_id).toBe(actorId)
  }
}

test.describe('#131 pure: DECISION_COPY.notice', () => {
  test('names the student and the school, for both events', () => {
    for (const ev of ['accepted', 'committed'] as const) {
      const t = DECISION_COPY.notice(ev, 'Dev Shah', 'Rice University')
      expect(t).toContain('Dev Shah')
      expect(t).toContain('Rice University')
      expect(t.startsWith('Dev Shah')).toBe(true)
    }
    expect(DECISION_COPY.notice('accepted', 'Dev Shah', 'Rice University')).not.toBe(
      DECISION_COPY.notice('committed', 'Dev Shah', 'Rice University'),
    )
  })

  test('#153 deferred, waitlisted, denied: student first, school named, distinct, no emoji', () => {
    const evs = ['deferred', 'waitlisted', 'denied'] as const
    const titles = evs.map((ev) => DECISION_COPY.notice(ev, 'Dev Shah', 'Rice University'))
    for (const t of titles) {
      expect(t.startsWith('Dev Shah')).toBe(true)
      expect(t).toContain('Rice University')
      expect(t).not.toMatch(/\p{Extended_Pictographic}/u)
      expect(t).not.toMatch(/!/)
    }
    expect(new Set([...titles, DECISION_COPY.notice('accepted', 'Dev Shah', 'Rice University')]).size).toBe(4)
    for (const ev of evs) {
      expect(DECISION_COPY.notice(ev, null, 'Rice University')).toBe(DECISION_COPY.notice(ev, DECISION_NOTICE_NO_NAME, 'Rice University'))
    }
  })

  test('a missing or blank name falls back, with no "null", "undefined" or blank name', () => {
    expect(DECISION_NOTICE_NO_NAME.trim().length).toBeGreaterThan(0)
    for (const ev of ['accepted', 'committed'] as const) {
      for (const name of [null, undefined, '', '   ']) {
        const t = DECISION_COPY.notice(ev, name, 'Rice University')
        expect(t).toBe(DECISION_COPY.notice(ev, DECISION_NOTICE_NO_NAME, 'Rice University'))
        expect(t).not.toMatch(/null|undefined/)
        expect(t).toMatch(/^\S/)
        expect(t).not.toMatch(/\s{2}/)
        expect(t).toContain('Rice University')
      }
    }
  })
})

test('#198 pure: the commit toast, notice body and un-commit message name Planner, To-dos', () => {
  const { committedToast, committedNoticeBody, uncommitMessage } = DECISION_COPY
  for (const t of [committedToast, committedNoticeBody, uncommitMessage(SCHOOL.name)]) {
    expect(t).toContain('Planner')
    expect(t).toContain('To-dos')
    // Neither is where the tasks are: no page is called Tasks, and the board is Notes.
    expect(t).not.toMatch(/\bTasks\b|\bboard\b/)
  }
  // Parents and counselors read the notice too.
  expect(committedNoticeBody).not.toMatch(/\byour?\b/i)
  expect(uncommitMessage(SCHOOL.name)).toContain(SCHOOL.name)
})

test.describe('#131 bell title for a decision names the student', () => {
  test('student presses Accepted: the counselor and parent get a title with the student and school', async ({ page }) => {
    const { notices, actorId } = await open(page, { as: 'student' })
    await acceptedBtn(page).click()
    await expect.poll(() => notices.length).toBe(2)
    const want = DECISION_COPY.notice('accepted', STUDENT_NAME, SCHOOL.name)
    expect(want).toContain(STUDENT_NAME)
    expectRows(notices, actorId, want)
  })

  test('counselor (edit) presses Accepted: every row names the student, never the counselor', async ({ page }) => {
    const { notices, actorId } = await open(page, { as: 'counselor' })
    await acceptedBtn(page).click()
    await expect.poll(() => notices.length).toBe(2)
    expectRows(notices, actorId, DECISION_COPY.notice('accepted', STUDENT_NAME, SCHOOL.name))
    for (const n of notices) {
      expect(n.title).toContain(STUDENT_NAME)
      expect(n.title).not.toContain(COUNSELOR_NAME)
      expect(n.title).not.toContain(COUNSELOR_NAME.split(' ')[0])
    }
  })

  test('commit: title names the student and school; the body says where the checklist is', async ({ page }) => {
    const { notices, actorId } = await open(page, { as: 'counselor', outcome: 'accepted' })
    await page.locator('button.decision-commit').click()
    await expect.poll(() => notices.length).toBe(2)
    expectRows(notices, actorId, DECISION_COPY.notice('committed', STUDENT_NAME, SCHOOL.name), '/app/decisions')
    for (const n of notices) expect(n.body).toBe(DECISION_COPY.committedNoticeBody)
  })

  test('#198 commit toast, then the un-commit dialog, show the copy that names Planner, To-dos', async ({ page }) => {
    await open(page, { as: 'student', outcome: 'accepted' })
    await page.locator('button.decision-commit').click()
    await expect(page.locator('.toast-text')).toHaveText(DECISION_COPY.committedToast)
    await page.getByRole('button', { name: 'Uncommit', exact: true }).click()
    await expect(page.getByRole('dialog')).toContainText(DECISION_COPY.uncommitMessage(SCHOOL.name))
  })

  for (const studentName of [null, '  ']) {
    test(`student name ${JSON.stringify(studentName)}: falls back, never null or the counselor`, async ({ page }) => {
      const { notices, actorId } = await open(page, { as: 'counselor', studentName })
      await acceptedBtn(page).click()
      await expect.poll(() => notices.length).toBe(2)
      expectRows(notices, actorId, DECISION_COPY.notice('accepted', null, SCHOOL.name))
      for (const n of notices) {
        expect(n.title.startsWith(DECISION_NOTICE_NO_NAME)).toBe(true)
        expect(n.title).not.toMatch(/null|undefined|Rosa/)
      }
    })
  }
})

test.describe('#153 outcome notices: who, which link, and once per new outcome', () => {
  test('student presses Deferred: only the advisor gets one neutral row linking to that student', async ({ page }) => {
    const { notices } = await open(page, { as: 'student' })
    await outcomeBtn(page, 'deferred').click()
    await expect.poll(() => notices.length).toBe(1)
    // Hold: no second row (a parent's) arrives late.
    await page.waitForTimeout(500)
    expect(notices).toHaveLength(1)
    const [n] = notices
    expect(n.user_id).toBe(COUNSELOR_ID)
    expect(n.actor_id).toBe(STUDENT_ID)
    expect(n.title).toBe(DECISION_COPY.notice('deferred', STUDENT_NAME, SCHOOL.name))
    expect(n.link).toBe(OUTCOME_LINK)
    expect(n.link).not.toBe('/app/decisions')
    // No confetti for a deferral.
    await expect(page.locator('canvas')).toHaveCount(0)
  })

  for (const value of ['waitlisted', 'denied'] as const) {
    test(`student presses ${value}: one row, to the advisor only`, async ({ page }) => {
      const { notices } = await open(page, { as: 'student' })
      await outcomeBtn(page, value).click()
      await expect.poll(() => notices.length).toBe(1)
      await page.waitForTimeout(500)
      expect(notices.map((n) => [n.user_id, n.title, n.link])).toEqual([
        [COUNSELOR_ID, DECISION_COPY.notice(value, STUDENT_NAME, SCHOOL.name), OUTCOME_LINK],
      ])
    })
  }

  for (const value of ['accepted', 'deferred'] as const) {
    test(`pressing ${value} again (clear, then ${value}) sends no second notice`, async ({ page }) => {
      const { notices } = await open(page, { as: 'student' })
      const btn = outcomeBtn(page, value)
      await btn.click()
      await expect(btn).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(() => notices.length).toBeGreaterThan(0)
      const first = notices.length
      await btn.click()
      await expect(btn).toHaveAttribute('aria-pressed', 'false')
      await btn.click()
      await expect(btn).toHaveAttribute('aria-pressed', 'true')
      await page.waitForTimeout(800)
      expect(notices).toHaveLength(first)
    })
  }

  test('page opens with Deferred saved: clear and Deferred again sends nothing', async ({ page }) => {
    const { notices } = await open(page, { as: 'student', outcome: 'deferred' })
    const btn = outcomeBtn(page, 'deferred')
    await expect(btn).toHaveAttribute('aria-pressed', 'true')
    await btn.click()
    await expect(btn).toHaveAttribute('aria-pressed', 'false')
    await btn.click()
    await expect(btn).toHaveAttribute('aria-pressed', 'true')
    await page.waitForTimeout(800)
    expect(notices).toHaveLength(0)
  })

  test('a changed outcome still notifies: Deferred, then Accepted', async ({ page }) => {
    const { notices } = await open(page, { as: 'student', outcome: 'deferred' })
    await acceptedBtn(page).click()
    await expect.poll(() => notices.length).toBe(2)
    expectRows(notices, STUDENT_ID, DECISION_COPY.notice('accepted', STUDENT_NAME, SCHOOL.name))
  })
})
