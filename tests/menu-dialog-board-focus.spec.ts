/**
 * Focus never drops to <body> after a Menu item opens a Dialog, or after a
 * school is sorted on the Schools Categories board (work item #67, WCAG 2.4.3).
 *
 * 1. Dialog remembered its opener during its first render. For a Dialog opened
 *    from a Menu item that opener is the item, which unmounts with the menu, so
 *    closing the Dialog left focus on <body>. It now returns to the menu's
 *    trigger.
 * 2. On the Categories board only "To sort" cards carry the Sort chip. Picking
 *    a category moves the card into a link-only column and the chip unmounts.
 *    Focus now goes to the next "To sort" chip, or to the moved card's link
 *    when it was the last one.
 *
 * Backend: the stubbed fake from menu-keyboard.spec.ts. No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'menu-dialog-focus@quadtest.dev'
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
  user_metadata: { name: 'Focus Tester' },
  identities: [],
  created_at: NOW,
}

const profile = {
  id: USER_ID,
  name: 'Focus Tester',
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
  workspace: { id: WS_ID, name: 'Focus Test Workspace', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW },
}

const NAMES = ['Quadtest Alder College', 'Quadtest Birch College', 'Quadtest Cedar College']

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

interface Fake {
  schools: Record<string, unknown>[]
}

async function stubBackend(page: Page, count: number): Promise<Fake> {
  const fake: Fake = {
    schools: NAMES.slice(0, count).map((name, i) => ({
      id: `ls-${i + 1}`,
      workspace_id: WS_ID,
      catalog_id: null,
      name,
      category: null,
      position: i,
      hidden_at: null,
      created_at: NOW,
    })),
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

async function openSchools(page: Page, count = 1) {
  const fake = await stubBackend(page, count)
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/schools')
  await expect(page.locator('.ledger-row')).toHaveCount(count)
  return fake
}

const isFocused = (loc: ReturnType<Page['locator']>) => loc.evaluate((el) => el === document.activeElement)
const activeTag = (page: Page) => page.evaluate(() => document.activeElement?.tagName ?? null)

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 900 })
})

/* ---------------- 1. Menu item → Dialog → close ---------------- */

async function openJoinByKeyboard(page: Page) {
  const t = page.getByRole('button', { name: 'Switch workspace', exact: true })
  await t.focus()
  await page.keyboard.press('Enter')
  const open = t.locator('xpath=..').locator('> .menu')
  await expect(open).toBeVisible()
  // Tab to the item (the workspace row comes first, then Join workspace).
  const join = open.getByRole('button', { name: /Join workspace/ })
  for (let i = 0; i < 5 && !(await isFocused(join)); i++) await page.keyboard.press('Tab')
  expect(await isFocused(join)).toBe(true)
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(open).toHaveCount(0)
  // #64 done 4: the Menu never pulls focus out of the open Dialog.
  await page.waitForTimeout(150)
  expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true)
  return { t, dialog }
}

test('Join workspace from the menu, closed with Escape: focus returns to the workspace trigger', async ({ page }) => {
  await openSchools(page)
  const { t, dialog } = await openJoinByKeyboard(page)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => isFocused(t)).toBe(true)
  expect(await activeTag(page)).not.toBe('BODY')
})

