/**
 * #120: on the Notes board, the note you just wrote must be drawn ON TOP of the
 * older notes it overlaps, for its author and for the other person on the board.
 *
 * Real local database. One student (owner) and one counselor (advisor; the
 * notes board is shared, so the advisor reads and writes every note). Seeded:
 * - OLDER and NEWER: z = 0, overlapping, NEWER updated a day after OLDER;
 * - FAR: z = 7, away from the others, so "highest z + 1" is 8 and not a count.
 *
 * - done 5: two overlapping z = 0 notes: the more recently updated one is on top.
 * - done 1, 2, 4: the counselor's New note → title → Back to notes is on top of
 *   every note it overlaps; its row holds z = highest z on the board + 1, even
 *   for a note inserted after the board loaded (stale local state); still on
 *   top after a reload.
 * - done 3: the student, opening their board afterwards, sees it on top too.
 *
 * "On top" is read from the page itself: the element hit at the middle of the
 * overlap of the two cards belongs to the card that should be on top.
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
test.describe.configure({ mode: 'serial' })

const stamp = Date.now()
const studentEmail = `notes-top-s-${stamp}@quadtest.dev`
const counselorEmail = `notes-top-c-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'
const OLDER = `Older card ${stamp}`
const NEWER = `Newer card ${stamp}`
const FAR = `Far card ${stamp}`
const LATE = `Late card ${stamp}`
const FRESH = `Pick three schools ${stamp}`

let admin: SupabaseClient
let wsId = ''
let studentId = ''
const userIds: string[] = []

test.beforeAll(async () => {
  test.setTimeout(120_000) // creating users can stall on the local auth server (bug #46)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const mk = async (email: string, name: string) => {
    const r = await admin.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { name, age_attested: true },
    })
    if (r.error) throw new Error(r.error.message)
    userIds.push(r.data.user!.id)
    return r.data.user!.id
  }
  studentId = await mk(studentEmail, 'Dev Student')
  const counselorId = await mk(counselorEmail, 'Cora Counselor')
  const must = <T,>(r: { data: T; error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message)
    return r.data
  }
  const ws = must(
    await admin.from('workspaces').insert({ name: 'Notes on top', owner_id: studentId, grad_year: 2027 }).select().single(),
  ) as { id: string }
  wsId = ws.id
  must(
    await admin.from('workspace_members').insert([
      { workspace_id: wsId, user_id: studentId, role: 'owner', perms: {} },
      { workspace_id: wsId, user_id: counselorId, role: 'advisor', perms: {} },
    ]),
  )
  const day = 86_400_000
  const note = (title: string, x: number, y: number, z: number, agoDays: number) => ({
    workspace_id: wsId,
    author_id: studentId,
    title,
    topic: 'note',
    x,
    y,
    z,
    rotation: 0,
    updated_at: new Date(Date.now() - agoDays * day).toISOString(),
  })
  must(
    await admin.from('notes').insert([
      note(OLDER, 40, 40, 0, 3),
      note(NEWER, 66, 62, 0, 2),
      note(FAR, 900, 500, 7, 1),
    ]),
  )
})

test.afterAll(async () => {
  if (!admin) return
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

const card = (page: Page, title: string) => page.locator('.board .postit').filter({ hasText: title })

/** Which of the two cards is hit at the middle of their overlap. */
async function onTop(page: Page, a: string, b: string): Promise<string> {
  const ra = await card(page, a).boundingBox()
  const rb = await card(page, b).boundingBox()
  if (!ra || !rb) throw new Error('both cards must be on the board')
  const left = Math.max(ra.x, rb.x)
  const right = Math.min(ra.x + ra.width, rb.x + rb.width)
  const top = Math.max(ra.y, rb.y)
  const bottom = Math.min(ra.y + ra.height, rb.y + rb.height)
  expect(right - left, `${a} and ${b} overlap sideways`).toBeGreaterThan(20)
  expect(bottom - top, `${a} and ${b} overlap up and down`).toBeGreaterThan(20)
  const x = (left + right) / 2
  const y = (top + bottom) / 2
  return page.evaluate(
    ([px, py, ta, tb]) => {
      const hit = document.elementFromPoint(px, py)?.closest('.postit')
      const text = hit?.textContent ?? ''
      return text.includes(ta) ? ta : text.includes(tb) ? tb : `neither (${text.slice(0, 40)})`
    },
    [x, y, a, b] as const,
  )
}

async function openBoard(page: Page, email: string, role: string) {
  await login(page, { email, password: PASSWORD, role })
  await page.goto('/app/notes')
  await expect(page.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
  await expect(card(page, FAR)).toBeVisible()
}

test('done 5: of two overlapping z = 0 notes, the more recently updated one is on top', async ({ page }) => {
  await openBoard(page, studentEmail, 'student')
  expect(await onTop(page, OLDER, NEWER)).toBe(NEWER)
})

test('done 1, 2, 4: a new note is saved above every note on the board and drawn on top', async ({ page }) => {
  await openBoard(page, counselorEmail, 'counselor')

  // A note that lands after this board loaded: the new note must still go above it.
  const late = await admin
    .from('notes')
    .insert({ workspace_id: wsId, author_id: studentId, title: LATE, topic: 'note', x: 1200, y: 40, z: 20 })
  expect(late.error).toBeNull()

  await page.getByRole('button', { name: 'New note' }).click()
  await expect(page.locator('.ns-title')).toBeVisible()
  await page.locator('.ns-title').fill(FRESH)
  await page.locator('.ns-body').fill('Then we can talk about essays.')
  await page.getByRole('button', { name: 'Back to notes' }).click()
  await expect(card(page, FRESH)).toBeVisible()

  // done 2 + 4: the row holds highest z + 1, above every other row on the board.
  await expect
    .poll(async () => {
      const { data } = await admin.from('notes').select('title, z').eq('workspace_id', wsId)
      return data ?? []
    })
    .toEqual(expect.arrayContaining([expect.objectContaining({ title: FRESH })]))
  const { data: rows } = await admin.from('notes').select('title, z').eq('workspace_id', wsId)
  const fresh = rows!.find((r) => r.title === FRESH)!
  const others = rows!.filter((r) => r.title !== FRESH)
  expect(others.map((r) => r.z).sort((p, q) => p - q)).toEqual([0, 0, 7, 20]) // the seed, unchanged
  expect(fresh.z).toBe(21)

  // done 1: drawn on top of both notes it overlaps.
  expect(await onTop(page, FRESH, NEWER)).toBe(FRESH)
  expect(await onTop(page, FRESH, OLDER)).toBe(FRESH)

  // done 2: the order survives a reload.
  await page.reload()
  await expect(card(page, FRESH)).toBeVisible()
  expect(await onTop(page, FRESH, NEWER)).toBe(FRESH)
  expect(await onTop(page, FRESH, OLDER)).toBe(FRESH)
})

test('done 3: the student sees the counselor’s new note on top', async ({ page }) => {
  await openBoard(page, studentEmail, 'student')
  await expect(card(page, FRESH)).toBeVisible()
  expect(await onTop(page, FRESH, NEWER)).toBe(FRESH)
  expect(await onTop(page, FRESH, OLDER)).toBe(FRESH)
})
