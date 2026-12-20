/**
 * #167: "Ask for feedback" pre-ticks the only other member, and only when
 * that is safe.
 *
 * - done 1: one other member, never asked → ticked once the pending query
 *   succeeds; the button reads askButtonLabel(1) and is enabled.
 * - done 2: two other members (counselor + parent) → nobody ticked, Ask disabled.
 * - done 3: the sole member has a pending ask about ANOTHER version → unticked,
 *   Ask disabled (no silent re-point).
 * - done 4: the pending query errors (page.route 500) → unticked, Ask disabled.
 * - done 5 (invariant): a pending SAME-version ask → the row shows
 *   ASK_ALREADY_ASKED, its box is unticked, Ask disabled.
 * - done 6: switching "Which version?" ticks the sole member again.
 * - done 7: the pre-tick can be unticked (Ask disabled again), focus does not
 *   move into the list, and a box touched before the load lands is left alone.
 *
 * Real local database. Workspace A: student Maya + counselor, five essays.
 * Workspace B: student Noor + the same counselor + a parent. Users are removed
 * in afterAll (workspaces cascade).
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { ASK_ALREADY_ASKED, askButtonLabel } from '../src/app/essays/workbench/ask-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })
const ENV = process.env

test.skip(!ENV.SUPABASE_SERVICE_ROLE_KEY, 'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)')

const stamp = Date.now()
const PASSWORD = 'quadtest123'
const mayaEmail = `pretick-s-${stamp}@quadtest.dev`
const noorEmail = `pretick-s2-${stamp}@quadtest.dev`
const counselorEmail = `pretick-c-${stamp}@quadtest.dev`
const parentEmail = `pretick-p-${stamp}@quadtest.dev`
const COUNSELOR = 'Daniel Pretick'
const PARENT = 'Rosa Pretick'

let admin: SupabaseClient
const ids: Record<string, string> = {}
// essay key → { id, drafts: [v1, v2] }
const essays: Record<string, { id: string; v1: string; v2: string }> = {}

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

async function makeWorkspace(owner: string, name: string, members: Array<[string, string]>) {
  const { data: ws, error } = await admin
    .from('workspaces')
    .insert({ name, owner_id: owner, grad_year: 2027 })
    .select()
    .single()
  if (error) throw new Error(error.message)
  const { error: mErr } = await admin.from('workspace_members').insert([
    { workspace_id: ws.id, user_id: owner, role: 'owner', perms: {} },
    ...members.map(([user_id, role]) => ({ workspace_id: ws.id, user_id, role, perms: {} })),
  ])
  if (mErr) throw new Error(mErr.message)
  return ws.id as string
}

/** An essay with two live versions; v2 is the one that opens. */
async function makeEssay(wsId: string, key: string) {
  const { data: e, error } = await admin
    .from('essays')
    .insert({ workspace_id: wsId, title: `Pretick ${key}`, kind: 'personal', content: 'Draft text.' })
    .select()
    .single()
  if (error) throw new Error(error.message)
  // A trigger makes version 1 with the essay; add version 2.
  const { error: dErr } = await admin
    .from('essay_drafts')
    .insert({ essay_id: e.id, workspace_id: wsId, draft_number: 2, content: 'Second version.' })
  if (dErr) throw new Error(dErr.message)
  const { data: ds, error: sErr } = await admin.from('essay_drafts').select('id, draft_number').eq('essay_id', e.id)
  if (sErr) throw new Error(sErr.message)
  expect(ds!.map((d) => d.draft_number).sort()).toEqual([1, 2])
  const v1 = ds!.find((d) => d.draft_number === 1)!.id
  const v2 = ds!.find((d) => d.draft_number === 2)!.id
  const { error: uErr } = await admin.from('essays').update({ active_draft_id: v2 }).eq('id', e.id)
  if (uErr) throw new Error(uErr.message)
  essays[key] = { id: e.id, v1, v2 }
}

