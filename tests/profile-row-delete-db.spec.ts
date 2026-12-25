/**
 * Work item #217 against a real database: what row-level security does with
 * the class and test score deletes. The screen's own behaviour (focus, errors,
 * double presses) is in profile-row-delete.spec.ts.
 *
 * - The student's confirmed delete removes that row and no other.
 * - An adult whose edit access is taken away while the confirm is open deletes
 *   nothing, is told so, and never sees "Removed".
 *
 * Setup uses the service role against the local test database.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { PROFILE_DELETE_COPY } from '../src/app/row-actions-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })
const ENV = process.env

test.skip(!ENV.SUPABASE_SERVICE_ROLE_KEY, 'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)')

const PASSWORD = 'quadtest123'
let admin: SupabaseClient
let wsId = ''
let editorId = ''
let email = { student: '', editor: '' }
const userIds: string[] = []

const must = <T,>(r: { data: T; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message)
  return r.data
}

test.beforeEach(async () => {
  test.setTimeout(150_000) // bug #46: user creation and sign-in can stall
  admin = createClient(ENV.VITE_SUPABASE_URL!, ENV.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  email = { student: `rowdel-student-${stamp}@quadtest.dev`, editor: `rowdel-editor-${stamp}@quadtest.dev` }
  const mk = async (address: string, name: string) => {
    const r = await admin.auth.admin.createUser({
      email: address, password: PASSWORD, email_confirm: true, user_metadata: { name, age_attested: true },
    })
    if (r.error) throw new Error(r.error.message)
    userIds.push(r.data.user!.id)
    return r.data.user!.id
  }
  const student = await mk(email.student, 'Maya Student')
  editorId = await mk(email.editor, 'Eda Editor')
  wsId = (must(await admin.from('workspaces').insert({ name: 'Row delete', owner_id: student, grad_year: 2027 }).select().single()) as { id: string }).id
  must(
    await admin.from('workspace_members').insert([
      { workspace_id: wsId, user_id: student, role: 'owner', perms: {} },
      { workspace_id: wsId, user_id: editorId, role: 'advisor', perms: { profile: 'edit' } },
    ]),
  )
  must(
    await admin.from('courses').insert([
      { workspace_id: wsId, name: 'Calculus', grade_level: 11, position: 0 },
      { workspace_id: wsId, name: 'World History', grade_level: 11, position: 1 },
    ]),
  )
  must(
    await admin.from('test_scores').insert([
      { workspace_id: wsId, kind: 'act', subject: '', section1: 33, position: 0 },
      { workspace_id: wsId, kind: 'act', subject: '', section1: 29, position: 1 },
    ]),
  )
})

test.afterEach(async () => {
  for (const id of userIds.splice(0)) await admin.auth.admin.deleteUser(id).catch(() => {})
})

const classesLeft = async () =>
  (must(await admin.from('courses').select('name').eq('workspace_id', wsId).order('position')) as { name: string }[]).map((c) => c.name)
const scoresLeft = async () =>
  (must(await admin.from('test_scores').select('section1').eq('workspace_id', wsId).order('position')) as { section1: number }[]).map((s) => s.section1)

const classRow = (page: Page) => page.locator('.class-row', { hasText: 'World History' })
const scoreRow = (page: Page) => page.locator('.score-row', { hasText: '29' })
const dialog = (page: Page) => page.getByRole('dialog')

async function openProfile(page: Page, who: 'student' | 'editor') {
  await login(page, { email: email[who], password: PASSWORD, role: who })
  await page.goto('/app/profile')
  await expect(classRow(page)).toBeVisible({ timeout: 15_000 })
}

test('the student deletes one class and one score; the others stay, also after a reload', async ({ page }) => {
  await openProfile(page, 'student')
  for (const row of [classRow(page), scoreRow(page)]) {
    await row.getByRole('button', { name: /^Delete/ }).click()
    await dialog(page).locator('.btn-danger').click()
    await expect(dialog(page)).toHaveCount(0)
    await expect(row).toHaveCount(0)
  }
  expect(await classesLeft()).toEqual(['Calculus'])
  expect(await scoresLeft()).toEqual([33])
  await page.reload()
  await expect(page.locator('.class-row')).toHaveCount(1, { timeout: 15_000 })
  await expect(page.locator('.score-row')).toHaveCount(1)
})

for (const kind of ['course', 'score'] as const) {
  test(`edit access taken away while the ${kind} confirm is open: nothing is deleted, and it says so`, async ({ page }) => {
    await openProfile(page, 'editor')
    const row = kind === 'course' ? classRow(page) : scoreRow(page)
    await row.getByRole('button', { name: /^Delete/ }).click()
    await expect(dialog(page)).toBeVisible()
    must(await admin.from('workspace_members').update({ perms: { profile: 'view' } }).eq('workspace_id', wsId).eq('user_id', editorId))
    await dialog(page).locator('.btn-danger').click()
    await expect(page.locator('.toast-region').getByRole('alert')).toHaveText(PROFILE_DELETE_COPY[kind].failed)
    await expect(page.locator('.toast-region')).not.toContainText(PROFILE_DELETE_COPY.removed)
    await expect(row).toHaveCount(1)
    expect(await classesLeft()).toEqual(['Calculus', 'World History'])
    expect(await scoresLeft()).toEqual([33, 29])
  })
}
