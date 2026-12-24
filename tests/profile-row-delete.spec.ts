/**
 * Work item #217: the delete buttons on Profile's class and test score rows
 * built a Supabase delete and never awaited it, so no request was ever sent.
 *
 * Covers, for a class, a taken score and a planned score:
 * - done 1/2: the button opens a confirm that names the row; nothing is sent
 *   until Delete is pressed, and Cancel, Escape, Close and the backdrop send nothing.
 * - done 3: one DELETE, for that id only; the row leaves, and stays gone after a reload.
 * - done 4: the SAT superscore and the UC GPA follow the row.
 * - done 5: an error, or 0 rows deleted, says so and leaves the list as the database has it.
 * - done 6: focus lands in the same section, never on the page body.
 * - done 7: a double press is one DELETE; no edit access, no buttons.
 *
 * Signed-in stub that keeps its rows in the test, so a reload shows what is
 * really left. It proves the screen, not row-level security.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { PROFILE_DELETE_COPY } from '../src/app/row-actions-copy'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111111'
const OWNER_ID = '22222222-2222-4222-8222-222222222222'
const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'
const NOW = new Date().toISOString()

const base = { workspace_id: WS, created_at: NOW, updated_at: NOW }
const score = (id: string, s1: number, s2: number, planned = false) => ({
  ...base, id, kind: 'sat', subject: '', section1: s1, section2: s2, test_date: '2026-03-14', planned, position: 0,
})
const course = (id: string, name: string, subject: string, grade: string) => ({
  ...base, id, name, subject, grade, grade_level: 11, term: 'full_year', level: 'regular', position: 0,
})

type Row = { id: string }
type Answer = 'ok' | 'error' | 'zero' | 'already gone'
type Backend = { tables: Record<string, Row[]>; deletes: string[]; answer: Answer; gate: Promise<void> | null }

/** Superscore 1400 from score-best; 1250 without it. UC unweighted 3.50; 4.00 without World History. */
const seed = (): Record<string, Row[]> => ({
  test_scores: [score('score-best', 700, 700), score('score-low', 600, 650), score('score-goal', 780, 790, true)],
  courses: [course('class-calc', 'Calculus', 'c', 'A'), course('class-hist', 'World History', 'a', 'B')],
  list_schools: [{ ...base, id: 'school-1', name: 'University of California, Davis', position: 0, hidden_at: null, category: null } as Row],
})