async function askPending(key: string, wsId: string, draft: 'v1' | 'v2') {
  const e = essays[key]
  const { error } = await admin.from('essay_review_requests').insert({
    essay_id: e.id,
    workspace_id: wsId,
    draft_id: e[draft],
    requested_of: ids.counselor,
    requested_by: ids.maya,
    status: 'pending',
  })
  if (error) throw new Error(error.message)
}

test.beforeAll(async () => {
  admin = createClient(ENV.VITE_SUPABASE_URL!, ENV.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  ids.maya = await makeUser(mayaEmail, 'Maya Pretick')
  ids.noor = await makeUser(noorEmail, 'Noor Pretick')
  ids.counselor = await makeUser(counselorEmail, COUNSELOR)
  ids.parent = await makeUser(parentEmail, PARENT)
  const wsA = await makeWorkspace(ids.maya, 'Pretick A', [[ids.counselor, 'advisor']])
  const wsB = await makeWorkspace(ids.noor, 'Pretick B', [
    [ids.counselor, 'advisor'],
    [ids.parent, 'supporter'],
  ])
  for (const k of ['fresh', 'same', 'other', 'error', 'touched']) await makeEssay(wsA, k)
  await makeEssay(wsB, 'two')
  await askPending('same', wsA, 'v2')
  await askPending('other', wsA, 'v1')
})

test.afterAll(async () => {
  if (!admin) return
  await Promise.all(Object.values(ids).map((id) => admin.auth.admin.deleteUser(id).catch(() => {})))
})

test.use({ viewport: { width: 375, height: 812 } })

const isPendingQuery = (url: string) => {
  const u = new URL(url)
  return u.pathname === '/rest/v1/essay_review_requests' && u.searchParams.get('status') === 'eq.pending'
}

/** Open the essay and the dialog; returns the dialog locator. */
async function openAsk(page: Page, email: string, key: string) {
  await login(page, { email, password: PASSWORD, role: 'student' })
  await page.goto(`/app/essays/${essays[key].id}`)
  await page.getByRole('button', { name: 'Ask for feedback' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  return dialog
}

const box = (dialog: ReturnType<Page['getByRole']>, name: string) =>
  dialog.locator('label.ask-row').filter({ hasText: name }).getByRole('checkbox')
const askBtn = (dialog: ReturnType<Page['getByRole']>) =>
  dialog.getByRole('button', { name: /^Ask\b/ })

/** Lets the dialog's pending query (and anything after it) settle. */
async function settle(page: Page) {
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(300)
}

test('sole member, never asked: ticked once loaded, "Ask 1", untick disables Ask (done 1, 7)', async ({ page }) => {
  const dialog = await openAsk(page, mayaEmail, 'fresh')
  const counselor = box(dialog, COUNSELOR)
  await expect(counselor).toBeChecked()
  await expect(askBtn(dialog)).toHaveText(askButtonLabel(1))
  await expect(askBtn(dialog)).toBeEnabled()
  // Focus did not move into the list.
  expect(await counselor.evaluate((el) => el === document.activeElement)).toBe(false)
  // Untick: Ask disabled, and a later settle doesn't tick it again.
  await counselor.click()
  await expect(counselor).not.toBeChecked()
  await expect(askBtn(dialog)).toBeDisabled()
  await expect(askBtn(dialog)).toHaveText(askButtonLabel(0))
  await settle(page)
  await expect(counselor).not.toBeChecked()
})

test('version switch ticks the sole member again (done 6)', async ({ page }) => {
  const dialog = await openAsk(page, mayaEmail, 'fresh')
  const counselor = box(dialog, COUNSELOR)
  await expect(counselor).toBeChecked()
  await counselor.click()
  await expect(counselor).not.toBeChecked()
  await dialog.getByLabel('Which version?').selectOption(essays.fresh.v1)
  await expect(counselor).toBeChecked()
  await expect(askBtn(dialog)).toHaveText(askButtonLabel(1))
  await expect(askBtn(dialog)).toBeEnabled()
})

test('two other members: nobody ticked, Ask disabled (done 2)', async ({ page }) => {
  const dialog = await openAsk(page, noorEmail, 'two')
  await expect(dialog.locator('label.ask-row')).toHaveCount(2)
  await settle(page)
  await expect(box(dialog, COUNSELOR)).not.toBeChecked()
  await expect(box(dialog, PARENT)).not.toBeChecked()
  await expect(askBtn(dialog)).toBeDisabled()
})

test('invariant: a pending same-version ask is never pre-ticked (done 5)', async ({ page }) => {
  const dialog = await openAsk(page, mayaEmail, 'same')
  const row = dialog.locator('label.ask-row').filter({ hasText: COUNSELOR })
  await expect(row).toContainText(ASK_ALREADY_ASKED)
  await settle(page)
  await expect(box(dialog, COUNSELOR)).toBeDisabled()
  await expect(box(dialog, COUNSELOR)).not.toBeChecked()
  await expect(askBtn(dialog)).toBeDisabled()
  // Switching versions applies the same guard: still a pending ask, so no tick.
  await dialog.getByLabel('Which version?').selectOption(essays.same.v1)
  await settle(page)
  await expect(box(dialog, COUNSELOR)).not.toBeChecked()
  await expect(askBtn(dialog)).toBeDisabled()
})

test('a pending ask about another version is not pre-ticked into a re-point (done 3)', async ({ page }) => {
  const dialog = await openAsk(page, mayaEmail, 'other')
  const row = dialog.locator('label.ask-row').filter({ hasText: COUNSELOR })
  // The re-point note shows, so the pending query has landed.
  await expect(row.locator('.u-xs.u-faint')).toHaveCount(1)
  await expect(row).not.toContainText(ASK_ALREADY_ASKED)
  await settle(page)
  await expect(box(dialog, COUNSELOR)).toBeEnabled()
  await expect(box(dialog, COUNSELOR)).not.toBeChecked()
  await expect(askBtn(dialog)).toBeDisabled()
})

test('pending query errors: nobody ticked (done 4)', async ({ page }) => {
  let failed = 0
  await page.route(
    (u) => isPendingQuery(u.href),
    (route: Route) => {
      if (route.request().method() !== 'GET') return route.continue()
      failed++
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'XX000', message: 'stubbed failure', details: null, hint: null }),
      })
    },
  )
  const dialog = await openAsk(page, mayaEmail, 'error')
  await expect.poll(() => failed).toBeGreaterThan(0)
  await settle(page)
  await expect(box(dialog, COUNSELOR)).not.toBeChecked()
  await expect(askBtn(dialog)).toBeDisabled()
})

test('a box touched before the load lands is left alone (done 7)', async ({ page }) => {
  const held: Route[] = []
  let holding = false
  await page.route(
    (u) => isPendingQuery(u.href),
    (route: Route) => {
      if (holding && route.request().method() === 'GET') held.push(route)
      else return route.continue()
    },
  )
  await login(page, { email: mayaEmail, password: PASSWORD, role: 'student' })
  await page.goto(`/app/essays/${essays.touched.id}`)
  const open = page.getByRole('button', { name: 'Ask for feedback' })
  await expect(open).toBeVisible()
  await settle(page)
  holding = true
  await open.click()
  const dialog = page.getByRole('dialog')
  await expect.poll(() => held.length).toBeGreaterThan(0)
  const counselor = box(dialog, COUNSELOR)
  await expect(counselor).not.toBeChecked() // still loading: nobody ticked
  await expect(askBtn(dialog)).toBeDisabled()
  await counselor.click() // tick
  await counselor.click() // and untick, before the load lands
  await expect(counselor).not.toBeChecked()
  holding = false
  for (const r of held) await r.continue()
  await settle(page)
  await expect(counselor).not.toBeChecked()
  await expect(askBtn(dialog)).toBeDisabled()
})
