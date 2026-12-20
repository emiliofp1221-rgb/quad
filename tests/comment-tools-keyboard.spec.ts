/**
 * #88: the CommentThread row tools (Reply, Resolve/Reopen, Delete) must be
 * reachable by Tab with no mouse, and visible whenever one has focus.
 *
 * They used to be display:none until the row was hovered. A display:none button
 * can't take focus and nothing else in the row is focusable, so :focus-within
 * never fired and the keyboard never reached them.
 *
 * - done 1, 6: Tab from the last focusable control before a comment lands on
 *   its first tool, then each tool in turn, then leaves the row. Every focused
 *   tool is visible, not clipped, opacity > 0 and draws the focus ring. No
 *   hover() call in these tests; the mouse is parked off the page content.
 * - done 2: with no hover, getByRole('button') in the row finds all 3 tools.
 * - done 3, 4: away from focus and hover the tools are hidden and take no room;
 *   hover shows them; nothing overflows sideways at 320px and 1024px.
 * - done 5: with (hover: none) the tools show all the time.
 * - done 7: the essay workbench .comment-del is reachable by Tab without hover.
 *
 * Real local database: one student (owner) with a long name, a school on their
 * list with one open top-level comment by them (so Reply, Resolve and Delete
 * all show), and an essay with one general discussion comment. Removed in
 * afterAll.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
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

const stamp = Date.now()
const email = `cmt-tools-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'
// Long enough to press the comment head at 320px.
const NAME = 'Maximiliana Bartholomew-Okonkwo-Vanderhoeven'
const SCHOOL_BODY = `School comment ${stamp}`
const ESSAY_BODY = `Essay comment ${stamp}`

let admin: SupabaseClient
let userId = ''
let schoolId = ''
let essayId = ''

test.beforeAll(async () => {
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: NAME, age_attested: true },
  })
  if (error) throw new Error(error.message)
  userId = data.user!.id

  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: 'Comment tools test', owner_id: userId, grad_year: 2027 })
    .select()
    .single()
  if (wsErr) throw new Error(wsErr.message)
  const { error: memErr } = await admin
    .from('workspace_members')
    .insert({ workspace_id: ws.id, user_id: userId, role: 'owner', perms: {} })
  if (memErr) throw new Error(memErr.message)

  const { data: school, error: sErr } = await admin
    .from('list_schools')
    .insert({ workspace_id: ws.id, name: 'Tabbing College' })
    .select()
    .single()
  if (sErr) throw new Error(sErr.message)
  schoolId = school.id

  const { data: essay, error: eErr } = await admin
    .from('essays')
    .insert({ workspace_id: ws.id, title: 'Tab test', kind: 'personal', content: 'A line.' })
    .select()
    .single()
  if (eErr) throw new Error(eErr.message)
  essayId = essay.id

  for (const row of [
    { entity_type: 'school', entity_id: schoolId, body: SCHOOL_BODY },
    { entity_type: 'essay', entity_id: essayId, body: ESSAY_BODY },
  ]) {
    const { error: cErr } = await admin
      .from('comments')
      .insert({ workspace_id: ws.id, author_id: userId, ...row })
    if (cErr) throw new Error(cErr.message)
  }
})

test.afterAll(async () => {
  if (!admin || !userId) return
  await admin.auth.admin.deleteUser(userId).catch(() => {})
})

async function openSchool(page: Page) {
  await login(page, { email, password: PASSWORD, role: 'student' })
  await page.goto(`/app/schools/${schoolId}`)
  const row = page.locator('.comment').filter({ hasText: SCHOOL_BODY })
  await expect(row).toBeVisible()
  // Park the mouse where no comment row is.
  await page.mouse.move(0, 0)
  return row
}

/** The comment's own tools (not those of replies nested inside it). */
const toolsOf = (row: Locator) => row.locator(':scope > .comment-main > .comment-head .comment-tools')

/**
 * Focus the last focusable element that comes before `target` in document
 * order and is not inside `row`, so the next Tab is the one under test.
 */
async function focusControlBefore(page: Page, row: Locator) {
  const handle = await row.elementHandle()
  const ok = await page.evaluate((rowEl) => {
    const sel = 'a[href], button, input, textarea, select, [tabindex]:not([tabindex="-1"])'
    const all = Array.from(document.querySelectorAll<HTMLElement>(sel)).filter(
      (el) =>
        !rowEl!.contains(el) &&
        !el.hasAttribute('disabled') &&
        el.getClientRects().length > 0 &&
        el.compareDocumentPosition(rowEl!) & Node.DOCUMENT_POSITION_FOLLOWING,
    )
    const prev = all.at(-1)
    if (!prev) return false
    prev.focus()
    return document.activeElement === prev
  }, handle)
  expect(ok, 'a focusable control before the comment').toBe(true)
}

/**
 * What the user can see of the focused element: it is the topmost element at
 * its own centre (so not clipped away or covered), it has a real box, its
 * opacity and every ancestor's is above 0, and it draws an outline.
 */
