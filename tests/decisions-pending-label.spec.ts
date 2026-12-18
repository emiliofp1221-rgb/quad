/**
 * Decisions: a Deferred or Waitlisted school is not "decided" (work item #117).
 *
 * Pressing Deferred or Waitlisted used to write list_schools.app_status =
 * 'decided' and label the row "<School> · decided". Now the row reads the
 * outcome ("· deferred" / "· waitlisted"), the label comes from the saved
 * outcome (so rows stored as 'decided' before the fix read right too), and
 * no deferred/waitlisted press ever writes app_status 'decided'.
 *
 * Backend: stubbed and stateful (pattern: decisions-money-fields.spec.ts).
 * Every list_schools PATCH is recorded, and later GETs return the new state,
 * so a reload shows what was really saved.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import {
  OUTCOMES,
  appStatusForOutcome,
  decisionRowStatus,
  outcomeLabel,
  type Outcome,
} from '../src/app/decisions-copy'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const STUDENT_ID = '00000000-0000-4000-8000-000000000002'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'decisions-pending@quadtest.dev'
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
  user_metadata: { name: 'Pending Tester' },
  identities: [],
  created_at: NOW,
}

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

type Seed = { appStatus: string; outcome: Outcome | null; asCounselor?: boolean }

/** Signs in and opens /app/decisions. Returns the recorded app_status writes and the live state. */
async function open(page: Page, seed: Seed) {
  const statusWrites: string[] = []
  const state = { appStatus: seed.appStatus, outcome: seed.outcome as Outcome | null }
  const profile = {
    id: USER_ID,
    name: 'Pending Tester',
    email: EMAIL,
    role_hint: seed.asCounselor ? 'counselor' : 'student',
    onboarded: true,
    created_at: NOW,
  }
  const membership = {
    workspace_id: WS_ID,
    user_id: USER_ID,
    role: seed.asCounselor ? 'advisor' : 'owner',
    perms: seed.asCounselor ? { decisions: 'edit' } : {},
    created_at: NOW,
    profile,
    workspace: {
      id: WS_ID,
      name: 'Pending Workspace',
      owner_id: seed.asCounselor ? STUDENT_ID : USER_ID,
      grad_year: 2027,
      home_state: null,
      created_at: NOW,
    },
  }
  const school = () => ({
    id: SCHOOL_ID,
    workspace_id: WS_ID,
    catalog_id: null,
    name: SCHOOL,
    city: null,
    state: null,
    category: null,
    position: 1,
    round: 'EA',
    round_date: null,
    app_status: state.appStatus,
    app_platform: null,
    created_at: NOW,
  })
  const decision = () =>
    state.outcome
      ? [
          {
            list_school_id: SCHOOL_ID,
            workspace_id: WS_ID,
            outcome: state.outcome,
            decided_on: '2026-12-15',
            deposit_deadline: null,
            committed: false,
            notes: '',
            updated_at: NOW,
          },
        ]
      : []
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
    if (req.method() === 'GET' && path.endsWith('/list_schools')) return json(route, [school()])
    if (req.method() === 'PATCH' && path.endsWith('/list_schools')) {
      const body = req.postDataJSON()
      if (body.app_status) {
        statusWrites.push(body.app_status)
        state.appStatus = body.app_status
      }
      return route.fulfill({ status: 204, body: '' })
    }
    if (req.method() === 'GET' && path.endsWith('/decisions')) return json(route, decision())
    if (req.method() === 'POST' && path.endsWith('/decisions')) {
      const body = req.postDataJSON()
      const row = Array.isArray(body) ? body[0] : body
      state.outcome = row.outcome ?? null
      return route.fulfill({ status: 201, body: '' })
    }
    if (req.method() === 'HEAD') return route.fulfill({ status: 200, headers: { 'content-range': '*/0' }, body: '' })
    if (req.method() === 'POST') return route.fulfill({ status: 201, body: '' })
    return json(route, one ? null : [], 200, { 'content-range': '*/0' })
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/decisions')
  await expect(page.getByText(SCHOOL, { exact: true })).toBeVisible()
  return { statusWrites, state }
}

const rowStatus = (page: Page) =>
  page.locator('.decision-card', { hasText: SCHOOL }).locator('.u-sm.u-muted').first()
const outcomeBtn = (page: Page, o: Outcome) =>
  page.locator('.decision-card', { hasText: SCHOOL }).getByRole('button', { name: outcomeLabel(o), exact: true })
const said = (word: string) => ` · ${word}`

