/**
 * The school page shows the saved decision and links to Decisions; "Decided"
 * can't be picked by hand there (work item #126).
 *
 * - The Status select offers Considering / Applying / Submitted. "Decided" is
 *   rendered only when the shown value is 'decided', and then disabled.
 * - With a saved outcome the select is locked and shows
 *   statusShownForOutcome(outcome, app_status), never a status that disagrees
 *   with appStatusForOutcome.
 * - Under Status: "Decision: <label>." or "No decision yet." plus a link to
 *   /app/decisions whose name names the school. No control writes decisions.
 * - The school list row adds " · <label>" after the date.
 * - decisions:none (no request is sent) or a failed read: none of the above.
 *
 * Backend: stubbed (pattern: decisions-pending-label.spec.ts). Every request
 * to /rest/v1/decisions is recorded, so "no query is sent" is checked too.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import {
  DECISION_COPY,
  OUTCOMES,
  appStatusForOutcome,
  outcomeLabel,
  statusShownForOutcome,
  type Outcome,
} from '../src/app/decisions-copy'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const STUDENT_ID = '00000000-0000-4000-8000-000000000002'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'school-decision@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'
const SCHOOL = 'Northeastern University'
const SCHOOL_ID = '00000000-0000-4000-8000-000000000101'

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600
const ACCESS_TOKEN = [
  b64url({ alg: 'HS256', typ: 'JWT' }),
  b64url({ sub: USER_ID, email: EMAIL, role: 'authenticated', aud: 'authenticated', exp }),
  'sig',
].join('.')

const user = {
  id: USER_ID,
  aud: 'authenticated',
  role: 'authenticated',
  email: EMAIL,
  app_metadata: { provider: 'email' },
  user_metadata: { name: 'Decision Tester' },
  identities: [],
  created_at: NOW,
}

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

type Seed = {
  appStatus: 'considering' | 'applying' | 'submitted' | 'decided'
  outcome: Outcome | null
  /** An advisor with schools:view and decisions:none. */
  decisionsNone?: boolean
  /** Every decisions read answers 500. */
  decisionsError?: boolean
}

