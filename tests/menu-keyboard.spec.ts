/**
 * The shared Menu works from the keyboard (work item #64).
 *
 * Every Menu trigger says whether it is open (aria-expanded). Escape closes
 * an open menu and puts focus back on its trigger. Choosing an item with the
 * keyboard puts focus back on the trigger instead of dropping it to <body>,
 * unless the item deliberately moved focus (a Dialog) or navigated away.
 * Mouse behaviour (click outside closes) is unchanged.
 *
 * Backend: the stubbed fake from schools-sort-menu-fit.spec.ts. No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'menu-keyboard@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'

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
  user_metadata: { name: 'Sort Tester' },
  identities: [],
  created_at: NOW,
}

const profile = {
  id: USER_ID,
  name: 'Sort Tester',
  email: EMAIL,
  role_hint: 'student',
  onboarded: true,
  created_at: NOW,
}

const membership = {
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'owner',
  perms: {},
  created_at: NOW,
  profile,
  workspace: { id: WS_ID, name: 'Sort Test Workspace', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW },
}

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

interface Fake {
  schools: Record<string, unknown>[]
}

async function stubBackend(page: Page): Promise<Fake> {
  const fake: Fake = {
    schools: [
      {
        id: 'ls-1',
        workspace_id: WS_ID,
        catalog_id: null,
        name: 'Quadtest Hill College',
        category: null,
        position: 0,
        hidden_at: null,
        created_at: NOW,
      },
    ],
  }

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

  await page.route('**/rest/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const method = req.method()
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    const path = url.pathname

    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (path.endsWith('/schools_catalog')) return json(route, [])

    if (path.endsWith('/list_schools')) {
      if (method === 'HEAD')
        return route.fulfill({ status: 200, headers: { 'content-range': `*/${fake.schools.length}` }, body: '' })
      if (method === 'PATCH') {
        const id = (url.searchParams.get('id') ?? '').replace(/^eq\./, '')
        const body = req.postDataJSON() as Record<string, unknown>
        const hit = fake.schools.filter((s) => s.id === id)
        hit.forEach((s) => Object.assign(s, body))
        return json(route, hit.map((s) => ({ id: s.id })))
      }
      if (method === 'GET') {
        const list = fake.schools.map((s) => ({ ...s }))
        return json(route, one ? (list[0] ?? null) : list, 200, { 'content-range': `0-${list.length - 1}/*` })
      }
    }

    if (method === 'POST') return route.fulfill({ status: 201, body: '' })
    return json(route, one ? null : [])
  })

  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})
  return fake
}

async function openSchools(page: Page) {
  const fake = await stubBackend(page)
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/schools')
  await expect(page.locator('.ledger-row')).toHaveCount(1)
  return fake
}


const chip = (page: Page) => page.locator('.ledger-row').first().locator('button.chip')
const sortMenu = (page: Page) => page.locator('.menu:has(.menu-item-def)')
const isFocused = (page: Page, loc: ReturnType<Page['locator']>) =>
  loc.evaluate((el) => el === document.activeElement)
const activeTag = (page: Page) => page.evaluate(() => document.activeElement?.tagName ?? null)

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
})

test('Sort chip: aria-expanded is false closed, true open; Escape closes and focuses the chip', async ({ page }) => {
  await openSchools(page)
  const c = chip(page)
  await expect(c).toHaveAttribute('aria-expanded', 'false')

  await c.focus()
  await page.keyboard.press('Enter')
  await expect(sortMenu(page)).toBeVisible()
  await expect(c).toHaveAttribute('aria-expanded', 'true')

  // Move focus into the menu first, so Escape has to bring it back.
  await page.keyboard.press('Tab')
  await expect.poll(() => sortMenu(page).evaluate((m) => m.contains(document.activeElement))).toBe(true)

  await page.keyboard.press('Escape')
  await expect(sortMenu(page)).toHaveCount(0)
  await expect.poll(() => isFocused(page, c)).toBe(true)
  await expect(c).toHaveAttribute('aria-expanded', 'false')
})

