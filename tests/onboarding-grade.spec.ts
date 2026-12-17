/**
 * #87: student onboarding asks for a grade, pre-selects nothing, and saves the
 * class year that grade maps to on the day (classYearFor).
 *
 * Invariant: no path through student onboarding calls create_workspace with a
 * grad_year the person did not choose.
 *
 * Screen behaviour against stubbed Supabase answers (seeded session plus
 * canned REST replies), as in onboarding-resume.spec.ts.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GRADE_COPY } from '../src/lib/auth-copy'
import { GRADES, classYearFor } from '../src/lib/school-year'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

const SUPABASE_URL = process.env.VITE_SUPABASE_URL!
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '00000000-0000-4000-8000-000000000087'
const NEW_WS = '00000000-0000-4000-8000-0000000008a7'
// Noon, so no timezone between the test and the browser crosses a day.
const JAN_15_2027 = new Date(2027, 0, 15, 12)

function fakeJwt() {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const exp = Math.floor(Date.now() / 1000) + 3600 * 24 * 400
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: USER_ID, role: 'authenticated', exp })}.sig`
}

/** Sign a fake new user in and answer every Supabase call. Records what was asked. */
async function stub(page: Page) {
  const calls = { create: [] as Array<Record<string, unknown>>, ownedQueries: 0 }
  const user = {
    id: USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    email: 'grade@quadtest.dev',
    app_metadata: { provider: 'email' },
    user_metadata: {},
    created_at: JAN_15_2027.toISOString(),
  }
  const profile = { id: USER_ID, name: 'Gia Grade', role_hint: null as string | null, onboarded: false }
  const expiresAt = Math.floor(JAN_15_2027.getTime() / 1000) + 3600 * 24 * 400
  const session = {
    access_token: fakeJwt(),
    refresh_token: 'stub-refresh',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: expiresAt,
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
      const { pathname, searchParams } = new URL(req.url())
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
        calls.create.push(req.postDataJSON() as Record<string, unknown>)
        return json(route, NEW_WS)
      }
      if (pathname === '/rest/v1/workspace_members' && method === 'GET') {
        if (searchParams.get('role') === 'eq.owner') calls.ownedQueries += 1
        return json(route, [], { 'content-range': '*/0' })
      }
      if (pathname.startsWith('/rest/v1/')) return json(route, [], { 'content-range': '*/0' })
      return route.abort()
    },
  )
  return calls
}

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name })

async function toStep1(page: Page) {
  await page.clock.install({ time: JAN_15_2027 })
  const calls = await stub(page)
  await page.goto('/onboarding')
  await expect(heading(page, 'Welcome to Quad')).toBeVisible()
  await page.getByRole('button', { name: /Student/ }).first().click()
  await expect(heading(page, 'Name your workspace')).toBeVisible()
  return calls
}

const gradeSelect = (page: Page) => page.getByRole('combobox', { name: GRADE_COPY.label })

test('the grade select starts empty and lists 12th to 9th grade with their class years', async ({ page }) => {
  await toStep1(page)
  const select = gradeSelect(page)
  await expect(select).toHaveValue('')
  const options = select.locator('option')
  await expect(options).toHaveText([
    GRADE_COPY.placeholder,
    ...GRADES.map((g) => GRADE_COPY.option(g, classYearFor(JAN_15_2027, g))),
  ])
  // The placeholder holds no value, and on 2027-01-15 a senior is class of 2027.
  await expect(options.first()).toHaveAttribute('value', '')
  expect(classYearFor(JAN_15_2027, 12)).toBe(2027)
})

test('Create with no grade shows the field error, focuses the select, and creates nothing', async ({ page }) => {
  const calls = await toStep1(page)
  const create = page.getByRole('button', { name: 'Create workspace' })
  // A missing grade never disables Create.
  await expect(create).toBeEnabled()
  await create.click()

  const select = gradeSelect(page)
  const error = page.getByRole('alert').filter({ hasText: GRADE_COPY.error })
  await expect(error).toBeVisible()
  await expect(select).toHaveAttribute('aria-invalid', 'true')
  const errorId = await error.getAttribute('id')
  expect(errorId).toBeTruthy()
  await expect(select).toHaveAttribute('aria-describedby', errorId!)
  await expect(select).toBeFocused()
  await expect(heading(page, 'Name your workspace')).toBeVisible()

  // Give a (wrong) request time to go out.
  await page.waitForTimeout(300)
  expect(calls.create).toHaveLength(0)
  expect(calls.ownedQueries).toBe(0)

  // Choosing a grade clears the error.
  await select.selectOption({ label: GRADE_COPY.option(10, classYearFor(JAN_15_2027, 10)) })
  await expect(select).not.toHaveAttribute('aria-invalid', 'true')
  await expect(select).not.toHaveAttribute('aria-describedby', /.+/)
  await expect(page.getByText(GRADE_COPY.error)).toHaveCount(0)
})

test('choosing 10th grade on 2027-01-15 saves ws_grad_year 2029', async ({ page }) => {
  const calls = await toStep1(page)
  await gradeSelect(page).selectOption({ label: GRADE_COPY.option(10, 2029) })
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await expect(heading(page, 'Invite your people')).toBeVisible()
  expect(calls.create).toHaveLength(1)
  expect(calls.create[0].ws_grad_year).toBe(2029)
})

test('after an error, choosing a grade and pressing Create sends exactly that grade’s year', async ({ page }) => {
  const calls = await toStep1(page)
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await page.getByRole('button', { name: 'Create workspace' }).click()
  expect(calls.create).toHaveLength(0)
  await gradeSelect(page).selectOption({ label: GRADE_COPY.option(12, 2027) })
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await expect(heading(page, 'Invite your people')).toBeVisible()
  expect(calls.create.map((c) => c.ws_grad_year)).toEqual([2027])
})
