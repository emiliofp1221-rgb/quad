/**
 * School page, Requirements empty state: "+ Add a requirement" and the
 * checklist button are two visibly separate actions (work item #70).
 *
 * Before the fix both .linkish buttons sat flush inside a bare `.act` wrapper
 * (no rule styles it outside the Today brief), so they read as one run-on link.
 *
 * Backend: stubbed (pattern: schools-sort-menu-fit.spec.ts). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { isUCSchool } from '../src/lib/uc-facts'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const SCHOOL_ID = '00000000-0000-4000-8000-0000000000b1'
const EMAIL = 'school-req-actions@quadtest.dev'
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
  user_metadata: { name: 'Req Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Req Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }
const membership = {
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'owner',
  perms: {},
  created_at: NOW,
  profile,
  workspace: { id: WS_ID, name: 'Req Test Workspace', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW },
}

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

const REGULAR = 'Quadtest Hill College'
const UC = 'UC Berkeley'

async function openSchool(page: Page, name: string, reqCount = 0) {
  const school = {
    id: SCHOOL_ID,
    workspace_id: WS_ID,
    catalog_id: null,
    name,
    category: null,
    position: 0,
    hidden_at: null,
    notes: null,
    created_at: NOW,
  }
  const reqs = Array.from({ length: reqCount }, (_, i) => ({
    id: `00000000-0000-4000-8000-00000000c${i.toString().padStart(3, '0')}`,
    workspace_id: WS_ID,
    list_school_id: SCHOOL_ID,
    title: `Quadtest requirement ${i + 1}`,
    type: 'other',
    status: 'todo',
    due_date: null,
    position: i,
    created_at: NOW,
  }))

  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, { access_token: ACCESS_TOKEN, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user })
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
    if (path.endsWith('/list_schools')) {
      if (req.method() === 'HEAD') return route.fulfill({ status: 200, headers: { 'content-range': '*/1' }, body: '' })
      return json(route, one ? school : [school])
    }
    if (path.endsWith('/requirements') && req.method() === 'GET') return json(route, one ? (reqs[0] ?? null) : reqs)
    return json(route, one ? null : [])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto(`/app/schools/${SCHOOL_ID}`)
  await expect(addButton(page)).toBeVisible()
}

const addButton = (page: Page) => page.getByRole('button', { name: /^\+ Add a requirement$/ })
const checklistButton = (page: Page) => page.getByRole('button', { name: /^Use the (standard|UC) checklist$/ })

type Box = { x: number; y: number; width: number; height: number }

test('the UC fixture really is a UC campus', () => {
  expect(isUCSchool({ name: UC })).toBe(true)
  expect(isUCSchool({ name: REGULAR })).toBe(false)
})

for (const name of [REGULAR, UC]) {
  for (const vp of [
    { width: 1360, height: 900 },
    { width: 375, height: 812 },
    { width: 320, height: 640 },
  ]) {
    test(`${name} ${vp.width}px: the two empty-state actions are visibly separate`, async ({ page }) => {
      await page.setViewportSize(vp)
      await openSchool(page, name)
      const add = (await addButton(page).boundingBox()) as Box
      const list = (await checklistButton(page).boundingBox()) as Box
      expect(add).not.toBeNull()
      expect(list).not.toBeNull()
      const sameLine = Math.abs(add.y - list.y) < add.height / 2
      if (sameLine) {
        expect(list.x, 'at least 12px between the two buttons').toBeGreaterThanOrEqual(add.x + add.width + 12)
      } else {
        expect(list.y, 'wrapped below, not overlapping').toBeGreaterThanOrEqual(add.y + add.height)
      }
      // The section causes no horizontal overflow: both buttons end inside the
      // viewport and the wrapper doesn't scroll. (The whole document is not
      // asserted: the masthead overflows by 24px at 375/320 on main too, a
      // separate bug.)
      for (const b of [add, list]) expect(b.x + b.width).toBeLessThanOrEqual(vp.width)
      const wrapper = addButton(page).locator('xpath=..')
      const own = await wrapper.evaluate((el) => ({
        over: el.scrollWidth - el.clientWidth,
        right: el.getBoundingClientRect().right,
      }))
      expect(own.over).toBeLessThanOrEqual(0)
      expect(own.right).toBeLessThanOrEqual(vp.width)
      // Keyboard order and names: Add first, then the checklist.
      await addButton(page).focus()
      await page.keyboard.press('Tab')
      await expect(checklistButton(page)).toBeFocused()
    })
  }
}

test('with requirements, only "+ Add a requirement" shows, 12px below the list', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 900 })
  await openSchool(page, REGULAR, 1)
  await expect(checklistButton(page)).toHaveCount(0)
  const wrapper = addButton(page).locator('xpath=..')
  await expect(wrapper).toHaveCSS('margin-top', '12px')
  await expect(wrapper.locator('button')).toHaveCount(1)
})
