/**
 * Notes checklist keyboard flow (bug #119), against the local Supabase backend.
 *
 * "Add item" used to leave focus on the button, so typed text went nowhere and
 * every Space or Enter pressed the button again, saving blank items. Now:
 * - Add item (click or keyboard) focuses the new row's input;
 * - Enter in the last row, when it has text, adds one row and focuses it;
 * - Enter in a row that isn't last moves to the next row and adds nothing;
 * - Enter in an empty row adds nothing;
 * - a read-only note ignores Enter.
 * Each row input has its own accessible name (NOTES_COPY.checklistItemLabel).
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { NOTES_COPY } from '../src/lib/notes-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)

let admin: SupabaseClient
const stamp = Date.now()
const studentEmail = `notes-kb-student-${stamp}@quadtest.dev`
const viewerEmail = `notes-kb-viewer-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'
const userIds: string[] = []
let wsId = ''
let sharedNoteId = ''
const SHARED_CHECKLIST = [
  { id: 'kb-a', text: 'Ask about the essay', done: false },
  { id: 'kb-b', text: 'Bring the list', done: false },
]

test.beforeAll(async () => {
  test.setTimeout(120_000) // user creation can stall locally (bug #46)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const a = await admin.auth.admin.createUser({
    email: studentEmail,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: 'Kiri Keys', age_attested: true },
  })
  const b = await admin.auth.admin.createUser({
    email: viewerEmail,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: 'Vic Viewer', age_attested: true },
  })
  if (a.error || b.error) throw new Error((a.error ?? b.error)!.message)
  userIds.push(a.data.user!.id, b.data.user!.id)

  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: 'Checklist keys', owner_id: a.data.user!.id, grad_year: 2027 })
    .select()
    .single()
  if (wsErr) throw new Error(wsErr.message)
  wsId = ws.id
  const { error: memErr } = await admin.from('workspace_members').insert([
    { workspace_id: ws.id, user_id: a.data.user!.id, role: 'owner', perms: {} },
    { workspace_id: ws.id, user_id: b.data.user!.id, role: 'supporter', perms: { notes: 'view' } },
  ])
  if (memErr) throw new Error(memErr.message)
  const { data: note, error: noteErr } = await admin
    .from('notes')
    .insert({
      workspace_id: ws.id,
      author_id: a.data.user!.id,
      title: 'Shared list',
      shared: true,
      checklist: SHARED_CHECKLIST,
    })
    .select()
    .single()
  if (noteErr) throw new Error(noteErr.message)
  sharedNoteId = note.id
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

const row = (page: Page, n: number) =>
  page.getByRole('textbox', { name: NOTES_COPY.checklistItemLabel(n), exact: true })

/** Open a fresh note as the student and give it a unique title. */
async function newNote(page: Page, title: string) {
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto('/app/notes')
  await page.getByRole('button', { name: /New note/ }).or(page.locator('.notes-empty')).first().click()
  await expect(page.locator('.ns-title')).toBeVisible()
  await page.locator('.ns-title').fill(title)
}

async function checklistOf(title: string) {
  const { data, error } = await admin
    .from('notes')
    .select('checklist')
    .eq('workspace_id', wsId)
    .eq('title', title)
  if (error) throw new Error(error.message)
  return (data ?? []).map((n) => (n.checklist as { text: string }[]).map((c) => c.text))
}

test('#119 click Add item, then type: the text lands in the new row and nothing blank is saved', async ({ page }) => {
  const title = `Click flow ${stamp}`
  await newNote(page, title)

  await page.getByRole('button', { name: 'Add item' }).click()
  await expect(row(page, 1)).toBeFocused()
  await page.keyboard.type('Write down 3 schools')
  await page.keyboard.press('Enter') // last row with text: adds row 2 and focuses it
  await expect(row(page, 2)).toBeFocused()
  await expect(row(page, 1)).toHaveValue('Write down 3 schools')

  // Leave the new empty row alone; the saved list has the typed item and the
  // one row Enter added, never a chain of blanks from Space presses.
  await expect.poll(() => checklistOf(title), { timeout: 10_000 }).toEqual([['Write down 3 schools', '']])

  // The exact repro from the bug: no Enter, just Add item + type.
  const title2 = `Click only ${stamp}`
  await page.getByRole('button', { name: 'Back to notes' }).click()
  await page.getByRole('button', { name: /New note/ }).first().click()
  await page.locator('.ns-title').fill(title2)
  await page.getByRole('button', { name: 'Add item' }).click()
  await page.keyboard.type('Write down 3 schools')
  await expect(page.locator('.ns-check-text')).toHaveCount(1)
  await expect.poll(() => checklistOf(title2), { timeout: 10_000 }).toEqual([['Write down 3 schools']])
})

