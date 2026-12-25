/**
 * Work item #115: Add class opens Grade level at the grade level of the last
 * class added in this Profile visit.
 *
 * - The first Add class in a visit opens at Other (''), as before. Nothing is
 *   derived from workspaces.grad_year (the stub gives every workspace one).
 * - After a successful Add, the next Add class opens at that grade level.
 * - Cancel, closing the dialog, or a failed insert leave it as it was.
 * - Edit class opens at the saved grade_level (null = Other) and never moves
 *   the last pick.
 * - Invariant: no path where one workspace's pick reaches another. Switching
 *   student in the masthead (Profile stays mounted) or leaving Profile and
 *   coming back opens the next Add class at Other.
 *
 * Signed-in stub (page.route, pattern from student-chat-link.spec.ts); no
 * backend. Inserts are recorded so the test checks what was really sent.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { CLASS_ROW_NAMES } from '../src/app/row-actions-copy'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111111'
const NOW = new Date().toISOString()
const WS_KEY = 'quad:ws'

const STUDENTS = [
  { name: 'Cara Lin', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001' },
  { name: 'Ned Okafor', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002' },
]
const [CARA, NED] = STUDENTS
const ownerId = (k: number) => `22222222-2222-4222-8222-00000000000${k}`
const wsName = (s: (typeof STUDENTS)[number]) => `${s.name}'s College App`

/** Saved classes in Cara's workspace, for the Edit cases. */
const SAVED = [
  { id: 'dddddddd-dddd-4ddd-8ddd-000000000001', name: 'Biology', grade_level: 9 },
  { id: 'dddddddd-dddd-4ddd-8ddd-000000000002', name: 'Summer Art', grade_level: null },
].map((c, i) => ({
  ...c, workspace_id: CARA.ws, position: i, term: 'full_year', grade: 'A', level: 'regular', subject: null, created_at: NOW,
}))

type Inserted = { workspace_id: string; grade_level: number | null; name: string }

async function setup(page: Page, perm: 'edit' | 'view' = 'edit') {
  const state = { failInsert: false, inserts: [] as Inserted[], updates: [] as Record<string, unknown>[] }
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'someone@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Luis Ortiz', email: user.email, role_hint: 'counselor', onboarded: true, created_at: NOW }
  // grad_year is set on purpose: the first Add must still open at Other.
  const workspaceOf = (s: (typeof STUDENTS)[number]) => ({
    id: s.ws, name: wsName(s), owner_id: ownerId(STUDENTS.indexOf(s)), grad_year: 2028, home_state: null, created_at: NOW,
  })
  const mineIn = (ws: string) => ({
    workspace_id: ws, user_id: USER_ID, role: 'advisor', perms: { profile: perm }, title: null, created_at: NOW,
  })
  const memberships = STUDENTS.map((s) => ({ ...mineIn(s.ws), workspace: workspaceOf(s) }))
  const membersOf = (ws: string) => {
    const k = STUDENTS.findIndex((s) => s.ws === ws)
    if (k < 0) return []
    return [
      { ...mineIn(ws), profile },
      {
        workspace_id: ws, user_id: ownerId(k), role: 'owner', perms: {}, title: null, created_at: NOW,
        profile: { id: ownerId(k), name: STUDENTS[k].name, email: null, role_hint: 'student', onboarded: true, created_at: NOW },
      },
    ]
  }
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(
    ([key, value, wsKey, ws]) => {
      if (sessionStorage.getItem('zz-seeded')) return
      sessionStorage.setItem('zz-seeded', '1')
      localStorage.setItem(key, value)
      localStorage.setItem(wsKey, ws)
    },
    [STORAGE_KEY, JSON.stringify(session), WS_KEY, CARA.ws] as const,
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
    if (path.startsWith('/rest/v1/')) {
      const table = path.slice('/rest/v1/'.length)
      if (table === 'courses' && method === 'POST') {
        if (state.failInsert) return json(route, 500, { code: 'XX000', message: 'stub failure', details: null, hint: null })
        state.inserts.push(req.postDataJSON() as Inserted)
        return json(route, 201, [])
      }
      if (table === 'courses' && method === 'PATCH') {
        state.updates.push(req.postDataJSON() as Record<string, unknown>)
        return json(route, 200, [])
      }
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      const ws = (url.searchParams.get('workspace_id') ?? '').replace(/^eq\./, '')
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') rows = url.searchParams.has('user_id') ? memberships : membersOf(ws)
      else if (table === 'courses') rows = SAVED.filter((c) => c.workspace_id === ws)
      if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
        if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    return json(route, 404, {})
  })
  return state
}

const dialog = (page: Page) => page.getByRole('dialog')
// The select sits inside its <label>, so its name also carries the chosen
// option ("Grade level Other"); match the start.
const gradeLevel = (page: Page) => dialog(page).getByRole('combobox', { name: /^Grade level/ })

async function openAdd(page: Page) {
  await page.getByRole('button', { name: 'Add class' }).click()
  await expect(dialog(page)).toBeVisible()
}

