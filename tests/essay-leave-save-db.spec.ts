/**
 * Item #254: words typed just before leaving an essay reach the plain copies
 * (essays.content and essay_drafts.content) that the rest of Quad reads.
 *
 * Every test types, leaves by an in-app link well inside the 800 ms autosave
 * delay, and reads the database. Some hold or fail a save on its way out.
 * Every test starts from a fresh essay. Needs the local database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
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
// Independent tests that reset one shared workspace: in order, never at once.
test.describe.configure({ mode: 'default', timeout: 120_000 })

let admin: SupabaseClient
const stamp = Date.now()
const PASSWORD = 'quadtest123'
const START = 'Alpha bravo charlie.'
const email = {
  student: `leave-student-${stamp}@quadtest.dev`,
  viewer: `leave-viewer-${stamp}@quadtest.dev`,
}
const ids = { ws: '', essay: '' }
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
  const student = await mk(email.student, 'Lea Student')
  const viewer = await mk(email.viewer, 'Vic Viewer')
  ids.ws = (must(await admin.from('workspaces')
    .insert({ name: 'Leave save', owner_id: student, grad_year: 2027 }).select().single()) as { id: string }).id
  must(await admin.from('workspace_members').insert([
    { workspace_id: ids.ws, user_id: student, role: 'owner', perms: {} },
    { workspace_id: ids.ws, user_id: viewer, role: 'advisor', perms: { essays: 'view' } },
  ]))
})

async function freshEssay(content: string, status: string) {
  must(await admin.from('essays').delete().eq('workspace_id', ids.ws))
  ids.essay = (must(await admin.from('essays')
    .insert({ workspace_id: ids.ws, title: 'Leave save', kind: 'other', content, status })
    .select().single()) as { id: string }).id
}

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

/** What the two tables hold, with the rich copy boiled down to its text. */
async function stored() {
  const essay = must(await admin.from('essays')
    .select('content, status, active_draft_id').eq('id', ids.essay).single()) as {
    content: string; status: string; active_draft_id: string | null
  }
  const drafts = must(await admin.from('essay_drafts')
    .select('id, content, content_rich').eq('essay_id', ids.essay)) as {
    id: string; content: string; content_rich: unknown
  }[]
  const text = (n: unknown): string => {
    const node = n as { text?: string; content?: unknown[] } | null
    return node?.text ?? (node?.content ?? []).map(text).join('')
  }
  const open = drafts.find((d) => d.id === essay.active_draft_id) ?? drafts[0]
  return { essay: essay.content, draft: open?.content, rich: text(open?.content_rich), status: essay.status }
}

const holds = (text: string, status: string) => ({ essay: text, draft: text, rich: text, status })
const editor = (page: Page) => page.locator('.ProseMirror')

async function openEssay(page: Page, who: keyof typeof email = 'student') {
  await login(page, { email: email[who], password: PASSWORD, role: who })
  await page.goto(`/app/essays/${ids.essay}`)
  await expect(editor(page)).toBeVisible({ timeout: 20_000 })
}

/** Type at the end of the essay in one go. */
async function type(page: Page, text: string) {
  await editor(page).focus()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText(text)
}

/** Follow the nav link to the Essays list at once: the click runs in the page,
    so no locator wait can use up the autosave delay. */
async function leave(page: Page) {
  await page.evaluate(() => {
    const link = [...document.querySelectorAll('a')].find((a) => a.getAttribute('href') === '/app/essays')
    if (!link) throw new Error('no in-app link to the Essays list')
    link.click()
  })
  await expect(editor(page)).toHaveCount(0)
}

type Table = 'essays' | 'essay_drafts'
const isSave = (route: Route) => route.request().method() === 'PATCH'

/** Keep the first save to `table` from reaching the database until release(). */
async function holdFirstSave(page: Page, table: Table) {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  let caught!: () => void
  const held = new Promise<void>((r) => { caught = r })
  let first = true
  await page.route(`**/rest/v1/${table}?*`, async (route) => {
    if (!isSave(route) || !first) return route.fallback()
    first = false
    caught()
    await gate
    await route.continue()
  })
  return { release, held }
}

const SETTLE = 1_500 // long enough for a write that should not come

for (const [before, after] of [['not_started', 'drafting'], ['final', 'final']] as const) {
  test(`typing and leaving at once saves the words (${before} becomes ${after})`, async ({ page }) => {
    await freshEssay('', before)
    await openEssay(page)
    await type(page, 'One two three four.')
    await leave(page)
    await expect.poll(stored, { timeout: 20_000 }).toEqual(holds('One two three four.', after))
  })
}