test('#119 a refetch while the new row is still saving keeps the row, its focus and the typing', async ({ page }) => {
  // Every saved write comes back as a realtime event, and the page refetches
  // its notes. Hold back the write that adds row 2 so the echo of the write
  // before it (row 1's text) refetches a list that has only one row. The page
  // must keep its newer local copy, not swap the row out from under the typist.
  await page.route('**/rest/v1/notes?**', async (route) => {
    const req = route.request()
    const body = req.method() === 'PATCH' ? (req.postDataJSON() as { checklist?: unknown[] }) : null
    if (body?.checklist?.length === 2) await new Promise((r) => setTimeout(r, 2500))
    await route.fallback()
  })
  const title = `Slow save ${stamp}`
  await newNote(page, title)

  await page.getByRole('button', { name: 'Add item' }).click()
  await expect(row(page, 1)).toBeFocused()
  await page.keyboard.type('Write down 3 schools')
  await page.keyboard.press('Enter')
  await expect(row(page, 2)).toBeFocused()
  const added = await row(page, 2).elementHandle()

  await page.waitForTimeout(1500) // the row-1 echo and its refetch land now
  await page.keyboard.type('Ask Ms Ortiz')
  await expect(row(page, 2)).toBeFocused()
  await expect(row(page, 2)).toHaveValue('Ask Ms Ortiz')
  expect(await added!.evaluate((el) => el.isConnected)).toBe(true)
  await expect(page.locator('.ns-check-text')).toHaveCount(2)

  await expect
    .poll(() => checklistOf(title), { timeout: 15_000 })
    .toEqual([['Write down 3 schools', 'Ask Ms Ortiz']])
})

test('#119 keyboard: Add item by key, Enter adds one row only from a filled last row, moves otherwise', async ({ page }) => {
  const title = `Keys flow ${stamp}`
  await newNote(page, title)
  const inputs = page.locator('.ns-check-text')

  // Add item by keyboard (Enter on the button) focuses the new row.
  await page.getByRole('button', { name: 'Add item' }).focus()
  await page.keyboard.press('Enter')
  await expect(row(page, 1)).toBeFocused()
  await expect(inputs).toHaveCount(1)

  // Enter in an empty row adds nothing, however often it is pressed.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Enter')
  await expect(inputs).toHaveCount(1)
  await expect(row(page, 1)).toBeFocused()

  // Spaces typed in the row stay in the row.
  await page.keyboard.type('Visit a b c')
  await expect(inputs).toHaveCount(1)

  // Enter in the filled last row: exactly one new row, focused.
  await page.keyboard.press('Enter')
  await expect(inputs).toHaveCount(2)
  await expect(row(page, 2)).toBeFocused()
  // A held Enter lands in the new empty row and adds nothing more.
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await expect(inputs).toHaveCount(2)
  await page.keyboard.type('Second')

  // Enter in a row that isn't last moves to the next row and adds nothing.
  await row(page, 1).focus()
  await page.keyboard.press('Enter')
  await expect(row(page, 2)).toBeFocused()
  await expect(inputs).toHaveCount(2)

  // Add item by Space also focuses the new row; its key never reaches the button again.
  await page.getByRole('button', { name: 'Add item' }).focus()
  await page.keyboard.press('Space')
  await expect(row(page, 3)).toBeFocused()
  await page.keyboard.type('Third one')
  await expect(inputs).toHaveCount(3)

  // Every row has its own name: one textbox per label.
  for (let n = 1; n <= 3; n++) await expect(row(page, n)).toHaveCount(1)

  await expect
    .poll(() => checklistOf(title), { timeout: 10_000 })
    .toEqual([['Visit a b c', 'Second', 'Third one']])
})

test('#119 read-only note: Enter in a row adds nothing and writes nothing', async ({ page }) => {
  const writes: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/rest/v1/notes') && r.method() !== 'GET') writes.push(r.method())
  })
  await login(page, { email: viewerEmail, password: PASSWORD, role: 'viewer' })
  await page.goto('/app/notes')
  // Open by keyboard: the student's notes from the tests above can land on top
  // of this post-it on the board and catch a pointer click.
  await page.locator('.postit').filter({ hasText: 'Shared list' }).first().focus()
  await page.keyboard.press('Enter')
  await expect(row(page, 2)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add item' })).toHaveCount(0)

  await row(page, 2).focus()
  await page.keyboard.press('Enter')
  await row(page, 1).focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.ns-check-text')).toHaveCount(2)
  await page.waitForTimeout(800) // past the text-save debounce

  expect(writes).toEqual([])
  const { data } = await admin.from('notes').select('checklist').eq('id', sharedNoteId).single()
  expect(data!.checklist).toEqual(SHARED_CHECKLIST)
})
