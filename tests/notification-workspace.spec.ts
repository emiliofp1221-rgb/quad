/**
 * Work item #100: clicking a bell notification opens it in the notification's
 * own workspace, not whatever workspace happens to be current.
 *
 * Done statements covered:
 *  1. On Ana's workspace, Ben's chat notification lands on /app/chat with the
 *     masthead on Ben and Ben's message on screen.
 *  2. On Cara's workspace, Ana's essay notification opens the essay with the
 *     masthead on Ana, and "← Essays" lists Ana's essays, not Cara's.
 *  3. A notification for the current workspace, or with no workspace, navigates
 *     as before: no switch, no page reload.
 *  4. Invariant: no path where a click makes the current workspace one the user
 *     is not a member of. A non-member workspace_id leaves the workspace alone
 *     and lands on /app, also after a reload.
 *  5. The link stays confined by safeNextPath.
 *
 * Signed-in stub (pattern from student-chat-link.spec.ts); no backend.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111111'
const NOW = new Date().toISOString()
const WS_KEY = 'quad:ws'

const STUDENTS = [
  { name: 'Ana Reyes', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001' },
  { name: 'Ben Cho', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002' },
  { name: 'Cara Diaz', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003' },
]
const [ANA, BEN, CARA] = STUDENTS
/** A real-looking workspace this counselor is not (or no longer) a member of. */
const STRANGER_WS = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000009'
const ownerId = (k: number) => `22222222-2222-4222-8222-00000000000${k}`
const wsName = (s: (typeof STUDENTS)[number]) => `${s.name}'s College App`
const groupId = (ws: string) => `dddddddd-dddd-4ddd-8ddd-${ws.slice(-12)}`

const BEN_MESSAGE = 'Can we move our Thursday check-in to Friday afternoon?'
const essayOf = (s: (typeof STUDENTS)[number], k: number) => ({
  id: `eeeeeeee-eeee-4eee-8eee-00000000000${k}`,
  workspace_id: s.ws,
  title: `${s.name.split(' ')[0]} personal statement`,
  prompt: '', kind: 'personal', word_limit: 650, content: 'Draft text.', status: 'drafting',
  school_id: null, active_draft_id: null, activity_entry_id: null, uc_piq_number: null,
  due_date: null, created_at: NOW, updated_at: NOW,
})
const ESSAYS = STUDENTS.map((s, k) => essayOf(s, k + 1))
const [ANA_ESSAY, , CARA_ESSAY] = ESSAYS

type Note = { id: string; workspace_id: string | null; title: string; link: string | null }
const note = (k: number, workspace_id: string | null, link: string | null, title = `Notification ${k}`) =>
  ({ id: `ffffffff-ffff-4fff-8fff-00000000000${k}`, workspace_id, title, link })

