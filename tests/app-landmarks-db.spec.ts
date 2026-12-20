/**
 * #138: every /app page has one main landmark and a skip link, and the essay
 * workbench's editor, private-note toggle and comment-card buttons have names.
 *
 * - done 1 (invariant): signed in as a student and as a counselor, every /app
 *   route the role can reach (the plan's list, every link in the section rail,
 *   and an essay, a student file and the UC page) has exactly one
 *   `main,[role=main]` once it has loaded.
 * - done 2: the first Tab focuses A11Y_COPY.skipToContent, which is off-screen
 *   until then and on-screen while focused; Enter puts focus on the main
 *   landmark and the next Tab lands on a control inside it, not in the
 *   masthead. Checked on /app and the essay workbench at desktop width, and on
 *   /app/settings at 375 px, where the rail has to scroll to its active link.
 * - done 3: the essay workbench exposes exactly one banner.
 * - done 4: the editor textbox is named by the essay title, for the owner
 *   (editable) and the counselor (read-only); typing still works for the owner.
 *   The "Essay text" fallback is a pure check on essayEditorName.
 * - done 5: the private-note toggle is named A11Y_COPY.privateNote both off and
 *   on, aria-pressed carries the state, and the word is visible in both.
 * - done 6: Resolve and Reply on the inline comment cards are named by
 *   COMMENT_ROW_NAMES.resolve/reply, and no two cards share a name.
 *
 * Real local database: a student (owner) and a counselor (advisor, default
 * essays perm 'comment', so the editor is read-only for them) in one workspace.
 * One essay with two inline comments by the counselor. Both users are removed
 * in afterAll.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { A11Y_COPY, essayEditorName } from '../src/lib/a11y-copy'
import { COMMENT_ROW_NAMES } from '../src/app/row-actions-copy'
import { essayFeedbackPath } from '../src/lib/essay-links'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)

const stamp = Date.now()
const PASSWORD = 'quadtest123'
const studentEmail = `landmarks-s-${stamp}@quadtest.dev`
const counselorEmail = `landmarks-c-${stamp}@quadtest.dev`
const COUNSELOR = 'Rosa Landmark'
const TITLE = `Landmark personal statement ${stamp}`
const PARAS = ['The first paragraph opens on a kitchen table.', 'The second paragraph moves to the bus stop.']
const COMMENTS = [`Tighten this opening ${stamp}`, `Say more about the bus ${stamp}`]

let admin: SupabaseClient
let studentId = ''
let counselorId = ''
let wsId = ''
let essayId = ''

async function makeUser(email: string, name: string) {
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name, age_attested: true },
  })
  if (error) throw new Error(error.message)
  return data.user!.id
}

test.beforeAll(async () => {
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  studentId = await makeUser(studentEmail, 'Ines Landmark')
  counselorId = await makeUser(counselorEmail, COUNSELOR)

  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: 'Landmarks test', owner_id: studentId, grad_year: 2027 })
    .select()
    .single()
  if (wsErr) throw new Error(wsErr.message)
  wsId = ws.id
  const { error: memErr } = await admin.from('workspace_members').insert([
    { workspace_id: wsId, user_id: studentId, role: 'owner', perms: {} },
    { workspace_id: wsId, user_id: counselorId, role: 'advisor', perms: {} },
  ])
  if (memErr) throw new Error(memErr.message)

  const { data: es, error: eErr } = await admin
    .from('essays')
    .insert({ workspace_id: wsId, title: TITLE, kind: 'personal', content: PARAS.join('\n\n') })
    .select()
    .single()
  if (eErr) throw new Error(eErr.message)
  essayId = es.id

  const { error: cErr } = await admin.from('comments').insert(
    COMMENTS.map((body, i) => ({
      workspace_id: wsId,
      author_id: counselorId,
      entity_type: 'essay',
      entity_id: essayId,
      body,
      anchor: { quote: PARAS[i].slice(4, 20) },
    })),
  )
  if (cErr) throw new Error(cErr.message)
})

test.afterAll(async () => {
  if (!admin) return
  for (const id of [studentId, counselorId]) if (id) await admin.auth.admin.deleteUser(id).catch(() => {})
})

const MAINS = 'main,[role=main]'

/** The plan's list; routes a role can't reach redirect and are still checked where they land. */
const PLAN_ROUTES = [
  '/app',
  '/app/essays',
  '/app/schools',
  '/app/planner',
  '/app/students',
  '/app/people',
  '/app/notes',
  '/app/profile',
  '/app/materials',
  '/app/decisions',
  '/app/chat',
  '/app/settings',
  '/app/aid',
  '/app/essays/uc',
]