async function setup(page: Page, perms: Record<string, string> | null = null): Promise<Backend> {
  const db: Backend = { tables: seed(), deletes: [], answer: 'ok', gate: null }
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'someone@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Sam Rivera', email: user.email, role_hint: 'student', onboarded: true, created_at: NOW }
  const ownerProfile = { ...profile, id: OWNER_ID, name: 'Maya Torres', email: 'owner@quadtest.dev' }
  const workspace = { id: WS, name: 'College App', owner_id: perms ? OWNER_ID : USER_ID, grad_year: 2027, home_state: null, created_at: NOW }
  const me = { workspace_id: WS, user_id: USER_ID, role: perms ? 'supporter' : 'owner', perms: perms ?? {}, title: null, created_at: NOW, profile, workspace }
  const members = perms ? [{ ...me, user_id: OWNER_ID, role: 'owner', perms: {}, profile: ownerProfile }, me] : [me]
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(
    ([key, value, ws]) => {
      localStorage.setItem(key, value)
      localStorage.setItem('quad:ws', ws)
    },
    [STORAGE_KEY, JSON.stringify(session), WS] as const,
  )
  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
  await page.routeWebSocket(/realtime/, () => {})
  await page.route(`${SUPABASE_URL}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const method = req.method()
    if (method === 'OPTIONS') return route.fulfill({ status: 204 })
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, [])
    if (!path.startsWith('/rest/v1/')) return json(route, 404, {})
    const table = path.slice('/rest/v1/'.length)
    if (method === 'DELETE') {
      const filter = url.searchParams.get('id')
      db.deletes.push(`${table} ${filter}`)
      if (db.gate) await db.gate
      if (db.answer === 'error') return json(route, 403, { code: '42501', message: 'denied', details: null, hint: null })
      // No id filter would match every row, as in the real service.
      const hit = (r: Row) => !filter || filter === `eq.${r.id}`
      const gone = db.answer === 'zero' ? [] : db.tables[table].filter(hit)
      db.tables[table] = db.tables[table].filter((r) => !gone.includes(r))
      const deleted = db.answer === 'already gone' ? [] : gone
      // Like PostgREST: the rows come back only when the caller asked for them.
      if ((req.headers()['prefer'] ?? '').includes('return=representation')) return json(route, 200, deleted)
      return route.fulfill({ status: 204 })
    }
    if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
    const only = url.searchParams.get('id')
    let rows: unknown[] = (db.tables[table] ?? []).filter((r) => !only || only === `eq.${r.id}`)
    if (table === 'profiles') rows = [url.searchParams.get('id') === `eq.${OWNER_ID}` ? ownerProfile : profile]
    else if (table === 'workspace_members') rows = url.searchParams.has('user_id') ? [me] : members
    if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
      if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
      return json(route, 200, rows[0])
    }
    return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
  })
  return db
}

async function openProfile(page: Page) {
  await page.goto('/app/profile')
  await expect(page.locator('.score-row')).toHaveCount(3)
  await expect(page.locator('.class-row')).toHaveCount(2)
}

const superscore = (page: Page) => page.locator('.profile-stat.stat-brand .stat-val')
const ucUnweighted = (page: Page) => page.locator('.kv > div', { hasText: 'UC unweighted' }).locator('.v')
const dialog = (page: Page) => page.getByRole('dialog')
const toasts = (page: Page) => page.locator('.toast-region')

type Case = {
  what: string
  table: string
  id: string
  /** Row selector, and text only this row has. */
  row: string
  text: string
  /** Rows of this kind left after the delete. */
  left: number
  copy: { title: string; failed: string }
  add: string
  /** Hard-coded seed facts the confirm must show. */
  names: string[]
}
const CLASS: Case = {
  what: 'a class', table: 'courses', id: 'class-hist', row: '.class-row', text: 'World History', left: 1,
  copy: PROFILE_DELETE_COPY.course, add: 'Add class', names: ['World History', 'Grade 11'],
}
const TAKEN: Case = {
  what: 'a taken score', table: 'test_scores', id: 'score-best', row: '.score-row', text: '1400', left: 2,
  copy: PROFILE_DELETE_COPY.score, add: 'Add score', names: ['SAT', '1400', '2026'],
}
const PLANNED: Case = { ...TAKEN, what: 'a planned score', id: 'score-goal', text: '1570', names: ['SAT', '1570', 'Goal'] }
const CASES = [CLASS, TAKEN, PLANNED]

const rowOf = (page: Page, c: Case) => page.locator(c.row, { hasText: c.text })
const deleteButton = (page: Page, c: Case) => rowOf(page, c).getByRole('button', { name: /^Delete/ })
const confirmButton = (page: Page) => dialog(page).locator('.btn-danger')

async function openConfirm(page: Page, c: Case) {
  await deleteButton(page, c).click()
  // One dialog: on a class row, the edit dialog must not open as well.
  await expect(dialog(page)).toHaveCount(1)
  await expect(dialog(page).locator('.dialog-title')).toHaveText(c.copy.title)
}

for (const c of CASES) {
  test.describe(c.what, () => {
    let db: Backend
    test.beforeEach(async ({ page }) => {
      db = await setup(page)
      await openProfile(page)
    })

    test('step 0: pressing delete, and confirming if asked, sends a DELETE', async ({ page }) => {
      await deleteButton(page, c).click()
      await page.waitForTimeout(300)
      if (await confirmButton(page).isVisible()) await confirmButton(page).click()
      await expect.poll(() => db.deletes).toEqual([`${c.table} eq.${c.id}`])
    })

    test('the confirm names the row, and nothing is sent yet', async ({ page }) => {
      await openConfirm(page, c)
      for (const n of c.names) await expect(dialog(page).locator('.dialog-body')).toContainText(n)
      await page.waitForTimeout(200)
      expect(db.deletes).toEqual([])
    })

    test('Cancel, Escape, Close and the backdrop send nothing and give focus back', async ({ page }) => {
      const ways = [
        () => dialog(page).getByRole('button', { name: 'Cancel' }).click(),
        () => page.keyboard.press('Escape'),
        () => dialog(page).getByRole('button', { name: 'Close' }).click(),
      ]
      for (const close of ways) {
        await openConfirm(page, c)
        await close()
        await expect(dialog(page)).toHaveCount(0)
        await expect(deleteButton(page, c)).toBeFocused()
      }
      // The backdrop closes too. Focus is not asserted there: the browser's own
      // mousedown moves it off the button after any Dialog has given it back.
      await openConfirm(page, c)
      await page.locator('.dialog-backdrop').click({ position: { x: 5, y: 5 } })
      await expect(dialog(page)).toHaveCount(0)
      await page.waitForTimeout(200)
      expect(db.deletes).toEqual([])
      await expect(rowOf(page, c)).toHaveCount(1)
    })

    test('confirming deletes that row only, moves focus to Add, and survives a reload', async ({ page }) => {
      await openConfirm(page, c)
      await confirmButton(page).click()
      await expect(dialog(page)).toHaveCount(0)
      await expect(toasts(page)).toHaveText(PROFILE_DELETE_COPY.removed)
      await expect(rowOf(page, c)).toHaveCount(0)
      await expect(page.locator(c.row)).toHaveCount(c.left)
      await expect(page.getByRole('button', { name: c.add })).toBeFocused()
      expect(db.deletes).toEqual([`${c.table} eq.${c.id}`])
      await page.reload()
      await expect(page.locator(c.row)).toHaveCount(c.left)
      await expect(rowOf(page, c)).toHaveCount(0)
    })

    test('a double press, and Escape while it is being deleted, still send one DELETE and keep focus', async ({ page }) => {
      let release = () => {}
      db.gate = new Promise((r) => (release = r))
      await openConfirm(page, c)
      await confirmButton(page).evaluate((b: HTMLElement) => {
        b.click()
        b.click()
      })
      await expect.poll(() => db.deletes.length).toBe(1)
      await page.keyboard.press('Escape')
      release()
      await expect(rowOf(page, c)).toHaveCount(0)
      await expect(dialog(page)).toHaveCount(0)
      await expect(toasts(page)).toHaveText(PROFILE_DELETE_COPY.removed)
      await expect(page.getByRole('button', { name: c.add })).toBeFocused()
      expect(db.deletes).toHaveLength(1)
    })

    for (const answer of ['error', 'zero'] as const) {
      test(`${answer === 'error' ? 'an error' : '0 rows deleted'}: says so, keeps the row, gives focus back`, async ({ page }) => {
        db.answer = answer
        await openConfirm(page, c)
        await confirmButton(page).click()
        await expect(toasts(page).getByRole('alert')).toHaveText(c.copy.failed)
        await expect(toasts(page)).not.toContainText(PROFILE_DELETE_COPY.removed)
        await expect(dialog(page)).toHaveCount(0)
        await expect(rowOf(page, c)).toHaveCount(1)
        await expect(deleteButton(page, c)).toBeFocused()
      })
    }

    test('0 rows because it was already gone: the list catches up and focus is on Add', async ({ page }) => {
      db.answer = 'already gone'
      await openConfirm(page, c)
      await confirmButton(page).click()
      await expect(toasts(page).getByRole('alert')).toHaveText(c.copy.failed)
      await expect(rowOf(page, c)).toHaveCount(0)
      await expect(page.locator(c.row)).toHaveCount(c.left)
      await expect(page.getByRole('button', { name: c.add })).toBeFocused()
    })

    test('no connection: says so and the rows stay on the page', async ({ page }) => {
      await openConfirm(page, c)
      await page.route(`${SUPABASE_URL}/rest/v1/**`, (r) => r.abort())
      await confirmButton(page).click()
      await expect(toasts(page).getByRole('alert')).toHaveText(c.copy.failed, { timeout: 15_000 })
      await expect(dialog(page)).toHaveCount(0, { timeout: 15_000 })
      await expect(page.locator(c.row)).toHaveCount(c.left + 1)
    })
  })
}

test('the SAT superscore follows the deleted sitting, and goes when the last one does', async ({ page }) => {
  await setup(page)
  await openProfile(page)
  await expect(superscore(page)).toHaveText('1400')
  await openConfirm(page, TAKEN)
  await confirmButton(page).click()
  await expect(superscore(page)).toHaveText('1250')
  await expect(dialog(page)).toHaveCount(0)
  await openConfirm(page, { ...TAKEN, text: '1250' })
  await confirmButton(page).click()
  // Only the goal is left, and a goal is not a result.
  await expect(superscore(page)).toHaveCount(0)
})

test('the UC GPA follows the deleted class', async ({ page }) => {
  await setup(page)
  await openProfile(page)
  await expect(ucUnweighted(page)).toHaveText('3.50')
  await openConfirm(page, CLASS)
  await confirmButton(page).click()
  await expect(ucUnweighted(page)).toHaveText('4.00')
})

test('a supporting adult sees the delete buttons with edit access and none without', async ({ page, context }) => {
  await setup(page, { profile: 'edit' })
  await openProfile(page)
  for (const c of CASES) await expect(deleteButton(page, c)).toHaveCount(1)
  const other = await context.newPage()
  await setup(other, { profile: 'view' })
  await openProfile(other)
  await expect(other.locator('.score-row button, .class-row button')).toHaveCount(0)
})
