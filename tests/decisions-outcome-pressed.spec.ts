/**
 * Decisions: the outcome buttons say which one is selected (work item #122).
 *
 * The four outcome buttons are toggle buttons: the saved outcome carries
 * aria-pressed="true", the others "false", and pressing the set one again
 * clears it (all "false"). Each school's four buttons sit in a role="group"
 * named for the school, so a screen reader hears which school they belong to.
 * Read-only viewers (buttons disabled) still get the right aria-pressed.
 * Nothing visible changes: the `on <value>` class stays.
 *
 * Backend: stubbed and stateful (pattern: decisions-pending-label.spec.ts).
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { OUTCOMES, decisionGroupLabel, type Outcome } from '../src/app/decisions-copy'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const STUDENT_ID = '00000000-0000-4000-8000-000000000002'
const WS_ID = '00000000-0000-4000-8000-0000000000bb'
const EMAIL = 'decisions-pressed@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'
const SCHOOLS = [
  { id: '00000000-0000-4000-8000-000000000201', name: 'Tufts University' },
  { id: '00000000-0000-4000-8000-000000000202', name: 'Boston College' },
]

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
  user_metadata: { name: 'Pressed Tester' },
  identities: [],
  created_at: NOW,
}

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

type Seed = { outcomes: Record<string, Outcome | null>; counselorPerm?: 'view' | 'edit' }

async function open(page: Page, seed: Seed) {
  const outcomes = { ...seed.outcomes }
  const asCounselor = !!seed.counselorPerm
  const profile = {
    id: USER_ID,
    name: 'Pressed Tester',
    email: EMAIL,
    role_hint: asCounselor ? 'counselor' : 'student',
    onboarded: true,
    created_at: NOW,
  }
  const membership = {
    workspace_id: WS_ID,
    user_id: USER_ID,
    role: asCounselor ? 'advisor' : 'owner',
    perms: asCounselor ? { decisions: seed.counselorPerm } : {},
    created_at: NOW,
    profile,
    workspace: {
      id: WS_ID,
      name: 'Pressed Workspace',
      owner_id: asCounselor ? STUDENT_ID : USER_ID,
      grad_year: 2027,
      home_state: null,
      created_at: NOW,
    },
  }
  const schools = () =>
    SCHOOLS.map((s, i) => ({
      id: s.id,
      workspace_id: WS_ID,
      catalog_id: null,
      name: s.name,
      city: null,
      state: null,
      category: null,
      position: i + 1,
      round: 'RD',
      round_date: null,
      app_status: 'submitted',
      app_platform: null,
      created_at: NOW,
    }))
  const decisions = () =>
    SCHOOLS.filter((s) => outcomes[s.id]).map((s) => ({
      list_school_id: s.id,
      workspace_id: WS_ID,
      outcome: outcomes[s.id],
      decided_on: '2026-12-15',
      deposit_deadline: null,
      committed: false,
      notes: '',
      updated_at: NOW,
    }))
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
    if (req.method() === 'GET' && path.endsWith('/list_schools')) return json(route, schools())
    if (req.method() === 'PATCH' && path.endsWith('/list_schools')) return route.fulfill({ status: 204, body: '' })
    if (req.method() === 'GET' && path.endsWith('/decisions')) return json(route, decisions())
    if (req.method() === 'POST' && path.endsWith('/decisions')) {
      const body = req.postDataJSON()
      const row = Array.isArray(body) ? body[0] : body
      outcomes[row.list_school_id] = row.outcome ?? null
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
  await expect(page.getByText(SCHOOLS[0].name, { exact: true })).toBeVisible()
  return { outcomes }
}

const group = (page: Page, school: string) => page.getByRole('group', { name: decisionGroupLabel(school), exact: true })
const btn = (page: Page, school: string, o: Outcome) =>
  group(page, school).getByRole('button', { name: OUTCOMES.find((x) => x.value === o)!.label, exact: true })

/** Every outcome button in the school's group reads pressed only for `want`. */
async function expectPressed(page: Page, school: string, want: Outcome | null) {
  await expect(group(page, school).getByRole('button')).toHaveCount(OUTCOMES.length)
  for (const o of OUTCOMES) {
    await expect(btn(page, school, o.value)).toHaveAttribute('aria-pressed', o.value === want ? 'true' : 'false')
  }
}

const [A, B] = SCHOOLS

test.describe('#122 pure: group label', () => {
  test('the group name includes the school name', () => {
    expect(decisionGroupLabel(A.name)).toContain(A.name)
    expect(decisionGroupLabel(B.name)).not.toBe(decisionGroupLabel(A.name))
  })
})

test.describe('#122 Decisions outcome buttons expose their state', () => {
  test('saved outcome is pressed; a school with none has all four unpressed', async ({ page }) => {
    await open(page, { outcomes: { [A.id]: 'waitlisted', [B.id]: null } })
    await expectPressed(page, A.name, 'waitlisted')
    await expectPressed(page, B.name, null)
  })

  test('click sets pressed, a second click clears it; the other school is untouched', async ({ page }) => {
    const { outcomes } = await open(page, { outcomes: { [A.id]: null, [B.id]: 'denied' } })
    await expectPressed(page, A.name, null)
    await btn(page, A.name, 'accepted').click()
    await expectPressed(page, A.name, 'accepted')
    await expect(btn(page, A.name, 'accepted')).toHaveClass(/\bon\b.*\baccepted\b|\baccepted\b.*\bon\b/)
    await expect.poll(() => outcomes[A.id]).toBe('accepted')
    await btn(page, A.name, 'accepted').click()
    await expectPressed(page, A.name, null)
    await expect(btn(page, A.name, 'accepted')).not.toHaveClass(/\bon\b/)
    await expect.poll(() => outcomes[A.id]).toBeNull()
    await expectPressed(page, B.name, 'denied')
  })

  test('switching outcome moves pressed to the new button', async ({ page }) => {
    await open(page, { outcomes: { [A.id]: 'deferred', [B.id]: null } })
    await btn(page, A.name, 'accepted').click()
    await expectPressed(page, A.name, 'accepted')
  })

  test('read-only counselor: buttons disabled, saved outcome still pressed', async ({ page }) => {
    await open(page, { outcomes: { [A.id]: 'accepted', [B.id]: null }, counselorPerm: 'view' })
    for (const o of OUTCOMES) await expect(btn(page, A.name, o.value)).toBeDisabled()
    await expectPressed(page, A.name, 'accepted')
    await expectPressed(page, B.name, null)
  })

  test('counselor with edit rights can toggle too', async ({ page }) => {
    await open(page, { outcomes: { [A.id]: null, [B.id]: null }, counselorPerm: 'edit' })
    await btn(page, B.name, 'deferred').click()
    await expectPressed(page, B.name, 'deferred')
    await expectPressed(page, A.name, null)
  })
})