test('the Essays list shows the new word count without a reload', async ({ page }) => {
  await freshEssay(START, 'drafting')
  await openEssay(page)
  await type(page, ' Delta echo.')
  await leave(page)
  const counts = page.locator('.essay-counts .meta').first()
  await expect(counts).toHaveText(/^5\b/, { timeout: 15_000 })
})

for (const table of ['essay_drafts', 'essays'] as const) {
  test(`an earlier save still on its way to ${table} never replaces newer words`, async ({ page }) => {
    await freshEssay(START, 'drafting')
    await openEssay(page)
    const save = await holdFirstSave(page, table)
    await type(page, ' Older.')
    await save.held
    await type(page, ' Newer.')
    await leave(page)
    await page.waitForTimeout(SETTLE) // a leave-page write that didn't wait would land now
    save.release()
    await expect.poll(stored, { timeout: 20_000 }).toEqual(holds(`${START} Older. Newer.`, 'drafting'))
    await page.waitForTimeout(SETTLE)
    expect(await stored()).toEqual(holds(`${START} Older. Newer.`, 'drafting'))
  })
}

test('a save that finishes after more typing does not cancel the leave-page save', async ({ page }) => {
  await freshEssay(START, 'drafting')
  await openEssay(page)
  const save = await holdFirstSave(page, 'essays')
  await type(page, ' Older.')
  await save.held
  const finished = page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname === '/rest/v1/essays',
  )
  await type(page, ' Newer.')
  save.release()
  await finished
  await page.waitForTimeout(100) // the app has handled the answer; the next autosave is not due
  await leave(page)
  await expect.poll(stored, { timeout: 20_000 }).toEqual(holds(`${START} Older. Newer.`, 'drafting'))
})

test('words whose autosave failed are saved on leaving', async ({ page }) => {
  await freshEssay(START, 'drafting')
  await openEssay(page)
  let refused = 0
  const refuse = async (route: Route) => {
    if (!isSave(route)) return route.fallback()
    refused += 1
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"refused"}' })
  }
  await page.route('**/rest/v1/essays?*', refuse)
  await page.route('**/rest/v1/essay_drafts?*', refuse)
  await type(page, ' Delta.')
  await expect.poll(() => refused).toBe(2)
  await page.waitForTimeout(300)
  await page.unroute('**/rest/v1/essays?*', refuse)
  await page.unroute('**/rest/v1/essay_drafts?*', refuse)
  await leave(page)
  await expect.poll(stored, { timeout: 20_000 }).toEqual(holds(`${START} Delta.`, 'drafting'))
})

test('undoing and leaving at once saves the undone text', async ({ page }) => {
  await freshEssay(START, 'drafting')
  await openEssay(page)
  await type(page, ' Delta.')
  await expect.poll(stored, { timeout: 20_000 }).toEqual(holds(`${START} Delta.`, 'drafting'))
  await page.waitForTimeout(300) // the autosave has finished; nothing is left to save
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(editor(page)).toHaveText(START)
  await leave(page)
  await expect.poll(stored, { timeout: 20_000 }).toEqual(holds(START, 'drafting'))
})

for (const who of ['student', 'viewer'] as const) {
  test(`opening and leaving without typing sends no save (${who})`, async ({ page }) => {
    await freshEssay(START, 'not_started')
    const saves: string[] = []
    page.on('request', (r) => {
      const { pathname } = new URL(r.url())
      if (r.method() === 'PATCH' && /\/(essays|essay_drafts)$/.test(pathname)) saves.push(pathname)
    })
    await openEssay(page, who)
    await expect(editor(page)).toContainText(START)
    if (who === 'viewer') {
      await expect(editor(page)).toHaveAttribute('contenteditable', 'false')
      await editor(page).click()
      await page.keyboard.type('nope')
    }
    await leave(page)
    await page.waitForTimeout(SETTLE)
    expect(saves).toEqual([])
    expect(await stored()).toMatchObject({ essay: START, status: 'not_started' })
  })
}

test('a leave-page save that fails raises no unhandled error', async ({ page }) => {
  await freshEssay(START, 'drafting')
  await openEssay(page)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  let failed = 0
  for (const table of ['essays', 'essay_drafts']) {
    await page.route(`**/rest/v1/${table}?*`, async (route) => {
      if (!isSave(route)) return route.fallback()
      failed += 1
      return route.abort()
    })
  }
  await type(page, ' Delta.')
  await leave(page)
  await expect.poll(() => failed, { timeout: 8_000 }).toBe(2)
  await page.waitForTimeout(SETTLE)
  expect(errors).toEqual([])
})
