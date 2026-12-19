/**
 * Bug #142, against the local Supabase backend: "New note" opened the editor
 * but left focus on the page (document.activeElement was BODY), so what the
 * student typed next was lost and keyboard and screen-reader users got no sign
 * the editor had opened.
 *
 * Now the title input of the note "New note" just made takes focus, once.
 *
 * Invariants:
 * - opening an existing note from the board never moves focus into its title
 *   (a phone keyboard must not pop up for someone who only came to read);
 * - no path where focus is taken from a field the person is typing in: the
 *   focus happens once, on open, never on a re-render, autosave or refetch.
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

let admin: SupabaseClient
const stamp = Date.now()
const PASSWORD = 'quadtest123'
const studentEmail = `notes142-student-${stamp}@quadtest.dev`
const userIds: string[] = []
let wsId = ''
let studentId = ''

test.beforeAll(async () => {
  test.setTimeout(180_000) // user creation can stall locally (bug #46)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const { data, error } = await admin.auth.admin.createUser({
    email: studentEmail,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: 'Ana Ruiz', age_attested: true },
  })
  if (error) throw new Error(error.message)
  studentId = data.user!.id
  userIds.push(studentId)
  await admin.from('profiles').update({ onboarded: true }).in('id', userIds)
  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: "Ana Ruiz's College App", owner_id: studentId, grad_year: 2027 })
    .select()
    .single()
  if (wsErr) throw new Error(wsErr.message)
  wsId = ws.id
  const { error: memErr } = await admin
    .from('workspace_members')
    .insert([{ workspace_id: wsId, user_id: studentId, role: 'owner', perms: {} }])
  if (memErr) throw new Error(memErr.message)
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  if (wsId) await admin.from('workspaces').delete().eq('id', wsId)
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

// Serial: the first test needs the board empty.
test.describe.configure({ mode: 'serial' })

async function notesInDb() {
  const { data, error } = await admin.from('notes').select('id, title, body').eq('workspace_id', wsId)
  if (error) throw new Error(error.message)
  return data ?? []
}

async function signIn(page: Page) {
  await page.addInitScript((id) => window.localStorage.setItem('quad:ws', id), wsId)
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto('/app/notes')
  await expect(page.getByRole('button', { name: /New note/ })).toBeVisible({ timeout: 30_000 })
}

const titleInput = (page: Page) => page.getByRole('textbox', { name: 'Note title', exact: true })
const back = (page: Page) => page.getByRole('button', { name: 'Back to notes' }).click()

test('Done 2, 3: the empty-board button focuses the title, and typing with no click saves it', async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 375, height: 800 })
  await signIn(page)
  expect(await notesInDb()).toHaveLength(0)
  const empty = page.locator('button.notes-empty')
  await expect(empty).toBeVisible()
  await empty.click()

  await expect(titleInput(page)).toBeFocused()
  const title = `Essay spark ${stamp}`
  await page.keyboard.type(title)
  await expect(titleInput(page)).toHaveValue(title)
  await expect
    .poll(async () => (await notesInDb()).map((n) => n.title), { timeout: 10_000 })
    .toEqual([title])

  await back(page)
  await expect(page.locator('.postit', { hasText: title })).toHaveCount(1)
})

test('Done 1, 3: New note by mouse focuses the title; typed text reaches the database and the board', async ({ page }) => {
  test.setTimeout(120_000)
  await signIn(page)
  await expect(page.locator('.postit')).toHaveCount((await notesInDb()).length)
  await page.getByRole('button', { name: /New note/ }).click()

  await expect(titleInput(page)).toBeFocused()
  const title = `Ask about Tufts ${stamp}`
  await page.keyboard.type(title)
  await expect(titleInput(page)).toHaveValue(title)
  await expect
    .poll(async () => (await notesInDb()).some((n) => n.title === title), { timeout: 10_000 })
    .toBe(true)

  await back(page)
  await expect(page.locator('.postit', { hasText: title })).toHaveCount(1)
})

for (const key of ['Enter', 'Space'] as const) {
  test(`Done 2, 7: New note by ${key} focuses the title, and Back with nothing typed still discards it`, async ({ page }) => {
    test.setTimeout(120_000)
    await signIn(page)
    const before = (await notesInDb()).length
    await expect(page.locator('.postit')).toHaveCount(before)
    await page.getByRole('button', { name: /New note/ }).focus()
    await page.keyboard.press(key)

    await expect(titleInput(page)).toBeFocused()
    await expect.poll(async () => (await notesInDb()).length, { timeout: 10_000 }).toBe(before + 1)

    await back(page)
    await expect(page.getByRole('button', { name: /New note/ })).toBeVisible()
    await expect.poll(async () => (await notesInDb()).length, { timeout: 10_000 }).toBe(before)
  })
}

test('Done 4: opening an existing note from the board leaves focus out of the title', async ({ page }) => {
  test.setTimeout(120_000)
  await signIn(page)
  const title = `Ask about Tufts ${stamp}`
  const card = page.locator('.postit', { hasText: title })
  await expect(card).toHaveCount(1)

  // By mouse and by keyboard.
  await card.click()
  await expect(titleInput(page)).toHaveValue(title)
  await expect(titleInput(page)).not.toBeFocused()
  await back(page)

  await card.focus()
  await page.keyboard.press('Enter')
  await expect(titleInput(page)).toHaveValue(title)
  await expect(titleInput(page)).not.toBeFocused()
})

test('Done 5: after New note, focus clicked into the body stays there through autosave and refetch', async ({ page }) => {
  test.setTimeout(120_000)
  await signIn(page)
  const before = (await notesInDb()).length
  await expect(page.locator('.postit')).toHaveCount(before)
  await page.getByRole('button', { name: /New note/ }).click()
  await expect(titleInput(page)).toBeFocused()
  await page.keyboard.type('Plan')

  const body = page.locator('textarea.ns-body')
  await body.click()
  await page.keyboard.type('First line')
  // Past the 500 ms autosave: the PATCH lands, the realtime echo refetches.
  await expect
    .poll(async () => (await notesInDb()).some((n) => n.body === 'First line'), { timeout: 10_000 })
    .toBe(true)
  await page.waitForTimeout(1500)
  await expect(body).toBeFocused()
  await page.keyboard.type(' and more')
  await expect(body).toHaveValue('First line and more')
  await expect(titleInput(page)).toHaveValue('Plan')
  await expect
    .poll(async () => (await notesInDb()).some((n) => n.body === 'First line and more'), { timeout: 10_000 })
    .toBe(true)
})
