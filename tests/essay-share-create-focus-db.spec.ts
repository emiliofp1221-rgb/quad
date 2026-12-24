/**
 * Work item #193, essay Share dialog: after "Create link", focus stays inside
 * the dialog instead of falling to <body>.
 *
 * Done statements covered:
 *  1. Keyboard only: Enter on Create link, then focus is on the newest share
 *     row's Copy link / Copied button, never BODY.
 *  2. The create request fails (page.route answers 500): the error toast shows
 *     and focus stays on Create link.
 *  3. While a create is in flight, Create link has aria-disabled="true" and no
 *     `disabled`. Invariant: one press inserts at most one essay_shares row.
 *     Enter three times while the insert is held → one POST and one new row.
 *
 * Backend: the local test database (the editor needs real realtime). Only the
 * essay_shares POST is intercepted, to hold it or make it fail.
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
test.use({ viewport: { width: 375, height: 812 } })

let admin: SupabaseClient
const stamp = Date.now()
const email = `share-focus-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'
let userId = ''
let essayId = ''

test.beforeAll(async () => {
  // Creating users can stall on the local auth server (bug #46).
  test.setTimeout(120_000)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const u = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: 'Maya Focus', age_attested: true },
  })
  if (u.error) throw new Error(u.error.message)
  userId = u.data.user!.id
  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: 'Share focus', owner_id: userId, grad_year: 2027 })
    .select()
    .single()
  if (wsErr) throw new Error(wsErr.message)
  const { error: memErr } = await admin
    .from('workspace_members')
    .insert([{ workspace_id: ws.id, user_id: userId, role: 'owner', perms: {} }])
  if (memErr) throw new Error(memErr.message)
  const { data: essay, error: esErr } = await admin
    .from('essays')
    .insert({ workspace_id: ws.id, title: 'Focus statement', kind: 'personal', content: 'A draft to share.' })
    .select()
    .single()
  if (esErr) throw new Error(esErr.message)
  essayId = essay.id
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (admin && userId) await admin.auth.admin.deleteUser(userId).catch(() => {})
})

async function shareRows(): Promise<number> {
  const { count, error } = await admin
    .from('essay_shares')
    .select('id', { count: 'exact', head: true })
    .eq('essay_id', essayId)
  if (error) throw new Error(error.message)
  return count ?? 0
}

/** Counts essay_shares POSTs from the page. Registered before any route. */
function countSharePosts(page: Page) {
  const posts = { n: 0 }
  page.on('request', (req) => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/rest/v1/essay_shares') posts.n++
  })
  return posts
}

const dialog = (page: Page) => page.getByRole('dialog')

async function openShare(page: Page) {
  await login(page, { email, password: PASSWORD, role: 'student' })
  await page.goto(`/app/essays/${essayId}`)
  await expect(page.locator('.ProseMirror')).toContainText('A draft to share', { timeout: 15_000 })
  await page.locator('.editor-tools').getByRole('button', { name: /Share/ }).click()
  await expect(dialog(page)).toBeVisible()
  const create = dialog(page).getByRole('button', { name: 'Create link' })
  await expect(create).toBeVisible()
  return create
}

/**
 * Records every animation frame, and every focusout with nowhere to go, where
 * focus sits on <body>. A disabled busy button shows up here even when focus
 * is later moved back.
 */
async function watchForBodyFocus(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __bodyFocus: number }
    w.__bodyFocus = 0
    const onBody = () => !document.activeElement || document.activeElement === document.body
    const tick = () => {
      if (onBody()) w.__bodyFocus++
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    document.addEventListener(
      'focusout',
      (e) => {
        if (!(e as FocusEvent).relatedTarget) setTimeout(() => onBody() && w.__bodyFocus++)
      },
      true,
    )
  })
}
const bodyFocusSeen = (page: Page) =>
  page.evaluate(() => (window as unknown as { __bodyFocus: number }).__bodyFocus)

const newestCopy = (page: Page) =>
  dialog(page).locator('.share-row').last().getByRole('button', { name: /^(Copy link|Copied)$/ })

test('1: Enter on Create link puts focus on the new link’s copy button', async ({ page }) => {
  const posts = countSharePosts(page)
  // Hold the insert briefly so the in-flight window is long enough to watch.
  await page.route('**/rest/v1/essay_shares*', async (route) => {
    if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 400))
    return route.continue()
  })
  const create = await openShare(page)
  const rows = dialog(page).locator('.share-row')
  const before = await rows.count()
  await dialog(page).locator('input.input').fill('Mr. Park (history)')
  await create.focus()
  await watchForBodyFocus(page)
  await page.keyboard.press('Enter')
  await expect(rows).toHaveCount(before + 1)
  await expect(rows.last()).toContainText('Mr. Park (history)')
  await expect(newestCopy(page)).toBeFocused()
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY')
  // Never BODY at any point: not while the request ran, not after.
  expect(await bodyFocusSeen(page)).toBe(0)

  // A second link: focus moves to the newest row, not the earlier one.
  await create.focus()
  await page.keyboard.press('Enter')
  await expect(rows).toHaveCount(before + 2)
  await expect(newestCopy(page)).toBeFocused()
  expect(posts.n).toBe(2)
})

test('2: a failed create shows the toast and keeps focus on Create link', async ({ page }) => {
  await page.route('**/rest/v1/essay_shares*', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ code: 'XX000', message: 'boom', details: null, hint: null }),
        })
      : route.continue(),
  )
  const create = await openShare(page)
  const rowsBefore = await shareRows()
  await create.focus()
  await page.keyboard.press('Enter')
  // The toast has no copy constant; this is ShareDialog's string as it stands.
  await expect(page.getByText('Could not create the link')).toBeVisible()
  await expect(create).toBeFocused()
  await expect(create).not.toHaveAttribute('aria-disabled', 'true')
  expect(await shareRows()).toBe(rowsBefore)
})

test('3: busy Create link is aria-disabled, not disabled; Enter ×3 in flight inserts one row', async ({ page }) => {
  const posts = countSharePosts(page)
  let release: () => void = () => {}
  const held = new Promise<void>((r) => (release = r))
  await page.route('**/rest/v1/essay_shares*', async (route) => {
    if (route.request().method() === 'POST') await held
    return route.continue()
  })
  const create = await openShare(page)
  const rowsBefore = await shareRows()
  await create.focus()
  await page.keyboard.press('Enter')
  await expect(create).toHaveAttribute('aria-disabled', 'true')
  await expect(create).not.toHaveAttribute('disabled')
  await expect(create).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  release()
  await expect(newestCopy(page)).toBeFocused()
  await expect(create).not.toHaveAttribute('aria-disabled', 'true')
  // Give any stray second request time to land before counting.
  await page.waitForTimeout(500)
  expect(posts.n).toBe(1)
  expect(await shareRows()).toBe(rowsBefore + 1)
})
