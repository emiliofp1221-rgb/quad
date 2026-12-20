/**
 * Add a school / Suggest a school refreshes the list itself (work item #48).
 *
 * After a successful add or suggestion, the Schools page must show the new row
 * without waiting for a realtime postgres_changes event. Here realtime is
 * absent: the websocket is routed and never answered, so nothing but the page's
 * own reload can make the row appear.
 *
 * The backend is a stubbed fake (pattern: dialog-focus.spec.ts) that keeps its
 * rows in the test, so a row shows only if the app really inserted it and then
 * really read the list again.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { SUGGEST_COPY } from '../src/lib/school-copy'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const OWNER_ID = '00000000-0000-4000-8000-000000000002'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'schools-refresh@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'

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
  user_metadata: { name: 'Refresh Tester' },
  identities: [],
  created_at: NOW,
}

const profile = {
  id: USER_ID,
  name: 'Refresh Tester',
  email: EMAIL,
  role_hint: 'student',
  onboarded: true,
  created_at: NOW,
}

const CATALOG = {
  id: 'cat-harvard',
  name: 'Harvard University',
  city: 'Cambridge',
  state: 'MA',
  data_tier: 'deep',
  acceptance_rate_overall: 0.03,
  sat_low: 1500,
  sat_high: 1580,
}

type Role = 'student' | 'supporter'

function membershipFor(role: Role) {
  const owned = role === 'student'
  return {
    workspace_id: WS_ID,
    user_id: USER_ID,
    role: owned ? 'owner' : 'supporter',
    // A supporting adult who may comment on (suggest for) the list, not edit it.
    perms: owned ? {} : { schools: 'comment' },
    created_at: NOW,
    profile,
    workspace: {
      id: WS_ID,
      name: 'Refresh Test Workspace',
      owner_id: owned ? USER_ID : OWNER_ID,
      grad_year: 2027,
      home_state: null,
      created_at: NOW,
    },
  }
}

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

interface Fake {
  schools: Record<string, unknown>[]
  suggestions: Record<string, unknown>[]
  failInsert: boolean
  realtimeSockets: number
}

async function stubBackend(page: Page, role: Role, opts: { failInsert?: boolean } = {}) {
  const fake: Fake = { schools: [], suggestions: [], failInsert: !!opts.failInsert, realtimeSockets: 0 }
  const membership = membershipFor(role)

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

  await page.route('**/rest/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const method = req.method()
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    const path = url.pathname

    // The seeded user is a confirmed 13+ account (#13), so /app skips the age gate.
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (path.endsWith('/schools_catalog')) return json(route, [CATALOG])

    if (path.endsWith('/list_schools')) {
      if (method === 'HEAD')
        return route.fulfill({ status: 200, headers: { 'content-range': `*/${fake.schools.length}` }, body: '' })
      if (method === 'POST') {
        if (fake.failInsert)
          return json(route, { message: 'new row violates row-level security policy', code: '42501' }, 403)
        const body = req.postDataJSON() as Record<string, unknown>
        const row = { id: `ls-${fake.schools.length + 1}`, created_at: NOW, hidden_at: null, category: null, ...body }
        fake.schools.push(row)
        return json(route, one ? row : [row], 201)
      }
      if (method === 'GET') {
        const list = [...fake.schools]
        return json(route, one ? (list[0] ?? null) : list, 200, { 'content-range': `0-${list.length - 1}/*` })
      }
    }

    if (path.endsWith('/school_suggestions')) {
      if (method === 'POST') {
        const body = req.postDataJSON() as Record<string, unknown>
        fake.suggestions.push({ id: `sg-${fake.suggestions.length + 1}`, status: 'pending', created_at: NOW, ...body })
        return route.fulfill({ status: 201, body: '' })
      }
      if (method === 'GET') return json(route, [...fake.suggestions])
    }

    if (method === 'POST') return route.fulfill({ status: 201, body: '' })
    return json(route, one ? null : [])
  })

  await page.route('**/storage/v1/**', (route) => json(route, []))
  // Realtime absent: the socket is accepted by the route and never answered,
  // so no postgres_changes event can ever bump the page's table version.
  await page.routeWebSocket(/realtime/, () => {
    fake.realtimeSockets++
  })
  return fake
}

async function openSchools(page: Page, role: Role, opts: { failInsert?: boolean } = {}) {
  const fake = await stubBackend(page, role, opts)
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/schools')
  return fake
}

const searchBox = (page: Page) => page.getByRole('dialog').getByRole('textbox').first()

test('catalog pick: the new school is listed with no realtime event', async ({ page }) => {
  const fake = await openSchools(page, 'student')
  await page.getByRole('button', { name: 'Add your first school' }).click()
  await searchBox(page).fill('Harvard')
  await page.getByRole('button', { name: /Harvard University/ }).click()

  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.ledger-row')).toHaveCount(1)
  await expect(page.locator('.ledger-row').first()).toContainText(CATALOG.name)
  expect(fake.schools).toHaveLength(1)
})

test('custom school: the typed school is listed with no realtime event', async ({ page }) => {
  const fake = await openSchools(page, 'student')
  const custom = 'Quadtest Hill College'
  await page.getByRole('button', { name: 'Add your first school' }).click()
  await searchBox(page).fill(custom)
  await page.getByRole('button', { name: new RegExp(`${custom}.*custom school`) }).click()

  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.ledger-row')).toHaveCount(1)
  await expect(page.locator('.ledger-row').first()).toContainText(custom)
  expect(fake.schools.map((s) => s.name)).toEqual([custom])
})

test('suggest mode: the pending suggestion shows with no realtime event', async ({ page }) => {
  const fake = await openSchools(page, 'supporter')
  await page.getByRole('button', { name: /Suggest/ }).first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await searchBox(page).fill('Harvard')
  await page.getByRole('button', { name: /Harvard University/ }).click()
  // Suggest mode selects first, then sends (#184).
  await page.getByRole('dialog').getByRole('button', { name: `${SUGGEST_COPY.send} ${CATALOG.name}` }).click()

  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.suggestion-card')).toHaveCount(1)
  await expect(page.locator('.suggestion-card').first()).toContainText(CATALOG.name)
  expect(fake.suggestions).toHaveLength(1)
})

test('failed insert: the dialog stays open, the error toast shows, no row is added', async ({ page }) => {
  const fake = await openSchools(page, 'student', { failInsert: true })
  await page.getByRole('button', { name: 'Add your first school' }).click()
  await searchBox(page).fill('Harvard')
  const insert = page.waitForResponse(
    (r) => r.url().includes('/rest/v1/list_schools') && r.request().method() === 'POST',
  )
  await page.getByRole('button', { name: /Harvard University/ }).click()
  expect((await insert).status()).toBe(403)

  // The pick button is usable again once the failure is handled.
  await expect(page.getByRole('button', { name: /Harvard University/ })).toBeEnabled()
  await expect(page.getByRole('dialog')).toBeVisible()
  // The existing error toast (its words are not asserted here; no copy constant).
  await expect(page.locator('.toast-region .toast-text')).toHaveCount(1)
  await expect(page.locator('.ledger-row')).toHaveCount(0)
  expect(fake.schools).toHaveLength(0)
})
