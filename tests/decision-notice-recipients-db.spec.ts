/**
 * Work item #154 against the real backend (local Supabase).
 *
 * Invariant (done 5): no path in DecisionsPage writes a notification or a
 * readable activity row about an outcome or a commitment for a member whose
 * Decisions access is 'none'.
 *
 * The student presses Accepted, then Commit, then Uncommit in the app. Then:
 * - done 1, 2: the parent (Decisions none) has no 'decision' notification row;
 *   the counselor (Decisions view by default) has the accepted and committed
 *   rows, with the same titles as before (done 6, DECISION_COPY.notice).
 * - done 4: the parent's own activity query returns no committed/uncommitted
 *   row; the counselor's does, logged with entity 'decision'.
 *
 * Setup uses the service role (pattern: decisions-file-line-db.spec.ts).
 */
import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { DECISION_COPY, outcomeLabel } from '../src/app/decisions-copy'
import { studentDecisionsPath } from '../src/lib/caseload-signals'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)
let admin: SupabaseClient

const stamp = Date.now()
const PASSWORD = 'quadtest123'
const studentEmail = `dec154-student-${stamp}@quadtest.dev`
const counselorEmail = `dec154-counselor-${stamp}@quadtest.dev`
const parentEmail = `dec154-parent-${stamp}@quadtest.dev`
const SCHOOL = 'Brown University'
let wsId = ''
let studentId = ''
let counselorId = ''
let parentId = ''
const userIds: string[] = []

async function makeUser(email: string, name: string) {
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name, age_attested: true },
  })
  if (error) throw new Error(error.message)
  userIds.push(data.user!.id)
  return data.user!.id
}

async function signedInClient(email: string) {
  const c = createClient(process.env.VITE_SUPABASE_URL!, process.env.VITE_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false },
  })
  const { error } = await c.auth.signInWithPassword({ email, password: PASSWORD })
  if (error) throw new Error(error.message)
  return c
}

async function decisionNotices(userId: string) {
  const { data, error } = await admin
    .from('notifications')
    .select('title, body, link')
    .eq('workspace_id', wsId)
    .eq('user_id', userId)
    .eq('kind', 'decision')
    .order('created_at')
  if (error) throw new Error(error.message)
  return data ?? []
}

test.beforeAll(async () => {
  test.setTimeout(180_000)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  studentId = await makeUser(studentEmail, 'Ben Park')
  counselorId = await makeUser(counselorEmail, 'Luis Ortiz')
  parentId = await makeUser(parentEmail, 'Pat Park')
  await admin.from('profiles').update({ onboarded: true }).in('id', userIds)
  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: "Ben Park's College App", owner_id: studentId, grad_year: 2027 })
    .select()
    .single()
  if (wsErr) throw new Error(wsErr.message)
  wsId = ws.id
  const { error: memErr } = await admin.from('workspace_members').insert([
    { workspace_id: wsId, user_id: studentId, role: 'owner', perms: {} },
    // Default advisor perms: decisions 'view'.
    { workspace_id: wsId, user_id: counselorId, role: 'advisor', perms: {} },
    // A parent the student keeps out of Decisions.
    { workspace_id: wsId, user_id: parentId, role: 'supporter', perms: { decisions: 'none' } },
  ])
  if (memErr) throw new Error(memErr.message)
  const { error: lsErr } = await admin
    .from('list_schools')
    .insert({ workspace_id: wsId, name: SCHOOL, position: 0, app_status: 'submitted' })
  if (lsErr) throw new Error(lsErr.message)
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  if (wsId) await admin.from('workspaces').delete().eq('id', wsId)
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

test('Accepted, Commit, Uncommit: only members who can view Decisions hear about it', async ({ browser }) => {
  test.setTimeout(180_000)
  const { data: prof } = await admin.from('profiles').select('name').eq('id', studentId).single()
  const studentName = (prof?.name as string).trim()

  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto('/app/decisions')
  const row = page.locator('.decision-card', { hasText: SCHOOL })
  await row.getByRole('button', { name: outcomeLabel('accepted'), exact: true }).click()
  await expect(row.getByRole('button', { name: outcomeLabel('accepted'), exact: true })).toHaveClass(/\bon\b/)

  // Done 1: accepted notice reaches the counselor, not the parent.
  await expect.poll(async () => (await decisionNotices(counselorId)).length, { timeout: 30_000 }).toBe(1)

  // Done 2: commit.
  await row.locator('.decision-commit').click()
  await expect.poll(async () => (await decisionNotices(counselorId)).length, { timeout: 30_000 }).toBe(2)

  // Un-commit through the confirm dialog.
  await row.getByRole('button', { name: /Uncommit/ }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Uncommit' }).click()
  await expect
    .poll(
      async () =>
        (await admin.from('activity').select('id', { count: 'exact', head: true }).eq('workspace_id', wsId).eq('verb', 'uncommitted')).count,
      { timeout: 30_000 },
    )
    .toBe(1)
  await ctx.close()

  // Done 6: the counselor's titles, body and link are as before.
  const c = await decisionNotices(counselorId)
  expect(c.map((n) => n.title)).toEqual([
    DECISION_COPY.notice('accepted', studentName, SCHOOL),
    DECISION_COPY.notice('committed', studentName, SCHOOL),
  ])
  // #153: the accepted notice opens this student's Decisions; commit keeps /app/decisions.
  expect(c.map((n) => n.link)).toEqual([studentDecisionsPath(wsId), '/app/decisions'])
  expect(c[1].body).toBeTruthy()

  // Done 1, 2, 5: the parent has no decision notification at all.
  expect(await decisionNotices(parentId)).toEqual([])
  // And nothing in the parent's bell mentions the school.
  const parent = await signedInClient(parentEmail)
  const pBell = await parent.from('notifications').select('title, body').eq('workspace_id', wsId)
  expect(pBell.error).toBeNull()
  expect(pBell.data!.filter((n) => `${n.title} ${n.body ?? ''}`.includes(SCHOOL))).toEqual([])

  // Done 4, 5: the parent's activity query returns no outcome or commitment row.
  const pAct = await parent.from('activity').select('verb, summary').eq('workspace_id', wsId)
  expect(pAct.error).toBeNull()
  expect(pAct.data!.filter((a) => ['accepted', 'committed', 'uncommitted'].includes(a.verb as string))).toEqual([])
  expect(pAct.data!.filter((a) => (a.summary as string).includes(SCHOOL))).toEqual([])

  // The counselor reads all three, each logged as a decision.
  const counselor = await signedInClient(counselorEmail)
  const cAct = await counselor.from('activity').select('verb, entity_type').eq('workspace_id', wsId).in('verb', ['accepted', 'committed', 'uncommitted'])
  expect(cAct.error).toBeNull()
  expect(cAct.data!.map((a) => a.verb).sort()).toEqual(['accepted', 'committed', 'uncommitted'])
  expect(cAct.data!.every((a) => a.entity_type === 'decision')).toBe(true)
})
