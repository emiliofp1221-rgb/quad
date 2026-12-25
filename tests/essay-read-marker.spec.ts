/**
 * Item #256: opening an essay saves that you viewed it.
 *
 * On main the essay_reads request was built but never sent, so feedback stayed
 * new forever. Sending it brings a second risk: the page reloads its own fresh
 * marker, which would empty "Unread" while the person is still reading.
 *
 * Backend: a stateful fake (no database). Rows live in the test and
 * essay_reads writes really change them. The realtime socket is faked too: it
 * accepts joins, and `db.changed(table, row)` sends the live event that makes
 * the page reload. Who may write a marker is proved in
 * essay-read-marker-db.spec.ts, not here.
 */
import { test, expect, type Page, type Route, type WebSocketRoute } from '@playwright/test'
import { FEEDBACK_COPY } from '../src/lib/feedback-copy'

const ME = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const OTHER_WS = '00000000-0000-4000-8000-0000000000bb'
const ESSAY_ID = '00000000-0000-4000-8000-0000000000e1'
const DRAFT_ID = '00000000-0000-4000-8000-0000000000d1'
const EMAIL = 'essay-read-marker@quadtest.dev'
const NOW = '2026-01-01T00:00:00+00:00'
const TITLE = 'Marker essay'

/** Timestamps the way the database returns them. */
const pg = (ms: number) => new Date(ms).toISOString().replace('Z', '+00:00')
const minsAgo = (n: number) => pg(Date.now() - n * 60_000)

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600
const ACCESS_TOKEN = [
  b64url({ alg: 'HS256', typ: 'JWT' }),
  b64url({ sub: ME, email: EMAIL, role: 'authenticated', aud: 'authenticated', exp }),
  'sig',
].join('.')
const user = {
  id: ME, aud: 'authenticated', role: 'authenticated', email: EMAIL,
  app_metadata: { provider: 'email' }, user_metadata: { name: 'Mia Marker' }, identities: [], created_at: NOW,
}

type Marker = { essay_id: string; user_id: string; workspace_id: string; last_viewed_at: string }
type Row = Record<string, unknown>

let nextId = 0
const comment = (author_id: string, body: string, created_at: string): Row => ({
  id: `00000000-0000-4000-8002-${String(++nextId).padStart(12, '0')}`,
  workspace_id: WS_ID, entity_type: 'essay', entity_id: ESSAY_ID, draft_id: DRAFT_ID, author_id, body,
  kind: 'comment', anchor: null, suggestion: null, tag: null, status: 'open', parent_id: null,
  visibility: 'shared', created_at,
})

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

type Setup = {
  /** Who I am in the essay's workspace. */
  as?: 'owner' | 'advisor'
  comments?: Row[]
  reads?: Marker[]
  /** The workspace the essay belongs to, when it isn't the one on screen. */
  essayWs?: string
}

