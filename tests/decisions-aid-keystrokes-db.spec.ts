/**
 * Work item #160 against the real backend (local Supabase).
 *
 * An offer figure on Decisions saved on every keystroke, one decision_aid POST
 * per keystroke with no order, so an earlier, shorter figure could land last
 * and stay (coa 8400 while the screen showed 84,000). Now each figure saves
 * the latest value once typing pauses, on blur, and before Commit, with one
 * save per figure in flight at a time.
 *
 * 1. done 1, 4: 84000 in one burst, then Tab. Every POST but the 84000 one is
 *    held until that one has landed. coa = 84000; at most 2 POSTs.
 * 2. done 2: "84", a pause longer than the debounce, then "000". The first
 *    save is held until the second has landed (or 3 s, if no second leaves
 *    while the first is in flight). coa = 84000.
 * 3. done 3: type, then clear the field in one burst: null is stored.
 * 4. done 5, 6: type, stay in the field 1 s, reload: the full figure, and
 *    True net matches the database.
 * 5. done 5: type, then click Commit at once: the full figure is saved before
 *    the commitment is written.
 * Also: leaving the field saves at once (done 5); a burst with nothing held
 * sends one or two saves (done 4); a figure save whose decisions write lands
 * after an outcome change keeps the new outcome (it only inserts that row).
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { AID_SAVE_DELAY_MS } from '../src/app/latest-save'
import { OUTCOMES } from '../src/app/decisions-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })
const ENV = process.env

test.skip(!ENV.SUPABASE_SERVICE_ROLE_KEY, 'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)')

let admin: SupabaseClient
const stamp = Date.now()
const PASSWORD = 'quadtest123'
const studentEmail = `dec160-student-${stamp}-${Math.random().toString(36).slice(2, 8)}@quadtest.dev`
const S = {
  burst: 'University of Michigan',
  pause: 'UC Davis',
  clear: 'Rice University',
  reload: 'Tufts University',
  commit: 'Emory University',
  outcome: 'Boston College',
}
let wsId = ''
let studentId = ''
const ids: Record<string, string> = {}
const AID_PATH = '/rest/v1/decision_aid'

async function aidRow(schoolId: string) {
  const { data, error } = await admin
    .from('decision_aid')
    .select('coa, aid_grants, aid_work_study, aid_loans')
    .eq('list_school_id', schoolId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data
}

/** Accepted and not committed; the aid row reset to `aid` (or none). */
async function seed(schoolId: string, aid?: Record<string, number>) {
  const d = await admin.from('decisions').upsert({ workspace_id: wsId, list_school_id: schoolId, outcome: 'accepted', committed: false })
  if (d.error) throw new Error(d.error.message)
  await admin.from('decision_aid').delete().eq('list_school_id', schoolId)
  if (aid) {
    const a = await admin.from('decision_aid').insert({ workspace_id: wsId, list_school_id: schoolId, ...aid })
    if (a.error) throw new Error(a.error.message)
  }
}

type Sent = { table: 'decision_aid' | 'decisions'; body: Record<string, unknown> }

/** Signs in, opens Decisions and records every decisions / decision_aid POST row, in send order. */
async function open(page: Page, school: string) {
  const sent: Sent[] = []
  page.on('request', (r) => {
    if (r.method() !== 'POST') return
    const path = new URL(r.url()).pathname
    const table = path === AID_PATH ? 'decision_aid' : path === '/rest/v1/decisions' ? 'decisions' : null
    if (!table) return
    const body = r.postDataJSON()
    for (const row of Array.isArray(body) ? body : [body]) sent.push({ table, body: row })
  })
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto('/app/decisions')
  const card = page.locator('.decision-card', { hasText: school })
  await expect(card.getByLabel('Cost of attendance')).toBeVisible()
  return { sent, card }
}

const aidPosts = (sent: Sent[]) => sent.filter((s) => s.table === 'decision_aid').map((s) => s.body)

/**
 * Holds every decision_aid POST that `isFinal` rejects until a final one has
 * landed, or until `maxHoldMs` has passed (a correct page may not send the
 * final one while an earlier one is in flight). Returns the counts.
 */
async function holdUntilFinal(page: Page, isFinal: (body: Record<string, unknown>) => boolean, maxHoldMs = 3000) {
  const counts = { posts: 0, held: 0, releasedByTimeout: 0 }
  let finalLanded!: () => void
  const landed = new Promise<'final'>((r) => (finalLanded = () => r('final')))
  await page.route(
    (u) => u.pathname === AID_PATH,
    async (route: Route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      counts.posts++
      const body = route.request().postDataJSON() as Record<string, unknown>
      if (!isFinal(body)) {
        counts.held++
        const why = await Promise.race([landed, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), maxHoldMs))])
        if (why === 'timeout') counts.releasedByTimeout++
        return route.fallback()
      }
      const res = await route.fetch()
      await route.fulfill({ response: res })
      finalLanded()
    },
  )
  return counts
}