async function setup(page: Page, opts: { current: string; notes: Note[] }) {
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'someone@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Luis Ortiz', email: user.email, role_hint: 'counselor', onboarded: true, created_at: NOW }
  const workspaceOf = (s: (typeof STUDENTS)[number]) => ({
    id: s.ws, name: wsName(s), owner_id: ownerId(STUDENTS.indexOf(s)), grad_year: 2027, home_state: null, created_at: NOW,
  })
  const mineIn = (ws: string) => ({ workspace_id: ws, user_id: USER_ID, role: 'advisor', perms: {}, title: null, created_at: NOW })
  const memberships = STUDENTS.map((s) => ({ ...mineIn(s.ws), workspace: workspaceOf(s) }))
  const studentProfile = (k: number) =>
    ({ id: ownerId(k), name: STUDENTS[k].name, email: null, role_hint: 'student', onboarded: true, created_at: NOW })
  const membersOf = (ws: string) => {
    const k = STUDENTS.findIndex((s) => s.ws === ws)
    if (k < 0) return []
    return [
      { ...mineIn(ws), profile },
      { workspace_id: ws, user_id: ownerId(k), role: 'owner', perms: {}, title: null, created_at: NOW, profile: studentProfile(k) },
    ]
  }
  const notifications = opts.notes.map((n, i) => ({
    ...n, user_id: USER_ID, actor_id: null, kind: 'chat', body: null, read: false,
    created_at: new Date(Date.now() - i * 60_000).toISOString(),
  }))
  const messages = [{
    id: '00000000-0000-4000-8000-000000000101', conversation_id: groupId(BEN.ws), workspace_id: BEN.ws,
    author_id: ownerId(1), body: BEN_MESSAGE, created_at: NOW,
  }]
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(
    ([key, value, wsKey, ws]) => {
      // Only on the first load: a reload must show what the app stored.
      if (sessionStorage.getItem('zz-seeded')) return
      sessionStorage.setItem('zz-seeded', '1')
      localStorage.setItem(key, value)
      localStorage.setItem(wsKey, ws)
    },
    [STORAGE_KEY, JSON.stringify(session), WS_KEY, opts.current] as const,
  )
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
    if (path === '/rest/v1/rpc/open_group_conversation') {
      const ws = (req.postDataJSON() as { ws?: string } | null)?.ws ?? ''
      return json(route, 200, groupId(ws))
    }
    if (path === '/rest/v1/rpc/caseload_summary' || path === '/rest/v1/rpc/review_queue') return json(route, 200, [])
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, null)
    if (path.startsWith('/rest/v1/')) {
      const table = path.slice('/rest/v1/'.length)
      if (method === 'PATCH' && table === 'notifications') {
        const id = eq(url, 'id')
        for (const n of notifications) if (!id || n.id === id) n.read = true
        return route.fulfill({ status: 204, body: '' })
      }
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      let rows: unknown[] = []
      if (table === 'profiles') {
        const id = eq(url, 'id')
        rows = [profile, ...STUDENTS.map((_, k) => studentProfile(k))].filter((p) => !id || p.id === id)
      }
      else if (table === 'workspace_members') {
        rows = url.searchParams.has('user_id') ? memberships : membersOf(eq(url, 'workspace_id') ?? '')
      } else if (table === 'notifications') rows = notifications
      else if (table === 'conversations') {
        const ws = eq(url, 'workspace_id')
        rows = ws ? [{ id: groupId(ws), workspace_id: ws, kind: 'group', pair_key: null, created_at: NOW }] : []
      } else if (table === 'chat_messages') {
        const conv = eq(url, 'conversation_id')
        const ws = eq(url, 'workspace_id')
        rows = messages.filter((m) => (!conv || m.conversation_id === conv) && (!ws || m.workspace_id === ws))
      } else if (table === 'essays') {
        const id = eq(url, 'id')
        const ws = eq(url, 'workspace_id')
        rows = ESSAYS.filter((e) => (!id || e.id === id) && (!ws || e.workspace_id === ws))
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
    return json(route, 404, {})
  })
  return { notifications }
}

const masthead = (page: Page) => page.getByRole('button', { name: 'Switch workspace' })
const storedWs = (page: Page) => page.evaluate((k) => localStorage.getItem(k), WS_KEY)
const bell = (page: Page) => page.getByRole('button', { name: /^Notifications/ })

async function clickNote(page: Page, title: string) {
  await bell(page).click()
  await page.locator('.notif-panel').getByRole('button', { name: title }).click()
}

/** Plants a marker that a full page load would wipe. */
async function markPage(page: Page) {
  await page.evaluate(() => ((window as unknown as { zzMarker: number }).zzMarker = 1))
}
const stillSamePage = (page: Page) => page.evaluate(() => (window as unknown as { zzMarker?: number }).zzMarker === 1)

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 900 })
})

test("1: Ben's chat notification, clicked on Ana's workspace, opens Ben's chat", async ({ page }) => {
  const title = 'Ben Cho posted in Ben’s team'
  const { notifications } = await setup(page, { current: ANA.ws, notes: [note(1, BEN.ws, '/app/chat', title)] })
  await page.goto('/app/schools')
  await expect(masthead(page)).toContainText(wsName(ANA))

  await clickNote(page, title)
  await expect(page).toHaveURL(/\/app\/chat$/)
  await expect(masthead(page)).toContainText(wsName(BEN))
  await expect(page.getByText(BEN_MESSAGE).first()).toBeVisible()
  expect(await storedWs(page)).toBe(BEN.ws)
  expect(notifications[0].read).toBe(true)
})

