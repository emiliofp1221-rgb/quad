/**
 * Share-just-this-essay: student creates a link, a guest (no workspace)
 * redeems it on the public surface, comments, the student sees it live,
 * and revoking ends access. The guest signs in with a password identity —
 * OTP email can't be read in CI; the magic-link path is manual QA.
 */
import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

// Setup needs the service-role admin client against the local test database.
// Without the key, skip with a clear reason instead of aborting the whole run.
// The client is built in beforeAll, not at load time: a top-level createClient
// with no key throws while Playwright loads specs and takes every file down.
test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)
let admin: SupabaseClient

const stamp = Date.now()
const studentEmail = `share-student-${stamp}@quadtest.dev`
const guestEmail = `share-guest-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'

let essayId = ''
const userIds: string[] = []

test.beforeAll(async () => {
  // Creating users can stall on the local auth server for 30-60s (bug #46).
  test.setTimeout(120_000)
  admin = createClient(
    process.env.VITE_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  )
  const a = await admin.auth.admin.createUser({
    email: studentEmail,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: 'Sana Share', age_attested: true }, // confirmed 13+ like an email sign-up (#13)
  })
  const g = await admin.auth.admin.createUser({
    email: guestEmail,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: 'Gia Guest', age_attested: true }, // confirmed 13+ like an email sign-up (#13)
  })
  userIds.push(a.data.user!.id, g.data.user!.id)

  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: 'Linked essays', owner_id: a.data.user!.id, grad_year: 2027 })
    .select()
    .single()
  if (wsErr) throw new Error(wsErr.message)
  const { error: memErr } = await admin
    .from('workspace_members')
    .insert([{ workspace_id: ws.id, user_id: a.data.user!.id, role: 'owner', perms: {} }])
  if (memErr) throw new Error(memErr.message)
  const { data: essay, error: esErr } = await admin
    .from('essays')
    .insert({
      workspace_id: ws.id,
      title: 'Shared statement',
      kind: 'personal',
      content: 'A draft worth sharing with the groupchat.',
    })
    .select()
    .single()
  if (esErr) throw new Error(esErr.message)
  essayId = essay.id
})

test.afterAll(async () => {
  // Deleting users can stall the same way; failures stay caught below.
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

test('share link: guest joins, comments, student sees it, revoke ends access', async ({
  page,
  browser,
}) => {
  // Student creates a share link from the editor.
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto(`/app/essays/${essayId}`)
  await expect(page.locator('.ProseMirror')).toContainText('groupchat', { timeout: 15_000 })

  await page.locator('.editor-tools').getByRole('button', { name: /Share/ }).click()
  await page.getByRole('button', { name: 'Create link' }).click()
  const url = (await page.locator('.share-url').first().textContent())!.trim()
  expect(url).toContain('/essay/')
  await page.getByRole('button', { name: 'Done' }).click()

  // Guest opens the link in a clean browser context.
  const guestCtx = await browser.newContext()
  const guest = await guestCtx.newPage()
  await guest.goto(url)
  await expect(guest.getByRole('heading', { name: /Sana shared/ })).toBeVisible({ timeout: 15_000 })

  // Uses the existing-account path (OTP email is unreadable in CI).
  await guest.getByText('Already have a Quad account?').click()
  await guest.getByLabel('Account email').fill(guestEmail)
  await guest.getByLabel('Password').fill(PASSWORD)
  await guest.getByRole('button', { name: 'Sign in' }).click()

  // Guest surface: minimal chrome, read-only text, full feedback rail.
  await expect(guest.locator('.guest-bar')).toBeVisible({ timeout: 15_000 })
  await expect(guest.locator('.ProseMirror')).toContainText('groupchat', { timeout: 15_000 })
  await expect(guest.locator('.ProseMirror')).toHaveAttribute('contenteditable', 'false')
  await expect(guest.locator('.guest-bar .chip')).toContainText('Can comment')

  // Guest leaves a general comment.
  await guest.getByPlaceholder(/Overall thoughts/).fill('This opening is strong — keep it!')
  await guest.locator('.editor-rail').getByRole('button', { name: 'Send' }).click()
  await expect(guest.locator('.note-card')).toContainText('This opening is strong', { timeout: 10_000 })

  // Student sees the guest's comment arrive live and the guest in the dialog.
  await expect(page.locator('.note-card')).toContainText('This opening is strong', { timeout: 15_000 })
  await page.locator('.editor-tools').getByRole('button', { name: /Share/ }).click()
  await expect(page.getByText('Joined (1)')).toBeVisible({ timeout: 10_000 })
  await expect(page.getByText('Gia Guest')).toBeVisible()

  // Revoke — the guest loses access on their next load.
  await page.getByRole('button', { name: 'Revoke' }).click()
  await guest.reload()
  await expect(guest.getByText(/turned off by the essay/)).toBeVisible({ timeout: 15_000 })

  await guestCtx.close()
})
