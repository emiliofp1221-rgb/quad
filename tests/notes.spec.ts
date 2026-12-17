/**
 * Notes (whiteboard) journey against the live Supabase backend.
 * Creates one throwaway user (…@quadtest.dev) and removes it afterward.
 *
 * Covers Phase 1 (create → checklist → columns → persistence) and Phase 2
 * (board drag → position persistence).
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GRADE_COPY } from '../src/lib/auth-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

const stamp = Date.now()
const email = `notes-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'

// The test signs up a real account in the local test database, and cleanup
// needs the service-role admin client. Without the key, skip with a clear
// reason rather than fail or leave the account behind.
test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)

test.afterAll(async () => {
  const admin = createClient(
    process.env.VITE_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  )
  // ONLY this run's user — match on the stamped address, never sweep the namespace.
  const { data } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 })
  for (const u of data?.users ?? []) {
    if (u.email === email) await admin.auth.admin.deleteUser(u.id)
  }
})

async function signup(page: Page, name: string) {
  await page.getByPlaceholder('Jordan Rivera').fill(name)
  await page.getByPlaceholder('you@example.com').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('checkbox').check() // 13+ age gate (v0.17.0)
  await page.getByRole('button', { name: 'Create account' }).click()
}

test('notes: create + checklist persist; board drag sticks', async ({ page }) => {
  await page.goto('/signup')
  await signup(page, 'Nadia Notes')
  await page.getByRole('button', { name: /Student/ }).first().click()
  await page.getByRole('combobox', { name: GRADE_COPY.label }).selectOption({ index: 1 })
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await page.getByRole('button', { name: /Skip for now/ }).click()
  await expect(page.locator('.page-title')).toBeVisible()

  // ---- Notes: create from the empty state ----
  await page.goto('/app/notes')
  await expect(page.getByRole('heading', { name: 'Notes' })).toBeVisible()
  await page.locator('.notes-empty').click()

  await expect(page.locator('.ns-title')).toBeVisible()
  await page.locator('.ns-title').fill('The robotics moment')
  await page.locator('.ns-body').fill('Rebuilding the drivetrain at 2am is the real story.')

  // checklist: add an item, tick it
  await page.getByRole('button', { name: 'Add item' }).click()
  await page.locator('.ns-check-text').last().fill('Open mid-scene, in the workshop')
  await page.locator('.ns-box').last().click()
  await expect(page.locator('.ns-checkrow.done')).toHaveCount(1)

  // ---- Columns shows it ----
  await page.getByRole('button', { name: 'Back to notes' }).click()
  await page.getByRole('tab', { name: 'Columns' }).click()
  await expect(page.locator('.note-col .postit').filter({ hasText: 'robotics moment' })).toBeVisible()

  // ---- persists across a reload ----
  await page.reload()
  await expect(page.locator('.postit').filter({ hasText: 'robotics moment' })).toBeVisible({
    timeout: 15_000,
  })
  await page.locator('.postit').filter({ hasText: 'robotics moment' }).first().click()
  await expect(page.locator('.ns-body')).toHaveValue(/drivetrain/)
  await expect(page.locator('.ns-checkrow.done')).toHaveCount(1)
  await page.getByRole('button', { name: 'Back to notes' }).click()

  // ---- Phase 2: drag on the board, position sticks after reload ----
  await page.getByRole('tab', { name: 'Board' }).click()
  const pit = page.locator('.board .postit').first()
  await expect(pit).toBeVisible()
  const startLeft = await pit.evaluate((el) => parseFloat((el as HTMLElement).style.left) || 0)
  const box = await pit.boundingBox()

  // drag well past the 4px tap-vs-drag threshold
  await page.mouse.move(box!.x + 90, box!.y + 30)
  await page.mouse.down()
  await page.mouse.move(box!.x + 90 + 220, box!.y + 30 + 150, { steps: 12 })
  await page.mouse.up()

  // it moved (not a tap) …
  await expect
    .poll(async () => pit.evaluate((el) => parseFloat((el as HTMLElement).style.left) || 0))
    .toBeGreaterThan(startLeft + 100)
  await page.waitForTimeout(700) // let the ~400ms debounced position write land

  // … and the move survives a reload
  await page.reload()
  await page.getByRole('tab', { name: 'Board' }).click()
  const pit2 = page.locator('.board .postit').first()
  await expect(pit2).toBeVisible({ timeout: 15_000 })
  const persistedLeft = await pit2.evaluate((el) => parseFloat((el as HTMLElement).style.left) || 0)
  expect(persistedLeft).toBeGreaterThan(startLeft + 100)

  // ---- Leaving a note returns to the layout you were on, not always Columns ----
  await pit2.click()
  await expect(page.locator('.ns-title')).toBeVisible()
  await page.getByRole('button', { name: 'Back to notes' }).click()
  await expect(page.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')

  // ---- The last-used layout is remembered across leaving + re-entering Notes ----
  await page.goto('/app')
  await page.goto('/app/notes')
  await expect(page.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true', {
    timeout: 15_000,
  })

  // ---- Clusters (v0.26.0): create → drag a note in → open the room ----
  await page.getByRole('button', { name: 'New cluster' }).click()
  await page.getByPlaceholder('Brown — early decision').fill('Early apps')
  await page.getByRole('button', { name: 'Create cluster' }).click()

  const stack = page.locator('.cluster-stack').filter({ hasText: 'Early apps' })
  await expect(stack).toBeVisible({ timeout: 15_000 })

  // Drag the loose board note onto the stack — it should clip in.
  const loose = page.locator('.board .postit').filter({ hasText: 'robotics moment' }).first()
  await expect(loose).toBeVisible()
  const lb = await loose.boundingBox()
  const sb = await stack.boundingBox()
  await page.mouse.move(lb!.x + lb!.width / 2, lb!.y + lb!.height / 2)
  await page.mouse.down()
  // step toward the stack centre, well past the 4px threshold
  await page.mouse.move(sb!.x + sb!.width / 2, sb!.y + sb!.height / 2, { steps: 16 })
  await page.mouse.up()

  // The note left the loose board and the stack now shows it on top.
  await expect(stack).toContainText('robotics moment', { timeout: 10_000 })
  await expect(page.locator('.board .postit').filter({ hasText: 'robotics moment' })).toHaveCount(0)
  await page.waitForTimeout(700) // let the clip write land

  // Open the room and confirm the note lives inside.
  await stack.click()
  await expect(page.locator('.cluster-room')).toBeVisible()
  await expect(
    page.locator('.cluster-room-note').filter({ hasText: 'robotics moment' }),
  ).toBeVisible()

  // Membership survives a reload.
  await page.reload()
  await page.getByRole('tab', { name: 'Board' }).click()
  await expect(
    page.locator('.cluster-stack').filter({ hasText: 'Early apps' }),
  ).toContainText('robotics moment', { timeout: 15_000 })
})
