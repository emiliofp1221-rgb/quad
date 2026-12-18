/**
 * Bug #132, against the local Supabase backend: "New note" saves a row at once,
 * so a new note left without typing stayed on the shared board as a blank
 * "Untitled note". Leaving a note this person created in this visit, while it
 * is still empty, now discards it silently.
 *
 * Empty = title and body blank after trimming, no checklist item with text, no
 * link. Topic and colour don't count.
 *
 * Invariants:
 * - no path where leaving a note deletes a note this user did not create in
 *   this visit (an old blank note, someone else's note);
 * - no path where a note with text is discarded: pending typing is flushed
 *   first and the check runs on the flushed values.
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
const studentEmail = `notes132-student-${stamp}@quadtest.dev`
const counselorEmail = `notes132-counselor-${stamp}@quadtest.dev`
const userIds: string[] = []
let wsId = ''
let studentId = ''
let counselorId = ''
const REAL_TITLE = `Tufts deferral plan ${stamp}`
let realNoteId = ''
let oldBlankId = ''
let counselorBlankId = ''

async function makeUser(email: string, name: string) {
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name, age_attested: true },
  })
  if (error) throw new Error(error.message)
  userIds.push(data.user!.id)
  return data.user!.id
}

test.beforeAll(async () => {
  test.setTimeout(180_000) // user creation can stall locally (bug #46)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  studentId = await makeUser(studentEmail, 'Ben Park')
  counselorId = await makeUser(counselorEmail, 'Luis Ortiz')
  await admin.from('profiles').update({ onboarded: true }).in('id', userIds)
  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: "Ben Park's College App", owner_id: studentId, grad_year: 2027 })
    .select()
    .single()
  if (wsErr) throw new Error(wsErr.message)
  wsId = ws.id
  const { error: memErr } = await admin.from('workspace_members').insert([
    { workspace_id: wsId, user_id: studentId, role: 'owner', perms: {} },
    // Default advisor perms: notes 'edit'.
    { workspace_id: wsId, user_id: counselorId, role: 'advisor', perms: {} },
  ])
  if (memErr) throw new Error(memErr.message)
  const { data: notes, error: nErr } = await admin
    .from('notes')
    .insert([
      { workspace_id: wsId, author_id: studentId, title: REAL_TITLE, x: 400, y: 60, z: 1 },
      // A blank note from before this fix: opening and leaving it must not delete it.
      { workspace_id: wsId, author_id: studentId, title: '', x: 400, y: 300, z: 2 },
      { workspace_id: wsId, author_id: counselorId, title: '', x: 700, y: 300, z: 3 },
    ])
    .select('id, title, author_id')
  if (nErr) throw new Error(nErr.message)
  realNoteId = notes!.find((n) => n.title === REAL_TITLE)!.id
  oldBlankId = notes!.find((n) => n.title === '' && n.author_id === studentId)!.id
  counselorBlankId = notes!.find((n) => n.author_id === counselorId)!.id
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  if (wsId) await admin.from('workspaces').delete().eq('id', wsId)
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

test.describe.configure({ mode: 'serial' })

async function count() {
  const { count: n, error } = await admin
    .from('notes')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', wsId)
  if (error) throw new Error(error.message)
  return n ?? 0
}

async function exists(id: string) {
  const { data, error } = await admin.from('notes').select('id').eq('id', id)
  if (error) throw new Error(error.message)
  return (data ?? []).length === 1
}

async function titled(title: string) {
  const { data, error } = await admin
    .from('notes')
    .select('id, title, checklist')
    .eq('workspace_id', wsId)
    .eq('title', title)
  if (error) throw new Error(error.message)
  return data ?? []
}

async function signIn(page: Page, who: 'student' | 'counselor') {
  await page.addInitScript((id) => window.localStorage.setItem('quad:ws', id), wsId)
  await login(page, {
    email: who === 'student' ? studentEmail : counselorEmail,
    password: PASSWORD,
    role: who,
  })
  await page.goto('/app/notes')
  await expect(page.getByRole('button', { name: /New note/ })).toBeVisible({ timeout: 30_000 })
}

/** Press New note and wait until the row exists and the editor is open. */
async function newNote(page: Page, before: number) {
  await page.getByRole('button', { name: /New note/ }).click()
  await expect(page.locator('.ns-title')).toBeVisible()
  await expect.poll(count, { timeout: 10_000 }).toBe(before + 1)
}

const back = (page: Page) => page.getByRole('button', { name: 'Back to notes' }).click()

