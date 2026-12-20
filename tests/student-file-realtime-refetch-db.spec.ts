/**
 * #124: canView / canComment / canEdit from useWorkspace() must keep their
 * identity across realtime events, so a page whose loader lists canView in its
 * deps reloads only when a table on its own useTableVersion list changes.
 *
 * Real local database and realtime. One student (owner) and two counselors
 * (advisors): COUNSELOR with default rights, READER with essays set to 'none'.
 * One school on the list. The student writes shared notes to raise realtime
 * events on a table the student file does not list.
 *
 * Identity is read from React itself: an init script installs a minimal
 * devtools hook that, after every commit, finds the WorkspaceContext provider
 * and logs its value when it changes. So "bump versions" and "bump me" are the
 * real app's own state changes, driven by real realtime events.
 *
 * - done 1: a notes event bumps `versions` and keeps canView/canComment/
 *   canEdit identical (===); a workspace_members change (new `me`) changes them.
 * - done 2: that notes event (notes is not on the file's version list, and no
 *   child of the file subscribes to it) fires none of the file's loader requests.
 * - done 4: the student's new dated event shows in the file's Up next without
 *   a reload (needs 'events' on the file's version list).
 * - done 5: READER never asks for essays or essay_drafts, before or after a
 *   realtime event that does reload the file.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)
test.describe.configure({ mode: 'serial' })

const stamp = Date.now()
const studentEmail = `rt-refetch-s-${stamp}@quadtest.dev`
const counselorEmail = `rt-refetch-c-${stamp}@quadtest.dev`
const readerEmail = `rt-refetch-r-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'
const STUDENT_NAME = `Rhea Refetch ${stamp}`
const WS_NAME = `Refetch ${stamp}`

/** Every table the student file's loader reads, fetchDatedItems included. */
const LOADER_TABLES = [
  'list_schools', 'requirements', 'tasks', 'events', 'scholarships', 'essays', 'essay_drafts', 'activity',
  'decisions',
]

let admin: SupabaseClient
let wsId = ''
let studentId = ''
let counselorId = ''
const userIds: string[] = []

test.beforeAll(async () => {
  test.setTimeout(120_000) // creating users can stall on the local auth server (bug #46)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const mk = async (email: string, name: string) => {
    const r = await admin.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { name, age_attested: true },
    })
    if (r.error) throw new Error(r.error.message)
    userIds.push(r.data.user!.id)
    return r.data.user!.id
  }
  studentId = await mk(studentEmail, STUDENT_NAME)
  counselorId = await mk(counselorEmail, 'Cora Counselor')
  const readerId = await mk(readerEmail, 'Ravi Reader')
  const must = <T,>(r: { data: T; error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message)
    return r.data
  }
  const ws = must(
    await admin.from('workspaces').insert({ name: WS_NAME, owner_id: studentId, grad_year: 2027 }).select().single(),
  ) as { id: string }
  wsId = ws.id
  must(
    await admin.from('workspace_members').insert([
      { workspace_id: wsId, user_id: studentId, role: 'owner', perms: {} },
      { workspace_id: wsId, user_id: counselorId, role: 'advisor', perms: {} },
      { workspace_id: wsId, user_id: readerId, role: 'advisor', perms: { essays: 'none' } },
    ]),
  )
  must(
    await admin.from('list_schools').insert({ workspace_id: wsId, name: `Refetch College ${stamp}` }).select().single(),
  )
})

test.afterAll(async () => {
  if (!admin) return
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

/* ---------- reading the context value from React ---------- */

type CtxSnap = { canView: unknown; canComment: unknown; canEdit: unknown; me: unknown; versions: Record<string, number> }

/** Installs a devtools hook that logs each new WorkspaceContext value. React
 *  (and react-refresh, which wraps an existing hook) call it after every commit. */
async function watchContext(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    const log: unknown[] = []
    w.__ctxLog = log
    let last: unknown = null
    const find = (root: { current: unknown }) => {
      const stack: unknown[] = [root.current]
      while (stack.length) {
        const f = stack.pop() as { memoizedProps?: { value?: Record<string, unknown> }; child?: unknown; sibling?: unknown } | null
        if (!f) continue
        const v = f.memoizedProps?.value
        if (v && typeof v === 'object' && typeof v.canView === 'function' && 'versions' in v) return v
        if (f.sibling) stack.push(f.sibling)
        if (f.child) stack.push(f.child)
      }
      return null
    }
    let id = 0
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      isDisabled: false,
      renderers: new Map(),
      inject() {
        return ++id
      },
      checkDCE() {},
      onScheduleFiberRoot() {},
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      onCommitFiberRoot(_id: number, root: { current: unknown }) {
        const v = find(root)
        if (v && v !== last) {
          last = v
          log.push(v)
        }
      },
    }
  })
}

/** Facts about the logged values from index `from` on, compared in the page. */
async function ctxSince(page: Page, from: number) {
  return page.evaluate((start) => {
    const log = (window as unknown as { __ctxLog: CtxSnap[] }).__ctxLog
    const tail = log.slice(start)
    const base = log[start - 1]
    const ids = (k: 'canView' | 'canComment' | 'canEdit') => new Set([base, ...tail].map((v) => v[k])).size
    return {
      length: log.length,
      notesVersion: log[log.length - 1]?.versions.notes ?? 0,
      meChanged: tail.some((v) => v.me !== base.me),
      canViewIds: ids('canView'),
      canCommentIds: ids('canComment'),
      canEditIds: ids('canEdit'),
    }
  }, from)
}