/** The row has `want` now, and still has it after any held saves had time to land. */
async function expectSettled(schoolId: string, want: Record<string, unknown>) {
  await expect.poll(() => aidRow(schoolId), { timeout: 30_000 }).toEqual(want)
  await new Promise((r) => setTimeout(r, 4000))
  expect(await aidRow(schoolId)).toEqual(want)
}

const only = (coa: number | null) => ({ coa, aid_grants: null, aid_work_study: null, aid_loans: null })

test.beforeAll(async () => {
  test.setTimeout(180_000)
  admin = createClient(ENV.VITE_SUPABASE_URL!, ENV.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const { data: u, error: uErr } = await admin.auth.admin.createUser({
    email: studentEmail,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: 'Maya Chen', age_attested: true },
  })
  if (uErr) throw new Error(uErr.message)
  studentId = u.user!.id
  await admin.from('profiles').update({ onboarded: true }).eq('id', studentId)
  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: "Maya Chen's College App", owner_id: studentId, grad_year: 2027 })
    .select()
    .single()
  if (wsErr) throw new Error(wsErr.message)
  wsId = ws.id
  const { error: memErr } = await admin.from('workspace_members').insert({ workspace_id: wsId, user_id: studentId, role: 'owner', perms: {} })
  if (memErr) throw new Error(memErr.message)
  const { data: ls, error: lsErr } = await admin
    .from('list_schools')
    .insert(Object.values(S).map((name, position) => ({ workspace_id: wsId, name, position, app_status: 'submitted' })))
    .select('id, name')
  if (lsErr) throw new Error(lsErr.message)
  for (const r of ls!) ids[r.name] = r.id
  for (const id of Object.values(ids)) await seed(id)
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  if (wsId) await admin.from('workspaces').delete().eq('id', wsId)
  if (studentId) await admin.auth.admin.deleteUser(studentId).catch(() => {})
})

test('done 1, 4: 84000 typed in one burst stays 84000, in at most 2 saves, even when earlier saves land last', async ({ page }) => {
  test.setTimeout(180_000)
  const id = ids[S.burst]
  await seed(id)
  const { sent, card } = await open(page, S.burst)
  const counts = await holdUntilFinal(page, (b) => b.coa === 84000)

  const field = card.getByLabel('Cost of attendance')
  await field.click()
  await field.pressSequentially('84000', { delay: 40 })
  await field.press('Tab')

  await expectSettled(id, only(84000))
  expect(counts.posts).toBeLessThanOrEqual(2)
  expect(aidPosts(sent).length).toBeLessThanOrEqual(2)
  // The screen agrees with the database.
  await expect(field).toHaveValue(/84,?000/)
})

test('done 4, 5: with nothing held, a burst sends one or two saves, and leaving the field sends the figure at once', async ({ page }) => {
  test.setTimeout(180_000)
  const id = ids[S.burst]
  await seed(id)
  const { sent, card } = await open(page, S.burst)
  const field = card.getByLabel('Cost of attendance')
  await field.click()
  await field.pressSequentially('73500', { delay: 40 })
  // Blur saves now, well before the debounce would.
  const full = page.waitForRequest(
    (r) => r.method() === 'POST' && new URL(r.url()).pathname === AID_PATH && r.postDataJSON()?.coa === 73500,
    { timeout: AID_SAVE_DELAY_MS / 2 },
  )
  await card.getByLabel('Grants & scholarships').click()
  await full
  await expectSettled(id, only(73500))
  expect(aidPosts(sent).length).toBeGreaterThanOrEqual(1)
  expect(aidPosts(sent).length).toBeLessThanOrEqual(2)
})

test('done 2: a save sent during a pause never lands over the figure typed after it', async ({ page }) => {
  test.setTimeout(180_000)
  const id = ids[S.pause]
  await seed(id)
  const { sent, card } = await open(page, S.pause)
  const counts = await holdUntilFinal(page, (b) => b.coa === 84000)

  const field = card.getByLabel('Cost of attendance')
  await field.click()
  await field.pressSequentially('84', { delay: 40 })
  // Longer than the debounce: a save goes out (and is held).
  await page.waitForTimeout(AID_SAVE_DELAY_MS + 800)
  expect(counts.posts).toBeGreaterThanOrEqual(1)
  await field.pressSequentially('000', { delay: 40 })
  await field.press('Tab')

  await expectSettled(id, only(84000))
  // The pause did save: the first save carried what was typed by then.
  expect(aidPosts(sent)[0]).toMatchObject({ list_school_id: id, coa: 84 })
  expect(aidPosts(sent).at(-1)).toMatchObject({ list_school_id: id, coa: 84000 })
})

