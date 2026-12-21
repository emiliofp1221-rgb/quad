/**
 * #190: a link that names one student opens the direct thread with that
 * student, never the family group.
 *
 * Real local database (open_direct_conversation, RLS on conversations and the
 * read marker). Mr Ortiz advises Priya (her workspace also has her parent) and
 * Jordan. Priya has sent Ortiz one direct message; Jordan has no direct thread
 * with Ortiz yet.
 *
 * - C1: Today's unread row for Priya opens her direct thread: selected row,
 *   header and composer name her, her message is shown; the family group is
 *   never selected on the way (no read marker for it); a reload keeps it;
 *   the group can still be picked from the list afterwards; back on Today
 *   her unread row is gone (the visit marked the thread read).
 * - C2: Jordan's door (student page Message button) creates the direct thread
 *   through the get-or-create RPC; following it twice leaves exactly one
 *   direct conversation for the pair.
 * - Invariant 3 fallbacks: ?with= a non-member, ?with= the viewer, and an RPC
 *   error all land on the team chat (the error with a toast), and send nothing.
 * - C3: plain /app/chat still opens the team chat.
 *
 * Words come from CHAT_COPY or the seeded names, never literal copy.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { CHAT_COPY } from '../src/lib/chat-copy'
import { studentChatPath } from '../src/lib/caseload-signals'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)
test.describe.configure({ mode: 'serial' })

const stamp = Date.now()
const PASSWORD = 'quadtest123'
const ortizEmail = `door-c-${stamp}@quadtest.dev`
const PRIYA = `Priya Shah ${stamp}`
const JORDAN = `Jordan Reyes ${stamp}`
const PRIYA_SAYS = `Can you look at my list? ${stamp}`

let admin: SupabaseClient
const userIds: string[] = []
const ids = { priya: '', jordan: '', ortiz: '', parent: '', priyaWs: '', jordanWs: '', priyaDm: '', priyaGroup: '' }

const must = <T,>(r: { data: T; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message)
  return r.data
}

test.beforeAll(async () => {
  test.setTimeout(120_000) // creating users can stall on the local auth server (bug #46)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const mk = async (email: string, name: string) => {
    const r = await admin.auth.admin.createUser({
      email, password: PASSWORD, email_confirm: true, user_metadata: { name, age_attested: true },
    })
    if (r.error) throw new Error(r.error.message)
    userIds.push(r.data.user!.id)
    return r.data.user!.id
  }
  ids.priya = await mk(`door-p-${stamp}@quadtest.dev`, PRIYA)
  ids.jordan = await mk(`door-j-${stamp}@quadtest.dev`, JORDAN)
  ids.ortiz = await mk(ortizEmail, 'Mr Ortiz')
  ids.parent = await mk(`door-f-${stamp}@quadtest.dev`, 'Pat Shah')

  const ws = async (name: string, owner: string) =>
    (must(await admin.from('workspaces').insert({ name, owner_id: owner, grad_year: 2027 }).select().single()) as { id: string }).id
  ids.priyaWs = await ws(`Priya ${stamp}`, ids.priya)
  ids.jordanWs = await ws(`Jordan ${stamp}`, ids.jordan)
  must(
    await admin.from('workspace_members').upsert([
      { workspace_id: ids.priyaWs, user_id: ids.priya, role: 'owner', perms: {} },
      { workspace_id: ids.priyaWs, user_id: ids.ortiz, role: 'advisor', perms: {} },
      { workspace_id: ids.priyaWs, user_id: ids.parent, role: 'supporter', perms: {} },
      { workspace_id: ids.jordanWs, user_id: ids.jordan, role: 'owner', perms: {} },
      { workspace_id: ids.jordanWs, user_id: ids.ortiz, role: 'advisor', perms: {} },
    ], { onConflict: 'workspace_id,user_id' }),
  )

  ids.priyaGroup = (must(
    await admin.from('conversations').insert({ workspace_id: ids.priyaWs, kind: 'group' }).select().single(),
  ) as { id: string }).id
  ids.priyaDm = (must(
    await admin.from('conversations')
      .insert({ workspace_id: ids.priyaWs, kind: 'direct', dm_key: [ids.priya, ids.ortiz].sort().join(':') })
      .select().single(),
  ) as { id: string }).id
  must(
    await admin.from('conversation_participants').insert([
      { conversation_id: ids.priyaDm, workspace_id: ids.priyaWs, user_id: ids.priya },
      { conversation_id: ids.priyaDm, workspace_id: ids.priyaWs, user_id: ids.ortiz },
    ]),
  )
  must(
    await admin.from('chat_messages').insert([
      { conversation_id: ids.priyaDm, workspace_id: ids.priyaWs, author_id: ids.priya, body: PRIYA_SAYS },
      // The family group has a message too, so selecting it (even for a
      // moment) would post a read marker for it.
      { conversation_id: ids.priyaGroup, workspace_id: ids.priyaWs, author_id: ids.parent, body: `family ${stamp}` },
    ]),
  )
})

test.afterAll(async () => {
  if (!admin) return
  for (const w of [ids.priyaWs, ids.jordanWs]) if (w) await admin.from('workspaces').delete().eq('id', w)
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

const unreadSection = (page: Page) => page.getByRole('region', { name: CHAT_COPY.unreadHeading })
const selected = (page: Page) => page.locator('button.chat-convo.active')
const composer = (page: Page) => page.locator('.chat-composer textarea, .chat-composer input').first()

async function signIn(page: Page) {
  await login(page, { email: ortizEmail, password: PASSWORD, role: 'counselor' })
  // The masthead starts on Jordan, so Priya's door must switch workspaces.
  await page.evaluate((ws) => localStorage.setItem('quad:ws', ws), ids.jordanWs)
}

/** The selected thread is the direct one with `name`: its list row, the
    header and the composer all name the student (full name: the group is
    titled by first name only, so it can never match). */