/** Add a class with this grade level ('' = Other) and wait for the dialog to close. */
async function addClass(page: Page, name: string, level: string) {
  await openAdd(page)
  await dialog(page).getByLabel('Class name').fill(name)
  await gradeLevel(page).selectOption(level)
  await dialog(page).getByRole('button', { name: 'Add', exact: true }).click()
  await expect(dialog(page)).toHaveCount(0)
}

async function cancel(page: Page) {
  await dialog(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog(page)).toHaveCount(0)
}

async function gotoProfile(page: Page) {
  await page.goto('/app/profile')
  await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible()
  await expect(page.locator('.class-row')).toHaveCount(SAVED.length)
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
})

test('the first Add class in a visit opens at Other, even with a grad_year', async ({ page }) => {
  await setup(page)
  await gotoProfile(page)
  await openAdd(page)
  await expect(gradeLevel(page)).toHaveValue('')
})

test('after a successful Add, the next Add class opens at that grade level', async ({ page }) => {
  const state = await setup(page)
  await gotoProfile(page)
  await addClass(page, 'Chemistry', '10')
  expect(state.inserts.map((r) => [r.workspace_id, r.grade_level])).toEqual([[CARA.ws, 10]])

  await openAdd(page)
  await expect(gradeLevel(page)).toHaveValue('10')
  // Changing it and adding again moves the pick.
  await dialog(page).getByLabel('Class name').fill('Physics')
  await gradeLevel(page).selectOption('11')
  await dialog(page).getByRole('button', { name: 'Add', exact: true }).click()
  await expect(dialog(page)).toHaveCount(0)
  await openAdd(page)
  await expect(gradeLevel(page)).toHaveValue('11')
  await cancel(page)

  // A class saved at Other carries Other.
  await addClass(page, 'Study Hall', '')
  await openAdd(page)
  await expect(gradeLevel(page)).toHaveValue('')
})

