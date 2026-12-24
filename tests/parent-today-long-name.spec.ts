/**
 * Work item #213: on the parent's Today, a long student name must not push the
 * student card, its figures or its Open button off a phone screen.
 *
 * Done statements covered:
 *  1. 320 and 375px, 31-letter name: one line ending in "…", Open fully on screen.
 *  2. Same widths: no sideways scroll, all three figures fully on screen.
 *  3. 950px (two columns): no sideways scroll, columns keep 7 to 4.
 *  4. "Maya Chen" at 375px shows whole.
 *
 * Signed-in stub (pattern: parent-today-unread.spec.ts). No backend.
 */
import { test, expect, type Locator, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111213'
const OWNER_ID = '22222222-2222-4222-8222-000000000213'
const WS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000213'
const NOW = new Date().toISOString()
const LONG = 'Alexandria Montgomery-Whitfield'
const SHORT = 'Maya Chen'

type Role = 'supporter' | 'viewer'

async function openToday(page: Page, width: number, studentName: string, role: Role = 'supporter') {
  await page.setViewportSize({ width, height: 800 })
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'grace-213@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Grace Lee', email: user.email, role_hint: 'parent', onboarded: true, created_at: NOW }
  const ownerProfile = { id: OWNER_ID, name: studentName, email: null, role_hint: 'student', onboarded: true, created_at: NOW }
  const workspace = { id: WS_ID, name: 'College App', owner_id: OWNER_ID, grad_year: 2027, home_state: null, created_at: NOW }
  const mine = { workspace_id: WS_ID, user_id: USER_ID, role, perms: {}, title: null, created_at: NOW }
  const members = [
    { workspace_id: WS_ID, user_id: OWNER_ID, role: 'owner', perms: {}, title: null, created_at: NOW, profile: ownerProfile },
    { ...mine, profile },
  ]
  const caseloadRow = {
    workspace_id: WS_ID, workspace_name: 'College App', grad_year: 2027,
    student_id: OWNER_ID, student_name: studentName, student_email: null,
    my_role: role, schools_total: 8, schools_submitted: 2, reqs_total: 20, reqs_done: 9, reqs_overdue: 0,
    overdue_total: 0, overdue_oldest: null, overdue_title: null,
    essays_total: 12, essays_not_started: 2, essays_drafting: 4, essays_in_review: 0, essays_final: 6,
    drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0, tasks_assigned_to_me: 2,
    next_deadline: new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10),
    next_deadline_title: 'Regular Decision', next_deadline_kind: 'school',
    last_activity_at: NOW, net_price_total: 160_000,
  }
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(
    ([key, value, ws]) => {
      localStorage.setItem(key, value)
      localStorage.setItem('quad:ws', ws)
    },
    [STORAGE_KEY, JSON.stringify(session), WS_ID] as const,
  )
  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
  await page.routeWebSocket(/realtime/, () => {})
  await page.route(`${SUPABASE_URL}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204 })
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path === '/rest/v1/rpc/caseload_summary') return json(route, 200, [caseloadRow])
    if (path === '/rest/v1/rpc/chat_unread_total') return json(route, 200, 0)
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, [])
    if (path.startsWith('/rest/v1/')) {
      const table = path.slice('/rest/v1/'.length)
      let rows: unknown[] = []
      if (table === 'profiles') {
        const id = url.searchParams.get('id')?.replace(/^eq\./, '')
        rows = [profile, ownerProfile].filter((p) => !id || p.id === id)
      } else if (table === 'workspace_members') {
        rows = url.searchParams.has('user_id') ? [{ ...mine, workspace }] : members
      }
      if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
        if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    return json(route, 404, {})
  })
  await page.goto('/app')
  await expect(nameOnCard(page, studentName)).toBeVisible()
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
}

const nameOnCard = (page: Page, name: string) => page.getByRole('heading', { level: 2, name, exact: true })
const card = (page: Page) => page.locator('.parent-card')

/** How the name is drawn: lines of text, whether it is cut, and how the cut shows. */
const nameShape = (heading: Locator) =>
  heading.evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    return {
      lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size,
      cut: el.scrollWidth > el.clientWidth,
      overflow: getComputedStyle(el).textOverflow,
    }
  })

async function expectInsideScreen(target: Locator, width: number, what: string) {
  const box = await target.boundingBox()
  expect(box, `${what} is drawn`).not.toBeNull()
  expect(box!.x, `${what}: left edge`).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width, `${what}: right edge`).toBeLessThanOrEqual(width)
}

const pageWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth)

test.describe("#213 parent's Today with a long student name", () => {
  for (const role of ['supporter', 'viewer'] as const) {
    for (const width of [320, 375]) {
      test(`(1) ${width}px, ${role}: the name ends in "…" and Open is on screen`, async ({ page }) => {
        await openToday(page, width, LONG, role)
        await expectInsideScreen(nameOnCard(page, LONG), width, 'name')
        expect(await nameShape(nameOnCard(page, LONG))).toEqual({ lines: 1, cut: true, overflow: 'ellipsis' })
        await expectInsideScreen(card(page).getByRole('link'), width, 'Open')
      })

      test(`(2) ${width}px, ${role}: no sideways scroll, three figures on screen`, async ({ page }) => {
        await openToday(page, width, LONG, role)
        expect(await pageWidth(page)).toBeLessThanOrEqual(width)
        const figures = card(page).locator('.parent-stats > div')
        await expect(figures).toHaveCount(3)
        for (let i = 0; i < 3; i++) {
          await expectInsideScreen(figures.nth(i), width, `figure ${i + 1}`)
          expect(await figures.nth(i).evaluate((el) => el.scrollWidth <= el.clientWidth), `figure ${i + 1} is not cut`).toBe(true)
        }
      })
    }
  }

  test('(3) 950px: no sideways scroll, and the columns stay 7 to 4', async ({ page }) => {
    await openToday(page, 950, LONG)
    expect(await pageWidth(page)).toBeLessThanOrEqual(950)
    const columns = page.locator('.parent-grid > *')
    await expect(columns).toHaveCount(2)
    const [left, right] = [await columns.nth(0).boundingBox(), await columns.nth(1).boundingBox()]
    expect(right!.x).toBeGreaterThan(left!.x + left!.width)
    expect(left!.width / right!.width).toBeCloseTo(7 / 4, 1)
  })

  test('(4) 375px: a short name shows whole', async ({ page }) => {
    await openToday(page, 375, SHORT)
    const shape = await nameShape(nameOnCard(page, SHORT))
    expect(shape.lines).toBe(1)
    expect(shape.cut).toBe(false)
  })
})
