/**
 * #170 on the real local database: a student who joins from a counselor invite
 * answers the same grade question as self-signup before reaching /app, the
 * year lands on the workspace they accepted, and the counselor's roster and
 * Students list read "Class of <year>". A workspace that already has a year
 * is never asked and never overwritten.
 */
import { test, expect, type Browser, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CLASS_YEAR_STEP, GRADE_COPY } from '../src/lib/auth-copy'
import { GRADES, classYearFor } from '../src/lib/school-year'
import { SEASON_MARKERS } from '../src/lib/brief'
import { CLASS_YEAR_PATH } from '../src/auth/class-year-gate'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })
const ENV = process.env
const URL_ = ENV.VITE_SUPABASE_URL!
const ANON = ENV.VITE_SUPABASE_ANON_KEY!
const SERVICE = ENV.SUPABASE_SERVICE_ROLE_KEY
const PASSWORD = 'quadtest123'
const stamp = Date.now()
const counselorEmail = `cy-counselor-${stamp}@quadtest.dev`
const made: string[] = [counselorEmail]

test.skip(!SERVICE, 'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)')
test.describe.configure({ mode: 'serial' })

const admin = () => createClient(URL_, SERVICE!, { auth: { persistSession: false } })

async function signedIn(email: string): Promise<SupabaseClient> {
  const c = createClient(URL_, ANON, { auth: { persistSession: false } })
  const { error } = await c.auth.signInWithPassword({ email, password: PASSWORD })
  if (error) throw error
  return c
}

async function makeUser(email: string, name: string, profile: Record<string, unknown>): Promise<string> {
  made.push(email)
  const { data, error } = await admin().auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name, full_name: name },
  })
  if (error) throw error
  const id = data.user.id
  const { error: pe } = await admin().from('profiles').update({ name, ...profile }).eq('id', id)
  if (pe) throw pe
  return id
}

async function confirmAge(c: SupabaseClient) {
  // What /confirm-age records; the invite page refuses an unconfirmed account (#13).
  const { error } = await c.rpc('confirm_age')
  if (error) throw error
}

async function newInvite(label: string): Promise<string> {
  const c = await signedIn(counselorEmail)
  const { data, error } = await c.rpc('create_counselor_invite', { student_email: null, label })
  if (error) throw error
  return (data as { token: string }).token
}

async function uidOf(email: string): Promise<string> {
  const { data } = await admin().auth.admin.listUsers({ page: 1, perPage: 500 })
  const u = data?.users.find((x) => x.email === email)
  if (!u) throw new Error(`no user ${email}`)
  return u.id
}

async function ownedWorkspace(uid: string): Promise<{ id: string; grad_year: number | null }> {
  const { data, error } = await admin().from('workspaces').select('id, grad_year').eq('owner_id', uid)
  if (error) throw error
  expect(data).toHaveLength(1)
  return data![0] as { id: string; grad_year: number | null }
}

async function signUpFromInvite(page: Page, token: string, name: string, email: string) {
  made.push(email)
  await page.goto(`/counselor-invite/${token}`)
  await page.getByPlaceholder('Jordan Rivera').fill(name)
  await page.getByPlaceholder('you@example.com').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.locator('.field-check input[type=checkbox]').check()
  await page.getByRole('button', { name: 'Create account' }).click()
}

const gradeSelect = (page: Page) => page.getByRole('combobox', { name: GRADE_COPY.label })
const stepHeading = (page: Page) => page.getByRole('heading', { level: 1, name: CLASS_YEAR_STEP.heading })
const continueButton = (page: Page) => page.getByRole('button', { name: CLASS_YEAR_STEP.submit })

async function counselorPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext()
  const p = await ctx.newPage()
  await p.goto('/login')
  await p.getByPlaceholder('you@example.com').fill(counselorEmail)
  await p.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await p.getByRole('button', { name: 'Sign in' }).click()
  await p.waitForURL(/\/app/, { timeout: 30_000 })
  return p
}

