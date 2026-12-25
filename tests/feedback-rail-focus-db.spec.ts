/**
 * Item #201: a button that takes its comment card out of the essay's Feedback
 * rail must not drop focus on the page body.
 *
 * Focus goes to the next open card's Reply (else the nearest one before it,
 * else the Feedback tab); after Reopen, to the settled fold's summary (else the
 * tab). It never goes to Delete, and never leaves a place the person moved to.
 *
 * Every test starts from a fresh essay. Names come from COMMENT_ROW_NAMES.
 * Needs the local database.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { COMMENT_ROW_NAMES } from '../src/app/row-actions-copy'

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
const email = {
  student: `railfocus-student-${stamp}@quadtest.dev`,
}
const ids = { student: '', counselor: '', ws: '', essay: '', draft: '' }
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
  ids.counselor = await mk(`railfocus-counselor-${stamp}@quadtest.dev`, COUNSELOR)
  ids.ws = (must(await admin.from('workspaces')
    .insert({ name: 'Rail focus', owner_id: ids.student, grad_year: 2027 }).select().single()) as { id: string }).id
  must(await admin.from('workspace_members').insert([
    { workspace_id: ids.ws, user_id: ids.student, role: 'owner', perms: {} },
    { workspace_id: ids.ws, user_id: ids.counselor, role: 'advisor', perms: { essays: 'edit' } },
  ]))
})

test.beforeEach(async () => {
  must(await admin.from('comments').delete().eq('workspace_id', ids.ws))
  must(await admin.from('essays').delete().eq('workspace_id', ids.ws))
  ids.essay = (must(await admin.from('essays')
    .insert({ workspace_id: ids.ws, title: 'Rail focus', kind: 'other', content: 'Alpha bravo charlie.' })
    .select().single()) as { id: string }).id
  ids.draft = (must(await admin.from('essay_drafts').select('id').eq('essay_id', ids.essay).single()) as { id: string }).id
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

/** An open comment on the essay (general unless `extra` says so); returns its id. */
async function seed(author: string, body: string, extra: Record<string, unknown> = {}) {
  const row = must(await admin.from('comments').insert({
    workspace_id: ids.ws, entity_type: 'essay', entity_id: ids.essay, author_id: author, body,
    kind: 'comment', status: 'open', draft_id: ids.draft, ...extra,
  }).select().single()) as { id: string }
  return row.id
}

const statusOf = async (id: string) =>
  (must(await admin.from('comments').select('status').eq('id', id).maybeSingle()) as { status: string } | null)?.status

const btn = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const { reply, resolve: resolveName, reopen, remove, pass, accept } = COMMENT_ROW_NAMES
const replyBtn = (page: Page, body: string) => btn(page, reply(COUNSELOR, body))
const tabBtn = (page: Page) => page.getByRole('tab', { name: /Feedback/ })
const summary = (page: Page) => page.locator('.resolved-fold > summary')
const inline = (quote: string) => ({ anchor: { quote } })
const edit = (quote: string) => ({
  kind: 'suggestion', anchor: { quote }, suggestion: { original: quote, replacement: quote.toUpperCase() },
})

async function openEssay(page: Page) {
  await page.goto(`/app/essays/${ids.essay}`)
  await expect(page.locator('.ProseMirror')).toContainText('charlie', { timeout: 20_000 })
}

/** Sign in as the student and open the essay with `body`'s card showing. */
async function open(page: Page, body: string) {
  await login(page, { email: email.student, password: PASSWORD, role: 'student' })
  await openEssay(page)
  await expect(replyBtn(page, body)).toHaveCount(1, { timeout: 15_000 })
}

const scrollY = (page: Page) => page.evaluate(() => window.scrollY)

/** Wait out the page's smooth scroll: `b` is on screen and scrollY holds still. */
async function settleOn(page: Page, b: Locator) {
  await expect(b).toBeInViewport()
  let last = -1
  let still = 0
  await expect.poll(async () => {
    const y = await scrollY(page)
    still = y === last ? still + 1 : 0
    last = y
    return still
  }, { intervals: [100] }).toBeGreaterThanOrEqual(3)
  return last
}

/** Press a button from the keyboard and wait until it has left the page. */
async function press(page: Page, name: string) {
  const b = btn(page, name)
  await expect(b).toHaveCount(1)
  await b.focus()
  await settleOn(page, b) // focusing it starts a smooth scroll
  await page.keyboard.press('Enter')
  await expect(b).toHaveCount(0, { timeout: 15_000 })
}

/** Focused, ringed, and nothing (sticky tabs, phone bar) covers it. */
async function expectFocusSeen(target: Locator) {
  await expect(target).toBeFocused()
  await expect.poll(() => target.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return [r.top + 2, r.bottom - 2].every((y) =>
      el.contains(document.elementFromPoint(r.left + r.width / 2, y)))
  })).toBe(true)
  expect(await target.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid')
}

