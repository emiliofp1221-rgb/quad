/**
 * Work item #110: each Recent activity row on a student's file names who did
 * it. The viewer's own rows read ACTIVITY_ACTOR_COPY.you; another member's read
 * their profile name; a null actor, someone who isn't a member of THIS
 * workspace, or a blank name read ACTIVITY_ACTOR_COPY.unknown. Compressed runs
 * from groupActivityFeed get the same prefix.
 *
 * Invariant: names come only from members whose workspace_id is the route's
 * workspace. No path where a row shows a member of another workspace.
 *
 * Signed-in counselor stub (page.route, pattern from student-chat-link.spec.ts);
 * no backend. Asserts ACTIVITY_ACTOR_COPY, never literal copy.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { ACTIVITY_ACTOR_COPY, activityActorLabel } from '../src/lib/activity-actor'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const NOW = new Date().toISOString()
const WS_KEY = 'quad:ws'

const ME = '11111111-1111-4111-8111-111111111111'
const CARA_ID = '22222222-2222-4222-8222-000000000001'
const PARENT_ID = '22222222-2222-4222-8222-000000000002'
const BLANK_ID = '22222222-2222-4222-8222-000000000003'
const UNA_ID = '22222222-2222-4222-8222-000000000004'
const GONE_ID = '22222222-2222-4222-8222-000000000009'
const CARA_WS = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'
const UNA_WS = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'

const NAMES = { me: 'Luis Ortiz', cara: 'Cara Diaz', parent: 'Pat Diaz', una: 'Una Reyes' }

const member = (ws: string, id: string, role: string, name: string) => ({
  workspace_id: ws, user_id: id, role, perms: {}, title: null, created_at: NOW,
  profile: { id, name, email: null, role_hint: null, onboarded: true, created_at: NOW },
})
const MEMBERS: Record<string, ReturnType<typeof member>[]> = {
  [CARA_WS]: [
    member(CARA_WS, ME, 'advisor', NAMES.me),
    member(CARA_WS, CARA_ID, 'owner', NAMES.cara),
    member(CARA_WS, PARENT_ID, 'supporter', NAMES.parent),
    member(CARA_WS, BLANK_ID, 'supporter', '   '),
  ],
  [UNA_WS]: [
    member(UNA_WS, ME, 'advisor', NAMES.me),
    member(UNA_WS, UNA_ID, 'owner', NAMES.una),
  ],
}

const at = (minsAgo: number) => new Date(Date.now() - minsAgo * 60_000).toISOString()
let seq = 0
const row = (ws: string, actor: string | null, verb: string, summary: string, minsAgo: number) => ({
  id: `dddddddd-dddd-4ddd-8ddd-${String(++seq).padStart(12, '0')}`,
  workspace_id: ws, actor_id: actor, verb, entity_type: null, entity_id: null, summary, meta: {},
  created_at: at(minsAgo),
})
/* Newest first, as the query returns them. Expected prefix alongside. */
const CARA_FEED: Array<[ReturnType<typeof row>, string]> = [
  [row(CARA_WS, ME, 'task_added', 'added the task "Submit the UT Austin application"', 1), ACTIVITY_ACTOR_COPY.you],
  [row(CARA_WS, CARA_ID, 'essay_added', 'added the essay "Why UT"', 2), NAMES.cara],
  [row(CARA_WS, PARENT_ID, 'commented', 'left a comment', 3), NAMES.parent],
  [row(CARA_WS, null, 'school_added', 'added Rice University', 4), ACTIVITY_ACTOR_COPY.unknown],
  [row(CARA_WS, GONE_ID, 'school_added', 'added Baylor University', 5), ACTIVITY_ACTOR_COPY.unknown],
  [row(CARA_WS, BLANK_ID, 'school_added', 'added Tulane University', 6), ACTIVITY_ACTOR_COPY.unknown],
  // A member of another workspace this counselor advises: not one of Cara's people.
  [row(CARA_WS, UNA_ID, 'school_added', 'added Emory University', 7), ACTIVITY_ACTOR_COPY.unknown],
]
/* Three brag sheets by Cara in a row: groupActivityFeed compresses them. */
const BRAG = [8, 9, 10].map((m) => row(CARA_WS, CARA_ID, 'brag_submitted', 'completed a brag sheet', m))
const FEEDS: Record<string, unknown[]> = {
  [CARA_WS]: [...CARA_FEED.map(([r]) => r), ...BRAG],
  [UNA_WS]: [row(UNA_WS, UNA_ID, 'essay_added', 'added the essay "Why Emory"', 1)],
}

async function setup(page: Page, current: string) {
  const user = {
    id: ME, aud: 'authenticated', role: 'authenticated', email: 'someone@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: ME, name: NAMES.me, email: user.email, role_hint: 'counselor', onboarded: true, created_at: NOW }
  const ws = (id: string, name: string, owner: string) => ({ id, name, owner_id: owner, grad_year: 2027, home_state: null, created_at: NOW })
  const memberships = [
    { ...MEMBERS[CARA_WS][0], profile: undefined, workspace: ws(CARA_WS, "Cara Diaz's College App", CARA_ID) },
    { ...MEMBERS[UNA_WS][0], profile: undefined, workspace: ws(UNA_WS, "Una Reyes's College App", UNA_ID) },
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
    [STORAGE_KEY, JSON.stringify(session), WS_KEY, current] as const,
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
      const wsParam = (url.searchParams.get('workspace_id') ?? '').replace(/^eq\./, '')
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') rows = url.searchParams.has('user_id') ? memberships : (MEMBERS[wsParam] ?? [])
      else if (table === 'activity') rows = FEEDS[wsParam] ?? []
      if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
        if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    return json(route, 404, {})
  })
}