test("2: Ana's essay notification, clicked on Cara's workspace, opens it on Ana and Essays lists Ana's", async ({ page }) => {
  const title = 'Ana Reyes asked you to read “Personal statement”'
  await setup(page, { current: CARA.ws, notes: [note(2, ANA.ws, `/app/essays/${ANA_ESSAY.id}`, title)] })
  await page.goto('/app/schools')
  await expect(masthead(page)).toContainText(wsName(CARA))

  await clickNote(page, title)
  await expect(page).toHaveURL(new RegExp(`/app/essays/${ANA_ESSAY.id}$`))
  await expect(masthead(page)).toContainText(wsName(ANA))
  // The workbench body needs a live Yjs doc a stub can't serve, so leave by the
  // Essays tab: "← Essays" (backTo) is the same workspace-less /app/essays path.
  await page.getByRole('navigation').getByRole('link', { name: 'Essays', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/essays$/)
  await expect(page.getByText(ANA_ESSAY.title).first()).toBeVisible()
  await expect(page.getByText(CARA_ESSAY.title)).toHaveCount(0)
})

for (const [label, ws] of [
  ['the current workspace', BEN.ws],
  ['no workspace (account-level)', null],
] as const) {
  test(`3: a notification for ${label} navigates as before, with no switch and no reload`, async ({ page }) => {
    // Current is NOT memberships[0], so a stray setWsId(null/garbage) would show.
    const title = 'Something for you'
    await setup(page, { current: BEN.ws, notes: [note(3, ws, '/app/chat', title)] })
    await page.goto('/app/schools')
    await expect(masthead(page)).toContainText(wsName(BEN))
    await markPage(page)
    const memberFetches: string[] = []
    page.on('request', (r) => {
      if (r.url().includes('/rest/v1/workspace_members') && r.url().includes('user_id')) memberFetches.push(r.url())
    })

    await clickNote(page, title)
    await expect(page).toHaveURL(/\/app\/chat$/)
    await expect(page.getByText(BEN_MESSAGE).first()).toBeVisible()
    await expect(masthead(page)).toContainText(wsName(BEN))
    expect(await storedWs(page)).toBe(BEN.ws)
    expect(await stillSamePage(page)).toBe(true)
    expect(memberFetches).toEqual([])
  })
}

test('4: a workspace the user is not a member of never becomes current; the user lands on /app', async ({ page }) => {
  const title = 'From a workspace I left'
  const { notifications } = await setup(page, { current: BEN.ws, notes: [note(4, STRANGER_WS, '/app/chat', title)] })
  await page.goto('/app/schools')
  await expect(masthead(page)).toContainText(wsName(BEN))

  await clickNote(page, title)
  await expect(page).toHaveURL(/\/app$/)
  await expect(masthead(page)).toContainText(wsName(BEN))
  expect(await storedWs(page)).toBe(BEN.ws)
  expect(notifications[0].read).toBe(true)

  await page.reload()
  await expect(masthead(page)).toContainText(wsName(BEN))
  expect(await storedWs(page)).toBe(BEN.ws)
})

test('5: the stored link stays confined by safeNextPath after a switch', async ({ page }) => {
  const title = 'A link that leaves the app'
  await setup(page, { current: ANA.ws, notes: [note(5, BEN.ws, '//evil.example/app/chat', title)] })
  await page.goto('/app/schools')
  await expect(masthead(page)).toContainText(wsName(ANA))
  const origin = new URL(page.url()).origin

  await clickNote(page, title)
  await expect(page).toHaveURL(`${origin}/app`)
  await expect(masthead(page)).toContainText(wsName(BEN))
})