async function expectDirectWith(page: Page, name: string) {
  await expect(selected(page)).toHaveCount(1, { timeout: 15_000 })
  await expect(selected(page)).toContainText(name)
  await expect(page.locator('.chat-thread-head')).toContainText(name)
  await expect(composer(page)).toHaveAttribute('placeholder', new RegExp(name))
}

async function expectGroup(page: Page) {
  await expect(selected(page)).toHaveCount(1, { timeout: 15_000 })
  // The group row sits above the "Direct messages" section and shows the Users icon avatar.
  await expect(selected(page).locator('.chat-thread-avatar.group')).toHaveCount(1)
}

/** Every conversation whose thread the page loads (ChatPage fetches the
    selected thread's messages by conversation_id). Collected from now on. */
function threadsOpened(page: Page) {
  const seen: string[] = []
  page.on('request', (r) => {
    if (r.method() !== 'GET' || !r.url().includes('/rest/v1/chat_messages')) return
    const c = new URL(r.url()).searchParams.get('conversation_id')
    if (c?.startsWith('eq.')) seen.push(c.slice(3))
  })
  return seen
}

/** Which of these conversations are the workspace's group (service role). */
async function groupsAmong(convIds: string[]) {
  if (convIds.length === 0) return []
  const rows = must(await admin.from('conversations').select('id, kind').in('id', [...new Set(convIds)])) as { id: string; kind: string }[]
  return rows.filter((r) => r.kind === 'group').map((r) => r.id)
}

async function directCount(a: string, b: string, ws: string) {
  const rows = must(
    await admin.from('conversations').select('id').eq('workspace_id', ws).eq('kind', 'direct').eq('dm_key', [a, b].sort().join(':')),
  ) as unknown[]
  return rows.length
}

async function messageCount(ws: string) {
  const r = await admin.from('chat_messages').select('id', { count: 'exact', head: true }).eq('workspace_id', ws)
  if (r.error) throw new Error(r.error.message)
  return r.count ?? 0
}