async function settle(page: Page) {
  // Some pages keep polling; past 8s, the count below still polls the DOM.
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {})
  await expect(page.locator('.mast-rail')).toBeVisible({ timeout: 20_000 })
}

/** Visits every route and returns those that do not have exactly one main. */
async function mainCounts(page: Page, extra: string[]) {
  await page.goto('/app')
  await settle(page)
  const railLinks = await page.locator('.mast-rail a').evaluateAll((as) => as.map((a) => new URL((a as HTMLAnchorElement).href).pathname))
  const routes = [...new Set([...PLAN_ROUTES, ...railLinks, ...extra])]
  const wrong: string[] = []
  for (const route of routes) {
    await page.goto(route)
    await settle(page)
    const path = new URL(page.url()).pathname
    // The page has loaded, so a page's own <main> would be in the DOM by now.
    const n = await page.locator(MAINS).count()
    if (n !== 1) wrong.push(`${route} (landed ${path}): ${n}`)
  }
  return { routes, wrong }
}

test('done 1: every /app page a student can reach has exactly one main landmark', async ({ page }) => {
  test.setTimeout(150_000)
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  const { routes, wrong } = await mainCounts(page, [`/app/essays/${essayId}`])
  expect(routes.length).toBeGreaterThanOrEqual(14)
  expect(wrong, 'pages without exactly one main').toEqual([])
})

test('done 1: every /app page a counselor can reach has exactly one main landmark', async ({ page }) => {
  test.setTimeout(150_000)
  await login(page, { email: counselorEmail, password: PASSWORD, role: 'counselor' })
  const { routes, wrong } = await mainCounts(page, [`/app/essays/${essayId}`, `/app/students/${wsId}`])
  expect(routes).toContain('/app/students')
  expect(wrong, 'pages without exactly one main').toEqual([])
})

async function expectSkipLink(page: Page, route: string) {
  // A fresh load: the first Tab starts from the top of the document.
  await page.goto(route)
  await settle(page)
  const skip = page.getByRole('link', { name: A11Y_COPY.skipToContent, exact: true })
  await expect(skip).toHaveCount(1)
  await expect(skip, 'hidden until focused').not.toBeInViewport()

  await page.keyboard.press('Tab')
  await expect(skip, `first Tab on ${route}`).toBeFocused()
  await expect(skip, 'visible while focused').toBeInViewport()

  await page.keyboard.press('Enter')
  const onMain = await page.evaluate(() => document.activeElement?.matches('main,[role=main]') ?? false)
  expect(onMain, 'Enter moves focus to the main landmark').toBe(true)

  await page.keyboard.press('Tab')
  const where = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    return {
      inMain: !!el?.closest('main,[role=main]') && !el.matches('main,[role=main]'),
      inMasthead: !!el?.closest('.masthead'),
    }
  })
  expect(where, `next Tab on ${route} lands in the page`).toEqual({ inMain: true, inMasthead: false })
}

test('done 2: the first Tab reaches "Skip to content", and Enter jumps into main', async ({ page }) => {
  test.setTimeout(90_000)
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await expectSkipLink(page, '/app')
  await expectSkipLink(page, `/app/essays/${essayId}`)
})

