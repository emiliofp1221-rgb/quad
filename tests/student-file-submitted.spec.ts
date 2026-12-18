/**
 * Work item #118: the "Where they are" card on a counselor's student file counts
 * a school as submitted when its app_status is 'submitted' OR 'decided' — the
 * same rule as the roster's "Schools in" numerator (caseload_summary, sch CTE).
 *
 * Invariant: for any mix of considering/applying/submitted/decided, the file's
 * count equals the roster's. The roster's rule is read from the newest
 * migration that defines it, so the two can't drift silently.
 *
 * Signed-in counselor stub (pattern from activity-actor.spec.ts); no backend.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import type { AppStatus } from '../src/lib/types'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const NOW = new Date().toISOString()
const WS_KEY = 'quad:ws'
const ME = '11111111-1111-4111-8111-111111111111'
const OWNER = '22222222-2222-4222-8222-000000000001'
const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'

const ALL: AppStatus[] = ['considering', 'applying', 'submitted', 'decided']

/** The statuses the roster counts as "in", read from the newest caseload_summary migration. */
function rosterInStatuses(): Set<string> {
  const dir = resolve(root, 'supabase/migrations')
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
  const re = /count\(\*\) filter \(where s\.app_status in \(([^)]*)\)\)::int as submitted/
  for (const f of files.reverse()) {
    const m = readFileSync(resolve(dir, f), 'utf8').match(re)
    if (m) return new Set([...m[1].matchAll(/'([a-z]+)'/g)].map((x) => x[1]))
  }
  throw new Error('caseload_summary submitted filter not found')
}

const rosterCount = (statuses: AppStatus[]) => {
  const inSet = rosterInStatuses()
  return statuses.filter((s) => inSet.has(s)).length
}

test.describe('countApplicationsIn', () => {
  test('matches the roster rule for every mix of up to three schools', async () => {
    const mod = (await import('../src/lib/app-status')) as Record<string, unknown>
    const count = mod.countApplicationsIn as ((s: Array<{ app_status: AppStatus }>) => number) | undefined
    expect(typeof count).toBe('function')
    const mixes: AppStatus[][] = [[]]
    for (let n = 0; n < 3; n++) {
      for (const m of [...mixes]) for (const s of ALL) mixes.push([...m, s])
    }
    for (const mix of mixes) {
      expect(count!(mix.map((app_status) => ({ app_status }))), mix.join(',')).toBe(rosterCount(mix))
    }
    expect(rosterCount(['decided'])).toBe(1)
  })

  test('StudentDetailPage counts with that helper', () => {
    const src = readFileSync(resolve(root, 'src/app/students/StudentDetailPage.tsx'), 'utf8')
    expect(src).toMatch(/submitted:\s*countApplicationsIn\(schools\)/)
  })
})

let seq = 0
const school = (name: string, app_status: AppStatus) => ({
  id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(++seq).padStart(12, '0')}`,
  workspace_id: WS, school_id: null, name, app_status, position: seq, created_at: NOW,
})

async function openFile(page: Page, schools: unknown[]) {
  const user = {
    id: ME, aud: 'authenticated', role: 'authenticated', email: 'someone@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: ME, name: 'Luis Ortiz', email: user.email, role_hint: 'counselor', onboarded: true, created_at: NOW }
  const workspace = { id: WS, name: "Ana Reyes's College App", owner_id: OWNER, grad_year: 2027, home_state: null, created_at: NOW }
  const me = { workspace_id: WS, user_id: ME, role: 'advisor', perms: {}, title: null, created_at: NOW }
  const members = [
    { ...me, profile },
    { workspace_id: WS, user_id: OWNER, role: 'owner', perms: {}, title: null, created_at: NOW,
      profile: { id: OWNER, name: 'Ana Reyes', email: null, role_hint: null, onboarded: true, created_at: NOW } },
  ]
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(
    ([key, value, wsKey, w]) => {
      localStorage.setItem(key, value)
      localStorage.setItem(wsKey, w)
    },
    [STORAGE_KEY, JSON.stringify(session), WS_KEY, WS] as const,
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
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      const table = path.slice('/rest/v1/'.length)
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') rows = url.searchParams.has('user_id') ? [{ ...me, workspace }] : members
      else if (table === 'list_schools') rows = schools
      if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
        if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    return json(route, 404, {})
  })
  await page.setViewportSize({ width: 1360, height: 900 })
  await page.goto(`/app/students/${WS}`)
  const card = page.locator('.card', { has: page.getByRole('heading', { name: 'Where they are' }) })
  await expect(card).toBeVisible()
  // The line names the list size; wait until the schools have loaded into it.
  const line = card.locator('p', { hasText: `${schools.length} school` })
  await expect(line).toBeVisible()
  return (await line.textContent()) ?? ''
}

const submittedPart = (text: string) => text.match(/(\d+) submitted/)?.[1] ?? null

test.describe('Where they are on the student file', () => {
  test('Ana (deferred, accepted, submitted, applying) reads 3 submitted, as the roster does', async ({ page }) => {
    const statuses: AppStatus[] = ['decided', 'decided', 'submitted', 'applying']
    const text = await openFile(page, [
      school('Boston University', statuses[0]),
      school('Tulane University', statuses[1]),
      school('UC Davis', statuses[2]),
      school('USC', statuses[3]),
    ])
    expect(text).toContain('4 schools')
    expect(submittedPart(text)).toBe(String(rosterCount(statuses)))
    expect(submittedPart(text)).toBe('3')
  })

  test('Ben, whose only applied school is now decided, still reads 1 submitted', async ({ page }) => {
    const text = await openFile(page, [school('Rice University', 'decided'), school('Baylor University', 'considering')])
    expect(submittedPart(text)).toBe('1')
  })

  test('no submitted or decided school: no submitted part (unchanged)', async ({ page }) => {
    const text = await openFile(page, [school('Emory University', 'applying'), school('Tufts University', 'considering')])
    expect(text).toContain('2 schools')
    expect(submittedPart(text)).toBeNull()
    expect(text).not.toMatch(/submitted/)
  })
})