const feedRows = (page: Page) => page.locator('.dash-feed .feed-row')

test.describe('activityActorLabel', () => {
  const members = MEMBERS[CARA_WS]
  test('self reads "you", a member reads their trimmed name', () => {
    expect(activityActorLabel(ME, ME, members, CARA_WS)).toBe(ACTIVITY_ACTOR_COPY.you)
    expect(activityActorLabel(CARA_ID, ME, members, CARA_WS)).toBe(NAMES.cara)
    const padded = [member(CARA_WS, PARENT_ID, 'supporter', `  ${NAMES.parent} `)]
    expect(activityActorLabel(PARENT_ID, ME, padded, CARA_WS)).toBe(NAMES.parent)
  })
  test('null, unknown, blank name and no viewer fall back', () => {
    expect(activityActorLabel(null, ME, members, CARA_WS)).toBe(ACTIVITY_ACTOR_COPY.unknown)
    expect(activityActorLabel(GONE_ID, ME, members, CARA_WS)).toBe(ACTIVITY_ACTOR_COPY.unknown)
    expect(activityActorLabel(BLANK_ID, ME, members, CARA_WS)).toBe(ACTIVITY_ACTOR_COPY.unknown)
    expect(activityActorLabel(null, null, members, CARA_WS)).toBe(ACTIVITY_ACTOR_COPY.unknown)
  })
  test('invariant: a member of another workspace never names a row', () => {
    // `members` can still hold the previous workspace's people for a moment.
    const stale = [...MEMBERS[UNA_WS], ...members]
    expect(activityActorLabel(UNA_ID, ME, stale, CARA_WS)).toBe(ACTIVITY_ACTOR_COPY.unknown)
    expect(activityActorLabel(UNA_ID, ME, MEMBERS[UNA_WS], CARA_WS)).toBe(ACTIVITY_ACTOR_COPY.unknown)
    expect(activityActorLabel(CARA_ID, ME, MEMBERS[UNA_WS], CARA_WS)).toBe(ACTIVITY_ACTOR_COPY.unknown)
    expect(activityActorLabel(CARA_ID, ME, members, undefined)).toBe(ACTIVITY_ACTOR_COPY.unknown)
  })
  test('the copy constants are one non-blank word each', () => {
    for (const w of Object.values(ACTIVITY_ACTOR_COPY)) expect(w).toMatch(/^\S+$/)
  })
})

test.describe('rec_submitted summary (words #722)', () => {
  // The actor is whoever marked it, so the summary must start with a verb,
  // not the recommender's name ("You Ms. Lee submitted …" had two subjects).
  test('starts with a lowercase verb and still names the recommender', async () => {
    const mod = await import('../src/lib/activity-actor')
    const fn = (mod as Record<string, unknown>).recSubmittedSummary as ((n: string) => string) | undefined
    expect(typeof fn).toBe('function')
    const s = fn!('Ms. Lee')
    expect(s).toMatch(/^[a-z]/)
    expect(s.startsWith('Ms. Lee')).toBe(false)
    expect(s).toContain('Ms. Lee')
  })
  test('MaterialsPage logs rec_submitted with that helper', () => {
    const src = readFileSync(resolve(root, 'src/app/MaterialsPage.tsx'), 'utf8')
    const call = src.slice(src.indexOf("verb: 'rec_submitted'"), src.indexOf("verb: 'rec_submitted'") + 200)
    expect(call).toMatch(/summary:\s*recSubmittedSummary\(rec\.name\)/)
  })
})

test.describe('Recent activity on a student file', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1360, height: 900 })
  })

  test('every row starts with its actor in <strong>, then a space, then the summary', async ({ page }) => {
    await setup(page, CARA_WS)
    await page.goto(`/app/students/${CARA_WS}`)
    const rows = feedRows(page)
    await expect(rows).toHaveCount(CARA_FEED.length + 1)
    for (const [i, [r, who]] of CARA_FEED.entries()) {
      const p = rows.nth(i).locator('p')
      await expect(p.locator('strong')).toHaveText(who)
      const text = await p.evaluate((el) => el.firstChild?.textContent ?? '')
      expect(text).toBe(who)
      expect(await p.textContent()).toMatch(new RegExp(`^${who.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} ${r.summary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
    }
    // The compressed run: Cara's three brag sheets in one row, named.
    const last = rows.nth(CARA_FEED.length).locator('p')
    await expect(last.locator('strong')).toHaveText(NAMES.cara)
    expect(await last.textContent()).toMatch(new RegExp(`^${NAMES.cara} completed 3 `))
    // No row starts with a bare verb or a leading space.
    for (const p of await page.locator('.dash-feed .feed-row p').all()) {
      expect(await p.textContent()).toMatch(/^\S/)
      await expect(p.locator('strong')).toHaveCount(1)
    }
  })

  test('from one student to another: rows never name the earlier student\'s people', async ({ page }) => {
    await setup(page, UNA_WS)
    await page.goto(`/app/students/${UNA_WS}`)
    await expect(feedRows(page).first().locator('strong')).toHaveText(NAMES.una)
    // Client-side navigation keeps the context (and its members) alive.
    await page.evaluate((path) => {
      window.history.pushState({}, '', path)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }, `/app/students/${CARA_WS}`)
    await expect(feedRows(page)).toHaveCount(CARA_FEED.length + 1)
    const emory = feedRows(page).filter({ hasText: 'Emory University' })
    await expect(emory.locator('strong')).toHaveText(ACTIVITY_ACTOR_COPY.unknown)
    await expect(page.locator('.dash-feed strong', { hasText: NAMES.una })).toHaveCount(0)
  })
})
