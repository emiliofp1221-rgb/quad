/**
 * End-to-end journey against the live Supabase backend.
 * Creates throwaway users (…@quadtest.dev) and removes them afterward.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GRADE_COPY } from '../src/lib/auth-copy'
import { SUGGEST_COPY } from '../src/lib/school-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

const stamp = Date.now()
const studentEmail = `e2e-student-${stamp}@quadtest.dev`
const parentEmail = `e2e-parent-${stamp}@quadtest.dev`
const skipperEmail = `e2e-skipper-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'

// The sign-up tests create real accounts in the local test database, and
// cleanup needs the service-role admin client. Without the key they skip with
// a clear reason rather than fail or leave accounts behind. The marketing test
// needs no backend and always runs.
const hasServiceRoleKey = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY)
const MISSING_KEY =
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)'

test.afterAll(async () => {
  if (!hasServiceRoleKey) return
  const admin = createClient(
    process.env.VITE_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  )
  // ONLY this run's users. Sweeping the whole @quadtest.dev namespace used to
  // be the cleanup here, which clobbered any script or suite running alongside
  // it. The stamp makes these emails unique per run — match on it.
  const { data } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 })
  const mine = new Set([studentEmail, parentEmail, skipperEmail])
  for (const u of data?.users ?? []) {
    if (u.email && mine.has(u.email)) {
      await admin.auth.admin.deleteUser(u.id)
    }
  }
})

async function signup(page: Page, name: string, email: string) {
  await page.getByPlaceholder('Jordan Rivera').fill(name)
  await page.getByPlaceholder('you@example.com').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  // The 13+ attestation is a hard gate — without it "Create account" no-ops.
  await page.locator('.field-check input[type=checkbox]').check()
  await page.getByRole('button', { name: 'Create account' }).click()
}

test('marketing page renders the quad tour', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: /The college application/ })).toBeVisible()
  await expect(page.locator('.quad-svg')).toBeVisible()
  // Hotspot click swaps the dock content
  await page.getByRole('button', { name: /Admissions Hall/ }).click()
  await expect(page.getByRole('heading', { name: 'Deadlines that keep themselves' })).toBeVisible()
  await page.getByRole('button', { name: /The Flagpole/ }).click()
  await expect(page.getByRole('heading', { name: 'Decision day, together' })).toBeVisible()
})

// Describe-level skip runs at collection time, before any fixture launches a
// browser, so these skip cleanly even where Chromium is missing.
test.describe('sign-up journeys (need the local test database)', () => {
  test.skip(!hasServiceRoleKey, MISSING_KEY)

  /* A parent who signs up before their student invites them has no workspace, and
     the app guard bounces a membership-less account back to /onboarding — so
     "skip for now" returned them to the identical screen with no way forward.
     Assert the resting step, and that it still leads back to the paste form. */
  test('parent skipping onboarding rests instead of looping', async ({ page }) => {
    await page.goto('/signup')
    await signup(page, 'Robin Skipper', skipperEmail)
    await expect(page.locator('.role-grid')).toBeVisible({ timeout: 20_000 })
    await page.getByRole('button', { name: /Parent \/ guardian/ }).click()
    await expect(page.getByRole('heading', { name: 'Join your student' })).toBeVisible()

    await page.getByRole('button', { name: /skip for now/i }).click()
    await expect(page.getByRole('heading', { name: 'Nothing to open yet' })).toBeVisible({
      timeout: 20_000,
    })
    await expect(page.getByRole('button', { name: /I have an invite link/ })).toBeVisible()

    // Not a dead end: the invite form is one click away and skipping returns here.
    await page.getByRole('button', { name: /I have an invite link/ }).click()
    await expect(page.getByRole('heading', { name: 'Join your student' })).toBeVisible()
    await page.getByRole('button', { name: /skip for now/i }).click()
    await expect(page.getByRole('heading', { name: 'Nothing to open yet' })).toBeVisible({
      timeout: 20_000,
    })
  })

  test('student journey: signup → onboarding → school → essay', async ({ page }) => {
    await page.goto('/signup')
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible()
    await signup(page, 'Etta E2E', studentEmail)

    // Onboarding
    await expect(page.getByRole('heading', { name: 'Welcome to Quad' })).toBeVisible()
    await page.getByRole('button', { name: /Student/ }).first().click()
    await expect(page.getByRole('heading', { name: 'Name your workspace' })).toBeVisible()
    await page.getByRole('combobox', { name: GRADE_COPY.label }).selectOption({ index: 1 })
    await page.getByRole('button', { name: 'Create workspace' }).click()
    await expect(page.getByRole('heading', { name: 'Invite your people' })).toBeVisible()
    await page.getByRole('button', { name: /Skip for now/ }).click()

    // Dashboard — the Morning Brief. Its wording is state- and day-dependent by
    // design, so assert the structure, not a fixed sentence.
    await expect(page.locator('.brief-headline')).toBeVisible()
    await expect(page.locator('.brief-item')).toHaveCount(3)

    // Add a school from the catalog
    await page.getByRole('link', { name: 'Schools' }).first().click()
    await page.getByRole('button', { name: 'Add your first school' }).click()
    await page.getByPlaceholder(/Search 1,900/).fill('Harvard')
    // Count the page's list reloads after the click: one is its own (#48), any
    // more come from the realtime event. Both together must still list it once.
    let listReloads = 0
    page.on('request', (r) => {
      if (r.method() === 'GET' && /\/rest\/v1\/list_schools\?select=\*&workspace_id=.*order=position/.test(r.url()))
        listReloads++
    })
    await page.getByRole('button', { name: /Harvard University/ }).click()
    await expect(page.locator('.ledger-row').first()).toContainText('Harvard University')
    // Give realtime a moment to deliver its own reload too (it may not: #48),
    // then the school must still be listed exactly once.
    await expect.poll(() => listReloads, { timeout: 5_000 }).toBeGreaterThanOrEqual(2).catch(() => {})
    await expect(page.locator('.ledger-row', { hasText: 'Harvard University' })).toHaveCount(1)

    // A school arrives with an EMPTY checklist — requirements went opt-in on
    // 2026-07-29, and this spec had asserted the auto-stamped six ever since
    // (failing on main). The checklist is one click, and that click is the thing
    // worth guarding: that it is offered, and that taking it works.
    await page.locator('.ledger-row').first().click()
    await expect(page.getByRole('heading', { name: 'Harvard University' })).toBeVisible()
    await expect(page.getByText('Submit application')).toHaveCount(0)
    await page.getByRole('button', { name: 'Use the standard checklist' }).click()
    await expect(page.getByText('Submit application')).toBeVisible()
    await expect(page.getByText('Recommendation letters')).toBeVisible()

    // Create an essay and draft it (autosave)
    await page.getByRole('link', { name: 'Essays' }).first().click()
    await page.getByRole('button', { name: 'Start your personal statement' }).click()
    await page.getByPlaceholder(/Common App personal statement/).fill('Personal statement')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(page.locator('.editor-title')).toHaveText('Personal statement')
    await page.locator('.ProseMirror').click()
    await page.keyboard.type(
      'The quad was empty when I first walked it. I want to change that for other students like me.',
    )
    await expect(page.locator('.editor-foot')).toContainText('Saved', { timeout: 10_000 })
    await expect(page.locator('.editor-foot')).toContainText('19 words')

    // Formatting: bold the drafted line via the floating toolbar
    await page.keyboard.press('ControlOrMeta+a')
    await page.getByRole('button', { name: 'Bold', exact: true }).click()
    await expect(page.locator('.ProseMirror strong')).toContainText('The quad was empty')
    await expect(page.locator('.editor-foot')).toContainText('Saved', { timeout: 10_000 })

    // The Yjs doc is the source of truth — a reload must restore text + marks
    await page.reload()
    await expect(page.locator('.ProseMirror')).toContainText('other students like me', { timeout: 15_000 })
    await expect(page.locator('.ProseMirror strong')).toContainText('The quad was empty')
    await expect(page.locator('.editor-foot')).toContainText('19 words')
  })

  test('collaboration: invite parent, suggest school, live comment', async ({ page, browser }) => {
    // Student signs back in
    await page.goto('/login')
    await page.getByPlaceholder('you@example.com').fill(studentEmail)
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.locator('.brief-headline')).toBeVisible()

    // Create a supporter invite
    await page.getByRole('link', { name: 'People' }).first().click()
    await page.getByRole('button', { name: 'Invite', exact: true }).click()
    await page.getByRole('button', { name: 'Create link' }).click()
    const linkText = await page.locator('.invite-link-row code').first().textContent()
    expect(linkText).toContain('/join/')
    await page.getByRole('button', { name: 'Done' }).click()

    // Parent joins in a separate browser context
    const parentCtx = await browser.newContext()
    const parent = await parentCtx.newPage()
    await parent.goto(linkText!)
    await expect(parent.getByRole('heading', { name: /Join Etta/ })).toBeVisible()
    await signup(parent, 'Pat E2E', parentEmail)
    await parent.getByRole('button', { name: 'Accept invite' }).click()

    // Parent lands in the workspace — sees the dashboard for ETTA's application,
    // not a greeting with their own name. Before the role dashboards (v0.10.0)
    // every role got the student's dashboard, which opened "Good morning, Pat";
    // a supporter now gets a page about the student they support.
    await expect(parent.getByRole('heading', { name: /Etta/ })).toBeVisible({ timeout: 15_000 })

    // Parent cannot add schools directly — only suggest
    await parent.getByRole('link', { name: 'Schools' }).first().click()
    await expect(parent.getByRole('button', { name: 'Suggest' })).toBeVisible()
    await expect(parent.getByRole('button', { name: 'Add school' })).toHaveCount(0)

    // Parent suggests a school
    await parent.getByRole('button', { name: 'Suggest' }).click()
    await parent.getByPlaceholder(/Search 1,900/).fill('University of Vermont')
    await parent.getByRole('button', { name: /University of Vermont/ }).first().click()
    // Suggest mode selects first; the dialog's Suggest button sends (#184).
    await parent.getByRole('dialog').getByRole('button', { name: new RegExp(`^${SUGGEST_COPY.send} University of Vermont`) }).click()

    // Student sees the pending suggestion arrive live (realtime)
    await page.getByRole('link', { name: 'Schools' }).first().click()
    await expect(page.getByText('Suggested for the list')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.suggestion-card')).toContainText('University of Vermont')

    // Student accepts it
    await page.getByRole('button', { name: 'Add it' }).click()
    await expect(page.locator('.ledger-row')).toHaveCount(2, { timeout: 10_000 })

    // Parent opens the essay and leaves a general comment
    await parent.getByRole('link', { name: 'Essays' }).first().click()
    await parent.locator('.essay-row-title').first().click()
    await expect(parent.locator('.ProseMirror')).toBeVisible()
    await parent.getByPlaceholder(/Overall thoughts/).fill('Strong start — lead with the second sentence.')
    await parent.getByRole('button', { name: 'Send' }).click()

    // Student receives a notification (bell badge) without reloading
    await expect(page.locator('.bell-dot')).toBeVisible({ timeout: 15_000 })

    await parentCtx.close()
  })
})
