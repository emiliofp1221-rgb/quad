/**
 * Onboarding step changes move keyboard focus to the new step's heading (#10).
 * Before the fix the whole card was swapped and focus fell to <body>, so a
 * screen-reader user heard nothing and a keyboard user restarted from the top.
 *
 * This is a focus-behaviour spec, not a backend one: Supabase is stubbed in the
 * browser (a seeded session plus canned REST answers), so it runs without a
 * database and creates no accounts.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GRADE_COPY } from '../src/lib/auth-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

const SUPABASE_URL = process.env.VITE_SUPABASE_URL!
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '00000000-0000-4000-8000-000000000010'

type RoleHint = 'student' | 'parent' | 'counselor' | 'mentor' | null

function fakeJwt() {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const exp = Math.floor(Date.now() / 1000) + 3600
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: USER_ID, role: 'authenticated', exp })}.sig`
}

/** Sign a fake user in and answer every Supabase call onboarding makes. */
async function stubSupabase(page: Page, startRole: RoleHint = null) {
  const user = {
    id: USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    email: 'focus@quadtest.dev',
    app_metadata: { provider: 'email' },
    user_metadata: {},
    created_at: new Date().toISOString(),
  }
  const profile = {
    id: USER_ID,
    name: 'Fern Focus',
    role_hint: startRole as RoleHint,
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

  await page.route(
    (u) => u.href.startsWith(SUPABASE_URL),
    async (route) => {
      const req = route.request()
      const { pathname } = new URL(req.url())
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
      // An email account confirmed 13+ at sign-up (#13).
      if (pathname === '/rest/v1/rpc/age_confirmed') return json(route, true)
      if (pathname === '/rest/v1/rpc/create_workspace') {
        return json(route, '00000000-0000-4000-8000-0000000000aa')
      }
      if (pathname.startsWith('/rest/v1/')) {
        // Empty tables: no memberships, invites or entitlements. HEAD counts
        // read the total from Content-Range.
        return json(route, [], { 'content-range': '*/0' })
      }
      return route.abort()
    },
  )
}

/** Choose a role the way a keyboard user does: focus the button, press Enter. */
async function chooseRoleWithEnter(page: Page, name: RegExp) {
  await page.getByRole('button', { name }).focus()
  await page.keyboard.press('Enter')
}

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name })

test('student: role and create-workspace land focus on the new heading', async ({ page }) => {
  await stubSupabase(page)
  await page.goto('/onboarding')
  await expect(heading(page, 'Welcome to Quad')).toBeVisible()

  // First load moves nothing: the welcome heading is not grabbed.
  await expect(heading(page, 'Welcome to Quad')).not.toBeFocused()

  await chooseRoleWithEnter(page, /Student/)
  await expect(heading(page, 'Name your workspace')).toBeFocused()

  // Sighted users see no change: the focused heading draws no ring or outline.
  const ring = await heading(page, 'Name your workspace').evaluate((el) => {
    const cs = getComputedStyle(el)
    return { boxShadow: cs.boxShadow, outlineStyle: cs.outlineStyle }
  })
  expect(ring).toEqual({ boxShadow: 'none', outlineStyle: 'none' })

  // Tab from the heading reaches the step's first control, not the page top.
  await page.keyboard.press('Tab')
  await expect(page.getByRole('textbox', { name: 'Workspace name' })).toBeFocused()

  await page.getByRole('combobox', { name: GRADE_COPY.label }).selectOption({ index: 1 })

  await page.getByRole('button', { name: 'Create workspace' }).focus()
  await page.keyboard.press('Enter')
  await expect(heading(page, 'Invite your people')).toBeFocused()
})

test('parent: skip and invite-link moves land focus on the new heading', async ({ page }) => {
  await stubSupabase(page)
  await page.goto('/onboarding')
  await expect(heading(page, 'Welcome to Quad')).toBeVisible()

  await chooseRoleWithEnter(page, /Parent \/ guardian/)
  await expect(heading(page, 'Join your student')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('textbox', { name: 'Invite link' })).toBeFocused()

  await page.getByRole('button', { name: /skip for now/i }).click()
  await expect(heading(page, 'Nothing to open yet')).toBeFocused()

  await page.getByRole('button', { name: /I have an invite link/ }).click()
  await expect(heading(page, 'Join your student')).toBeFocused()
})

test('counselor: links between steps land focus on the new heading', async ({ page }) => {
  await stubSupabase(page)
  await page.goto('/onboarding')
  await expect(heading(page, 'Welcome to Quad')).toBeVisible()

  await chooseRoleWithEnter(page, /Counselor/)
  await expect(heading(page, 'Bring a student onto Quad')).toBeFocused()

  await page.getByRole('button', { name: 'Paste their link' }).click()
  await expect(heading(page, 'Join your student')).toBeFocused()

  await page.getByRole('button', { name: 'go back to inviting a student' }).click()
  await expect(heading(page, 'Bring a student onto Quad')).toBeFocused()

  await page.getByRole('button', { name: /Skip for now/ }).click()
  await expect(heading(page, 'Nothing to open yet')).toBeFocused()

  await page.getByRole('button', { name: 'Invite another student' }).click()
  await expect(heading(page, 'Bring a student onto Quad')).toBeFocused()
})

test('a returning counselor resumed past the role step keeps focus where it was', async ({ page }) => {
  // The automatic skip to step 1 is the page loading, not a step change.
  await stubSupabase(page, 'counselor')
  await page.goto('/onboarding')
  await expect(heading(page, 'Bring a student onto Quad')).toBeVisible()
  await page.waitForTimeout(500)
  await expect(heading(page, 'Bring a student onto Quad')).not.toBeFocused()
})
