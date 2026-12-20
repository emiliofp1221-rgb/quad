/**
 * Item #159: on Profile, closing the Edit dialog of a test score, activity or
 * honor gives focus back to the row's own Edit button.
 *
 * The bug: ScoreRow and EntryList were components declared inside ProfilePage,
 * so every ProfilePage render made a new component type and remounted every
 * row. The Edit button the Dialog remembered as its opener was disconnected by
 * the time the dialog closed, and Dialog (rightly) skips a disconnected node,
 * so focus fell to the page body.
 *
 * Invariant (done 4): no path where opening or closing a Profile dialog
 * remounts a row. Each test holds a handle to the Edit button from BEFORE the
 * dialog opens and checks that the same node is still connected and focused
 * after it closes, by Escape, by the Close button, and after saving a change
 * (the list refetches through realtime and the row must stay mounted).
 *
 * Done 6 guards: rows keep their order, names and tools at 1360 and 375 px, and
 * a read-only adult still sees the rows with no tools.
 *
 * Names come from src/app/row-actions-copy.ts; the spec never hard-codes them.
 * Setup uses the service role against the local test database.
 */
import { test, expect, type ElementHandle, type Locator, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { ENTRY_ROW_NAMES, SCORE_ROW_NAMES } from '../src/app/row-actions-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })
const ENV = process.env

test.skip(!ENV.SUPABASE_SERVICE_ROLE_KEY, 'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)')

let admin: SupabaseClient
let wsId = ''
let apId = ''

const stamp = Date.now()
const PASSWORD = 'quadtest123'
const EMAIL = {
  student: `dlgfocus-student-${stamp}@quadtest.dev`,
  editor: `dlgfocus-editor-${stamp}@quadtest.dev`,
  viewer: `dlgfocus-viewer-${stamp}@quadtest.dev`,
}
const userIds: string[] = []

const ACTIVITIES = ['Robotics Club', 'Debate Team', 'Family restaurant']
const HONORS = ['National Merit', 'AP Scholar']
const AP = { test: 'AP', subject: 'Calculus BC' }

// Hard-coded seed facts, so the names below don't only come from the helper under test.
const apEdit = (score: number) => SCORE_ROW_NAMES.edit(AP.test, AP.subject, String(score))
const actEdit = (t: string) => ENTRY_ROW_NAMES.edit(t, 'activity')
const honEdit = (t: string) => ENTRY_ROW_NAMES.edit(t, 'honor')

test.beforeAll(async () => {
  test.setTimeout(120_000) // bug #46: user creation can stall
  expect(apEdit(5)).toContain('Calculus BC 5')
  admin = createClient(ENV.VITE_SUPABASE_URL!, ENV.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const must = <T,>(r: { data: T; error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message)
    return r.data
  }
  const mk = async (email: string, name: string) => {
    const r = await admin.auth.admin.createUser({
      email, password: PASSWORD, email_confirm: true, user_metadata: { name, age_attested: true },
    })
    if (r.error) throw new Error(r.error.message)
    userIds.push(r.data.user!.id)
    return r.data.user!.id
  }
  const student = await mk(EMAIL.student, 'Maya Student')
  const editor = await mk(EMAIL.editor, 'Eda Editor')
  const viewer = await mk(EMAIL.viewer, 'Vic Viewer')
  const ws = must(await admin.from('workspaces').insert({ name: 'Focus return', owner_id: student, grad_year: 2027 }).select().single()) as {
    id: string
  }
  wsId = ws.id
  must(
    await admin.from('workspace_members').insert([
      { workspace_id: wsId, user_id: student, role: 'owner', perms: {} },
      { workspace_id: wsId, user_id: editor, role: 'advisor', perms: { profile: 'edit' } },
      { workspace_id: wsId, user_id: viewer, role: 'advisor', perms: { profile: 'view' } },
    ]),
  )
  must(
    await admin.from('activities_entries').insert([
      ...ACTIVITIES.map((title, position) => ({ workspace_id: wsId, kind: 'activity', title, position })),
      ...HONORS.map((title, position) => ({ workspace_id: wsId, kind: 'honor', title, position })),
    ]),
  )
  const scores = must(
    await admin
      .from('test_scores')
      .insert([
        { workspace_id: wsId, kind: 'ap', subject: AP.subject, section1: 5, position: 0 },
        { workspace_id: wsId, kind: 'act', subject: '', section1: 33, position: 1 },
      ])
      .select('id, kind'),
  ) as { id: string; kind: string }[]
  apId = scores.find((s) => s.kind === 'ap')!.id
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

async function openProfile(page: Page, who: keyof typeof EMAIL, width = 1360) {
  await page.setViewportSize({ width, height: 900 })
  await login(page, { email: EMAIL[who], password: PASSWORD, role: who })
  await page.goto('/app/profile')
  await expect(page.getByText(ACTIVITIES[0], { exact: true })).toBeVisible({ timeout: 15_000 })
}

const editButton = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

/** Focus the Edit button by keyboard, open with Enter, and return the node that opened the dialog. */
async function openWithKeyboard(page: Page, edit: Locator) {
  await edit.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await edit.focus()
  await expect(edit).toBeFocused()
  const handle = (await edit.elementHandle()) as ElementHandle<HTMLElement>
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  return handle
}

/** The very node that opened the dialog is still in the page and has focus, under the expected name. */
async function expectFocusBackOn(page: Page, handle: ElementHandle<HTMLElement>, name: string) {
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect
    .poll(() => handle.evaluate((el) => el.isConnected), { message: 'the opener was remounted (disconnected)' })
    .toBe(true)
  await expect.poll(() => handle.evaluate((el) => el === document.activeElement), { message: 'opener has focus' }).toBe(true)
  await expect(editButton(page, name)).toBeFocused()
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe(name)
}

for (const width of [1360, 375]) {
  test(`${width} px: Escape from Edit returns focus to the same score, activity and honor Edit button`, async ({ page }) => {
    await openProfile(page, 'student', width)
    for (const name of [apEdit(5), actEdit(ACTIVITIES[1]), honEdit(HONORS[1])]) {
      const handle = await openWithKeyboard(page, editButton(page, name))
      await page.keyboard.press('Escape')
      await expectFocusBackOn(page, handle, name)
    }
  })
}

test('the Close button returns focus to the score row Edit button', async ({ page }) => {
  await openProfile(page, 'student')
  const handle = await openWithKeyboard(page, editButton(page, apEdit(5)))
  await page.getByRole('dialog').locator('.dialog-head .btn-icon').click()
  await expectFocusBackOn(page, handle, apEdit(5))
})

test('an adult with edit rights gets focus back on the activity Edit button too', async ({ page }) => {
  await openProfile(page, 'editor')
  const name = actEdit(ACTIVITIES[0])
  const handle = await openWithKeyboard(page, editButton(page, name))
  await page.keyboard.press('Escape')
  await expectFocusBackOn(page, handle, name)
})

test('after saving a changed score, focus is on that row Edit button, which stayed mounted', async ({ page }) => {
  await openProfile(page, 'student')
  const handle = await openWithKeyboard(page, editButton(page, apEdit(5)))
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('spinbutton').first().fill('4')
  await dialog.locator('.dialog-foot .btn-primary').click()
  // The list refetches (realtime) and the row's name changes to the new score.
  await expect(editButton(page, apEdit(4))).toBeVisible({ timeout: 15_000 })
  await expectFocusBackOn(page, handle, apEdit(4))
  const saved = await admin.from('test_scores').select('section1').eq('id', apId).single()
  expect(saved.data?.section1).toBe(4)
})

for (const width of [1360, 375]) {
  test(`${width} px: rows keep their order, names and tools; a read-only adult gets no tools`, async ({ page }) => {
    await openProfile(page, 'student', width)
    const rows = page.locator('.entry-row strong')
    await expect(rows).toHaveText([...ACTIVITIES, ...HONORS])
    for (const [list, kind] of [[ACTIVITIES, 'activity'], [HONORS, 'honor']] as const) {
      for (const [i, t] of list.entries()) {
        await expect(editButton(page, ENTRY_ROW_NAMES.moveUp(t, kind))).toBeEnabled({ enabled: i > 0 })
        await expect(editButton(page, ENTRY_ROW_NAMES.moveDown(t, kind))).toBeEnabled({ enabled: i < list.length - 1 })
        await expect(editButton(page, ENTRY_ROW_NAMES.edit(t, kind))).toBeVisible()
        await expect(editButton(page, ENTRY_ROW_NAMES.remove(t, kind))).toBeVisible()
      }
    }
    await expect(page.locator('.score-row')).toHaveCount(2)
    for (const s of [page.locator('.score-row').filter({ hasText: AP.subject }), page.locator('.score-row').filter({ hasText: '33' })]) {
      await expect(s.getByRole('button')).toHaveCount(2)
    }

    await page.context().clearCookies()
    await page.evaluate(() => window.localStorage.clear())
    await openProfile(page, 'viewer', width)
    await expect(rows).toHaveText([...ACTIVITIES, ...HONORS])
    await expect(page.locator('.score-row')).toHaveCount(2)
    await expect(page.locator('.entry-row button, .score-row button')).toHaveCount(0)
  })
}