test('C1: Today unread row opens Priya’s direct thread; reload keeps it; the group stays reachable; the row clears', async ({ page }) => {
  await signIn(page)
  await page.goto('/app')
  const row = unreadSection(page).getByRole('link').filter({ hasText: PRIYA })
  await expect(row).toBeVisible({ timeout: 30_000 })
  await expect(row).toHaveAttribute('href', studentChatPath(ids.priyaWs))

  // Every conversation this visit marks read: the group must never be one of
  // them before the counselor picks it (it is never selected on the way).
  const readsFor: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/rest/v1/chat_reads') && r.method() === 'POST') {
      const body = r.postDataJSON() as { conversation_id?: string } | { conversation_id?: string }[]
      for (const b of Array.isArray(body) ? body : [body]) if (b?.conversation_id) readsFor.push(b.conversation_id)
    }
  })
  const marked = page.waitForResponse(
    (r) => r.url().includes('/rest/v1/chat_reads') && r.request().method() === 'POST' && r.ok(),
  )
  const opened = threadsOpened(page)
  await row.click()
  await expect(page).toHaveURL(new RegExp(`/app/chat\\?with=${ids.priya}$`))
  await expectDirectWith(page, PRIYA)
  await expect(page.locator('.chat-scroll')).toContainText(PRIYA_SAYS)
  await marked

  await page.reload()
  await expectDirectWith(page, PRIYA)
  await page.waitForTimeout(500)
  expect(readsFor, 'only the direct thread was marked read').toContain(ids.priyaDm)
  expect(readsFor, 'the family group was never marked read on the way').not.toContain(ids.priyaGroup)
  expect(await groupsAmong(opened), 'the family group was never selected on the way').toEqual([])

  // Picking the group from the list still works (the param is spent).
  await page.locator('button.chat-convo').filter({ has: page.locator('.chat-thread-avatar.group') }).click()
  await expectGroup(page)
  await page.waitForTimeout(500)
  await expectGroup(page)

  await page.getByRole('link', { name: 'Today', exact: true }).click()
  await expect(page.locator('main .cboard h1')).toBeVisible({ timeout: 30_000 })
  await expect(unreadSection(page)).toHaveCount(0)
})

test('C2: Jordan’s door creates one direct thread through get-or-create, also when followed twice', async ({ page }) => {
  expect(await directCount(ids.jordan, ids.ortiz, ids.jordanWs), 'seed: no DM yet').toBe(0)
  await signIn(page)
  const opened = threadsOpened(page)
  for (let i = 0; i < 2; i++) {
    await page.goto(`/app/students/${ids.jordanWs}`)
    const btn = page.locator('.detail-actions').getByRole('link', { name: CHAT_COPY.message('Jordan'), exact: true })
    await expect(btn).toHaveAttribute('href', studentChatPath(ids.jordanWs))
    await btn.click()
    await expect(page).toHaveURL(new RegExp(`/app/chat\\?with=${ids.jordan}$`))
    await expectDirectWith(page, JORDAN)
  }
  expect(await directCount(ids.jordan, ids.ortiz, ids.jordanWs)).toBe(1)
  // While the get-or-create call was in flight the group was not selected.
  expect(opened.length, 'threads were loaded').toBeGreaterThan(0)
  expect(await groupsAmong(opened), 'the group was never selected on the way').toEqual([])
  expect(await messageCount(ids.jordanWs), 'nothing was sent').toBe(0)
})

test('fallbacks: a non-member, the viewer, or an RPC error open the team chat and send nothing', async ({ page }) => {
  const before = await messageCount(ids.priyaWs)
  await signIn(page)
  await page.evaluate((ws) => localStorage.setItem('quad:ws', ws), ids.priyaWs)

  // Jordan is not a member of Priya's workspace.
  await page.goto(`/app/chat?with=${ids.jordan}`)
  await expectGroup(page)
  // The viewer themselves.
  await page.goto(`/app/chat?with=${ids.ortiz}`)
  await expectGroup(page)

  // The parent is a member with no DM: make the RPC fail.
  let rpcCalls = 0
  await page.route('**/rest/v1/rpc/open_direct_conversation', (r) => {
    rpcCalls++
    return r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'boom' }) })
  })
  await page.goto(`/app/chat?with=${ids.parent}`)
  await expect(page.locator('.toast.is-error')).toHaveCount(1, { timeout: 15_000 })
  await expectGroup(page)
  expect(rpcCalls).toBeGreaterThan(0)

  expect(await directCount(ids.parent, ids.ortiz, ids.priyaWs)).toBe(0)
  expect(await messageCount(ids.priyaWs), 'nothing was sent').toBe(before)
})

test('C3: plain /app/chat opens the team chat even with a direct thread there', async ({ page }) => {
  await signIn(page)
  await page.evaluate((ws) => localStorage.setItem('quad:ws', ws), ids.priyaWs)
  await page.goto('/app/chat')
  await expectGroup(page)
  await page.waitForTimeout(500)
  await expectGroup(page)
})