test.describe('phone', () => {
  test.use({ viewport: { width: 375, height: 812 } })
  test('done 2: on a phone, where the rail scrolls to its last link, the first Tab still reaches the skip link', async ({ page }) => {
    test.setTimeout(90_000)
    await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
    await expectSkipLink(page, '/app/settings')
    // The rail did scroll to show where you are.
    const rail = await page.locator('.mast-rail').evaluate((el) => ({ left: el.scrollLeft, max: el.scrollWidth - el.clientWidth }))
    expect(rail.max).toBeGreaterThan(0)
    expect(rail.left).toBeGreaterThan(0)
  })
})

test('done 3-6: the workbench, as the counselor (read-only editor, comment author)', async ({ page }) => {
  test.setTimeout(90_000)
  await login(page, { email: counselorEmail, password: PASSWORD, role: 'counselor' })
  await page.goto(essayFeedbackPath(essayId))
  await settle(page)
  await expect(page.getByText(COMMENTS[0])).toBeVisible({ timeout: 20_000 })

  // done 3: one banner.
  await expect(page.getByRole('banner')).toHaveCount(1)
  const snap = await page.locator('body').ariaSnapshot()
  expect(snap.match(/^\s*- banner\b/gm) ?? [], 'banners in the aria snapshot').toHaveLength(1)

  // done 4: named textbox, read-only for this role.
  const editor = page.getByRole('textbox', { name: essayEditorName(TITLE), exact: true })
  await expect(editor).toHaveCount(1)
  await expect(editor).toHaveAttribute('contenteditable', 'false')
  expect(snap, 'no unnamed textbox').not.toMatch(/- textbox\s*$/m)

  // done 6: Resolve and Reply named per card, all different.
  for (const body of COMMENTS) {
    await expect(page.getByRole('button', { name: COMMENT_ROW_NAMES.resolve(COUNSELOR, body), exact: true })).toHaveCount(1)
    await expect(page.getByRole('button', { name: COMMENT_ROW_NAMES.reply(COUNSELOR, body), exact: true })).toHaveCount(1)
  }
  for (const verb of ['Resolve', 'Reply']) {
    const names = await page
      .locator('.note-card')
      .getByRole('button', { name: new RegExp(`^${verb}\\b`) })
      .evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim() ?? ''))
    expect(names.length, `${verb} buttons`).toBeGreaterThanOrEqual(2)
    expect(new Set(names).size, `${verb} names are all different: ${names.join(' | ')}`).toBe(names.length)
  }

  // done 5: the private-note toggle keeps one name; aria-pressed carries the state; the word shows.
  const toggle = page.getByRole('button', { name: A11Y_COPY.privateNote, exact: true }).first()
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(toggle).toContainText(A11Y_COPY.privateNote)
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(toggle).toContainText(A11Y_COPY.privateNote)
  await expect(page.getByRole('button', { name: A11Y_COPY.privateNote, exact: true }).first()).toHaveAttribute('aria-pressed', 'true')
  expect(await page.locator('body').ariaSnapshot(), 'no unnamed button').not.toMatch(/- button\s*$/m)
})

test('done 4: the owner\'s editor is named by the title and still takes typing', async ({ page }) => {
  test.setTimeout(90_000)
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto(`/app/essays/${essayId}`)
  await settle(page)
  const editor = page.getByRole('textbox', { name: essayEditorName(TITLE), exact: true })
  await expect(editor).toHaveAttribute('contenteditable', 'true', { timeout: 20_000 })
  await editor.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Typed.')
  await expect(editor).toContainText('Typed.')
})

test('done 4: an untitled essay falls back to the "Essay text" constant', () => {
  expect(essayEditorName('')).toBe(A11Y_COPY.essayTextFallback)
  expect(essayEditorName('   ')).toBe(A11Y_COPY.essayTextFallback)
  expect(essayEditorName(null)).toBe(A11Y_COPY.essayTextFallback)
  expect(essayEditorName('  My essay ')).toBe('My essay')
})
