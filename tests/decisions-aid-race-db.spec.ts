/**
 * Work item #158 against the real backend (local Supabase).
 *
 * Each offer-figure save on Decisions used to send all four aid figures from
 * the render's state. Two saves in flight each carried the other's old value,
 * so whichever landed last put null back over the other figure. Now a save
 * writes only the figure that changed (a partial upsert keeps the others).
 *
 * 1. done 1, 2, 5: fill Cost of attendance then Grants with no wait, and hold
 *    the first save until the second has landed (so the first lands last).
 *    Both figures stay; each body carries one figure; True net after reload.
 * 2. done 3: a school with no decision_aid row gets one with that figure only.
 * 3. done 4: clearing one figure saves null for it alone; the rest stay.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })
const ENV = process.env

test.skip(!ENV.SUPABASE_SERVICE_ROLE_KEY, 'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)')

let admin: SupabaseClient
const stamp = Date.now()
const PASSWORD = 'quadtest123'
const studentEmail = `dec158-student-${stamp}-${Math.random().toString(36).slice(2, 8)}@quadtest.dev`
const A = 'University of Michigan'
const B = 'UC Davis'
const C = 'Rice University'
let wsId = ''
let studentId = ''
const ids: Record<string, string> = {}

const AID_COLS = ['coa', 'aid_grants', 'aid_work_study', 'aid_loans'] as const

async function aidRow(schoolId: string) {
  const { data, error } = await admin
    .from('decision_aid')
    .select('coa, aid_grants, aid_work_study, aid_loans')
    .eq('list_school_id', schoolId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data
}

/** Accepted, no aid row (or the given one). Each test seeds its own school. */
async function seed(schoolId: string, aid?: Partial<Record<(typeof AID_COLS)[number], number>>) {
  const d = await admin.from('decisions').upsert({ workspace_id: wsId, list_school_id: schoolId, outcome: 'accepted', committed: false })
  if (d.error) throw new Error(d.error.message)
  await admin.from('decision_aid').delete().eq('list_school_id', schoolId)
  if (aid) {
    const a = await admin.from('decision_aid').insert({ workspace_id: wsId, list_school_id: schoolId, ...aid })
    if (a.error) throw new Error(a.error.message)
  }
}

/** Records every POST body to decision_aid. */
async function open(page: Page) {
  const bodies: Array<Record<string, unknown>> = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/rest/v1/decision_aid') {
      const body = r.postDataJSON()
      for (const row of Array.isArray(body) ? body : [body]) bodies.push(row)
    }
  })
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto('/app/decisions')
  await expect(page.locator('.decision-card', { hasText: A })).toBeVisible()
  return bodies
}

/** Done 2: a single-figure save carries only the keys and that one figure. */
function expectSingleFigure(body: Record<string, unknown>, key: string, value: number | null, schoolId: string) {
  expect(Object.keys(body).sort()).toEqual(['list_school_id', 'workspace_id', key].sort())
  expect(body).toEqual({ list_school_id: schoolId, workspace_id: wsId, [key]: value })
}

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
    .insert([A, B, C].map((name, position) => ({ workspace_id: wsId, name, position, app_status: 'submitted' })))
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

test('done 1, 2, 5: two figures typed with no wait both stay, even when the first save lands last', async ({ page }) => {
  test.setTimeout(180_000)
  const aId = ids[A]
  await seed(aId)
  const bodies = await open(page)

  // Hold the Cost of attendance save until the Grants save has landed. The two
  // aid POSTs can leave in either order (each waits for its decisions write),
  // so pick them by what they carry, not by arrival.
  let n = 0
  let held = 0
  let grantsLanded!: () => void
  const landed = new Promise<void>((r) => (grantsLanded = r))
  await page.route('**/rest/v1/decision_aid**', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    n++
    const body = route.request().postDataJSON() as Record<string, unknown>
    if (body.aid_grants !== 52000) {
      held++
      await landed
      return route.fallback()
    }
    const res = await route.fetch()
    await route.fulfill({ response: res })
    grantsLanded()
  })

  const card = page.locator('.decision-card', { hasText: A })
  await card.getByLabel('Cost of attendance').fill('84000')
  await card.getByLabel('Grants & scholarships').fill('52000')

  await expect.poll(() => n, { timeout: 30_000 }).toBe(2)
  expect(held).toBe(1)
  // Both saves settled: the held one went last.
  await expect
    .poll(() => aidRow(aId), { timeout: 30_000 })
    .toEqual({ coa: 84000, aid_grants: 52000, aid_work_study: null, aid_loans: null })
  await page.waitForTimeout(1000)
  expect(await aidRow(aId)).toEqual({ coa: 84000, aid_grants: 52000, aid_work_study: null, aid_loans: null })

  // Done 2: each save carried only its own figure.
  expect(bodies).toHaveLength(2)
  const coaBody = bodies.find((b) => b.aid_grants !== 52000)!
  const grantsBody = bodies.find((b) => b.aid_grants === 52000)!
  expectSingleFigure(coaBody, 'coa', 84000, aId)
  expectSingleFigure(grantsBody, 'aid_grants', 52000, aId)

  // Done 5: True net after a reload is 84,000 − 52,000.
  await page.unroute('**/rest/v1/decision_aid**')
  await page.reload()
  const card2 = page.locator('.decision-card', { hasText: A })
  await expect(card2.getByLabel('Cost of attendance')).toHaveValue(/84,?000/)
  await expect(card2.getByLabel('Grants & scholarships')).toHaveValue(/52,?000/)
  await expect(card2.locator('.offer-fields .sat-total')).toHaveText('$32,000')
})

test('done 3: a figure on a school with no aid row creates the row with that figure only', async ({ page }) => {
  test.setTimeout(180_000)
  const bId = ids[B]
  await seed(bId)
  expect(await aidRow(bId)).toBeNull()
  const bodies = await open(page)
  await page.locator('.decision-card', { hasText: B }).getByLabel('Work-study').fill('3000')
  await expect
    .poll(() => aidRow(bId), { timeout: 30_000 })
    .toEqual({ coa: null, aid_grants: null, aid_work_study: 3000, aid_loans: null })
  expect(bodies).toHaveLength(1)
  expectSingleFigure(bodies[0], 'aid_work_study', 3000, bId)
})

test('done 4: clearing one figure saves null for it alone and keeps the others', async ({ page }) => {
  test.setTimeout(180_000)
  const cId = ids[C]
  await seed(cId, { coa: 70000, aid_grants: 20000, aid_work_study: 2500, aid_loans: 5500 })
  const bodies = await open(page)
  const card = page.locator('.decision-card', { hasText: C })
  await expect(card.getByLabel('Grants & scholarships')).toHaveValue(/20,?000/)
  // Another tab changes a different figure after this page loaded: the clear must not put the old one back.
  const other = await admin.from('decision_aid').update({ aid_loans: 6000 }).eq('list_school_id', cId)
  if (other.error) throw new Error(other.error.message)
  await card.getByLabel('Grants & scholarships').fill('')
  await expect
    .poll(() => aidRow(cId), { timeout: 30_000 })
    .toEqual({ coa: 70000, aid_grants: null, aid_work_study: 2500, aid_loans: 6000 })
  expect(bodies).toHaveLength(1)
  expectSingleFigure(bodies[0], 'aid_grants', null, cId)
})
