/**
 * #59: a student who already owns a workspace must never get the role picker
 * or "Name your workspace" on /onboarding again. Before the fix, reloading
 * "Invite your people" restarted at step 1 and "Create workspace" made a
 * second owned workspace.
 *
 * Screen behaviour against stubbed Supabase answers (a seeded session plus
 * canned REST replies). tests/onboarding-resume-db.spec.ts proves the same on
 * the real database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GRADE_COPY, WORKSPACE_CREATE_FAILED } from '../src/lib/auth-copy'
import { roleWithArticle } from '../src/lib/permissions'

// The step-3 button that invites a supporter reads "Invite a parent" (#63).
const INVITE_SUPPORTER = `Invite ${roleWithArticle('supporter').toLowerCase()}`

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

const SUPABASE_URL = process.env.VITE_SUPABASE_URL!
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '00000000-0000-4000-8000-000000000059'
const OWNED_WS = '00000000-0000-4000-8000-0000000005a9'
const OTHER_WS = '00000000-0000-4000-8000-0000000005b9'
const NEW_WS = '00000000-0000-4000-8000-0000000005c9'

type RoleHint = 'student' | 'parent' | 'counselor' | 'mentor' | null
type MemberRole = 'owner' | 'supporter'

function fakeJwt() {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const exp = Math.floor(Date.now() / 1000) + 3600
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: USER_ID, role: 'authenticated', exp })}.sig`
}

interface Opts {
  roleHint?: RoleHint
  /** What the app's memberships list (the context's fetch) answers. */
  listed?: Array<{ ws: string; role: MemberRole }>
  /** What a direct "do I own a workspace?" query answers; defaults to the list. */
  ownedInDb?: string[]
  /** Hold the memberships list until this promise resolves. */
  holdList?: Promise<void>
  /** Make the "do I own a workspace?" query answer with an error. */
  ownedQueryFails?: boolean
  /** Make the create_workspace RPC answer with an error. */
  createFails?: boolean
}

/** Sign a fake user in and answer every Supabase call. Records what was asked. */
async function stub(page: Page, opts: Opts = {}) {
  const calls = { createWorkspace: 0, invites: [] as Array<Record<string, unknown>> }
  const listed = opts.listed ?? []
  const ownedInDb =
    opts.ownedInDb ?? listed.filter((m) => m.role === 'owner').map((m) => m.ws)
  const user = {
    id: USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    email: 'resume@quadtest.dev',
    app_metadata: { provider: 'email' },
    user_metadata: {},
    created_at: new Date().toISOString(),
  }
  const profile = {
    id: USER_ID,
    name: 'Rae Resume',
    role_hint: (opts.roleHint ?? null) as RoleHint,
    onboarded: false,
  }
  const session = {
    access_token: fakeJwt(),
    refresh_token: 'stub-refresh',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user,
  }
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, value),
    [STORAGE_KEY, JSON.stringify(session)] as const,
  )

  const json = (route: Route, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(body) })
  const fail = (route: Route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ code: 'XX000', message: 'stub failure', details: null, hint: null }),
    })

  await page.route(
    (u) => u.href.startsWith(SUPABASE_URL),
    async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const { pathname, searchParams } = url
      const method = req.method()
      if (pathname.startsWith('/auth/v1/user')) return json(route, user)
      if (pathname.startsWith('/auth/v1/')) return json(route, {})
      if (pathname === '/rest/v1/profiles') {
        if (method === 'PATCH') {
          Object.assign(profile, req.postDataJSON())
          return route.fulfill({ status: 204 })
        }
        const wantsObject = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
        return json(route, wantsObject ? profile : [profile])
      }
      if (pathname === '/rest/v1/rpc/age_confirmed') return json(route, true)
      if (pathname === '/rest/v1/rpc/create_workspace') {
        calls.createWorkspace += 1
        if (opts.createFails) return fail(route)
        return json(route, NEW_WS)
      }
      if (pathname === '/rest/v1/workspace_members' && method === 'GET') {
        if (searchParams.get('role') === 'eq.owner') {
          if (opts.ownedQueryFails) return fail(route)
          return json(route, ownedInDb.map((ws) => ({ workspace_id: ws })))
        }
        if (searchParams.get('user_id') === `eq.${USER_ID}`) {
          if (opts.holdList) await opts.holdList
          const rows = listed.map((m, i) => ({
            workspace_id: m.ws,
            user_id: USER_ID,
            role: m.role,
            created_at: new Date(2026, 0, 1 + i).toISOString(),
            workspace: { id: m.ws, name: 'Rae’s applications', owner_id: USER_ID },
          }))
          return json(route, rows, { 'content-range': `0-${rows.length - 1}/${rows.length}` })
        }
        return json(route, [], { 'content-range': '*/0' })
      }
      if (pathname === '/rest/v1/invites' && method === 'POST') {
        const body = req.postDataJSON() as Record<string, unknown>
        calls.invites.push(body)
        return json(route, { id: 'inv-1', token: 'tok-59', ...body }, {})
      }
      if (pathname.startsWith('/rest/v1/')) return json(route, [], { 'content-range': '*/0' })
      return route.abort()
    },
  )
  return calls
}

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name })

