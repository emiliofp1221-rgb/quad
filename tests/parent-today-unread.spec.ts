/**
 * Work item #162: parent Today must not say "Nothing needs you" while a
 * message to the parent is unread.
 *
 * Done statements covered:
 *  1. 0 tasks + unread ≥ 1 → PARENT_TODAY.unread(n), never PARENT_TODAY.none.
 *  2. tasks + unread → PARENT_TODAY.both(t, u); each count equals the task count
 *     and the Messages badge on the same screen.
 *  3. Invariant: no path where none renders while the badge shows a count,
 *     including the moment before chat_unread_total lands (held here).
 *  4. After opening Messages (unread now 0) and coming back, the message part
 *     is gone.
 *  5. 0/0 → none, 0+1 → unread line, 2+2 → both; asserted on copy constants.
 *
 * Logic tests import parentTodayLine; browser tests use the signed-in stub
 * (pattern from people-invite-note.spec.ts). No backend.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { PARENT_TODAY, parentTodayLine } from '../src/lib/brief-copy'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111162'
const OWNER_ID = '22222222-2222-4222-8222-000000000162'
const WS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000162'
const NOW = new Date().toISOString()

test.describe('parentTodayLine (logic)', () => {
  test('picks the line from tasks and unread', () => {
    expect(parentTodayLine(0, 0, 'Grace')).toBe(PARENT_TODAY.none('Grace'))
    expect(parentTodayLine(2, 0, 'Grace')).toBe(PARENT_TODAY.tasks(2))
    expect(parentTodayLine(0, 1, 'Grace')).toBe(PARENT_TODAY.unread(1))
    expect(parentTodayLine(2, 2, 'Grace')).toBe(PARENT_TODAY.both(2, 2))
  })

  test('before the unread count arrives: the task line or nothing, never none', () => {
    expect(parentTodayLine(0, null, 'Grace')).toBeNull()
    expect(parentTodayLine(3, null, 'Grace')).toBe(PARENT_TODAY.tasks(3))
  })

  test('no unread count above 0 ever yields none', () => {
    for (const t of [0, 1, 2]) for (const u of [1, 2, 9, 12]) {
      expect(parentTodayLine(t, u, 'Grace')).not.toBe(PARENT_TODAY.none('Grace'))
      expect(parentTodayLine(t, u, 'Grace')).toContain(PARENT_TODAY.unread(u))
    }
  })

  test('unread and both agree in number and reuse the tasks wording', () => {
    expect(PARENT_TODAY.unread(1)).toMatch(/^1 \D*[^s]$/)
    expect(PARENT_TODAY.unread(2)).toMatch(/^2 \D*s$/)
    expect(PARENT_TODAY.unread(1)).not.toBe(PARENT_TODAY.unread(2).replace('2', '1'))
    expect(PARENT_TODAY.both(1, 2)).toBe(`${PARENT_TODAY.tasks(1)} · ${PARENT_TODAY.unread(2)}`)
  })
})

type Stub = { tasks: number; unread: number; hold?: boolean }

async function setup(page: Page, stub: Stub) {
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'grace-162@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Grace Lee', email: user.email, role_hint: 'parent', onboarded: true, created_at: NOW }
  const ownerProfile = { id: OWNER_ID, name: 'Ben Lee', email: null, role_hint: 'student', onboarded: true, created_at: NOW }
  const workspace = { id: WS_ID, name: "Ben's College App", owner_id: OWNER_ID, grad_year: 2027, home_state: null, created_at: NOW }
  const mine = { workspace_id: WS_ID, user_id: USER_ID, role: 'supporter', perms: {}, title: null, created_at: NOW }
  const members = [
    { workspace_id: WS_ID, user_id: OWNER_ID, role: 'owner', perms: {}, title: null, created_at: NOW, profile: ownerProfile },
    { ...mine, profile },
  ]
  const caseloadRow = () => ({
    workspace_id: WS_ID, workspace_name: 'Ben', grad_year: 2027,
    student_id: OWNER_ID, student_name: 'Ben Lee', student_email: null,
    my_role: 'supporter', schools_total: 3, schools_submitted: 0, reqs_total: 0, reqs_done: 0, reqs_overdue: 0,
    overdue_total: 0, overdue_oldest: null, overdue_title: null,
    essays_total: 2, essays_not_started: 0, essays_drafting: 2, essays_in_review: 0, essays_final: 0,
    drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0, tasks_assigned_to_me: stub.tasks,
    next_deadline: null, next_deadline_title: null, next_deadline_kind: null,
    last_activity_at: NOW, net_price_total: null,
  })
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
  let release: () => void = () => {}
  const held = new Promise<void>((r) => (release = r))
  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
  const eq = (url: URL, key: string) => url.searchParams.get(key)?.replace(/^eq\./, '') ?? null
  await page.routeWebSocket(/realtime/, () => {})
  await page.route(`${SUPABASE_URL}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const method = req.method()
    if (method === 'OPTIONS') return route.fulfill({ status: 204 })
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path === '/rest/v1/rpc/caseload_summary') return json(route, 200, [caseloadRow()])
    if (path === '/rest/v1/rpc/chat_unread_total') {
      if (stub.hold) await held
      return json(route, 200, stub.unread)
    }
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, [])
    if (path.startsWith('/rest/v1/')) {
      const table = path.slice('/rest/v1/'.length)
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      let rows: unknown[] = []
      if (table === 'profiles') {
        const id = eq(url, 'id')
        rows = [profile, ownerProfile].filter((p) => !id || p.id === id)
      } else if (table === 'workspace_members') {
        rows = url.searchParams.has('user_id') ? [{ ...mine, workspace }] : members
      }
      if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
        if (rows.length === 0) {
          if (url.searchParams.get('limit') === '1' || /maybe/i.test(req.headers()['prefer'] ?? '')) return json(route, 200, null)
          return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        }
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    if (path.startsWith('/storage/')) return json(route, 200, [])
    return json(route, 404, {})
  })
  return { release }
}

const subtitle = (page: Page) => page.locator('.ph .ph-sub')
const title = (page: Page) => page.getByRole('heading', { level: 1, name: "Ben's application" })
const badge = (page: Page) => page.locator('nav[aria-label="Sections"] a[href="/app/chat"] .mast-count')
const NONE = PARENT_TODAY.none('Grace')

test.describe('parent Today subtitle (browser, stubbed)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1360, height: 900 })
  })

  test('0 tasks, 0 unread: none, and no badge', async ({ page }) => {
    await setup(page, { tasks: 0, unread: 0 })
    await page.goto('/app')
    await expect(title(page)).toBeVisible()
    await expect(subtitle(page)).toHaveText(NONE)
    await expect(badge(page)).toHaveCount(0)
  })

  test('0 tasks, 1 unread: the unread line, matching the badge', async ({ page }) => {
    await setup(page, { tasks: 0, unread: 1 })
    await page.goto('/app')
    await expect(subtitle(page)).toHaveText(PARENT_TODAY.unread(1))
    await expect(badge(page)).toHaveText('1')
  })

  test('2 tasks, 2 unread: both in one line, matching the badge', async ({ page }) => {
    await setup(page, { tasks: 2, unread: 2 })
    await page.goto('/app')
    await expect(subtitle(page)).toHaveText(PARENT_TODAY.both(2, 2))
    await expect(badge(page)).toHaveText('2')
  })

  test('before the unread count lands: never none (held RPC)', async ({ page }) => {
    const { release } = await setup(page, { tasks: 0, unread: 1, hold: true })
    await page.addInitScript((none) => {
      const w = window as unknown as { zzNone: number }
      w.zzNone = 0
      new MutationObserver(() => {
        if (document.querySelector('.ph-sub')?.textContent === none) w.zzNone++
      }).observe(document, { subtree: true, childList: true, characterData: true })
    }, NONE)
    await page.goto('/app')
    await expect(title(page)).toBeVisible()
    await page.waitForTimeout(500)
    // 0 tasks and the count not in yet: no subtitle at all, and no badge.
    await expect(subtitle(page)).toHaveCount(0)
    await expect(badge(page)).toHaveCount(0)
    release()
    await expect(subtitle(page)).toHaveText(PARENT_TODAY.unread(1))
    await expect(badge(page)).toHaveText('1')
    expect(await page.evaluate(() => (window as unknown as { zzNone: number }).zzNone)).toBe(0)
  })

  test('after reading in Messages and coming back, the message part is gone', async ({ page }) => {
    const stub: Stub = { tasks: 1, unread: 1 }
    await setup(page, stub)
    await page.goto('/app')
    await expect(subtitle(page)).toHaveText(PARENT_TODAY.both(1, 1))
    await page.locator('nav[aria-label="Sections"] a[href="/app/chat"]').click()
    await expect(page).toHaveURL(/\/app\/chat/)
    stub.unread = 0 // the conversation is now read
    await page.locator('nav[aria-label="Sections"] a[href="/app"]').click()
    await expect(title(page)).toBeVisible()
    await expect(subtitle(page)).toHaveText(PARENT_TODAY.tasks(1))
    await expect(badge(page)).toHaveCount(0)
  })
})
