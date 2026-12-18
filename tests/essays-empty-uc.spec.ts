/**
 * Essays, no essays yet: the UC Personal Insight Questions section still shows
 * when a UC campus is on the list (work item #103).
 *
 * Before the fix the empty-state branch replaced the whole page, so the UC
 * section (gated on a UC being on the list) never rendered until some essay
 * existed, and the only way into the PIQs was the UC school page.
 *
 * Backend: stubbed (pattern: school-req-actions.spec.ts). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { isUCSchool } from '../src/lib/uc-facts'
import { UC_COUNT_COPY } from '../src/lib/brief-copy'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'essays-empty-uc@quadtest.dev'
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
  user_metadata: { name: 'Essay Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Essay Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }

type Who = { role: 'owner' | 'supporter'; perms: Record<string, string> }
const STUDENT: Who = { role: 'owner', perms: {} }
const VIEWER: Who = { role: 'supporter', perms: { essays: 'view' } }

const UCS = ['University of California-San Diego', 'University of California-Irvine']
const NON_UC = ['Quadtest Hill College', 'University of Southern California']

const school = (name: string, i: number) => ({
  id: `00000000-0000-4000-8000-0000000000b${i}`,
  workspace_id: WS_ID,
  catalog_id: null,
  name,
  category: null,
  position: i,
  hidden_at: null,
  notes: null,
  created_at: NOW,
})

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

async function openEssays(page: Page, names: string[], who: Who = STUDENT, essays: object[] = []) {
  const schools = names.map(school)
  const membership = {
    workspace_id: WS_ID,
    user_id: USER_ID,
    role: who.role,
    perms: who.perms,
    created_at: NOW,
    profile,
    workspace: { id: WS_ID, name: 'Essay Test Workspace', owner_id: USER_ID, grad_year: 2027, home_state: 'CA', created_at: NOW },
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
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (path.endsWith('/list_schools')) {
      if (req.method() === 'HEAD')
        return route.fulfill({ status: 200, headers: { 'content-range': `*/${schools.length}` }, body: '' })
      return json(route, one ? (schools[0] ?? null) : schools)
    }
    if (path.endsWith('/essays') && req.method() === 'GET') return json(route, one ? (essays[0] ?? null) : essays)
    // Zero essays (unless given): every other table answers empty.
    return json(route, one ? null : [], 200, { 'content-range': '*/0' })
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/essays')
  await expect(page.getByRole('heading', { level: 1, name: 'Essays' })).toBeVisible()
  // The empty state is the page's "loaded" signal: it only renders once the essays query answered.
  if (essays.length === 0) await expect(emptyState(page)).toBeVisible()
  else await expect(page.getByRole('link', { name: PERSONAL_TITLE })).toBeVisible()
}

const PERSONAL_TITLE = 'Quadtest personal statement'
const personalEssay = {
  id: '00000000-0000-4000-8000-0000000000e1',
  workspace_id: WS_ID,
  title: PERSONAL_TITLE,
  prompt: '',
  word_limit: 650,
  kind: 'personal',
  list_school_id: null,
  status: 'drafting',
  content: '',
  last_edited_by: null,
  last_edited_at: null,
  active_draft_id: null,
  on_deck_at: null,
  due_date: null,
  activity_entry_id: null,
  activity_section: null,
  uc_piq_number: null,
  created_at: NOW,
  updated_at: NOW,
}

const emptyState = (page: Page) => page.locator('main .empty').first()
const ucSection = (page: Page) => page.locator('main section.sec').filter({ has: page.locator('.uc-banner') })
const piqLink = (page: Page) => page.locator('main a[href="/app/essays/uc"]')

test('fixtures: the UC list is all UC campuses, the other list has none', () => {
  for (const n of UCS) expect(isUCSchool({ name: n }), n).toBe(true)
  for (const n of NON_UC) expect(isUCSchool({ name: n }), n).toBe(false)
})

test.describe('phone width', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  test('a student with a UC and no essays sees the empty state AND the UC section, with the way in', async ({ page }) => {
    await openEssays(page, UCS)
    await expect(emptyState(page)).toBeVisible()
    await expect(ucSection(page)).toHaveCount(1)
    await expect(ucSection(page)).toBeVisible()
    // One campus tag per UC on the list, each linking to its school page.
    await expect(ucSection(page).locator('.uc-campuses a')).toHaveCount(UCS.length)
    // The way into the PIQs, and it goes where it always went.
    await expect(piqLink(page)).toHaveCount(1)
    await expect(piqLink(page)).toBeVisible()
    await piqLink(page).click()
    await expect(page).toHaveURL(/\/app\/essays\/uc$/)
  })

  test('no horizontal scroll at 375 px on the empty page with the UC section', async ({ page }) => {
    await openEssays(page, UCS)
    await expect(ucSection(page)).toBeVisible()
    const { scrollWidth, innerWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }))
    expect(scrollWidth).toBe(innerWidth)
  })

  test('a student with no UC and no essays sees only the empty state, nothing about PIQs', async ({ page }) => {
    await openEssays(page, NON_UC)
    await expect(emptyState(page)).toBeVisible()
    await expect(page.locator('main .uc-banner')).toHaveCount(0)
    await expect(piqLink(page)).toHaveCount(0)
    await expect(page.locator('main section.sec')).toHaveCount(0)
  })

  test('a student with an empty list and no essays sees only the empty state', async ({ page }) => {
    await openEssays(page, [])
    await expect(page.locator('main .uc-banner')).toHaveCount(0)
    await expect(piqLink(page)).toHaveCount(0)
  })

  test('a read-only viewer of a UC student with no essays sees the UC section without the link', async ({ page }) => {
    await openEssays(page, UCS, VIEWER)
    await expect(ucSection(page)).toBeVisible()
    await expect(ucSection(page).locator('.uc-campuses a')).toHaveCount(UCS.length)
    await expect(piqLink(page)).toHaveCount(0)
  })
})

// #106: the banner's count phrase comes from UC_COUNT_COPY on both shapes of the page.
const bannerCount = (page: Page) => page.locator('main .uc-banner p strong').first()

test.describe('UC banner count phrase (#106)', () => {
  test('empty page, 1 UC: the UC on your list', async ({ page }) => {
    await openEssays(page, UCS.slice(0, 1))
    await expect(bannerCount(page)).toHaveText(UC_COUNT_COPY.onYourList(1))
  })

  test('empty page, 2 UCs: both UCs on your list', async ({ page }) => {
    await openEssays(page, UCS)
    await expect(bannerCount(page)).toHaveText(UC_COUNT_COPY.onYourList(2))
  })

  test('page with essays, 2 UCs: both UCs on your list', async ({ page }) => {
    await openEssays(page, UCS, STUDENT, [personalEssay])
    await expect(bannerCount(page)).toHaveText(UC_COUNT_COPY.onYourList(2))
  })
})

test('with essays the page keeps its order: The long one, then one UC section, no empty state', async ({ page }) => {
  await openEssays(page, UCS, STUDENT, [personalEssay])
  await expect(page.locator('main .empty')).toHaveCount(0)
  await expect(page.locator('main .uc-banner')).toHaveCount(1)
  await expect(piqLink(page)).toHaveCount(1)
  const heads = await page.locator('main section.sec > .rule-head > span:first-child').allTextContents()
  const ucAt = heads.findIndex((h) => /UC/.test(h))
  expect(ucAt).toBe(1)
  expect(heads).toHaveLength(2)
})