/** Hold every comment write until the returned function is called. */
async function holdWrites(page: Page) {
  let release = () => {}
  const gate = new Promise<void>((r) => { release = r })
  await page.route('**/rest/v1/comments*', async (route) => {
    if (route.request().method() === 'PATCH') await gate
    await route.continue()
  })
  return release
}

for (const width of [1280, 375]) {
  test(`Resolve moves focus to the next card's Reply, seen, at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 })
    await seed(ids.counselor, 'inline one', inline('Alpha'))
    await seed(ids.counselor, 'inline two', inline('bravo'))
    await seed(ids.counselor, 'general one')
    await seed(ids.counselor, 'general two')
    await open(page, 'general two')

    await press(page, resolveName(COUNSELOR, 'inline one'))
    await expectFocusSeen(replyBtn(page, 'inline two'))
    // Across the list boundary, then within Discussion.
    await press(page, resolveName(COUNSELOR, 'inline two'))
    await expectFocusSeen(replyBtn(page, 'general one'))
    await press(page, resolveName(COUNSELOR, 'general one'))
    await expectFocusSeen(replyBtn(page, 'general two'))
  })
}

test('with no card after it, focus goes to the nearest before it, in view, then to the tab', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 })
  await seed(ids.counselor, 'first')
  await seed(ids.counselor, 'nearest ' + 'long words '.repeat(120).trim())
  const last = 'last ' + 'more words '.repeat(120).trim()
  await seed(ids.counselor, last)
  await open(page, 'first')
  await press(page, resolveName(COUNSELOR, last))
  await expectFocusSeen(replyBtn(page, 'nearest ' + 'long words '.repeat(120).trim()))
  await press(page, resolveName(COUNSELOR, 'nearest ' + 'long words '.repeat(120).trim()))
  await expectFocusSeen(replyBtn(page, 'first'))
  await press(page, resolveName(COUNSELOR, 'first'))
  await expectFocusSeen(tabBtn(page))
})

test('Pass, and Delete on each kind of card, follow the same rule', async ({ page }) => {
  await seed(ids.counselor, 'edit one', edit('Alpha'))
  await seed(ids.counselor, 'edit two', edit('bravo'))
  await seed(ids.counselor, 'inline one', inline('charlie'))
  await seed(ids.counselor, 'general one')
  await seed(ids.counselor, 'general two')
  await open(page, 'general two')
  await press(page, pass(COUNSELOR, 'edit one'))
  await expectFocusSeen(replyBtn(page, 'edit two'))
  await press(page, remove(COUNSELOR, 'edit two'))
  await expectFocusSeen(replyBtn(page, 'inline one'))
  await press(page, remove(COUNSELOR, 'inline one'))
  await expectFocusSeen(replyBtn(page, 'general one'))
  await press(page, remove(COUNSELOR, 'general one'))
  await expectFocusSeen(replyBtn(page, 'general two'))
})

test('a card whose reply box is open has no Reply button and is skipped', async ({ page }) => {
  await seed(ids.counselor, 'one')
  await seed(ids.counselor, 'two')
  await seed(ids.counselor, 'three')
  await open(page, 'three')
  await replyBtn(page, 'two').click()
  await expect(replyBtn(page, 'two')).toHaveCount(0)
  await press(page, resolveName(COUNSELOR, 'one'))
  await expectFocusSeen(replyBtn(page, 'three'))
})

test('Reopen moves focus to the settled summary, then to the tab when the fold has gone', async ({ page }) => {
  await seed(ids.counselor, 'still open')
  await seed(ids.counselor, 'settled one', { status: 'resolved' })
  await seed(ids.counselor, 'settled two', { status: 'resolved' })
  await open(page, 'still open')
  await summary(page).click()
  await press(page, reopen(COUNSELOR, 'settled one'))
  await expectFocusSeen(summary(page))
  await press(page, reopen(COUNSELOR, 'settled two'))
  await expect(summary(page)).toHaveCount(0)
  await expectFocusSeen(tabBtn(page))
})

for (const place of ['the essay text', 'a reply box'] as const) {
  test(`focus stays in ${place} when the person moved there before the card left`, async ({ page }) => {
    await seed(ids.counselor, 'one')
    await seed(ids.counselor, 'two')
    await open(page, 'two')
    const release = await holdWrites(page)
    await btn(page, resolveName(COUNSELOR, 'one')).focus()
    await page.keyboard.press('Enter')
    if (place === 'a reply box') await replyBtn(page, 'two').click()
    else await page.locator('.ProseMirror').click()
    const there = place === 'a reply box'
      ? page.locator('.note-card textarea') : page.locator('.ProseMirror')
    await expect(there).toBeFocused()
    release()
    await expect(replyBtn(page, 'one')).toHaveCount(0, { timeout: 15_000 })
    await expect(summary(page)).toHaveCount(1)
    await page.waitForTimeout(300)
    await expect(there).toBeFocused()
  })
}

test('a card someone else settles moves focus only when focus was inside it', async ({ page }) => {
  const one = await seed(ids.counselor, 'one')
  const two = await seed(ids.counselor, 'two')
  await seed(ids.counselor, 'three')
  await open(page, 'three')
  await page.waitForTimeout(3000) // the realtime channel joins
  const settle = async (id: string) =>
    must(await admin.from('comments').update({ status: 'resolved' }).eq('id', id))

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await settle(one)
  await expect(replyBtn(page, 'one')).toHaveCount(0, { timeout: 15_000 })
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)

  await btn(page, resolveName(COUNSELOR, 'two')).focus()
  await settle(two)
  await expect(replyBtn(page, 'two')).toHaveCount(0, { timeout: 15_000 })
  await expect(replyBtn(page, 'three')).toBeFocused()
})

test('focus that left a card for the page body stays there when someone else settles the card', async ({ page }) => {
  const one = await seed(ids.counselor, 'one')
  await seed(ids.counselor, 'two')
  await open(page, 'two')
  await page.waitForTimeout(3000) // the realtime channel joins
  await btn(page, resolveName(COUNSELOR, 'one')).focus()
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  must(await admin.from('comments').update({ status: 'resolved' }).eq('id', one))
  await expect(replyBtn(page, 'one')).toHaveCount(0, { timeout: 15_000 })
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
})

test('focus stays on the pressed button when the update fails', async ({ page }) => {
  const one = await seed(ids.counselor, 'one')
  await seed(ids.counselor, 'two')
  await open(page, 'two')
  await page.route('**/rest/v1/comments*', (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 403, contentType: 'application/json', body: '{"message":"denied"}' })
      : route.continue())
  const b = btn(page, resolveName(COUNSELOR, 'one'))
  await b.focus()
  const reloaded = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().includes('/rest/v1/comments'))
  await page.keyboard.press('Enter')
  await reloaded
  await page.waitForTimeout(500)
  await expect(b).toBeFocused()
  expect(await statusOf(one)).toBe('open')
})

for (const kind of ['focuses the button', 'leaves the button unfocused, as Safari does'] as const) {
  test(`a mouse click that ${kind} moves focus without scrolling`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 500 })
    // The next card's Reply is far below the fold.
    await seed(ids.counselor, 'one')
    const tall = 'tall ' + 'long words '.repeat(300).trim()
    await seed(ids.counselor, tall)
    await open(page, 'one')
    if (kind !== 'focuses the button') {
      await page.evaluate(() => document.addEventListener('mousedown', (e) => e.preventDefault(), true))
    }
    const b = btn(page, resolveName(COUNSELOR, 'one'))
    await b.scrollIntoViewIfNeeded()
    const before = await settleOn(page, b)
    const box = (await b.boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(b).toHaveCount(0, { timeout: 15_000 })
    await expect(replyBtn(page, tall)).toBeFocused()
    await page.waitForTimeout(500)
    expect(await scrollY(page)).toBe(before)
    await expect(replyBtn(page, tall)).not.toBeInViewport()
  })
}

test('a mouse click that sends focus to the Feedback tab does not scroll', async ({ page }) => {
  // A long essay, so the page stays scrolled, tabs stuck, once the card has gone.
  must(await admin.from('essays').update({ content: 'Alpha bravo charlie.' + '\n\nmore essay text here'.repeat(80) })
    .eq('id', ids.essay))
  await page.setViewportSize({ width: 1280, height: 600 })
  await seed(ids.counselor, 'only')
  await open(page, 'only')
  await tabBtn(page).evaluate((el) =>
    window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 60, behavior: 'instant' }))
  const b = btn(page, resolveName(COUNSELOR, 'only'))
  const before = await settleOn(page, b)
  expect(before).toBeGreaterThan(0)
  const box = (await b.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(b).toHaveCount(0, { timeout: 15_000 })
  await expect(tabBtn(page)).toBeFocused()
  await page.waitForTimeout(1000)
  expect(await scrollY(page)).toBe(before)
})

test('Accept leaves focus in the essay text', async ({ page }) => {
  await seed(ids.counselor, 'edit one', edit('Alpha'))
  await seed(ids.counselor, 'edit two', edit('bravo'))
  await open(page, 'edit two')
  await press(page, accept(COUNSELOR, 'edit one'))
  await page.waitForTimeout(300)
  await expect(page.locator('.ProseMirror')).toBeFocused()
  await expect(page.locator('.ProseMirror')).toContainText('ALPHA')
})
