/**
 * Work item #197 against the real backend (local Supabase).
 *
 * One student, one browser tab left open on Today. The commitment and its
 * to-dos change underneath it (service role, as another tab would), and the
 * Next up card follows without a page reload: commit, one to-do done, all
 * done, then un-commit. Then the student commits on Decisions itself, so the
 * titles that page writes are the ones Today counts.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NEXT_COMMITTED } from '../src/lib/brief-copy'
import { ENROLL_TASKS } from '../src/lib/enrollment'
import { login } from './support/login'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })
const ENV = process.env

test.skip(!ENV.SUPABASE_SERVICE_ROLE_KEY, 'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)')
test.describe.configure({ mode: 'serial' })

let admin: SupabaseClient
const PASSWORD = 'quadtest123'
const email = `t197-student-${Date.now()}@quadtest.dev`
let wsId = ''
let userId = ''
let reedId = ''

const ok = <T extends { error: { message: string } | null }>(r: T): T => {
  if (r.error) throw new Error(r.error.message)
  return r
}

test.beforeAll(async () => {
  test.setTimeout(180_000)
  admin = createClient(ENV.VITE_SUPABASE_URL!, ENV.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const u = ok(await admin.auth.admin.createUser({
    email, password: PASSWORD, email_confirm: true, user_metadata: { name: 'Dani Test', age_attested: true },
  }))
  userId = u.data.user!.id
  ok(await admin.from('profiles').update({ onboarded: true }).eq('id', userId))
  const ws = ok(await admin.from('workspaces').insert({ name: 'T197', owner_id: userId, grad_year: 2027 }).select().single())
  wsId = ws.data.id
  ok(await admin.from('workspace_members').insert({ workspace_id: wsId, user_id: userId, role: 'owner', perms: {} }))
  const soon = new Date(Date.now() + 18 * 86_400_000).toISOString().slice(0, 10)
  const ls = ok(await admin.from('list_schools').insert([
    { workspace_id: wsId, name: 'Reed College', position: 0, round: 'ea', app_status: 'decided', category: 'target' },
    { workspace_id: wsId, name: 'Occidental College', position: 1, round: 'rd', round_date: soon, app_status: 'applying', category: 'target' },
  ]).select('id, name'))
  reedId = ls.data!.find((r) => r.name === 'Reed College')!.id
  ok(await admin.from('decisions').insert({ workspace_id: wsId, list_school_id: reedId, outcome: 'accepted', committed: false }))
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  if (wsId) await admin.from('workspaces').delete().eq('id', wsId)
  if (userId) await admin.auth.admin.deleteUser(userId).catch(() => {})
})

const card = (page: Page) => page.locator('section.brief-item').filter({ hasText: 'Next up' })

test('an open Today follows the commitment and its to-dos without a reload', async ({ page }) => {
  test.setTimeout(150_000)
  await login(page, { email, password: PASSWORD, role: 'student' })
  await page.goto('/app')
  await expect(card(page)).toContainText('The next thing is Occidental College', { timeout: 30_000 })
  let loads = 0
  page.on('load', () => loads++)
  // Give the realtime channel time to join before the first change.
  await page.waitForTimeout(3000)
  const setCommitted = async (committed: boolean) =>
    ok(await admin.from('decisions').update({ committed }).eq('list_school_id', reedId))

  await setCommitted(true)
  ok(await admin.from('tasks').insert(ENROLL_TASKS.map((title, position) => ({
    workspace_id: wsId, title, list_school_id: reedId, created_by: userId, position,
  }))))
  const slow = { timeout: 20_000 }
  await expect(card(page)).toContainText(NEXT_COMMITTED.committed('Reed College', 5), slow)
  await expect(card(page)).toContainText('Occidental College')

  ok(await admin.from('tasks').update({ status: 'done' }).eq('workspace_id', wsId).eq('title', ENROLL_TASKS[0]))
  await expect(card(page)).toContainText(NEXT_COMMITTED.committed('Reed College', 4), slow)

  ok(await admin.from('tasks').update({ status: 'done' }).eq('workspace_id', wsId))
  await expect(card(page)).toContainText('The next thing is Occidental College', slow)

  ok(await admin.from('tasks').update({ status: 'todo' }).eq('workspace_id', wsId))
  await expect(card(page)).toContainText(NEXT_COMMITTED.committed('Reed College', 5), slow)
  await setCommitted(false)
  await expect(card(page)).toContainText('The next thing is Occidental College', slow)
  expect(loads).toBe(0)
})

test('committing and un-committing on Decisions adds and clears what Today counts', async ({ page }) => {
  test.setTimeout(150_000)
  ok(await admin.from('tasks').delete().eq('workspace_id', wsId))
  ok(await admin.from('tasks').insert({ workspace_id: wsId, title: 'Email the coach', list_school_id: reedId, created_by: userId }))
  await login(page, { email, password: PASSWORD, role: 'student' })
  await page.goto('/app/decisions')
  await page.getByRole('button', { name: /^Commit to Reed College/ }).click()
  const open = async () =>
    (ok(await admin.from('tasks').select('title').eq('workspace_id', wsId)).data ?? []).map((t) => t.title).sort()
  await expect.poll(open, { timeout: 20_000 }).toEqual([...ENROLL_TASKS, 'Email the coach'].sort())
  await page.goto('/app')
  await expect(card(page)).toContainText(NEXT_COMMITTED.committed('Reed College', 5), { timeout: 30_000 })

  // One is done: un-commit clears the four open ones and keeps the rest.
  ok(await admin.from('tasks').update({ status: 'done' }).eq('workspace_id', wsId).eq('title', ENROLL_TASKS[0]))
  await page.goto('/app/decisions')
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Uncommit', exact: true }).click()
  await expect.poll(open, { timeout: 20_000 }).toEqual([ENROLL_TASKS[0], 'Email the coach'].sort())
  await page.goto('/app')
  await expect(card(page)).toContainText('The next thing is Occidental College', { timeout: 30_000 })
})
