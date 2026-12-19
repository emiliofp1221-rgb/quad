/**
 * Work item #155 against the real backend (local Supabase).
 *
 * DecisionsPage overlays the decision_aid figures onto each Decision. commit()
 * used to upsert that whole object into `decisions`, which has no aid columns,
 * so the write failed with 400 PGRST204 while the screen already said
 * "Committed to …". These tests run in order on one workspace:
 *
 * 1. done 1, 2, 6: Accepted, enter 84000 / 52000, Commit → committed = t,
 *    5 enrollment tasks, the banner survives a reload, aid unchanged, and every
 *    write to `decisions` sends only DECISIONS_COLUMNS.
 * 2. done 3: switching to school B (A has aid) leaves exactly one commitment
 *    (B); A's unchecked enrollment tasks go, a checked one stays.
 * 3. done 5: A committed; the un-commit write fails (400 via page.route) →
 *    commit to B stops, A stays committed with its tasks, "Could not save".
 * 4. done 4: A committed; A's un-commit succeeds but B's write fails → the
 *    screen and the DB are back where they were (A committed, its tasks kept),
 *    no banner for B, no tasks, confetti, activity or bell notice.
 * 5. done 4: nothing committed; B's write fails → no banner, nothing written.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { DECISION_COPY, outcomeLabel } from '../src/app/decisions-copy'
import { DECISIONS_COLUMNS } from '../src/app/decisions-row'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)

let admin: SupabaseClient
const stamp = Date.now()
const PASSWORD = 'quadtest123'
const studentEmail = `dec155-student-${stamp}@quadtest.dev`
const A = 'University of Michigan'
const B = 'UC Davis'
const ENROLL_COUNT = 5
let wsId = ''
let studentId = ''
let aId = ''
let bId = ''

async function committedIds() {
  const { data, error } = await admin.from('decisions').select('list_school_id').eq('workspace_id', wsId).eq('committed', true)
  if (error) throw new Error(error.message)
  return (data ?? []).map((r) => r.list_school_id as string).sort()
}

async function tasksFor(schoolId: string) {
  const { data, error } = await admin.from('tasks').select('id, title, status').eq('list_school_id', schoolId)
  if (error) throw new Error(error.message)
  return data ?? []
}

async function countRows(table: 'activity' | 'notifications', extra: Record<string, string>) {
  let q = admin.from(table).select('id', { count: 'exact', head: true }).eq('workspace_id', wsId)
  for (const [k, v] of Object.entries(extra)) q = q.eq(k, v)
  const { count, error } = await q
  if (error) throw new Error(error.message)
  return count ?? 0
}

/** Signs in, counts confetti canvases, records every write to `decisions`. */
async function open(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __confetti: number }
    w.__confetti = 0
    new MutationObserver((ms) => {
      for (const m of ms) for (const n of m.addedNodes) if (n.nodeName === 'CANVAS') w.__confetti++
    }).observe(document, { childList: true, subtree: true })
  })
  const writes: Array<Record<string, unknown>> = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/rest/v1/decisions') {
      const body = r.postDataJSON()
      for (const row of Array.isArray(body) ? body : [body]) writes.push(row)
    }
  })
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto('/app/decisions')
  await expect(page.locator('.decision-card', { hasText: A })).toBeVisible()
  return writes
}

/** Fails (400 PGRST204) every write to `decisions` that matches `when`. */
async function failDecisionsWrite(page: Page, when: (row: Record<string, unknown>) => boolean) {
  let failed = 0
  await page.route('**/rest/v1/decisions**', async (route) => {
    const req = route.request()
    if (req.method() === 'POST') {
      const body = req.postDataJSON()
      const rows = Array.isArray(body) ? body : [body]
      if (rows.some(when)) {
        failed++
        return route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ code: 'PGRST204', message: 'stubbed failure', details: null, hint: null }),
        })
      }
    }
    return route.fallback()
  })
  return () => failed
}

/** Puts A (accepted, with offer figures) committed with its 5 unchecked enrollment tasks, B accepted and not committed. */
async function seedACommitted() {
  await admin.from('decisions').update({ committed: false }).eq('workspace_id', wsId)
  // A is accepted with offer figures (as test 1 leaves it), so this test also runs alone.
  const d = await admin
    .from('decisions')
    .upsert({ workspace_id: wsId, list_school_id: aId, outcome: 'accepted', committed: true })
  if (d.error) throw new Error(d.error.message)
  const a = await admin.from('decision_aid').upsert({ workspace_id: wsId, list_school_id: aId, coa: 84000, aid_grants: 52000 })
  if (a.error) throw new Error(a.error.message)
  await admin.from('tasks').delete().eq('workspace_id', wsId)
  const titles = ['Pay the enrollment deposit', 'Apply for housing', 'Register for orientation', 'Submit immunization forms', 'Send final transcript']
  const { error } = await admin.from('tasks').insert(
    titles.map((title, position) => ({ workspace_id: wsId, title, list_school_id: aId, created_by: studentId, position })),
  )
  if (error) throw new Error(error.message)
}

