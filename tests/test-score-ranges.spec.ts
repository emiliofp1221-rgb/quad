/**
 * Work item #148: the test score dialog saved impossible scores (SAT Reading
 * and Writing 1300). save() now checks every filled box against
 * TEST_SCORE_RANGES and shows TEST_SCORE_ERRORS under the bad box.
 *
 * - Done 1: one ranges constant; the inputs' min/max come from it.
 * - Done 2: an out-of-range or non-whole box sends no insert/update, keeps the
 *   dialog open, shows no toast.
 * - Done 3: field error under the box (aria-invalid, aria-describedby, focus
 *   on the first bad box); SAT over 800 gets satTotal; editing clears it.
 * - Done 4/5/6: empty boxes, goals and the edge values.
 * - Done 7 (invariant): no write from this dialog carries a section outside
 *   its kind's range, walking every kind, Add and Edit.
 *
 * Signed-in stub (page.route, pattern from sat-section-labels.spec.ts) that
 * records every write to test_scores. No backend.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { SAT_SECTION_LABELS, TEST_SCORE_ERRORS, TEST_SCORE_RANGES, testScoreError } from '../src/lib/sat-copy'
import type { TestKind, TestScore } from '../src/lib/types'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111111'
const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'
const NOW = new Date().toISOString()

const RW = SAT_SECTION_LABELS.readingWriting
const MATH = SAT_SECTION_LABELS.math
const FIRST_LABEL: Record<TestKind, string> = { sat: RW, act: 'Composite', ap: 'Score (1–5)', psat: 'Total' }
const KIND_OPTION: Record<TestKind, string> = { sat: 'SAT', act: 'ACT', ap: 'AP', psat: 'PSAT / NMSQT' }
const KINDS: TestKind[] = ['sat', 'act', 'ap', 'psat']

const row = (id: number, kind: TestKind, s1: number | null, s2: number | null): TestScore => ({
  id: `eeeeeeee-eeee-4eee-8eee-00000000000${id}`, workspace_id: WS, kind, subject: kind === 'ap' ? 'Biology' : '',
  section1: s1, section2: s2, test_date: '2026-03-14', planned: false, position: id, created_at: NOW, updated_at: NOW,
})
// One existing row per kind, so Edit can be walked for each.
const SCORES = [row(0, 'sat', 680, 690), row(1, 'act', 30, null), row(2, 'ap', 4, null), row(3, 'psat', 1180, null)]

type Write = { method: string; body: Record<string, unknown> }

async function setup(page: Page) {
  const writes: Write[] = []
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'someone@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Maya Torres', email: user.email, role_hint: 'student', onboarded: true, created_at: NOW }
  const workspace = { id: WS, name: "Maya Torres's College App", owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW }
  const me = { workspace_id: WS, user_id: USER_ID, role: 'owner', perms: {}, title: null, created_at: NOW }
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
    if (path.startsWith('/rest/v1/')) {
      const table = path.slice('/rest/v1/'.length)
      if (method !== 'GET' && method !== 'HEAD') {
        if (table === 'test_scores') writes.push({ method, body: req.postDataJSON() })
        return json(route, 200, [])
      }
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members')
        rows = url.searchParams.has('user_id') ? [{ ...me, workspace }] : [{ ...me, profile }]
      else if (table === 'test_scores') rows = SCORES
      if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
        if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    return json(route, 404, {})
  })
  return writes
}

test.describe('testScoreError (logic)', () => {
  test('ranges are the real tests’ ranges', () => {
    // Hard-coded, so a wrong constant can't make its own check pass.
    expect(TEST_SCORE_RANGES).toEqual({
      sat: { min: 200, max: 800 }, act: { min: 1, max: 36 }, ap: { min: 1, max: 5 }, psat: { min: 320, max: 1520 },
    })
  })

  test('edges, outside values, empty and non-whole', () => {
    const ok: [TestKind, string][] = [['sat', '200'], ['sat', '800'], ['act', '1'], ['act', '36'], ['ap', '1'], ['ap', '5'], ['psat', '320'], ['psat', '1520']]
    for (const [k, v] of ok) expect(testScoreError(k, v), `${k} ${v}`).toBeNull()
    for (const k of KINDS) expect(testScoreError(k, '')).toBeNull()
    expect(testScoreError('sat', '1300')).toBe(TEST_SCORE_ERRORS.satTotal)
    expect(testScoreError('sat', '801')).toBe(TEST_SCORE_ERRORS.satTotal)
    expect(testScoreError('sat', '199')).toBe(TEST_SCORE_ERRORS.satSection)
    expect(testScoreError('sat', '0')).toBe(TEST_SCORE_ERRORS.satSection)
    expect(testScoreError('sat', '-5')).toBe(TEST_SCORE_ERRORS.satSection)
    expect(testScoreError('act', '37')).toBe(TEST_SCORE_ERRORS.act)
    expect(testScoreError('act', '0')).toBe(TEST_SCORE_ERRORS.act)
    expect(testScoreError('ap', '6')).toBe(TEST_SCORE_ERRORS.ap)
    expect(testScoreError('ap', '0')).toBe(TEST_SCORE_ERRORS.ap)
    expect(testScoreError('psat', '1521')).toBe(TEST_SCORE_ERRORS.psat)
    expect(testScoreError('psat', '319')).toBe(TEST_SCORE_ERRORS.psat)
    // Whole number first, even when also out of range.
    expect(testScoreError('act', '12.5')).toBe(TEST_SCORE_ERRORS.wholeNumber)
    expect(testScoreError('sat', '1300.5')).toBe(TEST_SCORE_ERRORS.wholeNumber)
    expect(testScoreError('sat', '', true)).toBe(TEST_SCORE_ERRORS.wholeNumber)
  })

  test('the SAT total message names both sections', () => {
    expect(TEST_SCORE_ERRORS.satTotal).toContain(RW)
    expect(TEST_SCORE_ERRORS.satTotal).toContain(MATH)
  })
})

test.describe('Profile > Test scores dialog at 375 px', () => {
  let writes: Write[]
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 })
    writes = await setup(page)
    await page.goto('/app/profile')
    await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible()
    await expect(page.locator('.profile-stat.stat-brand')).toBeVisible()
  })

  async function openAdd(page: Page, kind: TestKind) {
    await page.getByRole('button', { name: 'Add score' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('combobox', { name: /^Test/ }).selectOption(kind)
    if (kind === 'ap') await dialog.getByRole('textbox', { name: 'Subject' }).fill('Biology')
    return dialog
  }

  async function openEdit(page: Page, kind: TestKind) {
    // SCORES order = KINDS order; each row has one Edit button.
    const i = KINDS.indexOf(kind)
    await page.getByRole('button', { name: /^Edit / }).nth(i).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('combobox', { name: /^Test/ })).toHaveValue(kind)
    return dialog
  }

  const box = (dialog: ReturnType<Page['getByRole']>, name: string) => dialog.getByRole('spinbutton', { name, exact: true })

  async function expectBlocked(page: Page, input: ReturnType<Page['getByRole']>, message: string) {
    const dialog = page.getByRole('dialog')
    await expect(input).toHaveAttribute('aria-invalid', 'true')
    const id = await input.getAttribute('aria-describedby')
    expect(id).toBeTruthy()
    await expect(page.locator(`[id="${id}"]`)).toHaveText(message)
    await expect(page.locator(`[id="${id}"]`)).toHaveAttribute('role', 'alert')
    await expect(dialog).toBeVisible()
    await expect(page.locator('.toast-region')).toHaveText('')
    // Give a stray request time to show up.
    await page.waitForTimeout(150)
    expect(writes).toEqual([])
  }

  test('done 1: min/max come from TEST_SCORE_RANGES', async ({ page }) => {
    const dialog = await openAdd(page, 'sat')
    for (const k of KINDS) {
      await dialog.getByRole('combobox', { name: /^Test/ }).selectOption(k)
      const first = box(dialog, FIRST_LABEL[k])
      await expect(first).toHaveAttribute('min', String(TEST_SCORE_RANGES[k].min))
      await expect(first).toHaveAttribute('max', String(TEST_SCORE_RANGES[k].max))
    }
    await dialog.getByRole('combobox', { name: /^Test/ }).selectOption('sat')
    await expect(box(dialog, MATH)).toHaveAttribute('min', '200')
    await expect(box(dialog, MATH)).toHaveAttribute('max', '800')
  })

  test('Maya: 1300 in Reading and Writing is stopped with the total hint; editing clears it', async ({ page }) => {
    const dialog = await openAdd(page, 'sat')
    const rw = box(dialog, RW)
    await rw.fill('1300')
    await dialog.getByLabel('Test date').fill('2026-12-06')
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expectBlocked(page, rw, TEST_SCORE_ERRORS.satTotal)
    await expect(rw).toBeFocused()
    await expect(box(dialog, MATH)).not.toHaveAttribute('aria-invalid', 'true')
    // The message under one box doesn't push the other box down (375 px).
    await expect
      .poll(async () => {
        const [a, b] = [await rw.boundingBox(), await box(dialog, MATH).boundingBox()]
        return Math.abs((a?.y ?? 0) - (b?.y ?? -100))
      })
      .toBeLessThan(1)
    // Editing the box clears its error.
    await rw.fill('650')
    await expect(rw).not.toHaveAttribute('aria-invalid', 'true')
    await expect(rw).not.toHaveAttribute('aria-describedby')
    await expect(dialog.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0)
    await box(dialog, MATH).fill('650')
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(dialog).toBeHidden()
    expect(writes).toHaveLength(1)
    expect(writes[0].body).toMatchObject({ kind: 'sat', section1: 650, section2: 650 })
  })

  test('SAT section 2 over 800 and under 200; focus goes to the first bad box', async ({ page }) => {
    const dialog = await openAdd(page, 'sat')
    await box(dialog, MATH).fill('900')
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expectBlocked(page, box(dialog, MATH), TEST_SCORE_ERRORS.satTotal)
    await expect(box(dialog, MATH)).toBeFocused()
    // Both bad: both marked, focus on the first.
    await box(dialog, RW).fill('150')
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expectBlocked(page, box(dialog, RW), TEST_SCORE_ERRORS.satSection)
    await expectBlocked(page, box(dialog, MATH), TEST_SCORE_ERRORS.satTotal)
    await expect(box(dialog, RW)).toBeFocused()
  })

  for (const [kind, bad, msg, good] of [
    ['act', '37', TEST_SCORE_ERRORS.act, '36'],
    ['ap', '6', TEST_SCORE_ERRORS.ap, '5'],
    ['psat', '1600', TEST_SCORE_ERRORS.psat, '320'],
    ['sat', '199', TEST_SCORE_ERRORS.satSection, '200'],
  ] as [TestKind, string, string, string][]) {
    test(`${kind}: ${bad} is stopped, ${good} saves`, async ({ page }) => {
      const dialog = await openAdd(page, kind)
      const first = box(dialog, FIRST_LABEL[kind])
      await first.fill(bad)
      await dialog.getByRole('button', { name: 'Add', exact: true }).click()
      await expectBlocked(page, first, msg)
      await expect(first).toBeFocused()
      await first.fill(good)
      await dialog.getByRole('button', { name: 'Add', exact: true }).click()
      await expect(dialog).toBeHidden()
      expect(writes).toHaveLength(1)
      expect(writes[0].body).toMatchObject({ kind, section1: Number(good) })
    })
  }

  test('not a whole number: 12.5 shows wholeNumber', async ({ page }) => {
    const dialog = await openAdd(page, 'act')
    const first = box(dialog, 'Composite')
    await first.fill('12.5')
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expectBlocked(page, first, TEST_SCORE_ERRORS.wholeNumber)
  })

  test('done 4: only Math, and a planned test with no scores, still save', async ({ page }) => {
    let dialog = await openAdd(page, 'sat')
    await box(dialog, MATH).fill('700')
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(dialog).toBeHidden()
    expect(writes.at(-1)?.body).toMatchObject({ section1: null, section2: 700 })
    dialog = await openAdd(page, 'sat')
    await dialog.getByRole('checkbox').check()
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(dialog).toBeHidden()
    expect(writes.at(-1)?.body).toMatchObject({ section1: null, section2: null, planned: true })
    expect(writes).toHaveLength(2)
  })

  test('done 5: a planned goal follows the same ranges', async ({ page }) => {
    const dialog = await openAdd(page, 'sat')
    await dialog.getByRole('checkbox').check()
    await box(dialog, RW).fill('1500')
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expectBlocked(page, box(dialog, RW), TEST_SCORE_ERRORS.satTotal)
  })

  test('Edit: Save changes is stopped too, and nothing is updated', async ({ page }) => {
    const dialog = await openEdit(page, 'sat')
    await box(dialog, RW).fill('1370')
    await dialog.getByRole('button', { name: 'Save changes' }).click()
    await expectBlocked(page, box(dialog, RW), TEST_SCORE_ERRORS.satTotal)
  })

  test('done 7 invariant: no write carries a section outside its range (every kind, Add and Edit)', async ({ page }) => {
    test.setTimeout(90_000)
    const tries = ['0', '1', '5', '6', '36', '37', '199', '200', '319', '320', '800', '801', '1300', '1520', '1521', '12.5', '-1']
    for (const mode of ['add', 'edit'] as const) {
      for (const kind of KINDS) {
        const dialog = mode === 'add' ? await openAdd(page, kind) : await openEdit(page, kind)
        const save = dialog.getByRole('button', { name: mode === 'add' ? 'Add' : 'Save changes', exact: true })
        const boxes = kind === 'sat' ? [box(dialog, RW), box(dialog, MATH)] : [box(dialog, FIRST_LABEL[kind])]
        for (const v of tries) {
          for (const b of boxes) await b.fill(v)
          await save.click()
          // Settle: the save (stub answers at once) closes the dialog, or a box is marked.
          await page.waitForTimeout(250)
          if (!(await dialog.isVisible())) break
        }
        if (await dialog.isVisible()) await dialog.getByRole('button', { name: 'Cancel' }).click()
        await expect(dialog).toBeHidden()
      }
    }
    // Every kind saved once per mode, at its first in-range value.
    expect(writes.length).toBe(8)
    for (const w of writes) {
      const kind = (w.body.kind ?? 'sat') as TestKind
      const { min, max } = TEST_SCORE_RANGES[kind]
      for (const s of [w.body.section1, w.body.section2]) {
        if (s === null || s === undefined) continue
        expect(Number.isInteger(s), JSON.stringify(w)).toBe(true)
        expect(s as number, JSON.stringify(w)).toBeGreaterThanOrEqual(min)
        expect(s as number, JSON.stringify(w)).toBeLessThanOrEqual(max)
      }
    }
  })
})
