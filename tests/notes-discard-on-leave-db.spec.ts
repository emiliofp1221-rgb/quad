/**
 * Bug #141, against the local Supabase backend. #132 discards an untouched new
 * note only on "Back to notes" or on opening another note. Leaving the open
 * editor any other way (a top-nav tab, a counselor switching student, a reload)
 * left the row "New note" had inserted as a blank "Untitled note" on the board.
 *
 * Invariant (done 4): no path where leaving Notes, or the cleanup on load,
 * deletes a note this person did not create in this visit, or a note with text
 * in the database: another member's blank note, an older blank note, a fresh
 * note someone else has typed into since.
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
const studentEmail = `notes141-student-${stamp}@quadtest.dev`
const otherEmail = `notes141-other-${stamp}@quadtest.dev`
const counselorEmail = `notes141-counselor-${stamp}@quadtest.dev`
const WS_NAME = `Ines Varga College App ${stamp}`
const OTHER_WS_NAME = `Theo Lund College App ${stamp}`
const userIds: string[] = []
let wsId = ''
let otherWsId = ''
let studentId = ''
let counselorId = ''
const REAL_TITLE = `Rice essay idea ${stamp}`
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

async function makeWorkspace(name: string, owner: string) {
  const { data, error } = await admin
    .from('workspaces')
    .insert({ name, owner_id: owner, grad_year: 2027 })
    .select()
    .single()
  if (error) throw new Error(error.message)
  const { error: memErr } = await admin.from('workspace_members').insert([
    { workspace_id: data.id, user_id: owner, role: 'owner', perms: {} },
    // Default advisor perms: notes 'edit'.
    { workspace_id: data.id, user_id: counselorId, role: 'advisor', perms: {} },
  ])
  if (memErr) throw new Error(memErr.message)
  return data.id as string
}

test.beforeAll(async () => {
  test.setTimeout(180_000) // user creation can stall locally (bug #46)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  studentId = await makeUser(studentEmail, 'Ines Varga')
  const otherId = await makeUser(otherEmail, 'Theo Lund')
  counselorId = await makeUser(counselorEmail, 'Ruth Okafor')
  await admin.from('profiles').update({ onboarded: true }).in('id', userIds)
  wsId = await makeWorkspace(WS_NAME, studentId)
  otherWsId = await makeWorkspace(OTHER_WS_NAME, otherId)
  const { data: notes, error } = await admin
    .from('notes')
    .insert([
      { workspace_id: wsId, author_id: studentId, title: REAL_TITLE, x: 400, y: 60, z: 1 },
      { workspace_id: wsId, author_id: studentId, title: '', x: 400, y: 300, z: 2 },
      { workspace_id: wsId, author_id: counselorId, title: '', x: 700, y: 300, z: 3 },
    ])
    .select('id, title, author_id')
  if (error) throw new Error(error.message)
  realNoteId = notes!.find((n) => n.title === REAL_TITLE)!.id
  oldBlankId = notes!.find((n) => n.title === '' && n.author_id === studentId)!.id
  counselorBlankId = notes!.find((n) => n.author_id === counselorId)!.id
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of [wsId, otherWsId]) if (id) await admin.from('workspaces').delete().eq('id', id)
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

test.describe.configure({ mode: 'serial' })

async function count(ws = wsId) {
  const { count: n, error } = await admin
    .from('notes')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', ws)
  if (error) throw new Error(error.message)
  return n ?? 0
}

async function ids(ws = wsId) {
  const { data, error } = await admin.from('notes').select('id').eq('workspace_id', ws)
  if (error) throw new Error(error.message)
  return (data ?? []).map((r) => r.id as string)
}

async function exists(id: string) {
  const { data, error } = await admin.from('notes').select('id').eq('id', id)
  if (error) throw new Error(error.message)
  return (data ?? []).length === 1
}

const seeded = () => [realNoteId, oldBlankId, counselorBlankId]

async function signIn(page: Page, who: 'student' | 'counselor', ws = wsId) {
  await page.addInitScript((id) => window.localStorage.setItem('quad:ws', id), ws)
  await login(page, {
    email: who === 'student' ? studentEmail : counselorEmail,
    password: PASSWORD,
    role: who,
  })
  await gotoNotes(page)
}

async function gotoNotes(page: Page) {
  await page.goto('/app/notes')
  await boardReady(page)
}

async function boardReady(page: Page) {
  await expect(page.getByRole('button', { name: /New note/ })).toBeVisible({ timeout: 30_000 })
}

/** Press New note and wait until the row exists and the editor is open. Returns its id. */
async function newNote(page: Page, ws = wsId) {
  const before = await ids(ws)
  await page.getByRole('button', { name: /New note/ }).click()
  await expect(page.locator('.ns-title')).toBeVisible()
  await expect.poll(async () => (await ids(ws)).length, { timeout: 10_000 }).toBe(before.length + 1)
  return (await ids(ws)).find((id) => !before.includes(id))!
}