const focusedSight = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement
    const r = el.getBoundingClientRect()
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    let opacity = 1
    for (let a: HTMLElement | null = el; a; a = a.parentElement) opacity *= parseFloat(getComputedStyle(a).opacity)
    const s = getComputedStyle(el)
    return {
      onTop: !!hit && (hit === el || el.contains(hit)),
      width: r.width,
      height: r.height,
      opacity,
      outline: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0,
    }
  })

/** True when the element at the centre of `btn` is `btn` (or inside it). */
const seen = (btn: Locator) =>
  btn.evaluate((el) => {
    el.scrollIntoView({ block: 'center', behavior: 'instant' })
    const r = el.getBoundingClientRect()
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    return r.width > 1 && r.height > 1 && !!hit && (hit === el || el.contains(hit))
  })

test.describe('desktop keyboard (hover: hover)', () => {
  test.use({ viewport: { width: 1024, height: 800 } })

  test('Tab reaches every tool in the row, each visible with a focus ring (done 1, 3, 6)', async ({ page }) => {
    const row = await openSchool(page)
    expect(await page.evaluate(() => matchMedia('(hover: hover)').matches)).toBe(true)
    const tools = toolsOf(row).getByRole('button')

    await focusControlBefore(page, row)
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('Tab')
      await expect(tools.nth(i)).toBeFocused()
      await expect(tools.nth(i)).toBeVisible()
      // The page scrolls smoothly (base.css), so wait for focus's scroll to settle.
      await expect.poll(async () => (await focusedSight(page)).onTop, { message: `tool ${i + 1} on top when focused` }).toBe(true)
      const sight = await focusedSight(page)
      expect(sight.outline, `tool ${i + 1} draws the focus ring`).toBe(true)
      expect(sight.width).toBeGreaterThan(1)
      expect(sight.height).toBeGreaterThan(1)
      expect(sight.opacity).toBeGreaterThan(0)
    }
    // The next Tab leaves the row.
    await page.keyboard.press('Tab')
    expect(await row.evaluate((el) => el.contains(document.activeElement))).toBe(false)

    // Focus and hover gone: the tools are hidden again (done 3).
    await expect(tools).toHaveCount(3)
    for (let i = 0; i < 3; i++) expect(await seen(tools.nth(i)), `tool ${i + 1} hidden at rest`).toBe(false)
  })

  test('getByRole finds all three tools without hover (done 2)', async ({ page }) => {
    const row = await openSchool(page)
    await expect(toolsOf(row).getByRole('button')).toHaveCount(3)
  })

  test('at rest the tools take no room; hover shows them (done 4)', async ({ page }) => {
    const row = await openSchool(page)
    // Hidden tools take no room in the head, as with display:none before.
    const box = await toolsOf(row).boundingBox()
    expect(box?.width ?? 0).toBeLessThanOrEqual(1)
    // By element, not role, so this guard also holds on the old display:none rule.
    const tools = toolsOf(row).locator('button')
    await expect(tools).toHaveCount(3)
    for (let i = 0; i < 3; i++) expect(await seen(tools.nth(i))).toBe(false)

    await row.locator(':scope > .comment-main > .comment-head').hover()
    for (let i = 0; i < 3; i++) expect(await seen(tools.nth(i)), `tool ${i + 1} shown on hover`).toBe(true)
  })

  for (const width of [320, 1024]) {
    test(`no sideways overflow at ${width}px with a long name (done 4)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      const row = await openSchool(page)
      const fits = () =>
        page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
      expect(await fits(), 'at rest').toBe(true)
      await focusControlBefore(page, row)
      await page.keyboard.press('Tab')
      await expect(toolsOf(row).getByRole('button').first()).toBeFocused()
      expect(await fits(), 'with a tool focused').toBe(true)
    })
  }

  test('essay workbench delete is reachable by Tab without hover (done 7)', async ({ page }) => {
    await login(page, { email, password: PASSWORD, role: 'student' })
    await page.goto(`/app/essays/${essayId}`)
    const card = page.locator('.note-card').filter({ hasText: ESSAY_BODY })
    await expect(card).toBeVisible()
    await page.mouse.move(0, 0)
    const del = card.locator('.comment-del').first()
    await focusControlBefore(page, card)
    // Tab from the control before the card: the first stop in it is the delete.
    await page.keyboard.press('Tab')
    await expect(del).toBeFocused()
    await expect(del).toBeVisible()
    await expect.poll(async () => (await focusedSight(page)).onTop).toBe(true)
    expect((await focusedSight(page)).opacity).toBeGreaterThan(0)
  })
})

test.describe('touch (hover: none)', () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true })

  test('the tools show all the time (done 5)', async ({ page }) => {
    const row = await openSchool(page)
    expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true)
    const tools = toolsOf(row).getByRole('button')
    await expect(tools).toHaveCount(3)
    for (let i = 0; i < 3; i++) expect(await seen(tools.nth(i)), `tool ${i + 1} on touch`).toBe(true)
  })
})