test.beforeAll(async () => {
  test.setTimeout(180_000)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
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
  const { error: memErr } = await admin
    .from('workspace_members')
    .insert({ workspace_id: wsId, user_id: studentId, role: 'owner', perms: {} })
  if (memErr) throw new Error(memErr.message)
  const { data: ls, error: lsErr } = await admin
    .from('list_schools')
    .insert([
      { workspace_id: wsId, name: A, position: 0, app_status: 'submitted' },
      { workspace_id: wsId, name: B, position: 1, app_status: 'submitted' },
    ])
    .select('id, name')
  if (lsErr) throw new Error(lsErr.message)
  aId = ls!.find((r) => r.name === A)!.id
  bId = ls!.find((r) => r.name === B)!.id
  // B is accepted with no offer figures (the control in the bug report).
  const { error: dErr } = await admin
    .from('decisions')
    .insert({ workspace_id: wsId, list_school_id: bId, outcome: 'accepted', committed: false })
  if (dErr) throw new Error(dErr.message)
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  if (wsId) await admin.from('workspaces').delete().eq('id', wsId)
  if (studentId) await admin.auth.admin.deleteUser(studentId).catch(() => {})
})

test('done 1, 2, 6: commit after entering offer figures saves, adds the checklist, and keeps the aid', async ({ page }) => {
  test.setTimeout(180_000)
  const writes = await open(page)
  const card = page.locator('.decision-card', { hasText: A })
  await card.getByRole('button', { name: outcomeLabel('accepted'), exact: true }).click()
  const aidRow = async () =>
    (await admin.from('decision_aid').select('coa, aid_grants, aid_work_study, aid_loans').eq('list_school_id', aId).maybeSingle()).data
  await card.getByLabel('Cost of attendance').fill('84000')
  // Wait for the first figure to land: two figures typed at once can race
  // (each aid write sends all four fields), which is a separate bug.
  await expect.poll(async () => (await aidRow())?.coa, { timeout: 30_000 }).toBe(84000)
  await card.getByLabel('Grants & scholarships').fill('52000')
  await expect.poll(aidRow, { timeout: 30_000 }).toEqual({ coa: 84000, aid_grants: 52000, aid_work_study: null, aid_loans: null })

  await card.locator('.decision-commit').click()
  await expect.poll(committedIds, { timeout: 30_000 }).toEqual([aId])
  await expect.poll(async () => (await tasksFor(aId)).length, { timeout: 30_000 }).toBe(ENROLL_COUNT)
  await expect(page.locator('.toast-text', { hasText: DECISION_COPY.saveFailed })).toHaveCount(0)

  // Done 6: every write to `decisions` carried only its own columns.
  expect(writes.length).toBeGreaterThan(0)
  for (const row of writes) expect(Object.keys(row).sort()).toEqual([...DECISIONS_COLUMNS].sort())

  // Done 1, 2: after a reload the banner and the figures are still there.
  await page.reload()
  await expect(page.locator('.commit-banner')).toContainText(A)
  const card2 = page.locator('.decision-card', { hasText: A })
  await expect(card2.getByLabel('Cost of attendance')).toHaveValue(/84,?000/)
  await expect(card2.getByLabel('Grants & scholarships')).toHaveValue(/52,?000/)
  expect(await aidRow()).toEqual({ coa: 84000, aid_grants: 52000, aid_work_study: null, aid_loans: null })
})

test('done 3: switching from A (with offer figures) to B leaves exactly one commitment', async ({ page }) => {
  test.setTimeout(180_000)
  // One of A's enrollment tasks is already done: it must survive the switch.
  const done = (await tasksFor(aId))[0]
  await admin.from('tasks').update({ status: 'done' }).eq('id', done.id)
  const writes = await open(page)
  await page.locator('.decision-card', { hasText: B }).locator('.decision-commit').click()
  await expect.poll(committedIds, { timeout: 30_000 }).toEqual([bId])
  await expect.poll(async () => (await tasksFor(aId)).map((t) => t.id), { timeout: 30_000 }).toEqual([done.id])
  await expect.poll(async () => (await tasksFor(bId)).length, { timeout: 30_000 }).toBe(ENROLL_COUNT)
  await expect(page.locator('.commit-banner')).toContainText(B)
  await expect(page.locator('.toast-text', { hasText: DECISION_COPY.saveFailed })).toHaveCount(0)
  for (const row of writes) expect(Object.keys(row).sort()).toEqual([...DECISIONS_COLUMNS].sort())
  expect((await admin.from('decision_aid').select('coa, aid_grants').eq('list_school_id', aId).single()).data).toEqual({
    coa: 84000,
    aid_grants: 52000,
  })
})