async function setup(page: Page, { as = 'owner', comments = [], reads = [], essayWs = WS_ID }: Setup = {}) {
  const db = {
    comments,
    reads,
    /** Every essay_reads write the page sent, in order. */
    writes: [] as Marker[],
    /** How often the page has read the markers: one per data load. */
    loads: 0,
    failWrites: false as false | 'refused' | 'offline',
    failReads: false,
    sockets: [] as Array<{ ws: WebSocketRoute; topic: string }>,
    /** Sends the live event for a change, as the database would. */
    changed(table: string, row: Row) {
      for (const { ws, topic } of db.sockets)
        ws.send(JSON.stringify([null, null, topic, 'postgres_changes', {
          ids: [1],
          data: { type: 'UPDATE', schema: 'public', table, commit_timestamp: pg(Date.now()), columns: [], record: row, old_record: {}, errors: null },
        }]))
    },
    /** A live event, then the reload it causes. */
    async reload(table: string, row: Row) {
      const before = db.loads
      db.changed(table, row)
      await expect.poll(() => db.loads).toBeGreaterThan(before)
      await page.waitForTimeout(400) // let the answer render and any write it causes go out
    },
  }
  const owner = as === 'owner' ? ME : OTHER
  const person = (id: string) => ({
    id, name: id === ME ? 'Mia Marker' : 'Omar Other', email: id === ME ? EMAIL : 'other@quadtest.dev',
    role_hint: id === owner ? 'student' : 'counselor', onboarded: true, created_at: NOW,
  })
  const membership = (id: string) => ({
    workspace_id: WS_ID, user_id: id, role: id === owner ? 'owner' : 'advisor', perms: {}, title: null, created_at: NOW,
    profile: person(id),
    workspace: { id: WS_ID, name: 'Marker Workspace', owner_id: owner, grad_year: 2027, home_state: 'CA', created_at: NOW },
  })
  const essay = {
    id: ESSAY_ID, workspace_id: essayWs, title: TITLE, prompt: '', word_limit: 350, kind: 'supplement',
    list_school_id: null, status: 'drafting', content: 'some words', last_edited_by: null, last_edited_at: null,
    active_draft_id: DRAFT_ID, on_deck_at: null, due_date: null, activity_entry_id: null, activity_section: null,
    uc_piq_number: null, created_at: NOW, updated_at: NOW,
  }
  const draft = {
    id: DRAFT_ID, essay_id: ESSAY_ID, workspace_id: essayWs, draft_number: 1, title: null, content: 'some words',
    status: 'drafting', frozen: false, created_at: NOW, updated_at: NOW,
  }

  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, { access_token: ACCESS_TOKEN, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user })
    if (url.includes('/user')) return json(route, user)
    return json(route, {})
  })
  await page.route('**/rest/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const table = url.pathname.replace('/rest/v1/', '')
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    const answer = (rows: unknown[]) => json(route, one ? (rows[0] ?? null) : rows, 200, { 'content-range': '*/0' })
    if (table === 'rpc/age_confirmed') return json(route, true)
    // First open of a version: this page's copy of the document wins.
    if (table === 'rpc/init_version_doc') return json(route, { won: true })
    if (table === 'essay_reads' && req.method() === 'POST') {
      const row = req.postDataJSON() as Marker
      db.writes.push(row)
      if (db.failWrites === 'offline') return route.abort('internetdisconnected')
      if (db.failWrites) return json(route, { message: 'refused', code: '42501' }, 403)
      const saved = { ...row, last_viewed_at: pg(Date.parse(row.last_viewed_at)) }
      db.reads = [...db.reads.filter((r) => r.user_id !== row.user_id || r.essay_id !== row.essay_id), saved]
      return route.fulfill({ status: 201, body: '' })
    }
    if (req.method() !== 'GET') return json(route, one ? null : [], 201)
    if (table === 'profiles') return answer([person(ME)])
    if (table === 'workspace_members') return answer(url.searchParams.has('user_id') ? [membership(ME)] : [membership(ME), membership(OTHER)])
    if (table === 'essays') return answer([essay])
    if (table === 'essay_drafts') return answer([draft])
    if (table === 'comments') return answer(db.comments)
    if (table === 'essay_reads') {
      db.loads++
      if (db.failReads) return json(route, { message: 'boom' }, 500)
      const uid = url.searchParams.get('user_id')?.replace('eq.', '')
      return answer(db.reads.filter((r) => !uid || r.user_id === uid))
    }
    return answer([])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, (ws) => {
    ws.onMessage((raw) => {
      if (typeof raw !== 'string') return
      const [joinRef, ref, topic, event, payload] = JSON.parse(raw)
      const asked = (payload?.config?.postgres_changes ?? []) as Row[]
      if (event === 'phx_join' && asked.length) db.sockets.push({ ws, topic })
      const response = event === 'phx_join' ? { postgres_changes: asked.map((f, i) => ({ id: i + 1, ...f })) } : {}
      ws.send(JSON.stringify([joinRef, ref, topic, 'phx_reply', { status: 'ok', response }]))
    })
    ws.onClose(() => { db.sockets = db.sockets.filter((s) => s.ws !== ws) })
  })
  // The tab's visibility, under the test's control. Survives a reload.
  await page.addInitScript(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => window.sessionStorage.getItem('test-visibility') ?? 'visible',
    })
  })

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  return db
}