test('Sort chip: Escape straight after opening leaves focus on the chip', async ({ page }) => {
  await openSchools(page)
  const c = chip(page)
  await c.focus()
  await page.keyboard.press('Enter')
  await expect(sortMenu(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sortMenu(page)).toHaveCount(0)
  await expect.poll(() => isFocused(page, c)).toBe(true)
})

test('Sort chip: Enter, Tab, Enter on Reach sets the category and focus returns to the chip', async ({ page }) => {
  const fake = await openSchools(page)
  const c = chip(page)
  await c.focus()
  await page.keyboard.press('Enter')
  await expect(sortMenu(page)).toBeVisible()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(sortMenu(page)).toHaveCount(0)
  await expect.poll(() => fake.schools[0].category).toBe('reach')
  await expect.poll(() => isFocused(page, c)).toBe(true)
  expect(await activeTag(page)).not.toBe('BODY')

  // And again: the next re-categorisation starts from the chip, not the page top.
  await page.keyboard.press('Enter')
  await expect(sortMenu(page)).toBeVisible()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect.poll(() => fake.schools[0].category).toBe('target')
  await expect.poll(() => isFocused(page, c)).toBe(true)
})

test('Escape with no menu open changes nothing', async ({ page }) => {
  await openSchools(page)
  const c = chip(page)
  await c.focus()
  await page.keyboard.press('Escape')
  await expect(sortMenu(page)).toHaveCount(0)
  await expect.poll(() => isFocused(page, c)).toBe(true)
  await expect(c).toHaveAttribute('aria-expanded', 'false')
})

for (const name of ['Switch workspace', 'Account']) {
  test(`"${name}" trigger: aria-expanded tracks open, Escape closes and refocuses it`, async ({ page }) => {
    await openSchools(page)
    const t = page.getByRole('button', { name, exact: true })
    const open = t.locator('xpath=..').locator('> .menu')
    await expect(t).toHaveAttribute('aria-expanded', 'false')
    await t.focus()
    await page.keyboard.press('Enter')
    await expect(open).toBeVisible()
    await expect(t).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Escape')
    await expect(open).toHaveCount(0)
    await expect(t).toHaveAttribute('aria-expanded', 'false')
    await expect.poll(() => isFocused(page, t)).toBe(true)
  })
}

test('an item that opens a Dialog keeps focus in the Dialog (Join workspace)', async ({ page }) => {
  await openSchools(page)
  const t = page.getByRole('button', { name: 'Switch workspace', exact: true })
  await t.focus()
  await page.keyboard.press('Enter')
  const open = t.locator('xpath=..').locator('> .menu')
  await expect(open).toBeVisible()
  await open.getByRole('button', { name: /Join workspace/ }).focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(open).toHaveCount(0)
  // Give any late refocus a chance to happen before checking.
  await page.waitForTimeout(200)
  expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true)

  // Escape now closes the Dialog only; there is no menu left to swallow it.
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('an item that navigates away does not pull focus back to the trigger (Account > Settings)', async ({ page }) => {
  await openSchools(page)
  const t = page.getByRole('button', { name: 'Account', exact: true })
  await t.focus()
  await page.keyboard.press('Enter')
  const open = t.locator('xpath=..').locator('> .menu')
  await expect(open).toBeVisible()
  await open.getByRole('link', { name: /Settings/ }).focus()
  await page.keyboard.press('Enter')
  await page.waitForURL(/\/app\/settings/)
  await expect(open).toHaveCount(0)
  await page.waitForTimeout(200)
  expect(await isFocused(page, t)).toBe(false)
})

test('mouse: clicking outside still closes the menu and does not move focus to the trigger', async ({ page }) => {
  await openSchools(page)
  const c = chip(page)
  await c.click()
  await expect(sortMenu(page)).toBeVisible()
  await expect(c).toHaveAttribute('aria-expanded', 'true')
  await page.mouse.click(360, 790)
  await expect(sortMenu(page)).toHaveCount(0)
  await page.waitForTimeout(200)
  expect(await isFocused(page, c)).toBe(false)

  // Even when focus was on an item inside the menu: a click outside is the
  // user moving on, so focus is not pulled back to the chip.
  await c.click()
  await expect(sortMenu(page)).toBeVisible()
  await sortMenu(page).locator('.menu-item-def').first().focus()
  // Not even a passing focus on the chip (a screen reader would announce it).
  await c.evaluate((el) => {
    ;(window as unknown as { chipFocus: number }).chipFocus = 0
    el.addEventListener('focus', () => (window as unknown as { chipFocus: number }).chipFocus++)
  })
  await page.mouse.click(360, 790)
  await expect(sortMenu(page)).toHaveCount(0)
  await page.waitForTimeout(200)
  expect(await isFocused(page, c)).toBe(false)
  expect(await page.evaluate(() => (window as unknown as { chipFocus: number }).chipFocus)).toBe(0)
})
