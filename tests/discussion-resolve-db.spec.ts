/**
 * Item #192: a general Discussion comment can be resolved, as inline comments
 * can, so the student's Today stops saying feedback is waiting once she settles
 * it. On main the Discussion card had only Reply and Delete, and a resolved
 * general comment showed twice (in the Discussion list and in the settled fold).
 *
 * Seed: Sana (the student, essay owner), Eli (advisor, essays edit, writes the
 * comment) and Vic (advisor, essays view only). One general comment from Eli.
 * Tests run in order on the same row. Names come from row-actions-copy and
 * brief-copy, never literal copy. Needs the local database.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { COMMENT_ROW_NAMES } from '../src/app/row-actions-copy'
import { PEOPLE_COMMENTS } from '../src/lib/brief-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)
test.describe.configure({ mode: 'serial' })

let admin: SupabaseClient
const stamp = Date.now()
const studentEmail = `discres-student-${stamp}@quadtest.dev`
const editorEmail = `discres-editor-${stamp}@quadtest.dev`
const viewerEmail = `discres-viewer-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'
const STUDENT = 'Sana Student'
const EDITOR = 'Eli Editor'
const VIEWER = 'Vic Viewer'
const BODY = 'Does the ending answer the prompt?'
const REPLY = 'I rewrote the last line, see now'

const userIds: string[] = []
let essayId = ''
let commentId = ''

test.beforeAll(async () => {
  test.setTimeout(120_000)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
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
  const sana = await mk(studentEmail, STUDENT)
  const eli = await mk(editorEmail, EDITOR)
  const vic = await mk(viewerEmail, VIEWER)

  const ws = must(await admin.from('workspaces').insert({ name: 'Discussion resolve', owner_id: sana, grad_year: 2027 }).select().single()) as { id: string }
  must(await admin.from('workspace_members').insert([
    { workspace_id: ws.id, user_id: sana, role: 'owner', perms: {} },
    { workspace_id: ws.id, user_id: eli, role: 'advisor', perms: { essays: 'edit' } },
    { workspace_id: ws.id, user_id: vic, role: 'advisor', perms: { essays: 'view' } },
  ]))
  const essay = must(await admin.from('essays')
    .insert({ workspace_id: ws.id, title: `Discussion resolve ${stamp}`, kind: 'other', content: 'Alpha bravo charlie delta echo.' })
    .select().single()) as { id: string }
  essayId = essay.id
  const c = must(await admin.from('comments').insert({
    workspace_id: ws.id, entity_type: 'essay', entity_id: essayId, author_id: eli, body: BODY,
    kind: 'comment', anchor: null, suggestion: null, status: 'open',
  }).select().single()) as { id: string }
  commentId = c.id
  // Seen everything, so Today's wording does not depend on "new".
  must(await admin.from('essay_reads').upsert({
    essay_id: essayId, user_id: sana, workspace_id: ws.id, last_viewed_at: new Date(Date.now() + 60_000).toISOString(),
  }))
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

const resolveName = COMMENT_ROW_NAMES.resolve(EDITOR, BODY)
const reopenName = COMMENT_ROW_NAMES.reopen(EDITOR, BODY)
const waitingLine = PEOPLE_COMMENTS.waiting(1)

async function openEssay(page: Page) {
  await page.goto(`/app/essays/${essayId}`)
  await expect(page.locator('.ProseMirror')).toContainText('charlie', { timeout: 20_000 })
  const tab = page.getByRole('tab', { name: /Feedback/ })
  await tab.click()
  return tab
}
/** Cards carrying the comment's text: open Discussion cards and settled-fold cards. */
const discussionCards = (page: Page) =>
  page.locator('.note-card:not(.resolved-fold .note-card)').filter({ has: page.getByText(BODY, { exact: true }) })
const foldCards = (page: Page) =>
  page.locator('.resolved-fold .note-card').filter({ has: page.getByText(BODY, { exact: true }) })
