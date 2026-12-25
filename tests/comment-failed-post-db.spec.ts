/**
 * Item #227: a comment that fails to post stays in its box, exactly as typed,
 * with "Private note" as the person set it, and one resend stores it once.
 *
 * Only the write is made to fail; what was stored is read from the database.
 * Every test starts from a fresh essay, school and task. Needs the local database.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { PLANNER_LINKS } from '../src/lib/deadlines-shape'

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
const TEXT = 'Alpha bravo charlie delta.'
/** Leading spaces and a line break: "exactly as typed" is more than the trimmed text. */
const TYPED = '  first line\nsecond line '
const SAVED = TYPED.trim()
const email = {
  student: `failpost-student-${stamp}@quadtest.dev`,
  counselor: `failpost-counselor-${stamp}@quadtest.dev`,
}
const ids = { ws: '', student: '', counselor: '', essay: '', school: '', task: '' }

const must = <T,>(r: { data: T; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message)
  return r.data
}
const insert = async (table: string, row: Record<string, unknown>) =>
  (must(await admin.from(table).insert(row).select().single()) as { id: string }).id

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
    return r.data.user!.id
  }
  ids.student = await mk(email.student, 'Sana Student')
  ids.counselor = await mk(email.counselor, 'Cal Counselor')
  ids.ws = await insert('workspaces', { name: 'Failed post', owner_id: ids.student, grad_year: 2027 })
  must(await admin.from('workspace_members').insert([
    { workspace_id: ids.ws, user_id: ids.student, role: 'owner', perms: {} },
    { workspace_id: ids.ws, user_id: ids.counselor, role: 'advisor',
      perms: { essays: 'comment', schools: 'comment', planning: 'comment' } },
  ]))
})

test.beforeEach(async () => {
  for (const table of ['comments', 'notifications', 'activity', 'essays', 'tasks', 'list_schools']) {
    must(await admin.from(table).delete().eq('workspace_id', ids.ws))
  }
  ids.essay = await insert('essays', { workspace_id: ids.ws, title: 'Failed post', kind: 'other', content: TEXT })
  ids.school = await insert('list_schools', { workspace_id: ids.ws, name: 'Testing College' })
  ids.task = await insert('tasks', { workspace_id: ids.ws, title: 'Ask for a transcript' })
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of [ids.student, ids.counselor]) {
    if (id) await admin.auth.admin.deleteUser(id).catch(() => {})
  }
})

type Row = {
  body: string; visibility: string; parent_id: string | null; tag: string | null
  suggestion: { original: string; replacement: string } | null
}
/** What the counselor's own sends stored (seeded comments are the student's). */
const stored = async () =>
  must(await admin.from('comments').select('body, visibility, parent_id, tag, suggestion')
    .eq('workspace_id', ids.ws).eq('author_id', ids.counselor)) as Row[]

const seedComment = (entity_type: string, entity_id: string) =>
  insert('comments', {
    workspace_id: ids.ws, entity_type, entity_id, author_id: ids.student, body: 'a question', visibility: 'shared',
  })

/** Make inserts into `table` fail until the returned function is called. */
async function failInserts(page: Page, table: string, how: 'refused' | 'offline' = 'refused') {
  let failing = true
  let failed = 0
  await page.route(`**/rest/v1/${table}*`, async (route) => {
    if (!failing || route.request().method() !== 'POST') return route.fallback()
    failed++
    if (how === 'offline') return route.abort('internetdisconnected')
    return route.fulfill({
      status: 403,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({ code: '42501', message: 'row-level security', details: null, hint: null }),
    })
  })
  return { restore: () => { failing = false }, count: () => failed }
}

const input = (box: Locator) => box.locator('.composer-input')
const send = (box: Locator) => box.getByRole('button', { name: 'Send' })
const lock = (box: Locator) => box.locator('.composer-actions button[aria-pressed]')
const errorToast = (page: Page) => page.locator('.toast.is-error')

const signIn = (page: Page) => login(page, { email: email.counselor, password: PASSWORD, role: 'counselor' })

async function openEssay(page: Page) {
  await signIn(page)
  await page.goto(`/app/essays/${ids.essay}`)
  await expect(page.locator('.ProseMirror')).toContainText(TEXT, { timeout: 20_000 })
}
async function openSchool(page: Page) {
  await signIn(page)
  await page.goto(`/app/schools/${ids.school}`)
  await expect(page.locator('.thread')).toBeVisible({ timeout: 20_000 })
}
async function openTask(page: Page) {
  await signIn(page)
  await page.goto(PLANNER_LINKS.todos)
  await page.getByText('Ask for a transcript').first().click({ timeout: 20_000 })
  await expect(page.getByRole('dialog').locator('.thread')).toBeVisible()
}

/** Select "bravo" and open the card from the selection bar. */
async function openCard(page: Page, button: 'Comment' | 'Suggest edit') {
  await page.evaluate((word) => {
    type Node = { isText: boolean; text?: string }
    const { editor } = document.querySelector('.ProseMirror') as Element & {
      editor: {
        state: { doc: { descendants: (f: (n: Node, pos: number) => void) => void } }
        commands: { setTextSelection: (r: { from: number; to: number }) => boolean }
      }
    }
    editor.state.doc.descendants((n, pos) => {
      const i = n.isText ? n.text!.indexOf(word) : -1
      if (i >= 0) editor.commands.setTextSelection({ from: pos + i, to: pos + i + word.length })
    })
  }, 'bravo')
  await page.locator('.sel-bar').getByRole('button', { name: button, exact: true }).click()
}

const generalBox = (page: Page) => page.locator('.composer').last()
const threadBox = (page: Page) => page.locator('.thread > .composer')

