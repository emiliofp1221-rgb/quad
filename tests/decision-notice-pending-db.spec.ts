/**
 * Work item #153 against the real backend (local Supabase).
 *
 * Invariant (done 2): no path where a parent, viewer, teacher, the actor, or a
 * member with Decisions = none gets a deferred/waitlisted/denied notice row.
 * Done 1, 4: a deferral gives the advisor exactly one row, titled by
 * DECISION_COPY.notice, linking to studentDecisionsPath(wsId).
 * Done 3: pressing the same outcome again (clear, then press) adds no row,
 * for Deferred and for Accepted.
 *
 * Setup uses the service role (pattern: decision-notice-recipients-db.spec.ts).
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { DECISION_COPY, outcomeLabel, type Outcome } from '../src/app/decisions-copy'
import { studentDecisionsPath } from '../src/lib/caseload-signals'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

const ENV = process.env
test.skip(!ENV.SUPABASE_SERVICE_ROLE_KEY, 'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)')
test.describe.configure({ mode: 'serial' })

let admin: SupabaseClient
const stamp = Date.now()
const PASSWORD = 'quadtest123'
const STUDENT_NAME = 'Priya Rao'
const email = (who: string) => `dec153-${who}-${stamp}@quadtest.dev`
const userIds: string[] = []
const ids: Record<'student' | 'counselor' | 'parent' | 'blocked' | 'viewer' | 'teacher', string> = {
  student: '', counselor: '', parent: '', blocked: '', viewer: '', teacher: '',
}
let wsId = ''

async function makeUser(who: string, name: string) {
  const { data, error } = await admin.auth.admin.createUser({
    email: email(who),
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name, age_attested: true },
  })
  if (error) throw new Error(error.message)
  userIds.push(data.user!.id)
  return data.user!.id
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

async function addSchool(name: string, position: number) {
  const { data, error } = await admin
    .from('list_schools')
    .insert({ workspace_id: wsId, name, position, app_status: 'submitted' })
    .select('id')
    .single()
  if (error) throw new Error(error.message)
  return data.id as string
}

async function savedOutcome(schoolId: string) {
  const { data } = await admin.from('decisions').select('outcome').eq('list_school_id', schoolId).maybeSingle()
  return (data?.outcome as string | null | undefined) ?? null
}

/** Press one outcome button and wait until the database has the result. */
async function press(page: Page, school: { id: string; name: string }, value: Outcome, pressed: boolean) {
  const btn = page.locator('.decision-card', { hasText: school.name }).getByRole('button', { name: outcomeLabel(value), exact: true })
  await btn.click()
  await expect(btn).toHaveAttribute('aria-pressed', String(pressed))
  await expect.poll(() => savedOutcome(school.id), { timeout: 30_000 }).toBe(pressed ? value : null)
}

async function studentPage(browser: import('@playwright/test').Browser) {
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  await login(page, { email: email('student'), password: PASSWORD, role: 'student' })
  await page.goto('/app/decisions')
  return { ctx, page }
}

