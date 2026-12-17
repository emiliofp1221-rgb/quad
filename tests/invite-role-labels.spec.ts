/**
 * Invite buttons and options name the person, not the database role key (#63).
 *
 * Onboarding step 3 asked for "a parent… a counselor" but its buttons said
 * "Invite a supporter / an advisor / a viewer", and the link chip printed the
 * raw key ("advisor"). People > Invite led its options with the same keys.
 * Every other screen uses ROLE_LABELS, so these now do too.
 *
 * Supabase is stubbed in the browser with page.route (patterns from
 * onboarding-focus.spec.ts and today-people-solo.spec.ts); no backend. The
 * stub records each invite insert, so the spec can show the database role
 * sent is unchanged.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GRADE_COPY } from '../src/lib/auth-copy'
import { loadEnv } from 'vite'
import { ROLE_LABELS, roleWithArticle } from '../src/lib/permissions'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`

const USER_ID = '11111111-1111-4111-8111-111111111163'
const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa063'
const NOW = '2026-12-16T00:00:00.000Z'

type InviteRole = 'supporter' | 'advisor' | 'teacher' | 'viewer'
const RAW_KEYS = /\b(supporter|advisor|viewer)\b/i

/** The four onboarding buttons, in order, and the role each must still create. */
const BUTTONS: { name: string; role: InviteRole }[] = [
  { name: `Invite ${roleWithArticle('supporter').toLowerCase()}`, role: 'supporter' },
  { name: `Invite ${roleWithArticle('advisor').toLowerCase()}`, role: 'advisor' },
  // Literal on purpose: roleWithArticle('teacher') reads "an Other".
  { name: 'Invite someone else', role: 'teacher' },
  { name: `Invite ${roleWithArticle('viewer').toLowerCase()}`, role: 'viewer' },
]

async function stub(page: Page, opts: { onboarded: boolean }) {
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'maya@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = {
    id: USER_ID, name: 'Maya Test', email: user.email, role_hint: 'student',
    onboarded: opts.onboarded, created_at: NOW,
  }
  const workspace = { id: WS, name: 'My applications', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW }
  const mine = { workspace_id: WS, user_id: USER_ID, role: 'owner', perms: {}, title: null, created_at: NOW, profile }
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, value),
    [STORAGE_KEY, JSON.stringify(session)] as const,
  )

  const inserted: InviteRole[] = []
  let seq = 0
  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

  await page.route(`${SUPABASE_URL}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const method = req.method()
    const wantsObject = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')

    if (method === 'OPTIONS') return route.fulfill({ status: 204 })
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path === '/rest/v1/rpc/create_workspace') return json(route, 200, WS)
    if (path === '/rest/v1/invites' && method === 'POST') {
      const body = req.postDataJSON()
      const row = Array.isArray(body) ? body[0] : body
      inserted.push(row.role)
      const invite = { id: `inv-${++seq}`, token: `tok${seq}`, uses: 0, created_at: NOW, ...row }
      return json(route, 201, wantsObject ? invite : [invite])
    }
    if (path === '/rest/v1/profiles' && method === 'PATCH') {
      Object.assign(profile, req.postDataJSON())
      return route.fulfill({ status: 204 })
    }
    if (path.startsWith('/rest/v1/')) {
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      const table = path.slice('/rest/v1/'.length)
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members' && opts.onboarded) {
        rows = url.searchParams.has('user_id') ? [{ ...mine, workspace }] : [mine]
      }
      if (wantsObject) {
        if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': rows.length ? `0-${rows.length - 1}/${rows.length}` : '*/0' })
    }
    return json(route, 404, {})
  })
  return { inserted }
}

async function reachInviteStep(page: Page) {
  await page.goto('/onboarding')
  await page.getByRole('button', { name: /Student/ }).click()
  await page.getByRole('combobox', { name: GRADE_COPY.label }).selectOption({ index: 1 })
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Invite your people' })).toBeVisible()
}

test.describe('onboarding step 3', () => {
  test.use({ viewport: { width: 375, height: 812 }, permissions: ['clipboard-read', 'clipboard-write'] })

  test('buttons name the person, in order, and their accessible name is the visible label', async ({ page }) => {
    await stub(page, { onboarded: false })
    await reachInviteStep(page)

    const row = page.locator('.u-row').filter({ has: page.getByRole('button', { name: BUTTONS[0].name }) })
    const buttons = row.getByRole('button')
    await expect(buttons).toHaveCount(4)
    for (const [i, b] of BUTTONS.entries()) {
      // exact: the accessible name is the label alone, with no icon text.
      await expect(buttons.nth(i)).toHaveAccessibleName(b.name)
      expect((await buttons.nth(i).textContent())?.trim()).toBe(b.name)
      await expect(buttons.nth(i).locator('svg')).toHaveAttribute('aria-hidden', 'true')
    }

    const main = page.locator('main, body').first()
    const text = (await main.textContent()) ?? ''
    expect(text).not.toMatch(RAW_KEYS)
    expect(text).not.toContain('an Other')
    expect(text).not.toContain('a Parent')
  })

  test('each button adds a link whose chip shows the role label and creates the same database role', async ({ page }) => {
    const { inserted } = await stub(page, { onboarded: false })
    await reachInviteStep(page)

    for (const [i, b] of BUTTONS.entries()) {
      await page.getByRole('button', { name: b.name, exact: true }).click()
      const chip = page.locator('.invite-link-row').nth(i).locator('.chip')
      await expect(chip).toHaveText(ROLE_LABELS[b.role])
    }
    expect(inserted).toEqual(BUTTONS.map((b) => b.role))

    const rows = (await page.locator('.invite-link-row').allTextContents()).join(' ')
    expect(rows).not.toMatch(RAW_KEYS)
  })
})

test('People > Invite: each role option leads with its label and keeps its value', async ({ page }) => {
  await stub(page, { onboarded: true })
  await page.goto('/app/people')
  await page.getByRole('button', { name: 'Invite', exact: true }).click()

  const select = page.getByRole('combobox', { name: 'Role' })
  await expect(select).toBeVisible()
  const options = await select.locator('option').evaluateAll((els) =>
    els.map((o) => ({ value: (o as HTMLOptionElement).value, text: o.textContent ?? '' })),
  )
  expect(options.map((o) => o.value)).toEqual(['supporter', 'advisor', 'teacher', 'viewer'])
  for (const o of options) {
    // Label first, then a short scope hint after the dash.
    expect(o.text.startsWith(`${ROLE_LABELS[o.value as InviteRole]} — `)).toBe(true)
    expect(o.text.length).toBeGreaterThan(`${ROLE_LABELS[o.value as InviteRole]} — `.length)
    expect(o.text).not.toMatch(RAW_KEYS)
  }
})
