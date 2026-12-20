/**
 * #129: counselor Today shows which students have written to you.
 *
 * Real local database (the count is a security invoker function under RLS).
 * Mr Ortiz advises Ana and Ben. Ana's family group holds 5 messages between Ana
 * and her parent, and Ben's family group one from Ben: neither ever counts.
 * The masthead is on Ana throughout.
 *
 * - (b) no DM from any student: the "Unread messages" section is not rendered,
 *   and the roster's Message links keep their plain names;
 * - (a) Ben sends Ortiz 1 DM: the section shows a row for Ben (and none for
 *   Ana), linking to Ben's Messages; the roster's Message link for Ben shows
 *   the count in its name; the counts come from ONE request;
 * - (c) open Ben's row, then his DM, then go back to Today by the nav: Ben's
 *   row and the whole section are gone. Landing on Messages alone (the family
 *   group opens by default) does not clear it.
 *
 * Words are asserted through CHAT_COPY, never literally.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { CHAT_COPY } from '../src/lib/chat-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)
test.describe.configure({ mode: 'serial' })

const stamp = Date.now()
const PASSWORD = 'quadtest123'
const ortizEmail = `unread-c-${stamp}@quadtest.dev`
const ANA = `Ana Reyes ${stamp}`
const BEN = `Ben Ito ${stamp}`

let admin: SupabaseClient
const userIds: string[] = []
const ids = { ana: '', ben: '', ortiz: '', parent: '', anaWs: '', benWs: '', benDm: '' }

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
  ids.ana = await mk(`unread-a-${stamp}@quadtest.dev`, ANA)
  ids.ben = await mk(`unread-b-${stamp}@quadtest.dev`, BEN)
  ids.ortiz = await mk(ortizEmail, 'Mr Ortiz')
  ids.parent = await mk(`unread-p-${stamp}@quadtest.dev`, 'Pat Reyes')

  const ws = async (name: string, owner: string) =>
    (must(await admin.from('workspaces').insert({ name, owner_id: owner, grad_year: 2027 }).select().single()) as { id: string }).id
  ids.anaWs = await ws(`Ana ${stamp}`, ids.ana)
  ids.benWs = await ws(`Ben ${stamp}`, ids.ben)
  must(
    await admin.from('workspace_members').upsert([
      { workspace_id: ids.anaWs, user_id: ids.ana, role: 'owner', perms: {} },
      { workspace_id: ids.anaWs, user_id: ids.ortiz, role: 'advisor', perms: {} },
      { workspace_id: ids.anaWs, user_id: ids.parent, role: 'supporter', perms: {} },
      { workspace_id: ids.benWs, user_id: ids.ben, role: 'owner', perms: {} },
      { workspace_id: ids.benWs, user_id: ids.ortiz, role: 'advisor', perms: {} },
    ], { onConflict: 'workspace_id,user_id' }),
  )

  // Family-group chatter that must never count: 5 between Ana and her parent,
  // 1 from Ben in his own group.
  const group = async (wsId: string) =>
    (must(await admin.from('conversations').insert({ workspace_id: wsId, kind: 'group' }).select().single()) as { id: string }).id
  const anaGroup = await group(ids.anaWs)
  const benGroup = await group(ids.benWs)
  const t0 = Date.now() - 3_600_000
  must(
    await admin.from('chat_messages').insert([
      ...[0, 1, 2, 3, 4].map((i) => ({
        conversation_id: anaGroup, workspace_id: ids.anaWs,
        author_id: i % 2 ? ids.parent : ids.ana, body: `family ${i}`,
        created_at: new Date(t0 + i * 1000).toISOString(),
      })),
      { conversation_id: benGroup, workspace_id: ids.benWs, author_id: ids.ben, body: 'group hello', created_at: new Date(t0).toISOString() },
    ]),
  )

  // Ben's direct thread with Ortiz, empty for now (case b).
  const dmKey = [ids.ben, ids.ortiz].sort().join(':')
  ids.benDm = (must(
    await admin.from('conversations').insert({ workspace_id: ids.benWs, kind: 'direct', dm_key: dmKey }).select().single(),
  ) as { id: string }).id
  must(
    await admin.from('conversation_participants').insert([
      { conversation_id: ids.benDm, workspace_id: ids.benWs, user_id: ids.ben },
      { conversation_id: ids.benDm, workspace_id: ids.benWs, user_id: ids.ortiz },
    ]),
  )
})

test.afterAll(async () => {
  if (!admin) return
  for (const w of [ids.anaWs, ids.benWs]) if (w) await admin.from('workspaces').delete().eq('id', w)
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

const section = (page: Page) => page.getByRole('region', { name: CHAT_COPY.unreadHeading })
const rosterMessage = (page: Page, name: string) => page.locator('table').getByRole('link', { name, exact: true })

/** Sign in as Ortiz with the masthead on Ana and open Today. Counts, from the
    final load only, the requests for the unread counts and for the caseload:
    Today loads the counts in ONE call each time it loads the caseload, never
    one call per student. */
