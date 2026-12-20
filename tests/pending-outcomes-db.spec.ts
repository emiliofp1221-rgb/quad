/**
 * Work item #163 against the real backend (local Supabase): the decisions
 * query fetchCaseload() sends, under the counselor's own RLS.
 *
 * One counselor, two students. Jamal's Decisions are open to the counselor
 * (advisor default: view): Michigan deferred, Rice denied. Priya keeps the
 * counselor out of Decisions (perms decisions 'none'): Purdue deferred.
 *
 * - done 5: the same select/in/in the app sends returns Jamal's deferral only,
 *   with the school name embedded, and nothing of Priya's (RLS can_view).
 * - done 1, 6: on /app/students Jamal reads watch with PENDING_OUTCOME_COPY's
 *   text; Priya, hidden, reads exactly what she read before this change.
 *
 * Setup uses the service role (pattern: decision-notice-recipients-db.spec.ts).
 */
import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { PENDING_OUTCOME_COPY, PENDING_OUTCOMES } from '../src/app/decisions-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)
test.describe.configure({ mode: 'serial' })
let admin: SupabaseClient

const stamp = Date.now()
const PASSWORD = 'quadtest123'
const counselorEmail = `po163-counselor-${stamp}@quadtest.dev`
const jamalEmail = `po163-jamal-${stamp}@quadtest.dev`
const priyaEmail = `po163-priya-${stamp}@quadtest.dev`
const wsIds: string[] = []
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

async function student(ownerId: string, name: string, counselorId: string, perms: Record<string, string>, schools: Array<[string, string]>) {
  const { data: ws, error } = await admin
    .from('workspaces')
    .insert({ name: `${name}'s College App`, owner_id: ownerId, grad_year: 2027 })
    .select()
    .single()
  if (error) throw new Error(error.message)
  wsIds.push(ws.id)
  const { error: memErr } = await admin.from('workspace_members').insert([
    { workspace_id: ws.id, user_id: ownerId, role: 'owner', perms: {} },
    { workspace_id: ws.id, user_id: counselorId, role: 'advisor', perms },
  ])
  if (memErr) throw new Error(memErr.message)
  for (const [i, [school, outcome]] of schools.entries()) {
    const { data: ls, error: lsErr } = await admin
      .from('list_schools')
      .insert({ workspace_id: ws.id, name: school, position: i, app_status: 'submitted' })
      .select()
      .single()
    if (lsErr) throw new Error(lsErr.message)
    const { error: dErr } = await admin.from('decisions').insert({ list_school_id: ls.id, workspace_id: ws.id, outcome })
    if (dErr) throw new Error(dErr.message)
  }
  return ws.id as string
}

let jamalWs = ''
let priyaWs = ''

test.beforeAll(async () => {
  test.setTimeout(180_000)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const counselorId = await makeUser(counselorEmail, 'Luis Ortiz')
  const jamalId = await makeUser(jamalEmail, 'Jamal Reed')
  const priyaId = await makeUser(priyaEmail, 'Priya Shah')
  await admin.from('profiles').update({ onboarded: true }).in('id', userIds)
  jamalWs = await student(jamalId, 'Jamal Reed', counselorId, {}, [['Michigan', 'deferred'], ['Rice', 'denied']])
  priyaWs = await student(priyaId, 'Priya Shah', counselorId, { decisions: 'none' }, [['Purdue', 'deferred']])
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of wsIds) await admin.from('workspaces').delete().eq('id', id)
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

test("the app's decisions query returns only what the counselor may view, with the school embedded", async () => {
  const c = createClient(process.env.VITE_SUPABASE_URL!, process.env.VITE_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false },
  })
  const { error: signErr } = await c.auth.signInWithPassword({ email: counselorEmail, password: PASSWORD })
  if (signErr) throw new Error(signErr.message)
  // The same query as fetchPendingOutcomes() in src/lib/caseload.ts.
  const { data, error } = await c
    .from('decisions')
    .select('workspace_id, outcome, list_schools(name)')
    .in('workspace_id', [jamalWs, priyaWs])
    .in('outcome', [...PENDING_OUTCOMES])
    .order('list_school_id')
    .range(0, 999)
  expect(error).toBeNull()
  expect(data).toEqual([{ workspace_id: jamalWs, outcome: 'deferred', list_schools: { name: 'Michigan' } }])
})

test('Students: Jamal reads watch with the copy text; Priya, whose Decisions are hidden, gets no reason', async ({ page }) => {
  test.setTimeout(120_000)
  await login(page, { email: counselorEmail, password: PASSWORD, role: 'counselor' })
  await page.goto('/app/students')
  const statusOf = async (who: string) => {
    const tr = page.locator('table tbody tr', { hasText: who }).first()
    await expect(tr).toBeVisible()
    return tr.locator('td').last()
  }
  const jamal = await statusOf('Jamal Reed')
  await expect(jamal).toHaveText(PENDING_OUTCOME_COPY.reason([{ outcome: 'deferred', school: 'Michigan' }]))
  await expect(jamal.locator('.chip-outline')).toHaveCount(1)
  const priya = await statusOf('Priya Shah')
  await expect(priya).not.toContainText(PENDING_OUTCOME_COPY.reason([{ outcome: 'deferred', school: 'Purdue' }]))
  await expect(priya).not.toContainText(PENDING_OUTCOME_COPY.reason([{ outcome: 'deferred', school: null }]))
  await expect(priya).not.toContainText(/deferred|waitlisted/i)
})
