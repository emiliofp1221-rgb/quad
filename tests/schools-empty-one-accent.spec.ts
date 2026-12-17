/**
 * The empty Schools list shows one orange button, not two (work item #73).
 *
 * Quad uses the accent at most once per screen. With no schools, the header
 * "Add a school" and the empty state's "Add your first school" both opened the
 * same dialog. The header Add now hides while the empty state is showing and
 * comes back once the list has a school. Suggest (comment-only) is unchanged.
 *
 * Backend: stubbed fake (pattern: schools-add-refresh.spec.ts). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const OWNER_ID = '00000000-0000-4000-8000-000000000002'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'schools-one-accent@quadtest.dev'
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
  user_metadata: { name: 'Accent Tester' },
  identities: [],
  created_at: NOW,
}

const profile = {
  id: USER_ID,
  name: 'Accent Tester',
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

type Role = 'student' | 'supporter-edit' | 'supporter-comment' | 'supporter-view'

function membershipFor(role: Role) {
  const owned = role === 'student'
  return {
    workspace_id: WS_ID,
    user_id: USER_ID,
    role: owned ? 'owner' : 'supporter',
    // A supporting adult's schools permission comes from the role suffix.
    perms: owned ? {} : { schools: role.replace('supporter-', '') },
    created_at: NOW,
    profile,
    workspace: {
      id: WS_ID,
      name: 'Accent Test Workspace',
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

const accents = (page: Page) => page.locator('.btn-accent:visible')
const headerAdd = (page: Page) => page.getByRole('button', { name: 'Add a school', exact: true })

for (const size of [
  { width: 1360, height: 900 },
  { width: 375, height: 812 },
]) {
  test(`${size.width}px, student, empty list: one orange button, the empty state's Add`, async ({ page }) => {
    await page.setViewportSize(size)
    await openSchools(page, 'student')
    const first = page.getByRole('button', { name: 'Add your first school' })
    await expect(first).toBeVisible()
    await expect(accents(page)).toHaveCount(1)
    await expect(accents(page).first()).toHaveText(/Add your first school/)
    await expect(headerAdd(page)).toHaveCount(0)
  })

  test(`${size.width}px, supporting adult who can edit, empty list: one orange button`, async ({ page }) => {
    await page.setViewportSize(size)
    await openSchools(page, 'supporter-edit')
    await expect(page.getByRole('button', { name: 'Add the first school' })).toBeVisible()
    await expect(accents(page)).toHaveCount(1)
    await expect(headerAdd(page)).toHaveCount(0)
  })
}

test('after the first school is added, the header Add shows without a reload and the empty state goes', async ({
  page,
}) => {
  await openSchools(page, 'student')
  await page.getByRole('button', { name: 'Add your first school' }).click()
  await searchBox(page).fill('Harvard')
  await page.getByRole('button', { name: /Harvard University/ }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.ledger-row')).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Add your first school' })).toHaveCount(0)
  await expect(headerAdd(page)).toBeVisible()
  await expect(accents(page)).toHaveCount(1)
  // The header Add still opens the Add dialog.
  await headerAdd(page).click()
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('comment-only viewer, empty list: the header Suggest still shows', async ({ page }) => {
  await openSchools(page, 'supporter-comment')
  await expect(page.getByRole('button', { name: /Suggest/ }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: /Add (your|the) first school/ })).toHaveCount(0)
  await expect(headerAdd(page)).toHaveCount(0)
  await expect(accents(page)).toHaveCount(1)
})

test('read-only viewer, empty list: no orange button and no Add', async ({ page }) => {
  await openSchools(page, 'supporter-view')
  await expect(page.locator('.empty')).toBeVisible()
  await expect(accents(page)).toHaveCount(0)
  await expect(headerAdd(page)).toHaveCount(0)
})