async function openToday(page: Page) {
  const calls = { unread: 0, caseload: 0 }
  await login(page, { email: ortizEmail, password: PASSWORD, role: 'counselor' })
  await page.evaluate((ws) => localStorage.setItem('quad:ws', ws), ids.anaWs)
  page.on('request', (r) => {
    if (r.url().includes('/rest/v1/rpc/student_unread_dm_counts')) calls.unread++
    if (r.url().includes('/rest/v1/rpc/caseload_summary')) calls.caseload++
  })
  await page.goto('/app')
  await expect(page.locator('main .cboard h1')).toBeVisible({ timeout: 30_000 })
  // The roster is drawn, so the counts have loaded (Today waits for both).
  await expect(rosterMessage(page, CHAT_COPY.message(ANA))).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('quad:ws')), 'masthead on Ana').toBe(ids.anaWs)
  return calls
}

test('(b) no DM from any student: no section, plain roster names', async ({ page }) => {
  const calls = await openToday(page)
  await expect(section(page)).toHaveCount(0)
  await expect(page.getByRole('heading', { name: CHAT_COPY.unreadHeading })).toHaveCount(0)
  await expect(rosterMessage(page, CHAT_COPY.message(BEN))).toBeVisible()
  expect(calls.unread, 'counts are fetched').toBeGreaterThan(0)
  expect(calls.unread, 'one counts request per caseload load, not one per student').toBe(calls.caseload)
})

test('(a) Ben writes to Ortiz while the masthead is on Ana: Ben’s row, never Ana’s', async ({ page }) => {
  must(
    await admin.from('chat_messages').insert({
      conversation_id: ids.benDm, workspace_id: ids.benWs, author_id: ids.ben, body: 'Can you read my essay?',
    }),
  )
  const calls = await openToday(page)
  const sec = section(page)
  await expect(sec).toBeVisible()
  await expect(sec.getByRole('heading', { level: 2 })).toContainText(CHAT_COPY.unreadStudents(1))
  const rows = sec.getByRole('link')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText(BEN)
  await expect(rows.first()).toContainText(CHAT_COPY.unreadRow(1))
  await expect(rows.first()).toHaveAttribute('href', `/app/students/${ids.benWs}/chat`)
  await expect(sec).not.toContainText(ANA)
  // The roster's Message link says it too; Ana's stays plain.
  const benLink = rosterMessage(page, CHAT_COPY.messageUnread(BEN, 1))
  await expect(benLink).toBeVisible()
  await expect(benLink).toHaveAttribute('data-tip', CHAT_COPY.messageUnread(BEN, 1))
  await expect(benLink.locator('.msg-count')).toHaveText('1')
  await expect(rosterMessage(page, CHAT_COPY.message(ANA))).toBeVisible()
  // Review #873: when the Student cell is tight (a phone, a long name), the
  // icon beside the count must keep the size of a plain Message icon. The
  // seeded names are short, so narrow Ben's cell line to force the squeeze.
  const iconWidth = (name: string) =>
    rosterMessage(page, name).locator('svg').evaluate((s) => s.getBoundingClientRect().width)
  const plain = await iconWidth(CHAT_COPY.message(ANA))
  await page.setViewportSize({ width: 375, height: 800 })
  await benLink.evaluate((a) => { (a.parentElement as HTMLElement).style.width = '60px' })
  await expect.poll(() => iconWidth(CHAT_COPY.messageUnread(BEN, 1)), 'count icon in a tight cell').toBe(plain)
  expect(calls.unread, 'counts are fetched').toBeGreaterThan(0)
  expect(calls.unread, 'one counts request per caseload load, not one per student').toBe(calls.caseload)
})

test('(c) opening Ben’s DM and going back to Today clears his row and the section', async ({ page }) => {
  await openToday(page)
  await section(page).getByRole('link').first().click()
  await expect(page).toHaveURL(new RegExp(`/app/students/${ids.benWs}/chat`))
  await page.locator('button.chat-convo').first().waitFor()

  // Landing on Messages (the family group opens by default) does not clear it.
  await page.getByRole('link', { name: 'Today', exact: true }).click()
  await expect(page.locator('main .cboard h1')).toBeVisible({ timeout: 30_000 })
  await expect(section(page).getByRole('link')).toHaveCount(1)

  // Now open Ben's DM itself, wait for the read marker, and go back by the nav.
  await section(page).getByRole('link').first().click()
  const dm = page.locator('button.chat-convo').filter({ hasText: BEN })
  await expect(dm).toBeVisible({ timeout: 15_000 })
  const marked = page.waitForResponse(
    (r) => r.url().includes('/rest/v1/chat_reads') && r.request().method() === 'POST' && r.ok(),
  )
  await dm.click()
  await marked
  await page.getByRole('link', { name: 'Today', exact: true }).click()
  await expect(page.locator('main .cboard h1')).toBeVisible({ timeout: 30_000 })
  await expect(rosterMessage(page, CHAT_COPY.message(BEN))).toBeVisible()
  await expect(section(page)).toHaveCount(0)
})