test.beforeAll(async () => {
  test.setTimeout(180_000)
  admin = createClient(ENV.VITE_SUPABASE_URL!, ENV.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  ids.student = await makeUser('student', STUDENT_NAME)
  ids.counselor = await makeUser('counselor', 'Luis Ortiz')
  ids.parent = await makeUser('parent', 'Meera Rao')
  ids.blocked = await makeUser('blocked', 'Ana Lee')
  ids.viewer = await makeUser('viewer', 'Vic Hale')
  ids.teacher = await makeUser('teacher', 'Tom Hart')
  await admin.from('profiles').update({ onboarded: true }).in('id', userIds)
  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: "Priya Rao's College App", owner_id: ids.student, grad_year: 2027 })
    .select()
    .single()
  if (wsErr) throw new Error(wsErr.message)
  wsId = ws.id
  const { error: memErr } = await admin.from('workspace_members').insert([
    { workspace_id: wsId, user_id: ids.student, role: 'owner', perms: {} },
    // Default advisor perms: decisions 'view'.
    { workspace_id: wsId, user_id: ids.counselor, role: 'advisor', perms: {} },
    // A parent with Decisions view (the default): gets Accepted, never Deferred/Waitlisted/Denied.
    { workspace_id: wsId, user_id: ids.parent, role: 'supporter', perms: {} },
    // An advisor the student keeps out of Decisions.
    { workspace_id: wsId, user_id: ids.blocked, role: 'advisor', perms: { decisions: 'none' } },
    { workspace_id: wsId, user_id: ids.viewer, role: 'viewer', perms: {} },
    { workspace_id: wsId, user_id: ids.teacher, role: 'teacher', perms: {} },
  ])
  if (memErr) throw new Error(memErr.message)
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  if (wsId) await admin.from('workspaces').delete().eq('id', wsId)
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

test('Deferred twice and Accepted twice: one row each, to the right people, linking to the student', async ({ browser }) => {
  test.setTimeout(240_000)
  const stanford = { id: await addSchool('Stanford University', 0), name: 'Stanford University' }
  const brown = { id: await addSchool('Brown University', 1), name: 'Brown University' }
  const link = studentDecisionsPath(wsId)
  const { ctx, page } = await studentPage(browser)

  // Deferred, clear, Deferred again.
  await press(page, stanford, 'deferred', true)
  await expect.poll(async () => (await decisionNotices(ids.counselor)).length, { timeout: 30_000 }).toBe(1)
  await press(page, stanford, 'deferred', false)
  await press(page, stanford, 'deferred', true)
  // Accepted, clear, Accepted again.
  await press(page, brown, 'accepted', true)
  await expect.poll(async () => (await decisionNotices(ids.counselor)).length, { timeout: 30_000 }).toBe(2)
  await press(page, brown, 'accepted', false)
  await press(page, brown, 'accepted', true)
  // Hold: a late duplicate insert has time to land.
  await page.waitForTimeout(2_000)
  await ctx.close()

  // Done 1, 3, 4: the advisor has exactly one deferral and one acceptance, both linking to the student.
  const c = await decisionNotices(ids.counselor)
  expect(c.map((n) => n.title)).toEqual([
    DECISION_COPY.notice('deferred', STUDENT_NAME, stanford.name),
    DECISION_COPY.notice('accepted', STUDENT_NAME, brown.name),
  ])
  expect(c[0].title).toContain(STUDENT_NAME)
  expect(c[0].title).toContain(stanford.name)
  expect(c.map((n) => n.link)).toEqual([link, link])

  // Done 2: no one else gets the deferral. The parent gets the acceptance once (#154 recipients).
  for (const who of ['parent', 'blocked', 'viewer', 'teacher', 'student'] as const) {
    expect((await decisionNotices(ids[who])).filter((n) => n.title.includes(stanford.name))).toEqual([])
  }
  expect((await decisionNotices(ids.parent)).map((n) => n.title)).toEqual([DECISION_COPY.notice('accepted', STUDENT_NAME, brown.name)])
  expect(await decisionNotices(ids.blocked)).toEqual([])
  expect(await decisionNotices(ids.student)).toEqual([])
})

for (const value of ['waitlisted', 'denied'] as const) {
  test(`${value}: one row, to the advisor only`, async ({ browser }) => {
    test.setTimeout(180_000)
    const name = `${outcomeLabel(value)} College ${stamp}`
    const school = { id: await addSchool(name, 2), name }
    const { ctx, page } = await studentPage(browser)
    await press(page, school, value, true)
    const about = async (id: string) => (await decisionNotices(id)).filter((n) => n.title.includes(name))
    await expect.poll(async () => (await about(ids.counselor)).length, { timeout: 30_000 }).toBe(1)
    await page.waitForTimeout(1_500)
    await ctx.close()
    expect(await about(ids.counselor)).toEqual([
      { title: DECISION_COPY.notice(value, STUDENT_NAME, name), body: null, link: studentDecisionsPath(wsId) },
    ])
    for (const who of ['parent', 'blocked', 'viewer', 'teacher', 'student'] as const) expect(await about(ids[who])).toEqual([])
  })
}
