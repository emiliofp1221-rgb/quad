/**
 * Aid & costs: every control in a scholarship row names its scholarship
 * (work item #81).
 *
 * The status <select> had no accessible name at all (axe select-name), every
 * row's external link was called "Open link", and every Delete button was
 * just "Delete". With several scholarships, a screen-reader user couldn't
 * tell which one they were changing. The names now come from
 * SCHOLARSHIP_ROW_NAMES in src/app/aid-copy.ts, like the Edit button's.
 *
 * axe isn't a dependency of Quad, so the select-name / link-name rules are
 * checked through Playwright's accessible-name computation: every select and
 * link in .sch-row must resolve by role with a non-empty, row-specific name.
 *
 * Backend: stubbed (pattern: aid-scholarship-row-fit.spec.ts). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { SCHOLARSHIP_ROW_NAMES } from '../src/app/aid-copy'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'aid-sch-names@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'

const COKE = 'Coca-Cola Scholars'
const ELKS = 'Elks Most Valuable Student'
const NAMES = [COKE, ELKS]

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600
const ACCESS_TOKEN = [
  b64url({ alg: 'HS256', typ: 'JWT' }),
  b64url({ sub: USER_ID, email: EMAIL, role: 'authenticated', aud: 'authenticated', exp }),
  'sig',
].join('.')

const user = {
  id: USER_ID,
  aud: 'authenticated',
  role: 'authenticated',
  email: EMAIL,
  app_metadata: { provider: 'email' },
  user_metadata: { name: 'Aid Tester' },
  identities: [],
  created_at: NOW,
}

const profile = {
  id: USER_ID,
  name: 'Aid Tester',
  email: EMAIL,
  role_hint: 'student',
  onboarded: true,
  created_at: NOW,
}

const membershipFor = (perms: Record<string, string>) => ({
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'owner',
  perms,
  created_at: NOW,
  profile,
  workspace: { id: WS_ID, name: 'Aid Names Test', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW },
})

const sch = (id: string, name: string) => ({
  id,
  workspace_id: WS_ID,
  name,
  amount: 20000,
  deadline: '2027-10-31',
  status: 'applying',
  url: 'https://example.org/scholarship',
  notes: '',
  created_by: USER_ID,
  created_at: NOW,
  updated_at: NOW,
})

const SCHOLARSHIPS = [
  sch('00000000-0000-4000-8000-0000000000b1', COKE),
  sch('00000000-0000-4000-8000-0000000000b2', ELKS),
]

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

async function stubBackend(page: Page, perms: Record<string, string>) {
  const membership = membershipFor(perms)
  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, {
        access_token: ACCESS_TOKEN,
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: exp,
        refresh_token: 'refresh-token',
        user,
      })
    if (url.includes('/user')) return json(route, user)
    return json(route, {})
  })

  await page.route('**/rest/v1/**', (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (req.method() === 'HEAD') return route.fulfill({ status: 200, headers: { 'content-range': '*/0' }, body: '' })
    if (req.method() === 'GET' && path.endsWith('/scholarships')) return json(route, SCHOLARSHIPS)
    if (req.method() === 'POST') return route.fulfill({ status: 201, body: '' })
    return json(route, one ? null : [], 200, { 'content-range': '*/0' })
  })

  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})
}

async function openAid(page: Page, width: number, perms: Record<string, string> = {}) {
  await page.setViewportSize({ width, height: 800 })
  await stubBackend(page, perms)
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/aid')
  for (const n of NAMES) await expect(page.locator('.sch-row').filter({ hasText: n })).toBeVisible()
}

const row = (page: Page, name: string) => page.locator('.sch-row').filter({ hasText: name })

for (const width of [320, 1280]) {
  test(`${width}px: each row's select, link and Delete is named for its own scholarship`, async ({ page }) => {
    await openAid(page, width)

    for (const n of NAMES) {
      // Done 1: the status select is named, and the name says it is the status.
      const status = page.getByRole('combobox', { name: SCHOLARSHIP_ROW_NAMES.status(n), exact: true })
      await expect(status).toHaveCount(1)
      await expect(row(page, n).locator('select')).toHaveAccessibleName(SCHOLARSHIP_ROW_NAMES.status(n))

      // Done 2 + 3: link and Delete carry the row's name; the link says new tab.
      const link = page.getByRole('link', { name: SCHOLARSHIP_ROW_NAMES.link(n), exact: true })
      await expect(link).toHaveCount(1)
      await expect(link).toHaveAttribute('target', '_blank')
      await expect(link).toHaveAttribute('rel', 'noreferrer noopener')
      await expect(row(page, n).locator('a[href]')).toHaveAccessibleName(SCHOLARSHIP_ROW_NAMES.link(n))

      const del = page.getByRole('button', { name: SCHOLARSHIP_ROW_NAMES.remove(n), exact: true })
      await expect(del).toHaveCount(1)
      await expect(row(page, n).getByRole('button', { name: SCHOLARSHIP_ROW_NAMES.remove(n) })).toHaveCount(1)
    }

    // The regex form from the plan also resolves to exactly one per row.
    await expect(page.getByRole('combobox', { name: /Coca-Cola Scholars/ })).toHaveCount(1)
    await expect(page.getByRole('link', { name: /Coca-Cola Scholars/ })).toHaveCount(1)

    // Done 2 + 4: no select or link in the list is nameless, none is still
    // the old shared name, and all names differ across rows.
    const names = await page.locator('.sch-row').evaluateAll((rows) =>
      rows.flatMap((r) =>
        Array.from(r.querySelectorAll('select, a[href], button')).map((el) => ({
          tag: el.tagName,
          label: (el.getAttribute('aria-label') ?? '').trim(),
          labelledby: el.getAttribute('aria-labelledby'),
          hasLabelEl: el instanceof HTMLSelectElement && el.labels!.length > 0,
        })),
      ),
    )
    for (const c of names) {
      expect(c.label || c.labelledby || c.hasLabelEl, `${c.tag} has a name`).toBeTruthy()
      expect(['Open link', 'Delete']).not.toContain(c.label)
    }
    const labels = names.map((c) => c.label)
    expect(new Set(labels).size, 'every control name is unique').toBe(labels.length)
  })
}

test('1280px: nothing visual changes — select stays 130px, Edit keeps its tooltip', async ({ page }) => {
  await openAid(page, 1280)
  const r = row(page, COKE)
  const box = await r.locator('select').boundingBox()
  expect(Math.round(box!.width)).toBe(130)
  await expect(r.getByRole('button', { name: `Edit ${COKE}` })).toHaveAttribute('data-tip', 'Edit details')
  // No visible text was added to the row: its text is the name, amount and date only.
  const text = (await r.locator('.sch-text').innerText()).replace(/\s+/g, ' ')
  expect(text).not.toContain(SCHOLARSHIP_ROW_NAMES.status(COKE))
  expect(text).not.toContain(SCHOLARSHIP_ROW_NAMES.link(COKE))
})

test('view-only finance: the select is still disabled, and still named', async ({ page }) => {
  await openAid(page, 1280, { finance: 'view' })
  const status = page.getByRole('combobox', { name: SCHOLARSHIP_ROW_NAMES.status(COKE), exact: true })
  await expect(status).toBeDisabled()
  await expect(page.getByRole('button', { name: SCHOLARSHIP_ROW_NAMES.remove(COKE) })).toHaveCount(0)
})