type Place = {
  name: string
  hasLock: boolean
  /** The box closes after a successful post; otherwise it stays, empty. */
  closes: boolean
  open: (page: Page) => Promise<Locator>
}
const PLACES: Place[] = [
  { name: 'a school Comments box', hasLock: true, closes: false,
    open: async (page) => { await openSchool(page); return threadBox(page) } },
  { name: 'a task Comments box', hasLock: true, closes: false,
    open: async (page) => { await openTask(page); return threadBox(page) } },
  { name: 'a reply in a Comments box', hasLock: false, closes: true,
    open: async (page) => {
      await seedComment('school', ids.school)
      await openSchool(page)
      await page.locator('.comment').hover() // its tools only show on hover
      await page.locator('.comment .btn-icon[data-tip="Reply"]').click()
      return page.locator('.comment .composer')
    } },
  { name: 'Overall thoughts', hasLock: true, closes: false,
    open: async (page) => { await openEssay(page); return generalBox(page) } },
  { name: 'a reply on the essay page', hasLock: false, closes: true,
    open: async (page) => {
      await seedComment('essay', ids.essay)
      await openEssay(page)
      await page.locator('.note-card .reply-btn').click()
      return page.locator('.note-card .composer')
    } },
  { name: 'a comment on selected text', hasLock: true, closes: true,
    open: async (page) => {
      await openEssay(page)
      await openCard(page, 'Comment')
      return page.locator('.compose-card .composer')
    } },
]

for (const place of PLACES) {
  test(`${place.name}: a failed post keeps everything, and one resend stores it once`, async ({ page }) => {
    const box = await place.open(page)
    const writes = await failInserts(page, 'comments')
    await input(box).fill(TYPED)
    if (place.hasLock) await lock(box).click()

    await send(box).click()
    await expect(errorToast(page)).toHaveCount(1)
    expect(writes.count()).toBe(1)
    await expect(input(box)).toHaveValue(TYPED)
    if (place.hasLock) await expect(lock(box)).toHaveAttribute('aria-pressed', 'true')
    expect(await stored()).toEqual([])

    writes.restore()
    await send(box).click()
    if (place.closes) await expect(box).toHaveCount(0)
    else {
      await expect(input(box)).toHaveValue('')
      await expect(lock(box)).toHaveAttribute('aria-pressed', 'false')
    }
    const rows = await stored()
    expect(rows.map((r) => [r.body, r.visibility])).toEqual([[SAVED, place.hasLock ? 'private' : 'shared']])
  })
}

test('offline, sent by the keyboard shortcut: the text and the private switch stay', async ({ page }) => {
  await openEssay(page)
  const box = generalBox(page)
  const writes = await failInserts(page, 'comments', 'offline')
  await input(box).fill(TYPED)
  await lock(box).click()
  for (const n of [1, 2]) {
    await input(box).press('Control+Enter')
    await expect(errorToast(page)).toHaveCount(n)
    await expect(input(box)).toHaveValue(TYPED)
    await expect(lock(box)).toHaveAttribute('aria-pressed', 'true')
  }
  writes.restore()
  await input(box).press('Control+Enter')
  await expect(input(box)).toHaveValue('')
  expect((await stored()).map((r) => [r.body, r.visibility])).toEqual([[SAVED, 'private']])
})

test('a failed comment on selected text keeps its card, quote and tag', async ({ page }) => {
  await openEssay(page)
  await openCard(page, 'Comment')
  const card = page.locator('.compose-card')
  const tag = card.locator('.filter-chip').first()
  await tag.click()
  await input(card).fill(TYPED)
  const writes = await failInserts(page, 'comments')
  await send(card).click()
  await expect(errorToast(page)).toHaveCount(1)
  await expect(card.locator('.sel-quote')).toHaveText('bravo')
  await expect(tag).toHaveAttribute('aria-pressed', 'true')
  await expect(input(card)).toHaveValue(TYPED)
  writes.restore()
  await send(card).click()
  await expect(card).toHaveCount(0)
  expect((await stored()).map((r) => [r.body, r.tag])).toEqual([[SAVED, 'praise']])
})

test('a failed suggested edit keeps its card, quote, replacement and reason', async ({ page }) => {
  await openEssay(page)
  await openCard(page, 'Suggest edit')
  const card = page.locator('.compose-card')
  const replacement = card.getByLabel('Replacement text')
  await replacement.fill('brave')
  await input(card).fill(TYPED)
  const writes = await failInserts(page, 'comments')
  await send(card).click()
  await expect(errorToast(page)).toHaveCount(1)
  await expect(card.locator('.sel-quote')).toHaveText('bravo')
  await expect(replacement).toHaveValue('brave')
  await expect(input(card)).toHaveValue(TYPED)
  writes.restore()
  await send(card).click()
  await expect(card).toHaveCount(0)
  expect((await stored()).map((r) => [r.body, r.suggestion])).toEqual([
    [SAVED, { original: 'bravo', replacement: 'brave' }],
  ])
})

for (const name of ['a school Comments box', 'Overall thoughts']) {
  test(`${name}: a saved comment empties the box even when its notification and activity entry fail`, async ({ page }) => {
    const box = await PLACES.find((p) => p.name === name)!.open(page)
    const notices = await failInserts(page, 'notifications')
    const feed = await failInserts(page, 'activity')
    await input(box).fill(TYPED)
    await send(box).click()
    await expect(input(box)).toHaveValue('')
    await expect.poll(() => [notices.count(), feed.count()]).toEqual([1, 1])
    await expect(errorToast(page)).toHaveCount(0)
    await expect(input(box)).toHaveValue('')
    expect((await stored()).map((r) => [r.body, r.visibility])).toEqual([[SAVED, 'shared']])
  })
}
