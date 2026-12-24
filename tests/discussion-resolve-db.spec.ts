/**
 * Item #200 (was #192): an open general Discussion comment can be settled.
 *
 * On main its card offered only Reply and Delete, so a student could clear
 * Today's "feedback waiting" only by deleting the counselor's comment.
 *
 * Every test starts from a fresh essay in one workspace; rows are read back
 * with the service role. Words come from the copy modules, never typed here.
 * Needs the local database.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { COMMENT_ROW_NAMES, DISCUSSION_COPY } from '../src/app/row-actions-copy'
import { PEOPLE_COMMENTS } from '../src/lib/brief-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)
// Independent tests that reset one shared workspace: in order, never at once.
test.describe.configure({ mode: 'default', timeout: 120_000 })

let admin: SupabaseClient
const stamp = Date.now()
const PASSWORD = 'quadtest123'
const COUNSELOR = 'Cal Counselor'
const MEMBER = 'Mia Member'
const email = {
  student: `discresolve-student-${stamp}@quadtest.dev`,
  member: `discresolve-member-${stamp}@quadtest.dev`,
}
const ids = { student: '', counselor: '', member: '', ws: '', essay: '', draft: '' }
const userIds: string[] = []

const must = <T,>(r: { data: T; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message)
  return r.data
}

test.beforeAll(async () => {
  test.setTimeout(120_000)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const mk = async (address: string, name: string) => {
    const r = await admin.auth.admin.createUser({
      email: address, password: PASSWORD, email_confirm: true, user_metadata: { name, age_attested: true },
    })
    if (r.error) throw new Error(r.error.message)
    userIds.push(r.data.user!.id)
    return r.data.user!.id
  }
  ids.student = await mk(email.student, 'Sana Student')
  ids.counselor = await mk(`discresolve-counselor-${stamp}@quadtest.dev`, COUNSELOR)
  ids.member = await mk(email.member, MEMBER)
  ids.ws = (must(await admin.from('workspaces')
    .insert({ name: 'Discussion resolve', owner_id: ids.student, grad_year: 2027 }).select().single()) as { id: string }).id
  must(await admin.from('workspace_members').insert([
    { workspace_id: ids.ws, user_id: ids.student, role: 'owner', perms: {} },
    { workspace_id: ids.ws, user_id: ids.counselor, role: 'advisor', perms: { essays: 'edit' } },
    // Can comment on essays, can't edit them.
    { workspace_id: ids.ws, user_id: ids.member, role: 'advisor', perms: { essays: 'comment' } },
  ]))
})

test.beforeEach(async () => {
  must(await admin.from('comments').delete().eq('workspace_id', ids.ws))
  must(await admin.from('essays').delete().eq('workspace_id', ids.ws))
  ids.essay = (must(await admin.from('essays')
    .insert({ workspace_id: ids.ws, title: 'Discussion resolve', kind: 'other', content: 'Alpha bravo charlie.' })
    .select().single()) as { id: string }).id
  ids.draft = (must(await admin.from('essay_drafts').select('id').eq('essay_id', ids.essay).single()) as { id: string }).id
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

/** A general (not anchored) comment on the essay; returns its id. */
async function seed(author: string, body: string, extra: Record<string, unknown> = {}) {
  const row = must(await admin.from('comments').insert({
    workspace_id: ids.ws, entity_type: 'essay', entity_id: ids.essay, author_id: author, body,
    kind: 'comment', status: 'open', draft_id: ids.draft, ...extra,
  }).select().single()) as { id: string }
  return row.id
}

const rows = async () =>
  must(await admin.from('comments').select('id, parent_id, body, status').eq('entity_id', ids.essay)) as
    { id: string; parent_id: string | null; body: string; status: string }[]
const statusOf = async (id: string) => (await rows()).find((r) => r.id === id)?.status

const btn = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const openCard = (page: Page, body: string) => page.locator('.note-card:not(.resolved-fold *)').filter({ hasText: body })
const foldCard = (page: Page, body: string) => page.locator('.resolved-fold .note-card').filter({ hasText: body })
const badge = (page: Page) => page.getByRole('tab', { name: /Feedback/ }).locator('.side-count')

