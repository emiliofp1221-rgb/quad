/**
 * #59 on the real local database: a student who creates a workspace and then
 * reloads /onboarding, goes back, or opens /onboarding again must end with
 * exactly one owner row in workspace_members, and invites made on the resumed
 * step belong to that workspace.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GRADE_COPY } from '../src/lib/auth-copy'
import { roleWithArticle } from '../src/lib/permissions'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

const email = `resume-student-${Date.now()}@quadtest.dev`
const PASSWORD = 'quadtest123'
const hasServiceRoleKey = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY)

test.skip(!hasServiceRoleKey, 'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)')

const admin = () =>
  createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })

async function userId(): Promise<string> {
  const { data } = await admin().auth.admin.listUsers({ page: 1, perPage: 200 })
  const u = data?.users.find((x) => x.email === email)
  if (!u) throw new Error('test user not found')
  return u.id
}

async function ownedWorkspaces(uid: string): Promise<string[]> {
  const { data, error } = await admin()
    .from('workspace_members')
    .select('workspace_id')
    .eq('user_id', uid)
    .eq('role', 'owner')
  if (error) throw error
  return (data ?? []).map((r) => r.workspace_id as string)
}

test.afterAll(async () => {
  test.setTimeout(60_000)
  const { data } = await admin().auth.admin.listUsers({ page: 1, perPage: 200 })
  for (const u of data?.users ?? []) {
    if (u.email === email) await admin().auth.admin.deleteUser(u.id)
  }
})

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name })

test('reload, back and re-opening /onboarding never make a second owned workspace', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/signup')
  await page.getByPlaceholder('Jordan Rivera').fill('Rae Resume')
  await page.getByPlaceholder('you@example.com').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.locator('.field-check input[type=checkbox]').check()
  await page.getByRole('button', { name: 'Create account' }).click()

  await expect(heading(page, 'Welcome to Quad')).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: /Student/ }).first().click()
  await expect(heading(page, 'Name your workspace')).toBeVisible()
  await page.getByRole('combobox', { name: GRADE_COPY.label }).selectOption({ index: 1 })
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await expect(heading(page, 'Invite your people')).toBeVisible({ timeout: 20_000 })

  const uid = await userId()
  const owned = await ownedWorkspaces(uid)
  expect(owned).toHaveLength(1)

  // 1. Reload on the invite step: resumes there, not at the role picker.
  await page.reload()
  await expect(heading(page, 'Invite your people')).toBeVisible({ timeout: 20_000 })
  await expect(heading(page, 'Welcome to Quad')).toHaveCount(0)
  await expect(heading(page, 'Name your workspace')).toHaveCount(0)

  // 2. An invite made on the resumed step belongs to the owned workspace.
  await page.getByRole('button', { name: `Invite ${roleWithArticle('supporter').toLowerCase()}` }).click()
  await expect(page.locator('.invite-link-row')).toHaveCount(1)
  const { data: invites, error } = await admin()
    .from('invites')
    .select('workspace_id')
    .eq('created_by', uid)
  expect(error).toBeNull()
  expect(invites?.map((i) => i.workspace_id)).toEqual(owned)

  // 3. Back button, then re-open /onboarding from the app.
  await page.goBack()
  await page.goto('/onboarding')
  await expect(heading(page, 'Invite your people')).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('.role-grid')).toHaveCount(0)

  // 4. Leaving lands in /app with that workspace selected.
  await page.getByRole('button', { name: /Skip for now/ }).click()
  await expect(page).toHaveURL(/\/app$/, { timeout: 20_000 })
  expect(await page.evaluate(() => localStorage.getItem('quad:ws'))).toBe(owned[0])
  await page.goto('/onboarding')
  await expect(heading(page, 'Invite your people')).toBeVisible({ timeout: 20_000 })

  // Invariant: still exactly one owner row.
  expect(await ownedWorkspaces(uid)).toEqual(owned)
})