/** Signs in with a stubbed backend. Returns the recorded decisions requests (method + path). */
async function signIn(page: Page, seed: Seed) {
  const decisionCalls: string[] = []
  const profile = {
    id: USER_ID,
    name: 'Decision Tester',
    email: EMAIL,
    role_hint: seed.decisionsNone ? 'counselor' : 'student',
    onboarded: true,
    created_at: NOW,
  }
  const membership = {
    workspace_id: WS_ID,
    user_id: USER_ID,
    role: seed.decisionsNone ? 'advisor' : 'owner',
    perms: seed.decisionsNone ? { schools: 'view', decisions: 'none' } : {},
    created_at: NOW,
    profile,
    workspace: {
      id: WS_ID,
      name: 'Decision Workspace',
      owner_id: seed.decisionsNone ? STUDENT_ID : USER_ID,
      grad_year: 2027,
      home_state: null,
      created_at: NOW,
    },
  }
  const school = {
    id: SCHOOL_ID,
    workspace_id: WS_ID,
    catalog_id: null,
    name: SCHOOL,
    city: 'Boston',
    state: 'MA',
    category: null,
    position: 1,
    round: 'ea',
    round_date: '2026-11-01',
    app_status: seed.appStatus,
    app_platform: null,
    notes: '',
    hidden: false,
    created_at: NOW,
  }
  const decisionRow = {
    list_school_id: SCHOOL_ID,
    workspace_id: WS_ID,
    outcome: seed.outcome,
    decided_on: null,
    deposit_deadline: null,
    committed: false,
    notes: '',
    updated_at: NOW,
  }
  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, {
        access_token: ACCESS_TOKEN,
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: exp,
        refresh_token: 'refresh-token',
        user,
      })
    if (url.includes('/user')) return json(route, user)
    return json(route, {})
  })
  await page.route('**/rest/v1/**', (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (req.method() === 'GET' && path.endsWith('/list_schools')) return json(route, one ? school : [school])
    if (path.endsWith('/decisions')) {
      decisionCalls.push(`${req.method()} ${path}`)
      if (req.method() !== 'GET') return route.fulfill({ status: 403, body: '' })
      if (seed.decisionsError) return json(route, { message: 'boom' }, 500)
      // maybeSingle() asks for an array and picks the one row itself.
      return json(route, seed.outcome ? [decisionRow] : [])
    }
    if (req.method() === 'HEAD') return route.fulfill({ status: 200, headers: { 'content-range': '*/0' }, body: '' })
    if (req.method() === 'POST') return route.fulfill({ status: 201, body: '' })
    if (req.method() === 'PATCH') return route.fulfill({ status: 204, body: '' })
    return json(route, one ? null : [], 200, { 'content-range': '*/0' })
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  return { decisionCalls }
}

async function openSchool(page: Page, seed: Seed) {
  const r = await signIn(page, seed)
  await page.goto(`/app/schools/${SCHOOL_ID}`)
  await expect(page.getByRole('heading', { name: SCHOOL, level: 1 })).toBeVisible()
  return r
}

async function openList(page: Page, seed: Seed) {
  const r = await signIn(page, seed)
  await page.goto('/app/schools')
  await expect(page.locator('.ledger-row', { hasText: SCHOOL })).toBeVisible()
  return r
}

const statusSelect = (page: Page) => page.getByRole('combobox', { name: /^Status/ })
const decisionsLink = (page: Page) => page.getByRole('link', { name: /in Decisions/ })
const outcomeLine = (page: Page) => page.locator('.school-outcome')
/* Playwright's toBeDisabled reads an <option> in an enabled <select> as enabled, so read the DOM property. */
const optionDisabled = (sel: ReturnType<typeof statusSelect>, value: string) =>
  sel.locator(`option[value="${value}"]`).evaluate((o) => (o as HTMLOptionElement).disabled)
const rowDue = (page: Page) => page.locator('.ledger-row', { hasText: SCHOOL }).locator('.due')

test.describe('#126 pure: the status shown agrees with appStatusForOutcome', () => {
  test('seed facts', () => {
    expect(statusShownForOutcome('accepted', 'submitted')).toBe('decided')
    expect(statusShownForOutcome('denied', 'decided')).toBe('decided')
    expect(statusShownForOutcome('deferred', 'decided')).toBe('submitted')
    expect(statusShownForOutcome('deferred', 'submitted')).toBe('submitted')
    expect(statusShownForOutcome('waitlisted', 'decided')).toBe('submitted')
  })

  test('invariant: for every outcome and stored status, the shown status is a fixed point of appStatusForOutcome', () => {
    for (const { value: o } of OUTCOMES) {
      for (const s of ['considering', 'applying', 'submitted', 'decided'] as const) {
        const shown = statusShownForOutcome(o, s)
        // Writing the outcome again from the shown status changes nothing.
        expect(appStatusForOutcome(o, shown), `${o}/${s}`).toBeNull()
      }
    }
  })

  test('no new school-page words say "decided"', () => {
    const words = [
      DECISION_COPY.schoolOutcomePrefix,
      DECISION_COPY.noDecisionYet,
      DECISION_COPY.recordLink,
      DECISION_COPY.changeLink,
      DECISION_COPY.statusLocked,
      ...OUTCOMES.map((o) => o.label),
    ]
    for (const w of words) expect(w.toLowerCase()).not.toContain('decided')
  })
})

test.describe('#126 school page', () => {
  test('Submitted, no decision: "Decided" is not an option; line says no decision yet; link names the school', async ({
    page,
  }) => {
    await openSchool(page, { appStatus: 'submitted', outcome: null })
    const sel = statusSelect(page)
    await expect(sel).toBeEnabled()
    await expect(sel).toHaveValue('submitted')
    await expect(sel.locator('option')).toHaveCount(3)
    await expect(sel.locator('option[value="decided"]')).toHaveCount(0)
    await expect(sel.locator('option:enabled')).toHaveCount(3)
    await expect(outcomeLine(page)).toContainText(DECISION_COPY.noDecisionYet)
    const link = decisionsLink(page)
    await expect(link).toHaveAccessibleName(DECISION_COPY.recordLink + DECISION_COPY.linkSchool(SCHOOL))
    await expect(link).toHaveAttribute('href', '/app/decisions')
    await expect(page.getByText(DECISION_COPY.statusLocked)).toHaveCount(0)
    // The line writes nothing: no button inside it.
    await expect(outcomeLine(page).getByRole('button')).toHaveCount(0)
    await link.click()
    await expect(page).toHaveURL(/\/app\/decisions$/)
  })

  test("an old 'decided' row with no outcome shows Decided, disabled, and the select stays usable", async ({ page }) => {
    await openSchool(page, { appStatus: 'decided', outcome: null })
    const sel = statusSelect(page)
    await expect(sel).toHaveValue('decided')
    await expect(sel).toBeEnabled()
    expect(await optionDisabled(sel, 'decided')).toBe(true)
    await expect(outcomeLine(page)).toContainText(DECISION_COPY.noDecisionYet)
  })

  test('Considering, no decision: no line and no link', async ({ page }) => {
    await openSchool(page, { appStatus: 'considering', outcome: null })
    await expect(statusSelect(page)).toHaveValue('considering')
    await expect(outcomeLine(page)).toHaveCount(0)
    await expect(decisionsLink(page)).toHaveCount(0)
  })

  test('Submitted + Deferred: locked at Submitted, help shown, line reads Deferred, link says change', async ({
    page,
  }) => {
    const { decisionCalls } = await openSchool(page, { appStatus: 'submitted', outcome: 'deferred' })
    const sel = statusSelect(page)
    await expect(sel).toBeDisabled()
    await expect(sel).toHaveValue('submitted')
    await expect(page.getByText(DECISION_COPY.statusLocked)).toBeVisible()
    await expect(outcomeLine(page)).toContainText(DECISION_COPY.schoolOutcomePrefix + outcomeLabel('deferred'))
    await expect(decisionsLink(page)).toHaveAccessibleName(DECISION_COPY.changeLink + DECISION_COPY.linkSchool(SCHOOL))
    // Read only: GETs and nothing else.
    expect(decisionCalls.length).toBeGreaterThan(0)
    expect(decisionCalls.every((c) => c.startsWith('GET '))).toBe(true)
  })

  test("old 'decided' + Deferred row shows Submitted, never Decided", async ({ page }) => {
    await openSchool(page, { appStatus: 'decided', outcome: 'deferred' })
    const sel = statusSelect(page)
    await expect(sel).toBeDisabled()
    await expect(sel).toHaveValue('submitted')
    await expect(sel.locator('option[value="decided"]')).toHaveCount(0)
  })

  test('Accepted: locked at Decided (disabled option), line reads Accepted', async ({ page }) => {
    await openSchool(page, { appStatus: 'decided', outcome: 'accepted' })
    const sel = statusSelect(page)
    await expect(sel).toBeDisabled()
    await expect(sel).toHaveValue('decided')
    expect(await optionDisabled(sel, 'decided')).toBe(true)
    await expect(outcomeLine(page)).toContainText(DECISION_COPY.schoolOutcomePrefix + outcomeLabel('accepted'))
  })

  test('decisions:none: no line, no link, no lock, and no decisions request is sent', async ({ page }) => {
    const { decisionCalls } = await openSchool(page, {
      appStatus: 'submitted',
      outcome: 'deferred',
      decisionsNone: true,
    })
    await expect(statusSelect(page)).toHaveValue('submitted')
    await expect(outcomeLine(page)).toHaveCount(0)
    await expect(decisionsLink(page)).toHaveCount(0)
    await expect(page.getByText(DECISION_COPY.statusLocked)).toHaveCount(0)
    await expect(page.getByText(outcomeLabel('deferred'), { exact: false })).toHaveCount(0)
    expect(decisionCalls).toEqual([])
  })

  test('a failed decisions read: no line, no link, select not locked', async ({ page }) => {
    await openSchool(page, { appStatus: 'submitted', outcome: 'accepted', decisionsError: true })
    const sel = statusSelect(page)
    await expect(sel).toBeEnabled()
    await expect(sel).toHaveValue('submitted')
    await expect(outcomeLine(page)).toHaveCount(0)
    await expect(decisionsLink(page)).toHaveCount(0)
    await expect(page.getByText(DECISION_COPY.statusLocked)).toHaveCount(0)
  })
})

test.describe('#126 school list row', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  test('a Deferred school reads "<date> · EA · Deferred" on one line at 375 px', async ({ page }) => {
    await openList(page, { appStatus: 'submitted', outcome: 'deferred' })
    const due = rowDue(page)
    await expect(due).toContainText(' · EA')
    await expect(due).toContainText(` · ${outcomeLabel('deferred')}`)
    expect((await due.innerText()).toLowerCase()).not.toContain('decided')
    const box = await due.boundingBox()
    const lineHeight = await due.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight) || 16)
    expect(box!.height).toBeLessThan(lineHeight * 1.6)
  })

  test('no outcome: no suffix', async ({ page }) => {
    await openList(page, { appStatus: 'submitted', outcome: null })
    for (const o of OUTCOMES) await expect(rowDue(page)).not.toContainText(o.label)
  })

  test('decisions:none: no suffix and no decisions request', async ({ page }) => {
    const { decisionCalls } = await openList(page, { appStatus: 'submitted', outcome: 'deferred', decisionsNone: true })
    await expect(rowDue(page)).toContainText(' · EA')
    await expect(rowDue(page)).not.toContainText(outcomeLabel('deferred'))
    expect(decisionCalls).toEqual([])
  })

  test('a failed decisions read: no suffix', async ({ page }) => {
    await openList(page, { appStatus: 'submitted', outcome: 'deferred', decisionsError: true })
    await expect(rowDue(page)).toContainText(' · EA')
    await expect(rowDue(page)).not.toContainText(outcomeLabel('deferred'))
  })
})

test.describe('#126 school list row, desktop', () => {
  test.use({ viewport: { width: 1360, height: 900 } })

  test('the outcome sits in the date cell without widening the facts grid', async ({ page }) => {
    await openList(page, { appStatus: 'decided', outcome: 'accepted' })
    const due = rowDue(page)
    await expect(due).toContainText(outcomeLabel('accepted'))
    const facts = page.locator('.ledger-row', { hasText: SCHOOL }).locator('.ledger-facts')
    const [dueBox, factsBox] = [await due.boundingBox(), await facts.boundingBox()]
    expect(dueBox!.x + dueBox!.width).toBeLessThanOrEqual(factsBox!.x + factsBox!.width + 1)
  })
})
