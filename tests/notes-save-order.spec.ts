/**
 * Notes: an older write must never land after a newer one (bug #19, the
 * notes.spec.ts:76 flake). Runs against the local Supabase backend.
 *
 * Typing a checklist item's text is debounced. Ticking its box right after
 * flushes that pending text write and then writes the tick. Both are PATCHes
 * of the whole `checklist` column. If the older one (done:false) reaches the
 * server second, it overwrites the tick, and after a reload the item shows as
 * not done. This spec holds the stale PATCH back so that order is certain
 * instead of a timing accident, then checks what the database kept.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GRADE_COPY } from '../src/lib/auth-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

const stamp = Date.now()
const email = `notes-order-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'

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
  const { data } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 })
  for (const u of data?.users ?? []) {
    if (u.email === email) await admin.auth.admin.deleteUser(u.id)
  }
})

async function signup(page: Page) {
  await page.getByPlaceholder('Jordan Rivera').fill('Olu Order')
  await page.getByPlaceholder('you@example.com').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Create account' }).click()
}

test('a checklist tick survives a slow earlier write', async ({ page }) => {
  await page.goto('/signup')
  await signup(page)
  await page.getByRole('button', { name: /Student/ }).first().click()
  await page.getByRole('combobox', { name: GRADE_COPY.label }).selectOption({ index: 1 })
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await page.getByRole('button', { name: /Skip for now/ }).click()
  await expect(page.locator('.page-title')).toBeVisible()

  await page.goto('/app/notes')
  await page.locator('.notes-empty').click()
  await expect(page.locator('.ns-title')).toBeVisible()
  await page.getByRole('button', { name: 'Add item' }).click()
  await expect(page.locator('.ns-check-text')).toHaveCount(1)

  // From here on, hold back any notes PATCH that writes the item as not done.
  // The tick's PATCH (done:true) goes straight through.
  const applied: boolean[] = []
  await page.route('**/rest/v1/notes?**', async (route) => {
    const req = route.request()
    const body = req.method() === 'PATCH' ? req.postData() ?? '' : ''
    if (!body.includes('"checklist"') || !body.includes('Open mid-scene')) return route.continue()
    const done = body.includes('"done":true')
    if (!done) await new Promise((r) => setTimeout(r, 800))
    await route.continue()
    applied.push(done)
  })

  await page.locator('.ns-check-text').fill('Open mid-scene, in the workshop')
  await page.locator('.ns-box').click()
  await expect(page.locator('.ns-checkrow.done')).toHaveCount(1)

  // Wait until both writes have gone to the server, then read back the row.
  await expect.poll(() => applied.length, { timeout: 10_000 }).toBe(2)
  await page.unroute('**/rest/v1/notes?**')
  await page.reload()
  await page.locator('.postit').filter({ hasText: 'Open mid-scene' }).first().click()
  await expect(page.locator('.ns-checkrow.done')).toHaveCount(1)
})