test.beforeAll(async () => {
  test.setTimeout(60_000)
  await makeUser(counselorEmail, 'Cora Ortiz', { role_hint: 'counselor', onboarded: true })
  await confirmAge(await signedIn(counselorEmail))
})

test.afterAll(async () => {
  test.setTimeout(90_000)
  const { data } = await admin().auth.admin.listUsers({ page: 1, perPage: 500 })
  for (const u of data?.users ?? []) {
    if (u.email && made.includes(u.email)) {
      await admin().from('workspaces').delete().eq('owner_id', u.id)
      await admin().auth.admin.deleteUser(u.id)
    }
  }
})

for (const width of [375, 1360]) {
  test(`at ${width}px an invited student is asked their grade before /app, and the counselor sees the year`, async ({
    page,
    browser,
  }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width, height: 800 })
    const email = `cy-student-${width}-${stamp}@quadtest.dev`
    const token = await newInvite(`Tomás ${width}`)
    await signUpFromInvite(page, token, `Tomás Vega${width}`, email)

    // 1. The question, not Today. Focus is on the step heading.
    await page.waitForURL((u) => u.pathname === CLASS_YEAR_PATH, { timeout: 30_000 })
    await expect(stepHeading(page)).toBeFocused()
    await expect(gradeSelect(page)).toBeVisible()
    const today = new Date()
    await expect(gradeSelect(page).locator('option')).toHaveText([
      GRADE_COPY.placeholder,
      ...GRADES.map((g) => GRADE_COPY.option(g, classYearFor(today, g))),
    ])
    const uid = await uidOf(email)
    expect((await ownedWorkspace(uid)).grad_year).toBeNull()

    // 5. Every way back to /app lands on the question again.
    await page.goto('/app')
    await page.waitForURL((u) => u.pathname === CLASS_YEAR_PATH, { timeout: 20_000 })
    await page.goto('/app/schools')
    await page.waitForURL((u) => u.pathname === CLASS_YEAR_PATH, { timeout: 20_000 })
    await page.goto('/onboarding')
    await page.waitForURL((u) => u.pathname === CLASS_YEAR_PATH, { timeout: 20_000 })
    await page.reload()
    await expect(gradeSelect(page)).toBeVisible({ timeout: 20_000 })

    // 2. Continue with no grade: the error, focus on the select, and no write.
    const writes: string[] = []
    page.on('request', (r) => {
      if (r.method() === 'PATCH' && /\/rest\/v1\/(workspaces|profiles)/.test(r.url())) writes.push(r.url())
    })
    await continueButton(page).click()
    await expect(gradeSelect(page).locator('xpath=..').getByRole('alert')).toHaveText(GRADE_COPY.error)
    await expect(gradeSelect(page)).toBeFocused()
    await expect(gradeSelect(page)).toHaveAttribute('aria-invalid', 'true')
    await page.waitForTimeout(300)
    expect(writes).toEqual([])
    expect(page.url()).toContain(CLASS_YEAR_PATH)

    // A refused update (0 rows, as RLS returns it) says so and stays put.
    await page.route(/\/rest\/v1\/workspaces/, (r) =>
      r.request().method() === 'PATCH'
        ? r.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
        : r.continue(),
    )
    await gradeSelect(page).selectOption(String(9))
    await expect(gradeSelect(page)).not.toHaveAttribute('aria-invalid', 'true')
    await continueButton(page).click()
    await expect(page.locator('.flow-card').getByRole('alert').filter({ hasText: CLASS_YEAR_STEP.saveFailed })).toBeVisible()
    await expect(continueButton(page)).toBeEnabled()
    await expect(continueButton(page)).toBeFocused()
    await expect(gradeSelect(page)).toHaveValue('9')
    expect(page.url()).toContain(CLASS_YEAR_PATH)
    expect((await ownedWorkspace(uid)).grad_year).toBeNull()
    await page.unroute(/\/rest\/v1\/workspaces/)

    // 3. The real save: the year on the accepted workspace, then Today.
    await continueButton(page).click()
    await page.waitForURL((u) => u.pathname === '/app', { timeout: 20_000 })
    const want = classYearFor(new Date(), 9)
    const ws = await ownedWorkspace(uid)
    expect(ws.grad_year).toBe(want)
    const { data: inv } = await admin().from('counselor_invites').select('accepted_workspace_id').eq('token', token).single()
    expect(inv?.accepted_workspace_id).toBe(ws.id)

    // 4. A 9th grader's Today never counts down to the seniors' deadlines.
    await expect(page.locator('.masthead')).toBeVisible({ timeout: 20_000 })
    await page.waitForTimeout(1500)
    for (const m of SEASON_MARKERS) await expect(page.getByText(m.label, { exact: false })).toHaveCount(0)

    // A later visit goes straight to /app: the question is answered.
    await page.goto(CLASS_YEAR_PATH)
    await page.waitForURL((u) => u.pathname === '/app', { timeout: 20_000 })

    // The counselor's Today roster and Students list read the year.
    const c = await counselorPage(browser)
    const rowOn = (p: Page) => p.locator('.roster-who').filter({ hasText: `Tomás Vega${width}` })
    await expect(rowOn(c)).toContainText(`Class of ${want}`, { timeout: 20_000 })
    await c.goto('/app/students')
    await expect(rowOn(c)).toContainText(`Class of ${want}`, { timeout: 20_000 })
    await c.context().close()
  })
}