async function openEssay(page: Page) {
  await page.goto(`/app/essays/${ids.essay}`)
  await expect(page.locator('.ProseMirror')).toContainText('charlie', { timeout: 20_000 })
}

test('Resolve moves a general comment to the settled fold, once, and Reopen brings it back', async ({ page }) => {
  const BODY = 'the ending lands well'
  const root = await seed(ids.counselor, BODY)
  const other = await seed(ids.counselor, 'a second open thought')
  const reply = await seed(ids.student, 'thanks, reworked it', { parent_id: root })
  await login(page, { email: email.student, password: PASSWORD, role: 'student' })
  await openEssay(page)
  await expect(openCard(page, BODY)).toHaveCount(1, { timeout: 15_000 })
  await expect(badge(page)).toHaveText('2')

  const resolveBtn = btn(openCard(page, BODY), COMMENT_ROW_NAMES.resolve(COUNSELOR, BODY))
  await expect(resolveBtn).toHaveText('Resolve')
  await resolveBtn.click()

  // Exactly once on the page, and that once is in the fold.
  await expect(foldCard(page, BODY)).toHaveCount(1, { timeout: 15_000 })
  await expect(page.locator('.note-card').filter({ hasText: BODY })).toHaveCount(1)
  await expect(badge(page)).toHaveText('1')
  expect(await statusOf(root)).toBe('resolved')
  expect(await statusOf(reply)).toBe('open')
  expect(await statusOf(other)).toBe('open')

  await page.locator('.resolved-fold > summary').click()
  await btn(foldCard(page, BODY), COMMENT_ROW_NAMES.reopen(COUNSELOR, BODY)).click()
  await expect(openCard(page, BODY)).toHaveCount(1, { timeout: 15_000 })
  await expect(page.locator('.resolved-fold')).toHaveCount(0)
  await expect(badge(page)).toHaveText('2')
  expect(await statusOf(root)).toBe('open')
  expect(await rows()).toHaveLength(3)
})

test('replying leaves the comment open and counted; resolving clears Today', async ({ page }) => {
  const BODY = 'overall this is close'
  const root = await seed(ids.counselor, BODY)
  await login(page, { email: email.student, password: PASSWORD, role: 'student' })
  const headline = page.locator('.brief-headline')
  const left = page.getByText(PEOPLE_COMMENTS.left(COUNSELOR, 1))
  await page.goto('/app')
  await expect(headline).toContainText(PEOPLE_COMMENTS.waiting(1), { timeout: 20_000 })
  await expect(left.first()).toBeVisible()

  await openEssay(page)
  await btn(openCard(page, BODY), COMMENT_ROW_NAMES.reply(COUNSELOR, BODY)).click()
  await openCard(page, BODY).locator('textarea').fill('done, see paragraph two')
  await btn(openCard(page, BODY), 'Send').click()
  await expect.poll(async () => (await rows()).length, { timeout: 15_000 }).toBe(2)
  await expect(openCard(page, BODY)).toContainText('done, see paragraph two')
  expect(await statusOf(root)).toBe('open')
  await expect(badge(page)).toHaveText('1')

  await btn(openCard(page, BODY), COMMENT_ROW_NAMES.resolve(COUNSELOR, BODY)).click()
  await expect.poll(() => statusOf(root), { timeout: 15_000 }).toBe('resolved')
  await expect(badge(page)).toHaveCount(0)

  await page.goto('/app')
  await expect(headline).toBeVisible({ timeout: 20_000 })
  await expect(headline).not.toContainText(PEOPLE_COMMENTS.waiting(1))
  await expect(left).toHaveCount(0)
  await expect(page.getByText(PEOPLE_COMMENTS.deck(1, 1).split(' and ')[0])).toHaveCount(0)
})