const setVisible = (page: Page, state: 'visible' | 'hidden') =>
  page.evaluate((s) => {
    window.sessionStorage.setItem('test-visibility', s)
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)

const chip = (page: Page) =>
  page.getByRole('group', { name: 'Filter feedback' }).getByRole('button', { name: /^Unread/ })
const card = (page: Page, body: string) => page.locator('.note-card').filter({ hasText: body })
const tick = (page: Page, body: string) => card(page, body).getByLabel('Seen by student')

async function openEssay(page: Page, db: { sockets: unknown[] }) {
  await page.goto(`/app/essays/${ESSAY_ID}`)
  await expect(chip(page)).toBeVisible()
  await expect.poll(() => db.sockets.length).toBeGreaterThan(0)
  await page.waitForTimeout(400) // any write the open causes has gone out
}

const theirs = () => comment(OTHER, 'Lovely opening line', minsAgo(60))

test('done 1: opening an essay saves one marker, for this essay and the signed-in person', async ({ page }) => {
  const db = await setup(page, { comments: [theirs()] })
  const started = Date.now()
  await openEssay(page, db)
  expect(db.writes).toHaveLength(1)
  expect(db.writes[0]).toMatchObject({ essay_id: ESSAY_ID, user_id: ME, workspace_id: WS_ID })
  expect(Date.parse(db.writes[0].last_viewed_at)).toBeGreaterThanOrEqual(started)
})

test('done 1: an essay with no feedback saves a marker too', async ({ page }) => {
  const db = await setup(page)
  await openEssay(page, db)
  expect(db.writes).toHaveLength(1)
})

test('done 1: the marker carries the essay’s own workspace, not the one on screen', async ({ page }) => {
  // A marker's workspace can never be changed once saved, and the Essays list
  // looks it up by workspace, so a wrong one would be wrong for good.
  const db = await setup(page, { essayWs: OTHER_WS })
  await openEssay(page, db)
  expect(db.writes.map((w) => w.workspace_id)).toEqual([OTHER_WS])
})

test('done 2 and 6: unread feedback stays unread through a reload, which saves nothing more', async ({ page }) => {
  const db = await setup(page, { comments: [theirs()] })
  await openEssay(page, db)
  await expect(chip(page)).toHaveText(/\b1$/)
  await chip(page).click()
  await expect(card(page, 'Lovely opening line')).toBeVisible()

  // The marker's own live event, then an unrelated one.
  expect(db.reads).toHaveLength(1)
  await db.reload('essay_reads', db.reads[0])
  await db.reload('essay_versions', { workspace_id: WS_ID })

  // The reload really brought the new marker back: the tick reads it.
  await expect(tick(page, 'Lovely opening line')).toBeVisible()
  await expect(chip(page)).toHaveText(/\b1$/)
  await expect(card(page, 'Lovely opening line')).toBeVisible()
  expect(db.writes).toHaveLength(1)
})

test('done 3: next time the essay shows nothing unread, and the Essays list nothing new', async ({ page }) => {
  const db = await setup(page, { comments: [theirs()] })
  const row = page.locator('.row').filter({ has: page.getByRole('link', { name: TITLE }) })
  await page.goto('/app/essays')
  await expect(row).toContainText(FEEDBACK_COPY.listNew(1))

  await openEssay(page, db)
  await page.goto('/app/essays')
  await expect(row).toContainText(FEEDBACK_COPY.listWaiting(1))
  await expect(row).not.toContainText(FEEDBACK_COPY.listNew(1))

  await openEssay(page, db)
  await expect(card(page, 'Lovely opening line')).toBeVisible()
  await expect(chip(page)).not.toHaveText(/\d/)
  await chip(page).click()
  await expect(card(page, 'Lovely opening line')).toHaveCount(0)
})

test('done 4: feedback that arrives during a visit is unread for that visit, and is marked seen', async ({ page }) => {
  const old = theirs()
  const db = await setup(page, {
    comments: [old],
    reads: [{ essay_id: ESSAY_ID, user_id: ME, workspace_id: WS_ID, last_viewed_at: minsAgo(30) }],
  })
  await openEssay(page, db)
  await expect(chip(page)).not.toHaveText(/\d/)

  const fresh = comment(OTHER, 'Just arrived', pg(Date.now()))
  db.comments = [old, fresh]
  await db.reload('comments', fresh)
  await expect(chip(page)).toHaveText(/\b1$/)
  expect(db.writes).toHaveLength(2)
  expect(Date.parse(db.writes[1].last_viewed_at)).toBeGreaterThanOrEqual(Date.parse(fresh.created_at as string))

  // The marker just saved comes back, and the comment is still unread.
  await db.reload('essay_reads', db.reads[0])
  await expect(chip(page)).toHaveText(/\b1$/)
  await chip(page).click()
  await expect(card(page, 'Just arrived')).toBeVisible()
  await expect(card(page, 'Lovely opening line')).toHaveCount(0)
})

test('done 5: "Seen by student" follows the owner’s latest saved marker', async ({ page }) => {
  const mine = comment(ME, 'Try a shorter start', minsAgo(60))
  const ownerMarker = (last_viewed_at: string): Marker => ({ essay_id: ESSAY_ID, user_id: OTHER, workspace_id: WS_ID, last_viewed_at })
  const db = await setup(page, { as: 'advisor', comments: [mine], reads: [ownerMarker(minsAgo(90))] })
  await openEssay(page, db)
  await expect(card(page, 'Try a shorter start')).toBeVisible()
  await db.reload('essay_versions', { workspace_id: WS_ID })
  // My own marker is newer than the comment by now; only the owner's counts.
  expect(db.reads.some((r) => r.user_id === ME)).toBe(true)
  await expect(tick(page, 'Try a shorter start')).toHaveCount(0)

  const seen = ownerMarker(mine.created_at as string)
  db.reads = [...db.reads.filter((r) => r.user_id !== OTHER), seen]
  await db.reload('essay_reads', seen)
  await expect(tick(page, 'Try a shorter start')).toBeVisible()
  expect(db.writes.every((w) => w.user_id === ME)).toBe(true)
})

test('done 7: a hidden tab saves nothing, until it is looked at', async ({ page }) => {
  const old = theirs()
  const db = await setup(page, { comments: [old] })
  await setVisible(page, 'hidden')
  await openEssay(page, db)
  const fresh = comment(OTHER, 'Arrived while hidden', pg(Date.now()))
  db.comments = [old, fresh]
  await db.reload('comments', fresh)
  await setVisible(page, 'hidden')
  await page.waitForTimeout(300)
  expect(db.writes).toHaveLength(0)

  await setVisible(page, 'visible')
  await expect.poll(() => db.writes.length).toBe(1)
  expect(db.writes[0].user_id).toBe(ME)
  await expect(chip(page)).toHaveText(/\b2$/)
})

for (const how of ['refused', 'offline'] as const) {
  test(`done 7: a failed save (${how}) is quiet, and is tried again when the tab is next visible`, async ({ page }) => {
    const crashes: string[] = []
    page.on('pageerror', (e) => crashes.push(e.message))
    const db = await setup(page, { comments: [theirs()] })
    db.failWrites = how
    await openEssay(page, db)
    await expect.poll(() => db.writes.length).toBeGreaterThan(0)
    // Offline, the client may retry by itself; wait for it to settle.
    await page.waitForTimeout(300)
    expect(db.reads).toHaveLength(0)
    await expect(page.locator('.toast')).toHaveCount(0)
    await expect(card(page, 'Lovely opening line')).toBeVisible()
    await chip(page).click()
    await expect(chip(page)).toHaveAttribute('aria-pressed', 'true')

    db.failWrites = false
    await setVisible(page, 'hidden')
    await setVisible(page, 'visible')
    await expect.poll(() => db.reads.map((r) => r.user_id)).toEqual([ME])
    expect(crashes).toEqual([])
  })
}

test('markers that could not be read are not replaced: nothing is saved until they load', async ({ page }) => {
  // Otherwise the page would lose "as it stood when opened", and the next
  // reload would empty Unread before the feedback was read.
  const db = await setup(page, { comments: [theirs()] })
  db.failReads = true
  await openEssay(page, db)
  expect(db.writes).toHaveLength(0)

  db.failReads = false
  await db.reload('essay_versions', { workspace_id: WS_ID })
  expect(db.writes).toHaveLength(1)
  await db.reload('essay_reads', db.reads[0])
  await expect(chip(page)).toHaveText(/\b1$/)
})
