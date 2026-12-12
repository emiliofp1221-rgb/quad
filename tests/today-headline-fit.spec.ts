/**
 * Today's headline must lead to the action, not bury it (#29).
 *
 * A 110-character late title used to go whole into the h1: eight lines at
 * 375×740, with "Open the checklist" below the first screen. The copy rules in
 * brief.ts now keep the headline short, and .brief-headline carries a line cap
 * as a safety net (3 lines, 4 at ≤900px).
 *
 * The fit checks measure the h1 WITH THE CAP SWITCHED OFF, so they pass because
 * of the copy rules, not because the cap hides the overflow (plan check 6).
 * Supabase is stubbed in the browser with page.route (pattern from
 * today-people-solo.spec.ts); no backend.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { LATE_ACTION } from '../src/lib/brief-copy'
import { HEADLINE_TITLE_MAX, firstNameOf } from '../src/lib/brief'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`

const USER_ID = '11111111-1111-4111-8111-111111111111'
const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SCHOOL = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const NOW = '2026-12-01T00:00:00.000Z'

const LONG_TITLE =
  'Ask Ms. Okafor for the recommendation letter and send her the brag sheet, resume and my list of deadlines, too'

const SHORT_TITLE = 'Send the recommendation letter request!!'.slice(0, HEADLINE_TITLE_MAX)
const LONG_NAME = 'Benjamin Alexander Whitfield-Montgomery Jr.'

const isoDaysFromToday = (d: number) => {
  const t = new Date()
  t.setDate(t.getDate() + d)
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}

type Setup =
  | { as: 'student'; lateTitles: string[] }
  | { as: 'counselor'; studentName: string; deadlineTitle: string }

async function setup(page: Page, opts: Setup) {
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'someone@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const counselor = opts.as === 'counselor'
  const profile = {
    id: USER_ID, name: counselor ? 'Dana Rivera' : 'Test Student', email: user.email,
    role_hint: counselor ? 'counselor' : 'student', onboarded: true, created_at: NOW,
  }
  const workspace = { id: WS, name: 'My applications', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW }
  const mine = { workspace_id: WS, user_id: USER_ID, role: counselor ? 'advisor' : 'owner', perms: {}, title: null, created_at: NOW }
  // A second member, so the student's lane 1 is the one-line all-clear, as in
  // the design audit that found #29. A student alone gets #30's invite prompt.
  const other = {
    workspace_id: WS, user_id: '44444444-4444-4444-8444-444444444444', role: counselor ? 'owner' : 'advisor',
    perms: {}, title: null, created_at: NOW,
    profile: { id: '44444444-4444-4444-8444-444444444444', name: 'Dana Rivera', email: 'c@quadtest.dev', role_hint: 'counselor', onboarded: true, created_at: NOW },
  }
  const school = {
    id: SCHOOL, workspace_id: WS, catalog_id: null, name: 'Tufts University', city: 'Medford', state: 'MA',
    category: 'reach', position: 0, round: 'rd', round_date: isoDaysFromToday(60), app_status: 'applying',
    app_platform: null, notes: '', created_at: NOW, updated_at: NOW,
  }
  const requirements = opts.as === 'student'
    ? opts.lateTitles.map((title, k) => ({
        id: `cccccccc-cccc-4ccc-8ccc-${String(k).padStart(12, '0')}`, workspace_id: WS, list_school_id: SCHOOL,
        title, status: 'todo', due_date: isoDaysFromToday(-3 - k), assigned_to: null, position: k,
        created_at: NOW, updated_at: NOW,
      }))
    : []
  const caseload = opts.as === 'counselor'
    ? [{
        workspace_id: WS, workspace_name: 'Ben', grad_year: 2027, student_id: '22222222-2222-4222-8222-222222222222',
        student_name: opts.studentName, student_email: null, my_role: 'advisor',
        schools_total: 6, schools_submitted: 0, reqs_total: 4, reqs_done: 0, reqs_overdue: 2,
        overdue_total: 2, overdue_oldest: isoDaysFromToday(-5), overdue_title: opts.deadlineTitle,
        essays_total: 4, essays_not_started: 1, essays_drafting: 2, essays_in_review: 1,
        essays_final: 0, drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0,
        tasks_assigned_to_me: 0, next_deadline: isoDaysFromToday(2), next_deadline_title: opts.deadlineTitle,
        last_activity_at: NOW, net_price_total: null,
      }]
    : []
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(
    ([key, value]) => {
      if (!sessionStorage.getItem('stub-seeded')) {
        localStorage.setItem(key, value)
        sessionStorage.setItem('stub-seeded', '1')
      }
    },
    [STORAGE_KEY, JSON.stringify(session)] as const,
  )

  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

  await page.route(`${SUPABASE_URL}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const method = req.method()

    if (method === 'OPTIONS') return route.fulfill({ status: 204 })
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})
    if (path === '/rest/v1/rpc/caseload_summary') return json(route, 200, caseload)
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, [])

    if (path.startsWith('/rest/v1/')) {
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      const table = path.slice('/rest/v1/'.length)
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') {
        rows = url.searchParams.has('user_id') ? [{ ...mine, workspace }] : [{ ...mine, profile }, other]
      } else if (table === 'list_schools' && !counselor) rows = [school]
      else if (table === 'requirements') rows = requirements
      const accept = req.headers()['accept'] ?? ''
      if (accept.includes('vnd.pgrst.object')) {
        if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    return json(route, 404, {})
  })
}

/** Rendered line count of the h1. `uncapped` switches the CSS cap off first, so
    the count shows what the copy alone needs. */
