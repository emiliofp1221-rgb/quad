/**
 * Item #96: on Profile at phone widths, each activity/honor row put its four
 * tools (move up, move down, edit, delete) in a column beside the text, so the
 * title, organisation and description wrapped into ~140 px. On narrow screens
 * the tools now sit on their own line under the text; at desktop width they
 * stay on the right. Read-only viewers get no empty tool line.
 *
 * Names come from src/app/row-actions-copy.ts; the spec never hard-codes them.
 * Setup uses the service role against the local test database.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { ENTRY_ROW_NAMES } from '../src/app/row-actions-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)
let admin: SupabaseClient

const stamp = Date.now()
const studentEmail = `entrynarrow-student-${stamp}@quadtest.dev`
const viewerEmail = `entrynarrow-viewer-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'
const userIds: string[] = []

// Three of each, so the middle row has all four tools enabled.
const ACTIVITIES = ['Family restaurant', 'Robotics Club', 'Debate Team']
const HONORS = ['National Merit', 'AP Scholar', 'State Science Fair']
const LONG =
  'Run the register on weekends; translate menus and orders for Spanish-speaking customers; train two new hires ' +
  'and close out the till every Sunday night with my aunt.'

test.beforeAll(async () => {
  // Creating users can stall on the local auth server for 30-60s (bug #46).
  test.setTimeout(120_000)
  expect(LONG.length).toBeGreaterThanOrEqual(160)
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
  const student = await mk(studentEmail, 'Maya Student')
  const viewer = await mk(viewerEmail, 'Vic Viewer')
  const must = <T,>(r: { data: T; error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message)
    return r.data
  }
  const ws = must(
    await admin.from('workspaces').insert({ name: 'Entry rows', owner_id: student, grad_year: 2027 }).select().single(),
  ) as { id: string }
  must(
    await admin.from('workspace_members').insert([
      { workspace_id: ws.id, user_id: student, role: 'owner', perms: {} },
      { workspace_id: ws.id, user_id: viewer, role: 'advisor', perms: { profile: 'view' } },
    ]),
  )
  const row = (kind: string, title: string, position: number) => ({
    workspace_id: ws.id,
    kind,
    title,
    organization: 'Northside High School',
    description: LONG,
    position,
  })
  must(
    await admin
      .from('activities_entries')
      .insert([
        ...ACTIVITIES.map((t, i) => row('activity', t, i)),
        ...HONORS.map((t, i) => row('honor', t, i)),
      ]),
  )
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

type Kind = 'activity' | 'honor'
const LISTS: [string[], Kind][] = [
  [ACTIVITIES, 'activity'],
  [HONORS, 'honor'],
]

async function openProfile(page: Page, email: string, role: string) {
  await login(page, { email, password: PASSWORD, role })
  await page.goto('/app/profile')
  await expect(page.getByText(ACTIVITIES[0]).first()).toBeVisible({ timeout: 15_000 })
}

/** Activities and Honors may sit on separate tabs; open the one that holds the list. */
async function show(page: Page, list: string[], kind: Kind) {
  if (!(await page.getByText(list[0], { exact: true }).isVisible())) {
    await page.getByRole('tab', { name: kind === 'honor' ? /Honors/ : /Activities/ }).click()
  }
  await expect(page.getByText(list[0], { exact: true })).toBeVisible()
}

/** The row, scrolled into view once, so every box in it is measured in the same scroll position. */
const rowOf = async (page: Page, title: string) => {
  const row = page.locator('.entry-row').filter({ has: page.getByText(title, { exact: true }) })
  await row.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
  return row
}

const box = async (l: Locator) => {
  const b = await l.boundingBox()
  expect(b, 'element has a box').not.toBeNull()
  return b!
}