/** No toast and no dialog appeared for the discard (done 4). */
async function quiet(page: Page) {
  await expect(page.locator('.toast')).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

// Each person can delete the old blank notes they are opening here (their own,
// or any note for the owner), so only the app's own rule keeps them, not RLS.
for (const who of ['counselor', 'student'] as const) {
  test(`Done 5: as the ${who}, opening old notes (blank, own, someone else's) and going back keeps them all`, async ({ page }) => {
    test.setTimeout(120_000)
    await signIn(page, who)
    const before = await count()
    await expect(page.locator('.postit')).toHaveCount(before)
    const at = { [realNoteId]: [400, 60], [oldBlankId]: [400, 300], [counselorBlankId]: [700, 300] }
    for (const id of [oldBlankId, counselorBlankId, realNoteId]) {
      // Open by focus + Enter: post-its can overlap on the board.
      const [x, y] = at[id]
      const card = page.locator(`.postit[style*="left: ${x}px; top: ${y}px"]`)
      await expect(card).toHaveCount(1)
      await card.focus()
      await page.keyboard.press('Enter')
      await expect(page.locator('.ns-title')).toBeVisible()
      await back(page)
      await expect(page.getByRole('button', { name: /New note/ })).toBeVisible()
    }
    await page.waitForTimeout(1500)
    expect(await count()).toBe(before)
    for (const id of [oldBlankId, counselorBlankId, realNoteId]) expect(await exists(id)).toBe(true)
  })
}

for (const who of ['counselor', 'student'] as const) {
  test(`Done 1, 4: as the ${who}, New note then Back with nothing typed leaves no note behind`, async ({ page }) => {
    test.setTimeout(120_000)
    await signIn(page, who)
    const before = await count()
    await expect(page.locator('.postit')).toHaveCount(before) // the board has loaded
    const cardsBefore = before

    await newNote(page, before)
    await back(page)

    await expect(page.getByRole('button', { name: /New note/ })).toBeVisible()
    await expect.poll(count, { timeout: 10_000 }).toBe(before)
    await expect(page.locator('.postit')).toHaveCount(cardsBefore)
    await quiet(page)
    // The real note and the old blank one are untouched.
    expect(await exists(realNoteId)).toBe(true)
    expect(await exists(oldBlankId)).toBe(true)
  })
}

test('Done 1: changing only the topic still counts as empty', async ({ page }) => {
  test.setTimeout(120_000)
  await signIn(page, 'counselor')
  const before = await count()
  await newNote(page, before)
  await page.locator(".ns-topic").click()
  await page.locator(".menu-item").filter({ hasNot: page.locator(".ns-menu-check") }).first().click()
  await expect.poll(async () => (await admin.from("notes").select("topic").eq("workspace_id", wsId).neq("topic", "note")).data?.length ?? 0).toBeGreaterThan(0)
  await back(page)
  await expect.poll(count, { timeout: 10_000 }).toBe(before)
  await quiet(page)
})

test('Done 2, 6: a title typed and left at once (before autosave) is flushed and kept', async ({ page }) => {
  test.setTimeout(120_000)
  await signIn(page, 'counselor')
  const before = await count()
  const title = `Quick title ${stamp}`
  await newNote(page, before)
  await page.locator('.ns-title').fill(title)
  await back(page) // well inside the 500ms autosave delay
  await expect.poll(async () => (await titled(title)).length, { timeout: 10_000 }).toBe(1)
  await page.waitForTimeout(1500) // give a wrong discard time to land
  expect(await count()).toBe(before + 1)
  expect((await titled(title)).length).toBe(1)
})

test('Done 2: a note with only a checklist item with text is kept', async ({ page }) => {
  test.setTimeout(120_000)
  await signIn(page, 'student')
  const before = await count()
  await newNote(page, before)
  const id = (await titled('')).map((n) => n.id).find((x) => x !== oldBlankId && x !== counselorBlankId)!
  await page.getByRole('button', { name: 'Add item' }).click()
  await page.keyboard.type('Email Tufts')
  await back(page)
  await page.waitForTimeout(1500)
  expect(await count()).toBe(before + 1)
  const { data } = await admin.from('notes').select('checklist').eq('id', id).single()
  expect((data!.checklist as { text: string }[]).map((c) => c.text)).toEqual(['Email Tufts'])
})

test('Done 6: a title typed then cleared is checked on the flushed value and discarded', async ({ page }) => {
  test.setTimeout(120_000)
  await signIn(page, 'counselor')
  const before = await count()
  await newNote(page, before)
  await page.locator('.ns-title').fill('Typo')
  await page.waitForTimeout(800) // the title "Typo" is saved
  await page.locator('.ns-title').fill('   ')
  await back(page)
  await expect.poll(count, { timeout: 10_000 }).toBe(before)
  await quiet(page)
})

