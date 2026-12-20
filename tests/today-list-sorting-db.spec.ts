/**
 * Work item #165 against the real backend (local Supabase).
 *
 * Maya (class of 2027) has Northeastern, Michigan and UC Davis submitted and
 * BU still applying, none with a reach/target/safety category. Today used to
 * say "4 listed · 4 unsorted" and "Sort the list" even after she committed.
 *
 * (a) no commitment: only BU needs sorting → "4 listed · 1 unsorted", the
 *     "Sort the list" action is there.
 * (b) Michigan committed (committed = t, read through Today's own decisions
 *     fetch, now selecting `committed`): "4 listed", no sort action, no
 *     "unsorted"/"sorting"/"list is sorted" anywhere on Today.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })
const ENV = process.env

test.skip(!ENV.SUPABASE_SERVICE_ROLE_KEY, 'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)')
test.describe.configure({ mode: 'serial' })

let admin: SupabaseClient
const stamp = Date.now()
const PASSWORD = 'quadtest123'
const email = `t165-student-${stamp}@quadtest.dev`
let wsId = ''
let userId = ''
let michiganId = ''

test.beforeAll(async () => {
  test.setTimeout(180_000)
  admin = createClient(ENV.VITE_SUPABASE_URL!, ENV.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const { data: u, error: uErr } = await admin.auth.admin.createUser({
    email, password: PASSWORD, email_confirm: true, user_metadata: { name: 'Maya Chen', age_attested: true },
  })
  if (uErr) throw new Error(uErr.message)
  userId = u.user!.id
  await admin.from('profiles').update({ onboarded: true }).eq('id', userId)
  const { data: ws, error: wsErr } = await admin
    .from('workspaces').insert({ name: "Maya Chen's College App", owner_id: userId, grad_year: 2027 }).select().single()
  if (wsErr) throw new Error(wsErr.message)
  wsId = ws.id
  const mem = await admin.from('workspace_members').insert({ workspace_id: wsId, user_id: userId, role: 'owner', perms: {} })
  if (mem.error) throw new Error(mem.error.message)
  const { data: ls, error: lsErr } = await admin.from('list_schools').insert([
    { workspace_id: wsId, name: 'Northeastern University', position: 0, round: 'ea', app_status: 'submitted' },
    { workspace_id: wsId, name: 'University of Michigan', position: 1, round: 'ea', app_status: 'submitted' },
    { workspace_id: wsId, name: 'University of California, Davis', position: 2, round: 'rd', app_status: 'submitted' },
    { workspace_id: wsId, name: 'Boston University', position: 3, round: 'rd', round_date: '2027-01-04', app_status: 'applying' },
  ]).select('id, name, category')
  if (lsErr) throw new Error(lsErr.message)
  // Seed check: nothing is categorised.
  expect(ls!.every((r) => r.category === null)).toBe(true)
  michiganId = ls!.find((r) => r.name === 'University of Michigan')!.id
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  if (wsId) await admin.from('workspaces').delete().eq('id', wsId)
  if (userId) await admin.auth.admin.deleteUser(userId).catch(() => {})
})

async function openToday(page: Page) {
  await login(page, { email, password: PASSWORD, role: 'student' })
  await page.goto('/app')
  const fact = page.locator('.brief-index a', { has: page.locator('.mod', { hasText: /^Schools$/ }) }).locator('.fact')
  await expect(fact).toBeVisible({ timeout: 30_000 })
  return fact
}

test('(a) no commitment: only BU needs sorting', async ({ page }) => {
  test.setTimeout(120_000)
  const d = await admin.from('decisions').delete().eq('workspace_id', wsId)
  if (d.error) throw new Error(d.error.message)
  const fact = await openToday(page)
  await expect(fact).toHaveText('4 listed · 1 unsorted')
  await expect(page.getByRole('link', { name: 'Sort the list' })).toHaveCount(1)
})

test('(b) Michigan committed: no sorting talk on Today', async ({ page }) => {
  test.setTimeout(120_000)
  const d = await admin.from('decisions')
    .upsert({ workspace_id: wsId, list_school_id: michiganId, outcome: 'accepted', committed: true })
  if (d.error) throw new Error(d.error.message)
  let decisionsSelect = ''
  page.on('request', (r) => {
    const u = new URL(r.url())
    if (u.pathname === '/rest/v1/decisions' && r.method() === 'GET') decisionsSelect = u.searchParams.get('select') ?? ''
  })
  const fact = await openToday(page)
  await expect(fact).toHaveText('4 listed')
  expect(decisionsSelect).toContain('committed')
  await expect(page.getByRole('link', { name: 'Sort the list' })).toHaveCount(0)
  await expect(page.locator('main')).not.toContainText(/unsorted|sorting|list is sorted/)
})