test('a student who owns a workspace resumes at "Invite your people" for it', async ({ page }) => {
  const calls = await stub(page, { roleHint: 'student', listed: [{ ws: OWNED_WS, role: 'owner' }] })
  await page.goto('/onboarding')
  await expect(heading(page, 'Invite your people')).toBeVisible()
  await expect(heading(page, 'Welcome to Quad')).toHaveCount(0)
  await expect(heading(page, 'Name your workspace')).toHaveCount(0)

  // Invites are made for the workspace they already own.
  await page.getByRole('button', { name: INVITE_SUPPORTER }).click()
  await expect.poll(() => calls.invites.length).toBe(1)
  expect(calls.invites[0].workspace_id).toBe(OWNED_WS)

  // Leaving goes to /app with that workspace selected.
  await page.getByRole('button', { name: /open my workspace/ }).click()
  await expect(page).toHaveURL(/\/app$/)
  expect(await page.evaluate(() => localStorage.getItem('quad:ws'))).toBe(OWNED_WS)
  expect(calls.createWorkspace).toBe(0)
})

test('an owner with no role saved yet also resumes, never seeing the role picker', async ({ page }) => {
  const calls = await stub(page, { roleHint: null, listed: [{ ws: OWNED_WS, role: 'owner' }] })
  await page.goto('/onboarding')
  await expect(heading(page, 'Invite your people')).toBeVisible()
  await expect(page.locator('.role-grid')).toHaveCount(0)
  await page.getByRole('button', { name: /Skip for now/ }).click()
  await expect(page).toHaveURL(/\/app$/)
  expect(await page.evaluate(() => localStorage.getItem('quad:ws'))).toBe(OWNED_WS)
  expect(calls.createWorkspace).toBe(0)
})

test('while memberships load, a spinner shows instead of the role picker', async ({ page }) => {
  let release!: () => void
  const holdList = new Promise<void>((r) => (release = r))
  await stub(page, { roleHint: null, listed: [{ ws: OWNED_WS, role: 'owner' }], holdList })
  await page.goto('/onboarding')
  await expect(page.locator('.spinner')).toBeVisible()
  // Give the page time to (wrongly) show the picker before memberships land.
  await page.waitForTimeout(500)
  await expect(page.locator('.role-grid')).toHaveCount(0)
  await expect(heading(page, 'Welcome to Quad')).toHaveCount(0)
  release()
  await expect(heading(page, 'Invite your people')).toBeVisible()
})

test('a stale empty list cannot make a second workspace: Create reuses the owned one', async ({ page }) => {
  // The loaded list says "no memberships", but the database knows better
  // (another tab created it, or the list fetch is out of date).
  const calls = await stub(page, { roleHint: null, listed: [], ownedInDb: [OWNED_WS] })
  await page.goto('/onboarding')
  await expect(heading(page, 'Welcome to Quad')).toBeVisible()
  await page.getByRole('button', { name: /Student/ }).first().click()
  await expect(heading(page, 'Name your workspace')).toBeVisible()
  await page.getByRole('combobox', { name: GRADE_COPY.label }).selectOption({ index: 1 })
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await expect(heading(page, 'Invite your people')).toBeVisible()
  // The step change still moves focus to the new heading (#10).
  await expect(heading(page, 'Invite your people')).toBeFocused()
  expect(calls.createWorkspace).toBe(0)

  await page.getByRole('button', { name: INVITE_SUPPORTER }).click()
  await expect.poll(() => calls.invites.length).toBe(1)
  expect(calls.invites[0].workspace_id).toBe(OWNED_WS)
})

// Both ways "Create workspace" can fail show the same copy constant (#59, review #418).
for (const [what, opts] of [
  ['the owned-workspace check', { ownedQueryFails: true }],
  ['create_workspace', { createFails: true }],
] as const) {
  test(`if ${what} fails, the student stays on "Name your workspace" and sees WORKSPACE_CREATE_FAILED`, async ({ page }) => {
    await stub(page, { roleHint: null, listed: [], ...opts })
    await page.goto('/onboarding')
    await page.getByRole('button', { name: /Student/ }).first().click()
    await expect(heading(page, 'Name your workspace')).toBeVisible()
    await page.getByRole('combobox', { name: GRADE_COPY.label }).selectOption({ index: 1 })
    await page.getByRole('button', { name: 'Create workspace' }).click()
    // An error toast (role=alert), so it interrupts and stays long enough to read.
    await expect(page.locator('.toast-region [role="alert"]')).toContainText(WORKSPACE_CREATE_FAILED)
    await expect(heading(page, 'Name your workspace')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create workspace' })).toBeEnabled()
  })
}

test('a brand-new user still starts at the role picker and creates one workspace', async ({ page }) => {
  const calls = await stub(page, { roleHint: null, listed: [] })
  await page.goto('/onboarding')
  await expect(heading(page, 'Welcome to Quad')).toBeVisible()
  await page.getByRole('button', { name: /Student/ }).first().click()
  await page.getByRole('combobox', { name: GRADE_COPY.label }).selectOption({ index: 1 })
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await expect(heading(page, 'Invite your people')).toBeVisible()
  expect(calls.createWorkspace).toBe(1)
})

test('a collaborator in someone else’s workspace may still create their own', async ({ page }) => {
  const calls = await stub(page, { roleHint: null, listed: [{ ws: OTHER_WS, role: 'supporter' }] })
  await page.goto('/onboarding')
  await expect(heading(page, 'Welcome to Quad')).toBeVisible()
  await page.getByRole('button', { name: /Student/ }).first().click()
  await page.getByRole('combobox', { name: GRADE_COPY.label }).selectOption({ index: 1 })
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await expect(heading(page, 'Invite your people')).toBeVisible()
  expect(calls.createWorkspace).toBe(1)
})

test('a counselor still resumes at their own step', async ({ page }) => {
  await stub(page, { roleHint: 'counselor', listed: [] })
  await page.goto('/onboarding')
  await expect(heading(page, 'Bring a student onto Quad')).toBeVisible()
})
