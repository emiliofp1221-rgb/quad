/**
 * #135: Today's people action and the comment notifications open an essay at
 * its Feedback panel (/app/essays/<id>#feedback), not at the top.
 *
 * - done 2, 4: from Today at 375 px, the people action (PEOPLE_COMMENTS.action)
 *   goes to #feedback; the Feedback tab's top is inside the viewport, below the
 *   app chrome, and it has keyboard focus with a visible focus ring. The comment
 *   is on the first screen.
 * - done 4: opening the #feedback URL directly does the same.
 * - done 4 (once per arrival): after the user moves on, a realtime refetch
 *   (a new comment lands) does not pull focus or scroll back.
 * - done 5: no hash, no scroll and no focus move (scrollY stays 0).
 * - #161 done 4: with room below, the rail lands within 24px under the
 *   masthead (the masthead offset is counted once, not twice).
 * - done 6: an essay with no comments still opens on #feedback, with no
 *   error, and the Feedback tab gets focus.
 *
 * Real local database: a student (owner) and a counselor (advisor) in one
 * workspace; essay A has one comment by the counselor, essay B none.
 * Both users are removed in afterAll.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { PEOPLE_COMMENTS } from '../src/lib/brief-copy'
import { essayFeedbackPath } from '../src/lib/essay-links'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)

const stamp = Date.now()
const PASSWORD = 'quadtest123'
const studentEmail = `fb-anchor-s-${stamp}@quadtest.dev`
const counselorEmail = `fb-anchor-c-${stamp}@quadtest.dev`
const COMMENT = `Tighten this opening ${stamp}`
const LONG = Array.from({ length: 6 }, (_, i) => `Paragraph ${i + 1} of a draft that runs on for a while.`).join('\n\n')

let admin: SupabaseClient
let studentId = ''
let counselorId = ''
let wsId = ''
let essayA = ''
let essayB = ''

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
  studentId = await makeUser(studentEmail, 'Maya Anchor')
  counselorId = await makeUser(counselorEmail, 'Luis Anchor')

  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: 'Feedback anchor test', owner_id: studentId, grad_year: 2027 })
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
    .insert([
      { workspace_id: wsId, title: 'Anchor personal statement', kind: 'personal', content: LONG },
      { workspace_id: wsId, title: 'Anchor empty feedback', kind: 'personal', content: LONG },
    ])
    .select()
  if (eErr) throw new Error(eErr.message)
  essayA = es.find((e) => e.title === 'Anchor personal statement')!.id
  essayB = es.find((e) => e.title === 'Anchor empty feedback')!.id

  const { error: cErr } = await admin
    .from('comments')
    .insert({ workspace_id: wsId, author_id: counselorId, entity_type: 'essay', entity_id: essayA, body: COMMENT })
  if (cErr) throw new Error(cErr.message)
})

test.afterAll(async () => {
  if (!admin) return
  for (const id of [studentId, counselorId]) if (id) await admin.auth.admin.deleteUser(id).catch(() => {})
})

test.use({ viewport: { width: 375, height: 812 } })

const feedbackTab = (page: Page) => page.locator('.editor-rail').getByRole('tab', { name: /Feedback/ })

/** The tab's box and the fixed app chrome's height, read in the page. */
async function tabSight(page: Page) {
  return page.evaluate(() => {
    const tab = Array.from(document.querySelectorAll<HTMLElement>('.editor-rail [role="tab"]'))[0]
    const r = tab.getBoundingClientRect()
    const rail = document.querySelector<HTMLElement>('.editor-rail')!.getBoundingClientRect()
    const chrome = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--chrome-h')) || 0
    return {
      top: r.top,
      railTop: rail.top,
      atBottom: Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight - 1,
      bottom: r.bottom,
      chrome,
      innerHeight: window.innerHeight,
      focused: document.activeElement === tab,
      focusVisible: tab.matches(':focus-visible'),
      outline: getComputedStyle(tab).outlineStyle,
      scrollY: window.scrollY,
    }
  })
}