const nav = (page: Page, label: string) => page.getByRole('link', { name: label, exact: true }).first().click()

/** Leave by the top nav, then come back to Notes the same way. */
async function viaPlanner(page: Page) {
  await nav(page, 'Planner')
  await expect(page).toHaveURL(/\/app\/planner/)
  await expect(page.locator('.ns-title')).toHaveCount(0)
  await nav(page, 'Notes')
  await boardReady(page)
}

/** No toast and no dialog appeared for the discard (done 5). */
async function quiet(page: Page) {
  await expect(page.locator('.toast')).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

for (const who of ['student', 'counselor'] as const) {
  test(`Done 1: as the ${who}, New note then top-nav Planner then Notes shows 0 new cards`, async ({ page }) => {
    test.setTimeout(120_000)
    await signIn(page, who)
    const before = await count()
    await expect(page.locator('.postit')).toHaveCount(before)

    const id = await newNote(page)
    await viaPlanner(page)

    await expect.poll(() => exists(id), { timeout: 10_000 }).toBe(false)
    await page.waitForTimeout(1000)
    expect(await count()).toBe(before)
    await expect(page.locator('.postit')).toHaveCount(before)
    await quiet(page)
    for (const s of seeded()) expect(await exists(s)).toBe(true)
  })
}

test('Done 1: every other top-nav tab discards it too', async ({ page }) => {
  test.setTimeout(180_000)
  await signIn(page, 'student')
  const before = await count()
  for (const tab of ['Today', 'Essays', 'Schools', 'People', 'Profile', 'Settings']) {
    const id = await newNote(page)
    await nav(page, tab)
    await expect(page.locator('.ns-title')).toHaveCount(0)
    await expect.poll(() => exists(id), { timeout: 10_000 }).toBe(false)
    await gotoNotes(page)
  }
  expect(await count()).toBe(before)
})

test('Done 1: a counselor switching student discards the blank note in the first workspace', async ({ page }) => {
  test.setTimeout(120_000)
  await signIn(page, 'counselor')
  const before = await count()
  const otherBefore = await count(otherWsId)
  const id = await newNote(page)

  await page.getByRole('button', { name: 'Switch workspace' }).click()
  await page.getByRole('button', { name: new RegExp(OTHER_WS_NAME) }).click()
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText(OTHER_WS_NAME)

  await expect.poll(() => exists(id), { timeout: 10_000 }).toBe(false)
  await page.waitForTimeout(1000)
  expect(await count()).toBe(before)
  expect(await count(otherWsId)).toBe(otherBefore)
  await quiet(page)
  for (const s of seeded()) expect(await exists(s)).toBe(true)
})

test('Done 2: New note then reload removes the blank note once Notes loads again', async ({ page }) => {
  test.setTimeout(120_000)
  await signIn(page, 'student')
  const before = await count()
  const id = await newNote(page)

  await page.reload()
  await boardReady(page)

  await expect.poll(() => exists(id), { timeout: 10_000 }).toBe(false)
  await expect(page.locator('.postit')).toHaveCount(before)
  expect(await count()).toBe(before)
  await quiet(page)
  for (const s of seeded()) expect(await exists(s)).toBe(true)
})

test('Done 3: a title typed and left by the top nav at once is flushed and kept', async ({ page }) => {
  test.setTimeout(120_000)
  await signIn(page, 'student')
  const title = `Quick nav title ${stamp}`
  const id = await newNote(page)
  await page.locator('.ns-title').fill(title)
  await nav(page, 'Planner') // well inside the 500 ms autosave delay
  await expect
    .poll(async () => (await admin.from('notes').select('title').eq('id', id)).data?.[0]?.title, { timeout: 10_000 })
    .toBe(title)
  await page.waitForTimeout(1500) // give a wrong discard time to land
  expect(await exists(id)).toBe(true)
})

test('Done 3: a single checklist item with text, left by the top nav at once, is kept', async ({ page }) => {
  test.setTimeout(120_000)
  await signIn(page, 'counselor')
  const id = await newNote(page)
  await page.getByRole('button', { name: 'Add item' }).click()
  await page.keyboard.type('Ask Ms. Diaz for a letter')
  await nav(page, 'Planner')
  await page.waitForTimeout(1500)
  const { data } = await admin.from('notes').select('checklist').eq('id', id).single()
  expect((data!.checklist as { text: string }[]).map((c) => c.text)).toEqual(['Ask Ms. Diaz for a letter'])
})

test.describe('Done 4: no path deletes a note this person did not just create, or one with text', () => {
  for (const who of ['student', 'counselor'] as const) {
    test(`as the ${who}, opening old notes and leaving each by the top nav keeps them all`, async ({ page }) => {
      test.setTimeout(150_000)
      await signIn(page, who)
      const before = await count()
      const at = { [realNoteId]: [400, 60], [oldBlankId]: [400, 300], [counselorBlankId]: [700, 300] }
      for (const id of seeded()) {
        const [x, y] = at[id]
        const card = page.locator(`.postit[style*="left: ${x}px; top: ${y}px"]`)
        await expect(card).toHaveCount(1)
        await card.focus()
        await page.keyboard.press('Enter')
        await expect(page.locator('.ns-title')).toBeVisible()
        await viaPlanner(page)
      }
      // And a reload with an old note open.
      const card = page.locator(`.postit[style*="left: 400px; top: 300px"]`)
      await card.focus()
      await page.keyboard.press('Enter')
      await expect(page.locator('.ns-title')).toBeVisible()
      await page.reload()
      await boardReady(page)
      await page.waitForTimeout(1500)
      expect(await count()).toBe(before)
      for (const s of seeded()) expect(await exists(s)).toBe(true)
    })
  }

  test('a fresh note someone else typed into before the reload is kept', async ({ page }) => {
    test.setTimeout(120_000)
    await signIn(page, 'student')
    const id = await newNote(page)
    // The counselor types into it from another browser.
    const typed = `Counselor wrote this ${stamp}`
    const { error } = await admin.from('notes').update({ body: typed }).eq('id', id)
    if (error) throw new Error(error.message)
    await page.reload()
    await boardReady(page)
    await page.waitForTimeout(1500)
    expect(await exists(id)).toBe(true)
  })

  test('a fresh note made blank in the database but changed since is not swept by a stale read', async ({ page }) => {
    // The load cleanup only deletes a row unchanged since it read it: an
    // updated_at that moved between the read and the delete keeps the row.
    test.setTimeout(120_000)
    await signIn(page, 'student')
    const id = await newNote(page)
    let held = false
    await page.route(/\/rest\/v1\/notes\?.*updated_at=eq\./, async (route) => {
      if (route.request().method() !== 'DELETE' || held) return route.continue()
      held = true
      // Someone edits it after the read, before the delete lands.
      await admin.from('notes').update({ title: `Late edit ${stamp}` }).eq('id', id)
      await route.continue()
    })
    await page.reload()
    await boardReady(page)
    await expect.poll(() => held, { timeout: 10_000 }).toBe(true)
    await page.waitForTimeout(1000)
    expect(await exists(id)).toBe(true)
  })

  test("the cleanup on load never deletes another member's blank note", async ({ page }) => {
    // Even if the tab's remembered id somehow points at it.
    test.setTimeout(120_000)
    await page.addInitScript((id) => window.sessionStorage.setItem('quad:notes-fresh', id), counselorBlankId)
    await signIn(page, 'student')
    await page.waitForTimeout(1500)
    expect(await exists(counselorBlankId)).toBe(true)
  })
})