test('done 3: typing then clearing the field in one burst stores null', async ({ page }) => {
  test.setTimeout(180_000)
  const id = ids[S.clear]
  await seed(id, { coa: 70000 })
  const { card } = await open(page, S.clear)
  await expect(card.getByLabel('Cost of attendance')).toHaveValue(/70,?000/)
  await holdUntilFinal(page, (b) => b.coa === null)

  const field = card.getByLabel('Cost of attendance')
  await field.click()
  await field.press('ControlOrMeta+a')
  await field.pressSequentially('95', { delay: 40 })
  await field.press('Backspace')
  await field.press('Backspace')
  await expect(field).toHaveValue('')
  await field.press('Tab')

  await expectSettled(id, only(null))
})

test('done 5, 6: a figure typed and left in the field for 1 s survives a reload, and True net matches', async ({ page }) => {
  test.setTimeout(180_000)
  const id = ids[S.reload]
  await seed(id)
  const { card } = await open(page, S.reload)
  const field = card.getByLabel('Cost of attendance')
  await field.click()
  await field.pressSequentially('61500', { delay: 40 })
  await expect(field).toBeFocused()
  await page.waitForTimeout(1000)
  await page.reload()

  const card2 = page.locator('.decision-card', { hasText: S.reload })
  await expect(card2.getByLabel('Cost of attendance')).toHaveValue(/61,?500/)
  expect(await aidRow(id)).toEqual(only(61500))
  await expect(card2.locator('.offer-fields .sat-total')).toHaveText('$61,500')
})

test('done 3: a figure save that lands after an outcome change does not put the old outcome back', async ({ page }) => {
  test.setTimeout(180_000)
  const id = ids[S.outcome]
  await seed(id)
  const { card } = await open(page, S.outcome)
  // Hold the figure save's decisions write (it still says accepted) until the
  // waitlisted write has landed, so the figure save's write lands last.
  let outcomeLanded!: () => void
  const landed = new Promise<void>((r) => (outcomeLanded = r))
  await page.route(
    (u) => u.pathname === '/rest/v1/decisions',
    async (route) => {
      const req = route.request()
      if (req.method() !== 'POST') return route.fallback()
      const body = req.postDataJSON() as Record<string, unknown>
      if (body.list_school_id !== id) return route.fallback()
      if (body.outcome === 'accepted') {
        await Promise.race([landed, new Promise((r) => setTimeout(r, 3000))])
        return route.fallback()
      }
      const res = await route.fetch()
      await route.fulfill({ response: res })
      if (body.outcome === 'waitlisted') outcomeLanded()
    },
  )
  const field = card.getByLabel('Cost of attendance')
  await field.click()
  await field.pressSequentially('52000', { delay: 40 })
  await card.getByRole('button', { name: OUTCOMES.find((o) => o.value === 'waitlisted')!.label, exact: true }).click()

  await expectSettled(id, only(52000))
  const outcome = async () => (await admin.from('decisions').select('outcome').eq('list_school_id', id).single()).data?.outcome
  await expect.poll(outcome, { timeout: 30_000 }).toBe('waitlisted')
  await page.waitForTimeout(1000)
  expect(await outcome()).toBe('waitlisted')
})

test('done 5: clicking Commit right after typing saves the full figure first', async ({ page }) => {
  test.setTimeout(180_000)
  const id = ids[S.commit]
  await seed(id)
  const { sent, card } = await open(page, S.commit)
  const field = card.getByLabel('Cost of attendance')
  await field.click()
  await field.pressSequentially('47250', { delay: 40 })
  await card.getByRole('button', { name: `Commit to ${S.commit}` }).click()

  await expect
    .poll(async () => (await admin.from('decisions').select('committed').eq('list_school_id', id).single()).data?.committed, {
      timeout: 30_000,
    })
    .toBe(true)
  await expectSettled(id, only(47250))
  // The full figure left before the commitment was written.
  const fullAt = sent.findIndex((s) => s.table === 'decision_aid' && s.body.coa === 47250)
  const commitAt = sent.findIndex((s) => s.table === 'decisions' && s.body.list_school_id === id && s.body.committed === true)
  expect(fullAt).toBeGreaterThanOrEqual(0)
  expect(commitAt).toBeGreaterThan(fullAt)
  // No partial figure left after the full one.
  expect(aidPosts(sent).slice(aidPosts(sent).findIndex((b) => b.coa === 47250) + 1)).toEqual([])

  await page.reload()
  await expect(page.locator('.decision-card', { hasText: S.commit }).getByLabel('Cost of attendance')).toHaveValue(/47,?250/)
})