test.describe('#117 pure: label and status come from the outcome', () => {
  test('seed facts: the four outcomes and their labels', () => {
    expect(OUTCOMES.map((o) => o.value)).toEqual(['accepted', 'waitlisted', 'deferred', 'denied'])
    for (const o of OUTCOMES) expect(o.label.length).toBeGreaterThan(0)
  })

  test('deferred/waitlisted read their own label; accepted/denied read decided', () => {
    for (const app of ['submitted', 'decided'] as const) {
      expect(decisionRowStatus('deferred', app)).toBe(outcomeLabel('deferred').toLowerCase())
      expect(decisionRowStatus('waitlisted', app)).toBe(outcomeLabel('waitlisted').toLowerCase())
      expect(decisionRowStatus('accepted', app)).toBe('decided')
      expect(decisionRowStatus('denied', app)).toBe('decided')
      expect(decisionRowStatus('deferred', app)).not.toBe('decided')
      expect(decisionRowStatus('waitlisted', app)).not.toBe('decided')
    }
    expect(decisionRowStatus(null, 'submitted')).toBe('submitted')
    expect(decisionRowStatus(null, 'decided')).toBe('decided')
  })

  test('invariant: no deferred/waitlisted outcome ever writes app_status decided', () => {
    const statuses = ['considering', 'applying', 'submitted', 'decided'] as const
    for (const app of statuses) {
      for (const o of ['deferred', 'waitlisted'] as const) expect(appStatusForOutcome(o, app)).not.toBe('decided')
    }
    expect(appStatusForOutcome('deferred', 'decided')).toBe('submitted')
    expect(appStatusForOutcome('waitlisted', 'decided')).toBe('submitted')
    expect(appStatusForOutcome('accepted', 'submitted')).toBe('decided')
    expect(appStatusForOutcome('denied', 'submitted')).toBe('decided')
    expect(appStatusForOutcome('accepted', 'decided')).toBeNull()
    expect(appStatusForOutcome(null, 'decided')).toBeNull()
  })
})

test.describe('#117 Decisions page', () => {
  for (const o of ['deferred', 'waitlisted'] as const) {
    test(`student presses ${o}: row reads "· ${o}", no decided write, holds after reload`, async ({ page }) => {
      const { statusWrites } = await open(page, { appStatus: 'submitted', outcome: null })
      await expect(rowStatus(page)).toHaveText(said('submitted'))
      await outcomeBtn(page, o).click()
      await expect(rowStatus(page)).toHaveText(said(outcomeLabel(o).toLowerCase()))
      await page.waitForTimeout(300)
      expect(statusWrites).not.toContain('decided')
      await page.reload()
      await expect(rowStatus(page)).toHaveText(said(outcomeLabel(o).toLowerCase()))
    })
  }

  test('accepted still writes decided and reads "· decided"', async ({ page }) => {
    const { statusWrites } = await open(page, { appStatus: 'submitted', outcome: null })
    await outcomeBtn(page, 'accepted').click()
    await expect(rowStatus(page)).toHaveText(said('decided'))
    await expect.poll(() => statusWrites).toEqual(['decided'])
  })

  test('accepted corrected to deferred writes submitted back, never decided after', async ({ page }) => {
    const { statusWrites, state } = await open(page, { appStatus: 'submitted', outcome: null })
    await outcomeBtn(page, 'accepted').click()
    await expect.poll(() => statusWrites).toEqual(['decided'])
    await outcomeBtn(page, 'deferred').click()
    await expect(rowStatus(page)).toHaveText(said(outcomeLabel('deferred').toLowerCase()))
    await expect.poll(() => statusWrites).toEqual(['decided', 'submitted'])
    expect(state.appStatus).toBe('submitted')
    await page.reload()
    await expect(rowStatus(page)).toHaveText(said(outcomeLabel('deferred').toLowerCase()))
  })

  test('counselor: a row stored before the fix (decided + deferred) reads "· deferred"', async ({ page }) => {
    await open(page, { appStatus: 'decided', outcome: 'deferred', asCounselor: true })
    await expect(outcomeBtn(page, 'deferred')).toHaveClass(/\bon\b/)
    await expect(rowStatus(page)).toHaveText(said(outcomeLabel('deferred').toLowerCase()))
  })

  test('counselor: pressing waitlisted on a submitted school reads "· waitlisted" with no decided write', async ({
    page,
  }) => {
    const { statusWrites } = await open(page, { appStatus: 'submitted', outcome: null, asCounselor: true })
    await outcomeBtn(page, 'waitlisted').click()
    await expect(rowStatus(page)).toHaveText(said(outcomeLabel('waitlisted').toLowerCase()))
    await page.waitForTimeout(300)
    expect(statusWrites).not.toContain('decided')
  })
})