async function expectLandedOnFeedback(page: Page) {
  await expect(feedbackTab(page)).toBeFocused()
  const s = await tabSight(page)
  expect(s.top, 'tab top is below the app chrome').toBeGreaterThanOrEqual(s.chrome - 1)
  // #161: html's scroll-padding-top clears the masthead; the rail lands just
  // under it, not a second masthead lower (no double count).
  expect(s.railTop - s.chrome, 'rail top just under the app chrome').toBeGreaterThanOrEqual(-1)
  // When the essay is short the page bottoms out first and the rail sits lower.
  if (!s.atBottom) expect(s.railTop - s.chrome, 'rail top just under the app chrome').toBeLessThanOrEqual(24)
  expect(s.bottom, 'tab is inside the viewport').toBeLessThanOrEqual(s.innerHeight)
  expect(s.scrollY, 'the page scrolled to the panel').toBeGreaterThan(0)
  expect(s.focusVisible, 'focus ring shows').toBe(true)
  expect(s.outline).not.toBe('none')
}

test('from Today, the people action lands on the Feedback panel with focus (done 1, 2, 4)', async ({ page }) => {
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto('/app')
  const action = page.getByRole('link', { name: PEOPLE_COMMENTS.action })
  await expect(action).toBeVisible({ timeout: 20_000 })
  await expect(action).toHaveAttribute('href', essayFeedbackPath(essayA))
  await action.click()
  await page.waitForURL((u) => u.pathname === `/app/essays/${essayA}` && u.hash === '#feedback')
  await expectLandedOnFeedback(page)
  // The comment itself is on the first screen.
  const card = page.locator('.note-card').filter({ hasText: COMMENT })
  const box = await card.boundingBox()
  expect(box, 'comment rendered').not.toBeNull()
  expect(box!.y).toBeLessThan(812)
})

test('opening the #feedback URL directly lands on the panel, once per arrival (done 4)', async ({ page }) => {
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto(essayFeedbackPath(essayA))
  await expectLandedOnFeedback(page)

  // The user moves on: back to the top, focus on the title field.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  // A realtime refetch (a new comment) must not pull focus or the scroll back.
  const NEXT = `Second thought ${stamp}`
  const { error } = await admin
    .from('comments')
    .insert({ workspace_id: wsId, author_id: counselorId, entity_type: 'essay', entity_id: essayA, body: NEXT })
  if (error) throw new Error(error.message)
  await expect(page.locator('.note-card').filter({ hasText: NEXT })).toHaveCount(1, { timeout: 20_000 })
  await page.waitForTimeout(500)
  const s = await tabSight(page)
  expect(s.focused, 'focus not taken again').toBe(false)
  expect(s.scrollY, 'not scrolled again').toBe(0)
})

test('#feedback with room below: the rail lands just under the masthead, not a masthead lower (#161 done 4)', async ({ page }) => {
  // The fixture essay is short, so the page bottoms out before the rail
  // reaches the top. Give it room below, so where the rail lands shows how
  // much offset was applied (html's scroll-padding-top, counted once).
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const room = document.createElement('style')
      room.textContent = 'body { padding-bottom: 2000px }'
      document.head.appendChild(room)
    })
  })
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto(essayFeedbackPath(essayA))
  await expectLandedOnFeedback(page)
  const s = await tabSight(page)
  expect(s.atBottom, 'the page had room to put the rail at the top').toBe(false)
})

test('no hash: the essay opens at the top and focus stays put (done 5)', async ({ page }) => {
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto(`/app/essays/${essayA}`)
  // Loaded: the comment is in the panel (same load as the rail).
  await expect(page.locator('.note-card').filter({ hasText: COMMENT })).toHaveCount(1)
  await page.waitForTimeout(500)
  const s = await tabSight(page)
  expect(s.focused).toBe(false)
  expect(s.scrollY).toBe(0)
})

test('an essay with no comments still opens on #feedback, and the panel gets focus (done 6)', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto(essayFeedbackPath(essayB))
  await expect(page.locator('.editor-rail')).toBeVisible()
  await expect(feedbackTab(page)).toBeFocused()
  const s = await tabSight(page)
  expect(s.top).toBeGreaterThanOrEqual(s.chrome - 1)
  expect(s.bottom).toBeLessThanOrEqual(s.innerHeight)
  expect(errors).toEqual([])
})
