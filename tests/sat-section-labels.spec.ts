/**
 * Work item #125: the SAT's first section is "Reading and Writing" (the
 * digital SAT score report's name), never the old paper-SAT acronym "EBRW".
 *
 * - The Add score dialog with Test = SAT names its first field with
 *   SAT_SECTION_LABELS.readingWriting; the second is still Math.
 * - The SAT help line uses the same name and no "EBRW".
 * - The superscore card reads "<RW> 680 · Math 710" with the same numbers.
 * - formatScoreValue (sitting rows, Edit/Remove button names) uses it too.
 *   profile.ts imports the supabase client, so it is checked through the
 *   rendered rows, against hard-coded seed numbers.
 * - Invariant: no path where a person sees or hears "EBRW": not in the page
 *   text, not in a button name, not in src/app or src/components outside
 *   comments.
 *
 * Signed-in stub (page.route, pattern from add-class-grade-carry.spec.ts); no
 * backend.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { SAT_SECTION_LABELS } from '../src/lib/sat-copy'
import type { TestScore } from '../src/lib/types'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111111'
const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'
const NOW = new Date().toISOString()

const RW = SAT_SECTION_LABELS.readingWriting
const MATH = SAT_SECTION_LABELS.math

const sat = (id: number, s1: number | null, s2: number | null, date: string): TestScore => ({
  id: `eeeeeeee-eeee-4eee-8eee-00000000000${id}`, workspace_id: WS, kind: 'sat', subject: '',
  section1: s1, section2: s2, test_date: date, planned: false, position: id, created_at: NOW, updated_at: NOW,
})
// Best RW 680 (first) + best Math 710 (second) = 1390, as in the tester's pass.
const SCORES = [sat(0, 680, 690, '2026-03-14'), sat(1, 650, 710, '2026-06-06')]

test.describe('copy', () => {
  test('the label is the digital SAT name, never the acronym', () => {
    expect(RW).toMatch(/^Reading (and|&) Writing$/)
    expect(MATH).toBe('Math')
  })

  test('no "EBRW" outside comments in src/app or src/components', () => {
    const files: string[] = []
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f)
        if (statSync(p).isDirectory()) walk(p)
        else if (/\.(tsx?|css)$/.test(f)) files.push(p)
      }
    }
    walk(join(root, 'src/app'))
    walk(join(root, 'src/components'))
    const lib = join(root, 'src/lib/profile.ts')
    const hits = [...files, lib].filter((p) => {
      const code = readFileSync(p, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1')
      // superscore.ebrw is a variable name, not copy.
      return /EBRW/.test(code)
    })
    expect(hits).toEqual([])
  })
})

async function setup(page: Page) {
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
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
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
}

test.describe('Profile > Test scores at 375 px', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 })
    await setup(page)
    await page.goto('/app/profile')
    await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible()
    await expect(page.locator('.profile-stat.stat-brand')).toBeVisible()
  })

  test('superscore card and sitting rows use the section names', async ({ page }) => {
    const card = page.locator('.profile-stat.stat-brand')
    await expect(card.locator('.stat-val')).toHaveText('1390')
    await expect(card.locator('.stat-sub')).toHaveText(`${RW} 680 · ${MATH} 710 · 2 sittings`)
    // The full name fits on one line at 375 px (why the short form isn't used).
    const lines = await card.locator('.stat-sub').evaluate(
      (e) => e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight),
    )
    expect(lines).toBeLessThan(1.5)
    // formatScoreValue: both sittings, with their totals (680+690, 650+710).
    await expect(page.locator('.u-tabular', { hasText: `1370 (${RW} 680 · ${MATH} 690)` })).toHaveCount(1)
    await expect(page.locator('.u-tabular', { hasText: `1360 (${RW} 650 · ${MATH} 710)` })).toHaveCount(1)
    // Screen-reader names of the row tools carry the same words.
    const edit = page.getByRole('button', { name: new RegExp(`${RW} 680 · ${MATH} 690`) })
    await expect(edit).toHaveCount(2)
    // No path where "EBRW" is seen or heard on the page.
    await expect(page.locator('body')).not.toContainText('EBRW')
    const names = await page.locator('[aria-label]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))
    expect(names.filter((n) => /EBRW/.test(n ?? ''))).toEqual([])
  })

  test('Add score with Test = SAT: field names and help line', async ({ page }) => {
    await page.getByRole('button', { name: 'Add score' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('combobox', { name: /^Test/ }).selectOption('sat')
    const rw = dialog.getByRole('spinbutton', { name: RW, exact: true })
    const math = dialog.getByRole('spinbutton', { name: MATH, exact: true })
    await expect(rw).toBeVisible()
    await expect(math).toBeVisible()
    await expect(dialog).toContainText(`your best ${RW} + best ${MATH}`)
    await expect(dialog).not.toContainText('EBRW')
    // The two score fields still line up: their inputs sit on the same row.
    // Poll: the dialog animates in, so a single read can catch it mid-move.
    await expect
      .poll(async () => {
        const [a, b] = [await rw.boundingBox(), await math.boundingBox()]
        return Math.abs((a?.y ?? 0) - (b?.y ?? -100))
      })
      .toBeLessThan(1)
  })
})