async function ctxLength(page: Page) {
  return page.evaluate(() => (window as unknown as { __ctxLog: unknown[] }).__ctxLog.length)
}

/* ---------- requests ---------- */

function recordLoaderGets(page: Page) {
  const seen: string[] = []
  page.on('request', (req) => {
    if (req.method() !== 'GET') return
    const { pathname } = new URL(req.url())
    const m = pathname.match(/^\/rest\/v1\/([a-z_]+)$/)
    if (m && LOADER_TABLES.includes(m[1])) seen.push(m[1])
  })
  return seen
}

async function openFile(page: Page, email: string, role: string) {
  await watchContext(page)
  const seen = recordLoaderGets(page)
  await login(page, { email, password: PASSWORD, role })
  await page.goto(`/app/students/${wsId}`)
  await expect(page.getByRole('heading', { level: 1, name: WS_NAME })).toBeVisible()
  await expect.poll(() => seen.includes('activity'), { message: 'the file loaded' }).toBe(true)
  // Let the realtime channel join and the first loads settle.
  await page.waitForTimeout(2500)
  return seen
}

let noteCount = 0
/** A realtime INSERT on notes (a shared note by the student, so the counselor's
 *  socket receives it): a workspace table NOT on the file's version list. */
async function touchNotes() {
  noteCount++
  const r = await admin.from('notes').insert({
    workspace_id: wsId,
    author_id: studentId,
    title: `Refetch note ${noteCount} ${stamp}`,
    shared: true,
  })
  if (r.error) throw new Error(r.error.message)
}

test('done 1 + 2: a notes event keeps canView/canComment/canEdit identical and fires no loader request', async ({ page }) => {
  const seen = await openFile(page, counselorEmail, 'counselor')
  const from = await ctxLength(page)
  expect(from, 'the hook saw the WorkspaceContext value').toBeGreaterThan(0)
  seen.length = 0

  await touchNotes()
  // The event really arrived: versions.notes went up in the context.
  await expect.poll(async () => (await ctxSince(page, from)).notesVersion, { timeout: 15_000 }).toBeGreaterThan(0)
  await page.waitForTimeout(1500)

  const after = await ctxSince(page, from)
  expect(after.length, 'versions bumped, so the context value changed').toBeGreaterThan(from)
  expect(after.meChanged, 'me did not change').toBe(false)
  expect(after.canViewIds, 'canView kept its identity').toBe(1)
  expect(after.canCommentIds, 'canComment kept its identity').toBe(1)
  expect(after.canEditIds, 'canEdit kept its identity').toBe(1)
  expect(seen, 'no loader request after an event on an unlisted table').toEqual([])
})

test('done 1: a new `me` (the counselor\'s membership changes) gives new permission functions', async ({ page }) => {
  await openFile(page, counselorEmail, 'counselor')
  const from = await ctxLength(page)
  const r = await admin
    .from('workspace_members')
    .update({ perms: { notes: 'edit' } })
    .eq('workspace_id', wsId)
    .eq('user_id', counselorId)
  if (r.error) throw new Error(r.error.message)
  await expect.poll(async () => (await ctxSince(page, from)).meChanged, { timeout: 15_000 }).toBe(true)
  const after = await ctxSince(page, from)
  expect(after.canViewIds).toBeGreaterThan(1)
  expect(after.canCommentIds).toBeGreaterThan(1)
  expect(after.canEditIds).toBeGreaterThan(1)
})

test('done 4: the student adds a dated event and it shows in the file\'s Up next without a reload', async ({ page }) => {
  await openFile(page, counselorEmail, 'counselor')
  const title = `Campus tour ${stamp}`
  const upNext = page.locator('.next-row').filter({ hasText: title })
  await expect(upNext).toHaveCount(0)
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
  const r = await admin
    .from('events')
    .insert({ workspace_id: wsId, title, date: tomorrow, kind: 'visit', created_by: studentId })
  if (r.error) throw new Error(r.error.message)
  await expect(upNext).toHaveCount(1, { timeout: 15_000 })
})

test('done 5: with essays set to none, the file never asks for essays or essay_drafts, before or after an event', async ({ page }) => {
  const seen = await openFile(page, readerEmail, 'reader')
  expect(seen.filter((t) => t === 'essays' || t === 'essay_drafts'), 'first load').toEqual([])
  seen.length = 0

  // An event on a listed table, so the file really reloads.
  const r = await admin.from('tasks').insert({ workspace_id: wsId, title: `Ask for transcript ${stamp}` })
  if (r.error) throw new Error(r.error.message)
  await expect.poll(() => seen.includes('tasks'), { timeout: 15_000, message: 'the file reloaded' }).toBe(true)
  await touchNotes()
  await page.waitForTimeout(2000)
  expect(seen.filter((t) => t === 'essays' || t === 'essay_drafts'), 'after realtime events').toEqual([])
})
