/**
 * Recommenders empty state promises nothing Quad doesn't do (work item #177).
 *
 * The body used to say "with gentle nudges when a follow-up is due", but Quad
 * stores no asked date and sends no recommender nudge on Today, Planner or the
 * bell. The body now comes from RECOMMENDER_EMPTY_BODY, one whole string for the
 * student and one for a supporting adult.
 *
 * Backend: stubbed (pattern: recommender-uc-chips.spec.ts). No database.
 */
import { readFileSync } from 'fs'
import { test, expect, type Page, type Route } from '@playwright/test'
import { RECOMMENDER_EMPTY_BODY } from '../src/app/materials-copy'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const OWNER_ID = '00000000-0000-4000-8000-000000000002'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'rec-empty@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'
const PROMISE = /nudge|remind|follow-up/i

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
  user_metadata: { name: 'Rec Tester' },
  identities: [],
  created_at: NOW,
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

type Who = 'student' | 'supporter'

async function openMaterials(page: Page, who: Who) {
  const owned = who === 'student'
  const profile = {
    id: USER_ID,
    name: 'Rec Tester',
    email: EMAIL,
    role_hint: owned ? 'student' : 'parent',
    onboarded: true,
    created_at: NOW,
  }
  const membership = {
    workspace_id: WS_ID,
    user_id: USER_ID,
    role: owned ? 'owner' : 'supporter',
    perms: owned ? {} : { planning: 'view', docs: 'view' },
    created_at: NOW,
    profile,
    workspace: {
      id: WS_ID,
      name: 'Rec Workspace',
      owner_id: owned ? USER_ID : OWNER_ID,
      grad_year: 2027,
      home_state: 'CA',
      created_at: NOW,
    },
  }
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
    if (req.method() === 'HEAD')
      return route.fulfill({ status: 200, headers: { 'content-range': '*/0' }, body: '' })
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    return json(route, one ? null : [])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/materials')
  const heading = page.getByRole('heading', { name: 'Recommenders' })
  await expect(heading).toBeVisible()
  // The empty state that follows the Recommenders heading row.
  return heading.locator('xpath=../following-sibling::div[contains(@class,"empty")][1]').locator('p')
}

test.describe('at 375px', () => {
  test.use({ viewport: { width: 375, height: 800 } })

  for (const [who, expected] of [
    ['student', RECOMMENDER_EMPTY_BODY.student],
    ['supporter', RECOMMENDER_EMPTY_BODY.supportingAdult],
  ] as const) {
    test(`${who}: the empty-state body is the copy constant and promises no nudge`, async ({ page }) => {
      const body = await openMaterials(page, who)
      await expect(body).toHaveCount(1)
      await expect(body).toBeVisible()
      const text = ((await body.textContent()) ?? '').replace(/\s+/g, ' ').trim()
      expect(text).toBe(expected)
      expect(text).not.toMatch(PROMISE)
    })
  }
})

test('the copy constant itself promises nothing later', () => {
  for (const s of Object.values(RECOMMENDER_EMPTY_BODY)) expect(s).not.toMatch(PROMISE)
})

test('MaterialsPage reads the constant for both branches, and its only "nudge" is the Asked card advice', () => {
  const src = readFileSync('src/app/MaterialsPage.tsx', 'utf8')
  expect(src).toContain('RECOMMENDER_EMPTY_BODY.supportingAdult')
  expect(src).toContain('RECOMMENDER_EMPTY_BODY.student')
  const hits = src.split('\n').filter((l) => /nudge|remind/i.test(l))
  expect(hits).toHaveLength(1)
  expect(hits[0]).toMatch(/Waiting on a reply/)
})