function tools(page: Page, title: string, kind: Kind) {
  return [
    page.getByRole('button', { name: ENTRY_ROW_NAMES.moveUp(title, kind), exact: true }),
    page.getByRole('button', { name: ENTRY_ROW_NAMES.moveDown(title, kind), exact: true }),
    page.getByRole('button', { name: ENTRY_ROW_NAMES.edit(title, kind), exact: true }),
    page.getByRole('button', { name: ENTRY_ROW_NAMES.remove(title, kind), exact: true }),
  ]
}

async function noSidewaysScroll(page: Page) {
  const [sw, vw] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth])
  expect(sw, 'page scrolls sideways').toBeLessThanOrEqual(vw)
}

for (const width of [375, 320]) {
  test(`at ${width} px the tools sit on their own line and the text gets the row's width`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 })
    await openProfile(page, studentEmail, 'student')
    for (const [list, kind] of LISTS) {
      await show(page, list, kind)
      await noSidewaysScroll(page)
      for (const title of list) {
        const row = await rowOf(page, title)
        const text = await box(row.locator(':scope > div'))
        const rank = await box(row.locator('.school-rank'))
        const r = await box(row)
        const pad = await row.evaluate((el) => {
          const s = getComputedStyle(el)
          return (
            parseFloat(s.paddingLeft) +
            parseFloat(s.paddingRight) +
            parseFloat(s.borderLeftWidth) +
            parseFloat(s.borderRightWidth) +
            (parseFloat(s.columnGap) || 0)
          )
        })
        // The text takes everything but the padding, the rank and one gap.
        expect(text.width, `${title}: text width`).toBeGreaterThanOrEqual(r.width - pad - rank.width - 1)
        if (width === 375) expect(text.width, `${title}: text width`).toBeGreaterThanOrEqual(260)
        for (const t of tools(page, title, kind)) {
          const b = await box(t)
          expect(b.width).toBeGreaterThanOrEqual(24)
          expect(b.height).toBeGreaterThanOrEqual(24)
          // Below the text, not beside it.
          expect(b.y, `${title}: tool below the text`).toBeGreaterThanOrEqual(text.y + text.height - 1)
        }
      }
    }
  })
}

test('at 375 px the tab order is unchanged: draft link, move up, move down, edit, delete', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await openProfile(page, studentEmail, 'student')
  await show(page, ACTIVITIES, 'activity')
  const title = ACTIVITIES[1]
  const row = await rowOf(page, title)
  await row.locator('a.draft-link').focus()
  for (const t of tools(page, title, 'activity')) {
    await page.keyboard.press('Tab')
    await expect(t).toBeFocused()
  }
})

test('at 1280 px the tools stay on the right of the text', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await openProfile(page, studentEmail, 'student')
  for (const [list, kind] of LISTS) {
    await show(page, list, kind)
    for (const title of list) {
      const text = await box((await rowOf(page, title)).locator(':scope > div'))
      for (const t of tools(page, title, kind)) {
        const b = await box(t)
        expect(b.x, `${title}: tool right of the text`).toBeGreaterThanOrEqual(text.x + text.width - 1)
        expect(b.y, `${title}: tool beside the text`).toBeLessThan(text.y + text.height)
      }
    }
  }
})

test('a read-only viewer at 375 px gets the full width and no empty tool line', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await openProfile(page, viewerEmail, 'viewer')
  for (const [list, kind] of LISTS) {
    await show(page, list, kind)
    await noSidewaysScroll(page)
    for (const title of list) {
      const row = await rowOf(page, title)
      await expect(row.getByRole('button')).toHaveCount(0)
      const text = await box(row.locator(':scope > div'))
      const r = await box(row)
      const vpad = await row.evaluate((el) => {
        const s = getComputedStyle(el)
        return (
          parseFloat(s.paddingTop) +
          parseFloat(s.paddingBottom) +
          parseFloat(s.borderTopWidth) +
          parseFloat(s.borderBottomWidth)
        )
      })
      // No second row, no row gap: the row is its text plus padding.
      expect(r.height - vpad - text.height, `${title}: extra space under the text`).toBeLessThanOrEqual(1)
      expect(text.width).toBeGreaterThanOrEqual(260)
    }
  }
})
