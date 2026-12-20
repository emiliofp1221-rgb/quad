/**
 * #137 slice 1, through the real API: caseload_upcoming() pages with
 * .range(), and readAllPages() gets every row past the 1,000-row cap.
 *
 * Real local database. A student owns a workspace with 1,005 open
 * requirements due in the window (plus one done one that must not count);
 * Mr Ortiz advises it. Signed in as Ortiz with the anon key:
 *   - one plain call stops at the API's row cap (so paging is needed);
 *   - readAllPages() over .range() returns all 1,005, each once, in date order;
 *   - a second counselor who does not advise the student gets zero rows;
 *   - anon (signed out) is refused.
 * The membership and permission rules themselves are proven in
 * tests/db/caseload-upcoming.sql.
 */
import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readAllPages, UPCOMING_PAGE_SIZE, type CaseloadUpcomingRow } from '../src/lib/caseload-signals'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)
test.describe.configure({ mode: 'serial' })

const stamp = Date.now()
const PASSWORD = 'quadtest123'
const N = UPCOMING_PAGE_SIZE + 5
const URL_ = process.env.VITE_SUPABASE_URL!
const ANON = process.env.VITE_SUPABASE_ANON_KEY!

let admin: SupabaseClient
const userIds: string[] = []
const ids = { student: '', ortiz: '', other: '', ws: '' }
const emails = { ortiz: `upc-c-${stamp}@quadtest.dev`, other: `upc-o-${stamp}@quadtest.dev` }

const must = <T,>(r: { data: T; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message)
  return r.data
}
const isoDay = (plus: number) => {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + plus)
  return d.toISOString().slice(0, 10)
}
async function signedIn(email: string) {
  const c = createClient(URL_, ANON, { auth: { persistSession: false } })
  must(await c.auth.signInWithPassword({ email, password: PASSWORD }))
  return c
}

test.beforeAll(async () => {
  test.setTimeout(120_000) // creating users can stall on the local auth server (bug #46)
  admin = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const mk = async (email: string, name: string) => {
    const r = await admin.auth.admin.createUser({
      email, password: PASSWORD, email_confirm: true, user_metadata: { name, age_attested: true },
    })
    if (r.error) throw new Error(r.error.message)
    userIds.push(r.data.user!.id)
    return r.data.user!.id
  }
  ids.student = await mk(`upc-s-${stamp}@quadtest.dev`, `Ben Park ${stamp}`)
  ids.ortiz = await mk(emails.ortiz, 'Mr Ortiz')
  ids.other = await mk(emails.other, 'Ms Kim')
  ids.ws = (must(await admin.from('workspaces').insert({ name: `Ben ${stamp}`, owner_id: ids.student, grad_year: 2027 }).select().single()) as { id: string }).id
  must(await admin.from('workspace_members').upsert([
    { workspace_id: ids.ws, user_id: ids.student, role: 'owner', perms: {} },
    { workspace_id: ids.ws, user_id: ids.ortiz, role: 'advisor', perms: {} },
  ], { onConflict: 'workspace_id,user_id' }))
  const school = (must(await admin.from('list_schools').insert({
    workspace_id: ids.ws, name: 'Tufts University', round: 'ed2', round_date: isoDay(13), app_status: 'submitted',
  }).select().single()) as { id: string }).id
  const reqs = Array.from({ length: N }, (_, i) => ({
    workspace_id: ids.ws, list_school_id: school, title: `Req ${String(i).padStart(4, '0')}`,
    status: 'todo', due_date: isoDay(1 + (i % 13)),
  }))
  reqs.push({ workspace_id: ids.ws, list_school_id: school, title: 'Done req', status: 'done', due_date: isoDay(2) })
  must(await admin.from('requirements').insert(reqs))
})

test.afterAll(async () => {
  if (ids.ws) await admin.from('workspaces').delete().eq('id', ids.ws)
  for (const id of userIds) await admin.auth.admin.deleteUser(id)
})

test('one plain call stops at the API row cap', async () => {
  const c = await signedIn(emails.ortiz)
  const { data, error } = await c.rpc('caseload_upcoming', { p_days: 14 })
  expect(error).toBeNull()
  expect((data as unknown[]).length).toBe(UPCOMING_PAGE_SIZE)
})

test('readAllPages over .range() returns every item once, in date order', async () => {
  const c = await signedIn(emails.ortiz)
  const rows = await readAllPages<CaseloadUpcomingRow>((from, to) =>
    c.rpc('caseload_upcoming', { p_days: 14 }).range(from, to))
  expect(rows.length).toBe(N)
  expect(new Set(rows.map((r) => r.title)).size).toBe(N)
  expect(rows.every((r) => r.workspace_id === ids.ws && r.kind === 'requirement' && !r.considering)).toBe(true)
  expect(rows.some((r) => r.title === 'Done req' || r.title === 'Tufts University deadline')).toBe(false)
  const dues = rows.map((r) => r.due)
  expect(dues).toEqual([...dues].sort())
})

test('a counselor who does not advise the student gets zero rows', async () => {
  const c = await signedIn(emails.other)
  const { data, error } = await c.rpc('caseload_upcoming', { p_days: 14 })
  expect(error).toBeNull()
  expect(data).toEqual([])
})

test('signed out (anon) is refused', async () => {
  const c = createClient(URL_, ANON, { auth: { persistSession: false } })
  const { data, error } = await c.rpc('caseload_upcoming', { p_days: 14 })
  expect(data).toBeNull()
  expect(error).not.toBeNull()
})
