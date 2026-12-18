/**
 * Work item #121 against the real backend (local Supabase): what a stub can't prove.
 *
 * - Done 2: the student presses Deferred in their own session, and the
 *   counselor's open student file shows the decisions line and the activity
 *   row without a reload (realtime on 'decisions' and 'activity').
 * - Done 5, invariant: no path where a member sees an outcome in Recent
 *   activity that they couldn't already open on Decisions. A supporter with
 *   decisions 'none' reads no decision rows and no outcome activity rows, and
 *   their student file shows no line; the advisor (decisions 'view') reads both.
 *
 * Setup uses the service role (pattern: essay-collab.spec.ts). Asserts
 * DECISION_COPY, never literal copy.
 */
import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { DECISION_COPY, outcomeLabel } from '../src/app/decisions-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)
let admin: SupabaseClient

const stamp = Date.now()
const PASSWORD = 'quadtest123'
const studentEmail = `dec121-student-${stamp}@quadtest.dev`
const counselorEmail = `dec121-counselor-${stamp}@quadtest.dev`
const parentEmail = `dec121-parent-${stamp}@quadtest.dev`
const SCHOOL = 'Northeastern University'
let wsId = ''
let schoolId = ''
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

test.beforeAll(async () => {
  test.setTimeout(180_000)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const student = await makeUser(studentEmail, 'Ben Park')
  const counselor = await makeUser(counselorEmail, 'Luis Ortiz')
  const parent = await makeUser(parentEmail, 'Pat Park')
  await admin.from('profiles').update({ onboarded: true }).in('id', userIds)
  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: "Ben Park's College App", owner_id: student, grad_year: 2027 })
    .select()
    .single()
  if (wsErr) throw new Error(wsErr.message)
  wsId = ws.id
  const { error: memErr } = await admin.from('workspace_members').insert([
    { workspace_id: wsId, user_id: student, role: 'owner', perms: {} },
    // Default advisor perms: decisions 'view'.
    { workspace_id: wsId, user_id: counselor, role: 'advisor', perms: {} },
    // A parent the student keeps out of Decisions.
    { workspace_id: wsId, user_id: parent, role: 'supporter', perms: { decisions: 'none' } },
  ])
  if (memErr) throw new Error(memErr.message)
  const { data: ls, error: lsErr } = await admin
    .from('list_schools')
    .insert({ workspace_id: wsId, name: SCHOOL, position: 0, app_status: 'submitted' })
    .select()
    .single()
  if (lsErr) throw new Error(lsErr.message)
  schoolId = ls.id
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  if (wsId) await admin.from('workspaces').delete().eq('id', wsId)
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

test.describe.configure({ mode: 'serial' })

test('Done 2: the student presses Deferred; the counselor\'s open file updates without a reload', async ({ browser }) => {
  test.setTimeout(180_000)
  const ctxC = await browser.newContext()
  const ctxS = await browser.newContext()
  const counselor = await ctxC.newPage()
  const student = await ctxS.newPage()

  await login(counselor, { email: counselorEmail, password: PASSWORD, role: 'counselor' })
  await counselor.goto(`/app/students/${wsId}`)
  const card = counselor.locator('section', { has: counselor.getByRole('heading', { name: 'Where they are' }) })
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card.getByRole('link')).toHaveCount(0)

  await login(student, { email: studentEmail, password: PASSWORD, role: 'student' })
  await student.goto('/app/decisions')
  const row = student.locator('.decision-card', { hasText: SCHOOL })
  await row.getByRole('button', { name: outcomeLabel('deferred'), exact: true }).click()
  await expect(row.getByRole('button', { name: outcomeLabel('deferred'), exact: true })).toHaveClass(/\bon\b/)

  const line = DECISION_COPY.fileLine([{ outcome: 'deferred', n: 1 }])
  await expect(card.getByRole('link', { name: line })).toBeVisible({ timeout: 30_000 })
  await expect(counselor.locator('.feed-row', { hasText: DECISION_COPY.activity('deferred', SCHOOL) })).toHaveCount(1)

  // Clearing writes only the decisions table (no activity row, no app_status
  // write), so only the 'decisions' version can take the line away.
  await row.getByRole('button', { name: outcomeLabel('deferred'), exact: true }).click()
  await expect(row.getByRole('button', { name: outcomeLabel('deferred'), exact: true })).not.toHaveClass(/\bon\b/)
  await expect(card.getByRole('link')).toHaveCount(0, { timeout: 30_000 })
  await expect(counselor.locator('.feed-row', { hasText: DECISION_COPY.activity('deferred', SCHOOL) })).toHaveCount(1)

  await ctxC.close()
  await ctxS.close()
})

test('Done 5: a member without Decisions access reads no outcome rows; the advisor does', async ({ browser }) => {
  test.setTimeout(180_000)
  const { count } = await admin.from('activity').select('id', { count: 'exact', head: true }).eq('workspace_id', wsId).eq('entity_type', 'decision')
  expect(count).toBe(1)

  const parent = await signedInClient(parentEmail)
  const pAct = await parent.from('activity').select('entity_type, summary').eq('workspace_id', wsId)
  expect(pAct.error).toBeNull()
  expect(pAct.data!.filter((a) => a.entity_type === 'decision')).toEqual([])
  const pDec = await parent.from('decisions').select('outcome').eq('workspace_id', wsId)
  expect(pDec.data).toEqual([])

  const counselor = await signedInClient(counselorEmail)
  const cAct = await counselor.from('activity').select('entity_type, entity_id, summary').eq('workspace_id', wsId).eq('entity_type', 'decision')
  expect(cAct.data).toEqual([{ entity_type: 'decision', entity_id: schoolId, summary: DECISION_COPY.activity('deferred', SCHOOL) }])

  // And the parent's student file shows no line.
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  await login(page, { email: parentEmail, password: PASSWORD, role: 'parent' })
  await page.goto(`/app/students/${wsId}`)
  const card = page.locator('section', { has: page.getByRole('heading', { name: 'Where they are' }) })
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card.getByRole('link')).toHaveCount(0)
  await expect(page.getByText(DECISION_COPY.activity('deferred', SCHOOL))).toHaveCount(0)
  await ctx.close()
})