test('done 5: if un-committing A fails, commit to B stops and A keeps its commitment and tasks', async ({ page }) => {
  test.setTimeout(180_000)
  await seedACommitted()
  const activityBefore = await countRows('activity', { verb: 'committed' })
  await open(page)
  await expect(page.locator('.commit-banner')).toContainText(A)
  const failed = await failDecisionsWrite(page, (r) => r.list_school_id === aId && r.committed === false)

  await page.locator('.decision-card', { hasText: B }).locator('.decision-commit').click()
  await expect(page.locator('.toast-text', { hasText: DECISION_COPY.saveFailed })).toBeVisible()
  expect(failed()).toBe(1)
  await expect(page.locator('.commit-banner')).toContainText(A)
  await expect(page.locator('.decision-card', { hasText: B }).locator('.decision-commit')).toBeVisible()
  expect(await committedIds()).toEqual([aId])
  expect((await tasksFor(aId)).length).toBe(ENROLL_COUNT)
  expect((await tasksFor(bId)).length).toBe(0)
  expect(await countRows('activity', { verb: 'committed' })).toBe(activityBefore)
})

test('done 4: if B\'s write fails after A was un-committed, everything is put back as before the press', async ({ page }) => {
  test.setTimeout(180_000)
  await seedACommitted()
  const activityBefore = await countRows('activity', { verb: 'committed' })
  const noticesBefore = await countRows('notifications', { kind: 'decision' })
  await open(page)
  await expect(page.locator('.commit-banner')).toContainText(A)
  const failed = await failDecisionsWrite(page, (r) => r.list_school_id === bId && r.committed === true)

  await page.locator('.decision-card', { hasText: B }).locator('.decision-commit').click()
  await expect(page.locator('.toast-text', { hasText: DECISION_COPY.saveFailed })).toBeVisible()
  expect(failed()).toBe(1)
  await expect.poll(committedIds, { timeout: 30_000 }).toEqual([aId])
  await expect(page.locator('.commit-banner')).toContainText(A)
  await expect(page.locator('.commit-banner')).not.toContainText(B)
  await expect(page.locator('.decision-card', { hasText: B }).locator('.decision-commit')).toBeVisible()
  expect((await tasksFor(aId)).length).toBe(ENROLL_COUNT)
  expect((await tasksFor(bId)).length).toBe(0)
  expect(await countRows('activity', { verb: 'committed' })).toBe(activityBefore)
  expect(await countRows('notifications', { kind: 'decision' })).toBe(noticesBefore)
  expect(await page.evaluate(() => (window as unknown as { __confetti: number }).__confetti)).toBe(0)
})

test('done 4: with nothing committed, a failed write shows no banner and writes nothing else', async ({ page }) => {
  test.setTimeout(180_000)
  await admin.from('decisions').update({ committed: false }).eq('workspace_id', wsId)
  // A accepted and not committed, so this test also runs alone.
  const d = await admin
    .from('decisions')
    .upsert({ workspace_id: wsId, list_school_id: aId, outcome: 'accepted', committed: false })
  if (d.error) throw new Error(d.error.message)
  await admin.from('tasks').delete().eq('workspace_id', wsId)
  const activityBefore = await countRows('activity', { verb: 'committed' })
  await open(page)
  const failed = await failDecisionsWrite(page, () => true)

  await page.locator('.decision-card', { hasText: A }).locator('.decision-commit').click()
  await expect(page.locator('.toast-text', { hasText: DECISION_COPY.saveFailed })).toBeVisible()
  expect(failed()).toBe(1)
  await expect(page.locator('.commit-banner')).toHaveCount(0)
  await expect(page.locator('.decision-card', { hasText: A }).locator('.decision-commit')).toBeVisible()
  // Hold: no late banner after the toast.
  await page.waitForTimeout(1000)
  await expect(page.locator('.commit-banner')).toHaveCount(0)
  expect(await committedIds()).toEqual([])
  expect((await tasksFor(aId)).length).toBe(0)
  expect(await countRows('activity', { verb: 'committed' })).toBe(activityBefore)
  expect(await page.evaluate(() => (window as unknown as { __confetti: number }).__confetti)).toBe(0)
})