test('Cancel and Close leave the last pick as it was', async ({ page }) => {
  const state = await setup(page)
  await gotoProfile(page)
  await addClass(page, 'Chemistry', '10')

  await openAdd(page)
  await gradeLevel(page).selectOption('12')
  await cancel(page)
  await openAdd(page)
  await expect(gradeLevel(page)).toHaveValue('10')

  await gradeLevel(page).selectOption('9')
  await dialog(page).getByRole('button', { name: 'Close' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await openAdd(page)
  await expect(gradeLevel(page)).toHaveValue('10')
  expect(state.inserts).toHaveLength(1)
})

test('a failed insert leaves the last pick as it was', async ({ page }) => {
  const state = await setup(page)
  await gotoProfile(page)
  await addClass(page, 'Chemistry', '10')

  state.failInsert = true
  await openAdd(page)
  await dialog(page).getByLabel('Class name').fill('Physics')
  await gradeLevel(page).selectOption('12')
  await dialog(page).getByRole('button', { name: 'Add', exact: true }).click()
  // The dialog stays open on a failed save; then the person cancels.
  await expect(dialog(page).getByRole('button', { name: 'Add', exact: true })).toBeEnabled()
  await expect(dialog(page)).toBeVisible()
  await cancel(page)
  expect(state.inserts).toHaveLength(1)

  state.failInsert = false
  await openAdd(page)
  await expect(gradeLevel(page)).toHaveValue('10')
})

test('Edit opens at the saved grade level (null = Other) and does not move the pick', async ({ page }) => {
  const state = await setup(page)
  await gotoProfile(page)
  await addClass(page, 'Chemistry', '11')

  await page.locator('.class-row', { hasText: 'Biology' }).click()
  await expect(dialog(page)).toBeVisible()
  await expect(gradeLevel(page)).toHaveValue('9')
  await cancel(page)

  await page.locator('.class-row', { hasText: 'Summer Art' }).click()
  await expect(gradeLevel(page)).toHaveValue('')
  // Saving an edit sends the saved grade level unchanged and keeps the pick.
  await dialog(page).getByRole('button', { name: 'Save changes' }).click()
  await expect(dialog(page)).toHaveCount(0)
  expect(state.updates.map((u) => u.grade_level)).toEqual([null])

  await page.locator('.class-row', { hasText: 'Biology' }).click()
  await gradeLevel(page).selectOption('12')
  await dialog(page).getByRole('button', { name: 'Save changes' }).click()
  await expect(dialog(page)).toHaveCount(0)
  expect(state.updates.map((u) => u.grade_level)).toEqual([null, 12])

  await openAdd(page)
  await expect(gradeLevel(page)).toHaveValue('11')
})

test.describe('no path where one workspace\'s pick reaches another', () => {
  test('switching student in the masthead opens the next Add at Other, in both directions', async ({ page }) => {
    const state = await setup(page)
    await gotoProfile(page)
    await addClass(page, 'Chemistry', '11')

    await page.getByRole('button', { name: 'Switch workspace' }).click()
    await page.getByRole('button', { name: new RegExp(wsName(NED)) }).click()
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText(wsName(NED))
    await expect(page.locator('.class-row')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible()

    await openAdd(page)
    await expect(gradeLevel(page)).toHaveValue('')
    await dialog(page).getByLabel('Class name').fill('Spanish')
    await dialog(page).getByRole('button', { name: 'Add', exact: true }).click()
    await expect(dialog(page)).toHaveCount(0)
    expect(state.inserts.map((r) => [r.workspace_id, r.grade_level])).toEqual([[CARA.ws, 11], [NED.ws, null]])

    // Ned adds at 9; back on Cara, Ned's 9 is not offered.
    await addClass(page, 'Algebra', '9')
    await page.getByRole('button', { name: 'Switch workspace' }).click()
    await page.getByRole('button', { name: new RegExp(wsName(CARA)) }).click()
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText(wsName(CARA))
    await expect(page.locator('.class-row')).toHaveCount(SAVED.length)
    await openAdd(page)
    await expect(gradeLevel(page)).not.toHaveValue('9')
    await expect(gradeLevel(page)).toHaveValue('')
  })

  // Review #761: a switch away and back with no add in between must still
  // reset the pick, not hide it and bring it back.
  test('switching away and back with no add in between resets the pick to Other', async ({ page }) => {
    const state = await setup(page)
    await gotoProfile(page)
    await addClass(page, 'Chemistry', '11')

    await page.getByRole('button', { name: 'Switch workspace' }).click()
    await page.getByRole('button', { name: new RegExp(wsName(NED)) }).click()
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText(wsName(NED))
    await expect(page.locator('.class-row')).toHaveCount(0)

    await page.getByRole('button', { name: 'Switch workspace' }).click()
    await page.getByRole('button', { name: new RegExp(wsName(CARA)) }).click()
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText(wsName(CARA))
    await expect(page.locator('.class-row')).toHaveCount(SAVED.length)

    await openAdd(page)
    await expect(gradeLevel(page)).toHaveValue('')
    expect(state.inserts.map((r) => [r.workspace_id, r.grade_level])).toEqual([[CARA.ws, 11]])
  })

  test('leaving Profile and coming back opens the next Add at Other', async ({ page }) => {
    await setup(page)
    await gotoProfile(page)
    await addClass(page, 'Chemistry', '11')

    await page.getByRole('link', { name: 'Notes' }).first().click()
    await expect(page).toHaveURL(/\/app\/notes$/)
    await page.getByRole('link', { name: 'Profile' }).first().click()
    await expect(page).toHaveURL(/\/app\/profile$/)
    await expect(page.locator('.class-row')).toHaveCount(SAVED.length)
    await openAdd(page)
    await expect(gradeLevel(page)).toHaveValue('')
  })
})

// Work item #218: the delete button on a class row is never an invisible target.
const del = (page: Page) => page.getByRole('button', { name: 'Delete class' })

test('#218 mouse: delete is hidden at rest, shown on row hover and on keyboard focus with its ring', async ({ page }) => {
  await setup(page)
  await gotoProfile(page)
  await expect(del(page).first()).toHaveCSS('opacity', '0')
  // Retried: the page scrolls smoothly, so the row can slide out from under the pointer.
  await expect(async () => {
    await page.locator('.class-row').first().hover()
    await expect(del(page).first()).toHaveCSS('opacity', '1', { timeout: 1000 })
  }).toPass()
  await page.mouse.move(0, 0)
  await expect(del(page).first()).toHaveCSS('opacity', '0')
  await page.getByRole('button', { name: 'Add class' }).focus()
  // The class name is the row's first stop (#220), then its delete button.
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: CLASS_ROW_NAMES.edit(SAVED[0].name), exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(del(page).first()).toBeFocused()
  await expect(del(page).first()).toHaveCSS('opacity', '1')
  await expect(del(page).first()).toHaveCSS('outline-style', 'solid')
  await expect(del(page).last()).toHaveCSS('opacity', '0')
})

test('#218 a viewer gets no delete button', async ({ page }) => {
  await setup(page, 'view')
  await gotoProfile(page)
  await expect(del(page)).toHaveCount(0)
})

test.describe('#218 touch', () => {
  test.use({ hasTouch: true, isMobile: true })
  for (const width of [320, 375]) test(`${width}px: every delete shows untapped, inside its row`, async ({ page }) => {
    await setup(page)
    await page.setViewportSize({ width, height: 800 })
    await gotoProfile(page)
    for (const b of await del(page).all()) await expect(b).toHaveCSS('opacity', '1')
    await page.locator('.class-name').first().evaluate((el) => { el.textContent = 'Advanced Biology '.repeat(5) })
    const fits = await page.locator('.class-row').evaluateAll((rows) => rows.every((r) =>
      r.scrollWidth <= r.clientWidth && r.querySelector('.class-del')!.getBoundingClientRect().right <= r.getBoundingClientRect().right))
    expect(fits).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
})