test('a commenter who cannot edit sees Resolve on their own comment only', async ({ page }) => {
  const MINE = 'mia thinks the title fits'
  const THEIRS = 'cal wants a sharper hook'
  const mine = await seed(ids.member, MINE)
  const theirs = await seed(ids.counselor, THEIRS)
  await login(page, { email: email.member, password: PASSWORD, role: 'member' })
  await openEssay(page)
  await expect(openCard(page, MINE)).toHaveCount(1, { timeout: 15_000 })
  await expect(openCard(page, THEIRS)).toHaveCount(1)
  // Not an editor: Clear is an editor's control.
  await expect(page.locator('.rail-clear')).toHaveCount(0)

  await expect(btn(openCard(page, THEIRS), COMMENT_ROW_NAMES.reply(COUNSELOR, THEIRS))).toHaveCount(1)
  await expect(openCard(page, THEIRS).getByRole('button', { name: /Resolve/ })).toHaveCount(0)
  const resolveMine = btn(openCard(page, MINE), COMMENT_ROW_NAMES.resolve(MEMBER, MINE))
  await expect(resolveMine).toHaveCount(1)
  await resolveMine.click()
  await expect(foldCard(page, MINE)).toHaveCount(1, { timeout: 15_000 })
  expect(await statusOf(mine)).toBe('resolved')
  expect(await statusOf(theirs)).toBe('open')
})

test('a view-only reader gets no Resolve, and the empty line once the last comment is settled', async ({ page }) => {
  const BODY = 'cal likes the second half'
  const root = await seed(ids.counselor, BODY)
  const setPerms = async (essays: string) =>
    must(await admin.from('workspace_members').update({ perms: { essays } })
      .eq('workspace_id', ids.ws).eq('user_id', ids.member))
  await setPerms('view')
  try {
    await login(page, { email: email.member, password: PASSWORD, role: 'member' })
    await openEssay(page)
    await expect(openCard(page, BODY)).toHaveCount(1, { timeout: 15_000 })
    await expect(openCard(page, BODY).getByRole('button')).toHaveCount(0)
    await expect(page.getByText(DISCUSSION_COPY.empty, { exact: true })).toHaveCount(0)

    must(await admin.from('comments').update({ status: 'resolved' }).eq('id', root))
    await openEssay(page)
    await expect(foldCard(page, BODY)).toHaveCount(1, { timeout: 15_000 })
    await expect(openCard(page, BODY)).toHaveCount(0)
    await expect(page.getByText(DISCUSSION_COPY.empty, { exact: true })).toBeVisible()
  } finally {
    await setPerms('comment')
  }
})

test('Clear deletes the open discussion and keeps settled comments', async ({ page }) => {
  const SETTLED = 'settled: trim the opening'
  const OPEN = 'open: check the last line'
  const settled = await seed(ids.counselor, SETTLED)
  await seed(ids.student, 'trimmed', { parent_id: settled })
  const open = await seed(ids.counselor, OPEN)
  const inline = await seed(ids.counselor, 'inline: nice word', { anchor: { quote: 'bravo' } })
  await login(page, { email: email.student, password: PASSWORD, role: 'student' })
  await openEssay(page)
  await btn(openCard(page, SETTLED), COMMENT_ROW_NAMES.resolve(COUNSELOR, SETTLED)).click()
  await expect(foldCard(page, SETTLED)).toHaveCount(1, { timeout: 15_000 })

  const clear = page.locator('.rail-clear')
  await expect(clear).toHaveAttribute('data-tip', DISCUSSION_COPY.clearTip)
  await clear.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(DISCUSSION_COPY.clearMessage)
  await dialog.locator('.btn-danger').click()
  await expect(openCard(page, OPEN)).toHaveCount(0)
  await expect.poll(() => statusOf(open), { timeout: 15_000 }).toBeUndefined()

  expect(await statusOf(settled)).toBe('resolved')
  expect(await statusOf(inline)).toBe('open')
  expect(await rows()).toHaveLength(3) // settled, its reply, inline
  await expect(foldCard(page, SETTLED)).toHaveCount(1)
  // Nothing open is left to clear.
  await expect(clear).toHaveCount(0)
})
