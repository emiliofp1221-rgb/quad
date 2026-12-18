/**
 * Work item #127: two facts in Today's "The rest of the desk" said untrue things.
 *
 * - Decisions counts recorded outcomes (accepted, deferred, waitlisted, denied,
 *   zero counts left out) instead of "quiet until spring" after a deferral.
 * - No outcome recorded: the quiet lines as before.
 * - Invariant: no path where Today shows outcome counts to someone who can't
 *   open Decisions. Without decisions view there is no decisions request at all.
 * - Planner: when every dated item is done it says nothing is left, not
 *   "zero things with a date". Open dated items keep the count.
 *
 * Signed-in stub (pattern: decisions-file-line.spec.ts). Asserts DESK_DECISIONS
 * and DESK_PLANNER, never literal copy. The live refresh wiring ('decisions' in
 * useTableVersion) is checked by loader-version-lists.spec.ts.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { DESK_DECISIONS, DESK_ORDER, countOutcomes, type Outcome } from '../src/app/decisions-copy'
import { DESK_PLANNER } from '../src/lib/brief-copy'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111127'
const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000127'
const NOW = new Date().toISOString()
// Long past, so no future round: the quiet line is "until spring".
const PAST = '2025-11-01'

type School = { id: string; name: string; round_date: string | null; app_status: string }
const NEU: School = { id: 'cccccccc-cccc-4ccc-8ccc-000000000127', name: 'Northeastern University', round_date: PAST, app_status: 'submitted' }
const TUFTS: School = { id: 'cccccccc-cccc-4ccc-8ccc-000000000128', name: 'Tufts University', round_date: PAST, app_status: 'submitted' }

type Seed = {
  schools: School[]
  outcomes?: Record<string, Outcome | null>
  perms?: Record<string, string>
}

async function setup(page: Page, seed: Seed) {
  const decisionGets: string[] = []
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'maya-127@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Maya Chen', email: user.email, role_hint: 'student', onboarded: true, created_at: NOW }
  const workspace = { id: WS, name: "Maya's College App", owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW }
  const me = { workspace_id: WS, user_id: USER_ID, role: 'owner', perms: seed.perms ?? {}, title: null, created_at: NOW }
  const schoolRows = seed.schools.map((s, i) => ({
    id: s.id, workspace_id: WS, catalog_id: null, name: s.name, city: null, state: null, category: null,
    position: i, round: 'EA', round_date: s.round_date, app_status: s.app_status, app_platform: null, created_at: NOW,
  }))
  const decisionRows = seed.schools
    .filter((s) => seed.outcomes && s.id in seed.outcomes)
    .map((s) => ({
      list_school_id: s.id, workspace_id: WS, outcome: seed.outcomes![s.id], decided_on: null,
      deposit_deadline: null, committed: false, notes: '', updated_at: NOW,
    }))
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(
    ([key, value, ws]) => {
      localStorage.setItem(key, value)
      localStorage.setItem('quad:ws', ws)
    },
    [STORAGE_KEY, JSON.stringify(session), WS] as const,
  )
  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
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
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, [])
    if (path.startsWith('/rest/v1/')) {
      const table = path.slice('/rest/v1/'.length)
      if (method !== 'GET' && method !== 'HEAD') return route.fulfill({ status: 204, body: '' })
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') {
        rows = url.searchParams.has('user_id') ? [{ ...me, workspace }] : [{ ...me, profile }]
      } else if (table === 'list_schools') rows = schoolRows
      else if (table === 'decisions') {
        decisionGets.push(url.search)
        rows = decisionRows
      }
      if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
        if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    return json(route, 404, {})
  })
  return { decisionGets }
}

/** The fact text of one row in "The rest of the desk". */
const fact = (page: Page, mod: string) =>
  page.locator('.brief-index-grid a', { has: page.locator('.mod', { hasText: new RegExp(`^${mod}$`) }) }).locator('.fact')

async function openToday(page: Page) {
  await page.goto('/app')
  await expect(fact(page, 'Decisions')).toBeVisible()
}

test.describe('#127 pure: desk copy', () => {
  test('DESK_ORDER is accepted, deferred, waitlisted, denied; zero counts left out', () => {
    expect(DESK_ORDER).toEqual(['accepted', 'deferred', 'waitlisted', 'denied'])
    expect(
      countOutcomes([{ outcome: 'denied' }, { outcome: 'deferred' }, { outcome: null }, { outcome: 'accepted' }], DESK_ORDER),
    ).toEqual([
      { outcome: 'accepted', n: 1 },
      { outcome: 'deferred', n: 1 },
      { outcome: 'denied', n: 1 },
    ])
  })

  test('counted spells numbers and is never a quiet line', () => {
    const one = DESK_DECISIONS.counted([{ outcome: 'deferred', n: 1 }])
    expect(one).toMatch(/\bone\b/)
    expect(one).not.toMatch(/\d/)
    expect([DESK_DECISIONS.quietSoon, DESK_DECISIONS.quietSpring]).not.toContain(one)
  })
})

test.describe('#127 Today: the rest of the desk', () => {
  test('(1)+(5) one deferral, every dated item done: counted outcome, nothing left with a date', async ({ page }) => {
    const { decisionGets } = await setup(page, { schools: [NEU], outcomes: { [NEU.id]: 'deferred' } })
    await openToday(page)
    await expect(fact(page, 'Decisions')).toHaveText(DESK_DECISIONS.counted([{ outcome: 'deferred', n: 1 }]))
    await expect(fact(page, 'Planner')).toHaveText(DESK_PLANNER.noneLeft)
    expect(decisionGets.length).toBeGreaterThan(0)
  })

  test('(1) several outcomes: order accepted, deferred, waitlisted, denied', async ({ page }) => {
    await setup(page, { schools: [NEU, TUFTS], outcomes: { [NEU.id]: 'deferred', [TUFTS.id]: 'accepted' } })
    await openToday(page)
    await expect(fact(page, 'Decisions')).toHaveText(
      DESK_DECISIONS.counted([{ outcome: 'accepted', n: 1 }, { outcome: 'deferred', n: 1 }]),
    )
  })

  test('(2) no outcome recorded: the quiet line', async ({ page }) => {
    await setup(page, { schools: [NEU], outcomes: { [NEU.id]: null } })
    await openToday(page)
    await expect(fact(page, 'Decisions')).toHaveText(DESK_DECISIONS.quietSpring)
  })

  test('(3) no decisions view: no decisions request, and the quiet line', async ({ page }) => {
    const { decisionGets } = await setup(page, {
      schools: [NEU], outcomes: { [NEU.id]: 'deferred' }, perms: { decisions: 'none' },
    })
    await openToday(page)
    await expect(fact(page, 'Decisions')).toHaveText(DESK_DECISIONS.quietSpring)
    expect(decisionGets).toEqual([])
  })

  test('(5) an open dated item keeps the count', async ({ page }) => {
    await setup(page, { schools: [NEU, { ...TUFTS, app_status: 'applying' }] })
    await openToday(page)
    await expect(fact(page, 'Planner')).toHaveText(DESK_PLANNER.open(1))
  })
})