/** Reads fail loudly: a failed query must not read as "no rows". */
const status = async () => {
  const r = await admin.from('comments').select('status').eq('id', commentId).single()
  if (r.error) throw new Error(r.error.message)
  return (r.data as { status: string }).status
}
const replies = async () => {
  const r = await admin.from('comments').select('body, status').eq('parent_id', commentId)
  if (r.error) throw new Error(r.error.message)
  return r.data as { body: string; status: string }[]
}

test('a view-only reader who did not write the comment gets no Resolve', async ({ page }) => {
  test.setTimeout(90_000)
  await login(page, { email: viewerEmail, password: PASSWORD, role: 'viewer' })
  await openEssay(page)
  await expect(discussionCards(page)).toHaveCount(1, { timeout: 15_000 })
  await expect(page.getByRole('button', { name: resolveName, exact: true })).toHaveCount(0)
})

test('the comment author (an editor) gets Resolve on the Discussion card', async ({ page }) => {
  test.setTimeout(90_000)
  await login(page, { email: editorEmail, password: PASSWORD, role: 'editor' })
  await openEssay(page)
  const card = discussionCards(page)
  await expect(card).toHaveCount(1, { timeout: 15_000 })
  await expect(card.getByRole('button', { name: resolveName, exact: true })).toHaveCount(1)
})

test('replying does not settle it: status stays open and Today still counts it', async ({ page }) => {
  test.setTimeout(90_000)
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await openEssay(page)
  const card = discussionCards(page)
  await expect(card).toHaveCount(1, { timeout: 15_000 })
  await card.getByRole('button', { name: COMMENT_ROW_NAMES.reply(EDITOR, BODY), exact: true }).click()
  await card.getByPlaceholder('Reply…').fill(REPLY)
  await card.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(card.getByText(REPLY)).toBeVisible({ timeout: 10_000 })
  await expect.poll(async () => (await replies()).length).toBe(1)
  expect(await status()).toBe('open')

  await page.goto('/app')
  await expect(page.locator('.brief-headline')).toContainText(waitingLine, { timeout: 20_000 })
  await expect(page.locator('main')).toContainText(PEOPLE_COMMENTS.left(EDITOR, 1))
})

test('the student resolves it: row resolved, replies kept, shown once in the fold, Today clears, Reopen brings it back', async ({ page }) => {
  test.setTimeout(120_000)
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  const tab = await openEssay(page)
  await expect(tab.locator('.side-count')).toHaveText('1', { timeout: 15_000 })
  const card = discussionCards(page)
  await expect(card).toHaveCount(1, { timeout: 15_000 })
  const resolveBtn = card.getByRole('button', { name: resolveName, exact: true })
  await expect(resolveBtn).toHaveText('Resolve')
  await resolveBtn.click()

  await expect.poll(status).toBe('resolved')
  expect(await replies()).toEqual([{ body: REPLY, status: 'open' }])

  // Shown exactly once: gone from Discussion, one card in the settled fold.
  await expect(discussionCards(page)).toHaveCount(0, { timeout: 10_000 })
  await expect(foldCards(page)).toHaveCount(1)
  await expect(page.getByText(BODY, { exact: true })).toHaveCount(1)
  await expect(tab.locator('.side-count')).toHaveCount(0)
  await page.locator('.resolved-fold > summary').click()
  await expect(foldCards(page).getByRole('button', { name: reopenName, exact: true })).toBeVisible()

  // Today no longer says feedback is waiting, nor names Eli's feedback in lane 1.
  await page.goto('/app')
  await expect(page.locator('.brief-headline')).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('.brief-headline')).not.toContainText(waitingLine)
  await expect(page.locator('main')).not.toContainText(PEOPLE_COMMENTS.left(EDITOR, 1))

  // Reopen: back in Discussion, out of the fold, open in the database.
  await openEssay(page)
  await page.locator('.resolved-fold > summary').click()
  await foldCards(page).getByRole('button', { name: reopenName, exact: true }).click()
  await expect.poll(status).toBe('open')
  await expect(discussionCards(page)).toHaveCount(1, { timeout: 10_000 })
  await expect(foldCards(page)).toHaveCount(0)
  await expect(tab.locator('.side-count')).toHaveText('1')
})