test('an existing student whose workspace has a year accepts straight into /app, year unchanged', async ({ page }) => {
  test.setTimeout(120_000)
  const email = `cy-existing-${stamp}@quadtest.dev`
  await makeUser(email, 'Esme Existing', { role_hint: 'student', onboarded: true })
  const sc = await signedIn(email)
  await confirmAge(sc)
  const { error } = await sc.rpc('create_workspace', { ws_name: 'Esme’s applications', ws_grad_year: 2028 })
  if (error) throw error
  const token = await newInvite('Esme')

  // Every URL the tab shows, so a detour through the question can't hide.
  const visited: string[] = []
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) visited.push(new URL(f.url()).pathname)
  })
  await page.goto(`/counselor-invite/${token}`)
  await page.getByRole('button', { name: 'Sign in' }).first().click()
  await page.getByPlaceholder('you@example.com').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.locator('form').getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('button', { name: 'Accept & start' }).click({ timeout: 30_000 })
  await page.waitForURL((u) => u.pathname === '/app', { timeout: 30_000 })
  await expect(page.locator('.masthead')).toBeVisible({ timeout: 20_000 })
  expect(visited).not.toContain(CLASS_YEAR_PATH)
  const uid = await uidOf(email)
  expect((await ownedWorkspace(uid)).grad_year).toBe(2028)
  const { data: prof } = await admin().from('profiles').select('onboarded').eq('id', uid).single()
  expect(prof?.onboarded).toBe(true)
})

test('an onboarded student whose workspace has no year is asked after accepting', async ({ page }) => {
  test.setTimeout(120_000)
  const email = `cy-noyear-${stamp}@quadtest.dev`
  await makeUser(email, 'Nico Noyear', { role_hint: 'student', onboarded: true })
  const sc = await signedIn(email)
  await confirmAge(sc)
  const { error } = await sc.rpc('create_workspace', { ws_name: 'Nico’s applications', ws_grad_year: null })
  if (error) throw error
  const token = await newInvite('Nico')

  await page.goto(`/counselor-invite/${token}`)
  await page.getByRole('button', { name: 'Sign in' }).first().click()
  await page.getByPlaceholder('you@example.com').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.locator('form').getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('button', { name: 'Accept & start' }).click({ timeout: 30_000 })
  await page.waitForURL((u) => u.pathname === CLASS_YEAR_PATH, { timeout: 30_000 })
  await page.goto('/app')
  await page.waitForURL((u) => u.pathname === CLASS_YEAR_PATH, { timeout: 20_000 })
  await gradeSelect(page).selectOption(String(11))
  await continueButton(page).click()
  await page.waitForURL((u) => u.pathname === '/app', { timeout: 20_000 })
  expect((await ownedWorkspace(await uidOf(email))).grad_year).toBe(classYearFor(new Date(), 11))
})