test('Join workspace from the menu, closed with the Close button: focus returns to the workspace trigger', async ({
  page,
}) => {
  await openSchools(page)
  const { t, dialog } = await openJoinByKeyboard(page)
  await dialog.getByRole('button', { name: 'Close', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => isFocused(t)).toBe(true)
})

test('a Dialog closing while focus is already outside it leaves focus where it is', async ({ page }) => {
  await openSchools(page)
  const { t, dialog } = await openJoinByKeyboard(page)
  // Something (the user or the app) put focus elsewhere on the page.
  const elsewhere = page.getByRole('button', { name: 'Account', exact: true })
  await elsewhere.focus()
  // Close it the way the app would, without moving focus back into it.
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
  await expect(dialog).toHaveCount(0)
  await page.waitForTimeout(150)
  expect(await isFocused(elsewhere)).toBe(true)
  expect(await isFocused(t)).toBe(false)
})

/* ---------------- 2. Categories board ---------------- */

async function openBoard(page: Page, count: number) {
  const fake = await openSchools(page, count)
  await page.getByRole('button', { name: 'Categories', exact: true }).click()
  await expect(page.locator('.cat-board')).toBeVisible()
  return fake
}

/** The Sort chip on a "To sort" card, by school name. */
const sortChip = (page: Page, name: string) =>
  page.locator('.cat-board .cat-card', { has: page.getByRole('link', { name }) }).locator('button.chip')
const sortMenu = (page: Page) => page.locator('.menu:has(.menu-item-def)')

/** Enter on the chip, Tab, Enter: picks Reach, the first item. */
async function sortToReach(page: Page, fake: Fake, name: string) {
  const chip = sortChip(page, name)
  await chip.focus()
  await page.keyboard.press('Enter')
  await expect(sortMenu(page)).toBeVisible()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(sortMenu(page)).toHaveCount(0)
  await expect.poll(() => fake.schools.find((s) => s.name === name)?.category).toBe('reach')
}

test('board: sorting a middle "To sort" school moves focus to the chip now in its place', async ({ page }) => {
  const fake = await openBoard(page, 3)
  await sortToReach(page, fake, NAMES[1])
  await expect.poll(() => isFocused(sortChip(page, NAMES[2]))).toBe(true)
  expect(await activeTag(page)).not.toBe('BODY')
})

test('board: sorting the last "To sort" school in the column moves focus to the previous chip', async ({ page }) => {
  const fake = await openBoard(page, 3)
  await sortToReach(page, fake, NAMES[2])
  await expect.poll(() => isFocused(sortChip(page, NAMES[1]))).toBe(true)
})

test('board: sorting every school by keyboard never drops focus, and the last one lands on its new card', async ({
  page,
}) => {
  const fake = await openBoard(page, 3)
  // Start at the top and keep pressing Enter, Tab, Enter on whatever has focus.
  await sortChip(page, NAMES[0]).focus()
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Enter')
    await expect(sortMenu(page)).toBeVisible()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await expect(sortMenu(page)).toHaveCount(0)
    await expect.poll(() => fake.schools.filter((s) => s.category === 'reach').length).toBe(i + 1)
    await expect.poll(() => activeTag(page)).not.toBe('BODY')
  }
  expect(fake.schools.every((s) => s.category === 'reach')).toBe(true)
  // The To sort column is gone; focus is on the last-sorted school's card in Reach.
  await expect(page.locator('.cat-board button.chip')).toHaveCount(0)
  const last = page.locator('.cat-board a.cat-card', { hasText: NAMES[2] })
  await expect.poll(() => isFocused(last)).toBe(true)
})

test('board: sorting the only "To sort" school moves focus to its card in the Reach column', async ({ page }) => {
  const fake = await openBoard(page, 1)
  await sortToReach(page, fake, NAMES[0])
  const card = page.locator('.cat-board a.cat-card', { hasText: NAMES[0] })
  await expect(card).toBeVisible()
  await expect.poll(() => isFocused(card)).toBe(true)
})

test('board, mouse: clicking a category moves focus to the next chip without a keyboard focus ring', async ({
  page,
}) => {
  const fake = await openBoard(page, 2)
  await sortChip(page, NAMES[0]).click()
  await expect(sortMenu(page)).toBeVisible()
  await sortMenu(page).locator('.menu-item-def').first().click()
  await expect.poll(() => fake.schools[0].category).toBe('reach')
  const next = sortChip(page, NAMES[1])
  await expect.poll(() => isFocused(next)).toBe(true)
  expect(await next.evaluate((el) => el.matches(':focus-visible'))).toBe(false)
})