async function headlineLines(page: Page, uncapped: boolean): Promise<number> {
  const h1 = page.locator('h1.brief-headline')
  await expect(h1).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  return h1.evaluate((el, off) => {
    if (off) {
      el.style.setProperty('display', 'block', 'important')
      el.style.setProperty('-webkit-line-clamp', 'none', 'important')
      el.style.setProperty('overflow', 'visible', 'important')
    }
    const lh = parseFloat(getComputedStyle(el).lineHeight)
    const lines = Math.round(el.getBoundingClientRect().height / lh)
    if (off) el.removeAttribute('style')
    return lines
  }, uncapped)
}

const PHONE = { width: 375, height: 740 }
const DESKTOP = { width: 1360, height: 900 }

test.describe('student Today, one late task with a 110-character title', () => {
  for (const [size, budget] of [[PHONE, 4], [DESKTOP, 3]] as const) {
    test(`at ${size.width}px the headline fits in ${budget} lines and the title appears once`, async ({ page }) => {
      await page.setViewportSize(size)
      await setup(page, { as: 'student', lateTitles: [LONG_TITLE] })
      await page.goto('/app')
      const h1 = page.locator('h1.brief-headline')
      await expect(h1).toBeVisible()
      await expect(h1).not.toContainText(LONG_TITLE)
      expect(await headlineLines(page, true)).toBeLessThanOrEqual(budget)

      // The full title appears once on the screen, in the late item.
      await expect(page.getByText(LONG_TITLE)).toHaveCount(1)
    })

    test(`at ${size.width}px "${LATE_ACTION.checklist}" is fully on the first screen`, async ({ page }) => {
      // KNOWN GAP (#29, posted on the item): at 375×740 the designed 3-line
      // fallback headline leaves the button's bottom 16px below the fold (756 of
      // 740). A 2-line headline clears it (686). The fallback's words are the
      // copywriter's call; remove this line once a shorter fallback lands.
      test.fail(size.width === PHONE.width, 'designed 3-line fallback leaves the button 16px below the fold at 375×740')
      await page.setViewportSize(size)
      await setup(page, { as: 'student', lateTitles: [LONG_TITLE] })
      await page.goto('/app')
      await expect(page.locator('h1.brief-headline')).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      await expect(page.getByRole('link', { name: LATE_ACTION.checklist })).toBeInViewport({ ratio: 1, timeout: 2000 })
    })
  }
})

test.describe(`student Today, one late task with a ${HEADLINE_TITLE_MAX}-character title`, () => {
  for (const [size, budget] of [[PHONE, 4], [DESKTOP, 3]] as const) {
    test(`at ${size.width}px the named headline fits in ${budget} lines without the cap`, async ({ page }) => {
      await page.setViewportSize(size)
      await setup(page, { as: 'student', lateTitles: [SHORT_TITLE] })
      await page.goto('/app')
      await expect(page.locator('h1.brief-headline')).toContainText(SHORT_TITLE)
      expect(await headlineLines(page, true)).toBeLessThanOrEqual(budget)
    })
  }
})

test('counselor Today at 375×740: a long name and a 110-character deadline keep the action on screen', async ({ page }) => {
  await page.setViewportSize(PHONE)
  await setup(page, { as: 'counselor', studentName: LONG_NAME, deadlineTitle: LONG_TITLE })
  await page.goto('/app')
  const h1 = page.locator('h1.brief-headline')
  await expect(h1).toBeVisible()
  await expect(h1).not.toContainText(LONG_TITLE.toLowerCase())
  expect(await headlineLines(page, true)).toBeLessThanOrEqual(4)
  await expect(page.getByRole('link', { name: `Open ${firstNameOf(LONG_NAME)}'s file` }).first())
    .toBeInViewport({ ratio: 1 })
})

test.describe('the cap catches text that beats the copy rules', () => {
  for (const [size, cap] of [[PHONE, 4], [DESKTOP, 3]] as const) {
    test(`at ${size.width}px the h1 shows at most ${cap} lines and keeps its whole text`, async ({ page }) => {
      await page.setViewportSize(size)
      await setup(page, { as: 'student', lateTitles: [LONG_TITLE] })
      await page.goto('/app')
      const h1 = page.locator('h1.brief-headline')
      await expect(h1).toBeVisible()
      const long = `${LONG_TITLE} ${LONG_TITLE} ${LONG_TITLE}`
      await h1.evaluate((el, t) => { el.textContent = t }, long)
      expect(await headlineLines(page, false)).toBeLessThanOrEqual(cap)
      // Clipped only visually: the accessible text is the whole headline.
      await expect(page.getByRole('heading', { level: 1 })).toHaveAccessibleName(long)
      expect(await h1.evaluate((el) => getComputedStyle(el).webkitLineClamp)).toBe(String(cap))
    })
  }
})
