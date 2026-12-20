/**
 * Aid & costs "Say where you live" lands on Settings > Workspace > Home state
 * (work item #95).
 *
 * Before the fix the link went to /app/settings with no tab, so Settings opened
 * on Profile, which never mentions a state, and the owner had to hunt for it.
 *
 * Backend: stubbed (pattern: aid-costs-phone.spec.ts). The workspace row lives
 * in the test, so a PATCH really changes what the next read returns.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { stickerCost } from '../src/lib/tuition'
import { fmtMoney } from '../src/lib/utils'
import { HOME_STATE_PROMPT } from '../src/app/aid-copy'
import { HOME_STATE_SETTINGS_PATH } from '../src/lib/settings-tabs'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'aid-home-state@quadtest.dev'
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
  user_metadata: { name: 'Aid Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Aid Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }

const school = (i: number, name: string, state: string, cost: number, costIn: number | null) => ({
  id: `00000000-0000-4000-8000-0000000000b${i}`,
  workspace_id: WS_ID,
  catalog_id: null,
  name,
  category: null,
  position: i,
  hidden_at: null,
  notes: null,
  created_at: NOW,
  state,
  cost,
  cost_in_state: costIn,
  residency: null,
  cost_basis: 'coa',
  app_fee: null,
  fee_waived: false,
  net_price: null,
})

// Two California publics with two rates each, as in the tester's report.
const SCHOOLS = [
  school(1, 'University of California, Los Angeles', 'CA', 68000, 38000),
  school(2, 'San Jose State University', 'CA', 52000, 33000),
]

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** Signs in an owner whose workspace has no home state. Returns the live workspace row. */
async function signIn(page: Page) {
  const workspace = { id: WS_ID, name: 'Aid Test Workspace', owner_id: USER_ID, grad_year: 2027, home_state: null as string | null, created_at: NOW }
  const membership = () => ({ workspace_id: WS_ID, user_id: USER_ID, role: 'owner', perms: {}, created_at: NOW, profile, workspace: { ...workspace } })

  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, { access_token: ACCESS_TOKEN, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user })
    if (url.includes('/user')) return json(route, user)
    return json(route, {})
  })
  await page.route('**/rest/v1/**', (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership() : [membership()])
    if (path.endsWith('/workspaces') && req.method() === 'PATCH') {
      Object.assign(workspace, req.postDataJSON())
      return route.fulfill({ status: 204, body: '' })
    }
    if (path.endsWith('/list_schools') && req.method() === 'GET') return json(route, one ? SCHOOLS[0] : SCHOOLS)
    if (path.endsWith('/list_schools') && req.method() === 'HEAD')
      return route.fulfill({ status: 200, headers: { 'content-range': `*/${SCHOOLS.length}` }, body: '' })
    return json(route, one ? null : [])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  return workspace
}

const tab = (page: Page, name: string) => page.getByRole('tab', { name })
const homeState = (page: Page) => page.getByRole('combobox', { name: 'Home state', exact: true })
// The StickerCost figure itself: since #178 the cell also holds its "Yearly cost"
// label, shown at phone widths.
const UCLA_COST_CELL = (page: Page) =>
  page.getByRole('row').filter({ hasText: SCHOOLS[0].name }).locator('td.u-tabular > span:not(.aid-cell-label)')

async function followPrompt(page: Page) {
  await page.goto('/app/aid')
  const link = page.getByRole('link', { name: HOME_STATE_PROMPT.link })
  await expect(link).toBeVisible()
  await link.click()
  await page.waitForURL(/\/app\/settings/)
}

// The tab-strip fit check moves with the page, so it can't see a page that
// opens scrolled sideways. Measure against the viewport too (review #634/#636).
async function expectPageNotShifted(page: Page) {
  const box = await page.evaluate(() => {
    const t = document.querySelector('[role="tab"][aria-selected="true"]')!.getBoundingClientRect()
    const s = document.activeElement!.getBoundingClientRect()
    return {
      scrollX: window.scrollX,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      tab: { left: t.left, right: t.right },
      field: { left: s.left, right: s.right },
      vw: window.innerWidth,
    }
  })
  expect(box.scrollX).toBe(0)
  expect(box.overflow).toBeLessThanOrEqual(0)
  expect(box.tab.left).toBeGreaterThanOrEqual(0)
  expect(box.tab.right).toBeLessThanOrEqual(box.vw)
  expect(box.field.left).toBeGreaterThanOrEqual(0)
  expect(box.field.right).toBeLessThanOrEqual(box.vw)
}

test.describe('at 320 px', () => {
  test.use({ viewport: { width: 320, height: 700 } })

  test('the prompt lands on Workspace with nothing cut off at the side', async ({ page }) => {
    await signIn(page)
    await followPrompt(page)
    await expect(tab(page, 'Workspace')).toHaveAttribute('aria-selected', 'true')
    await expect(homeState(page)).toBeFocused()
    await expectPageNotShifted(page)
  })
})

test.describe('at 375 px', () => {
  test.use({ viewport: { width: 375, height: 800 } })

  test('the prompt opens Settings on Workspace, with the tab in view and focus on Home state', async ({ page }) => {
    await signIn(page)
    await followPrompt(page)

    await expect(tab(page, 'Workspace')).toHaveAttribute('aria-selected', 'true')
    await expect(tab(page, 'Profile')).toHaveAttribute('aria-selected', 'false')
    await expect(homeState(page)).toBeVisible()
    await expect(homeState(page)).toBeFocused()
    // The hint is still read, as the description rather than folded into the name.
    await expect(homeState(page)).toHaveAccessibleDescription(/\S/)

    // The selected tab sits inside the tab strip's visible window, not cut off.
    const fit = await tab(page, 'Workspace').evaluate((el) => {
      const strip = el.closest('[role="tablist"]')!.getBoundingClientRect()
      const r = el.getBoundingClientRect()
      return { left: r.left - strip.left, right: strip.right - r.right }
    })
    expect(fit.left).toBeGreaterThanOrEqual(-1)
    expect(fit.right).toBeGreaterThanOrEqual(-1)

    await expectPageNotShifted(page)
  })

  test('setting the state there makes Aid & costs lead with the in-state cost', async ({ page }) => {
    const workspace = await signIn(page)
    await followPrompt(page)
    await homeState(page).selectOption('CA')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect.poll(() => workspace.home_state).toBe('CA')

    await page.goto('/app/aid')
    const leads = fmtMoney(stickerCost(SCHOOLS[0], 'CA')!.amount)
    expect(leads).toBe(fmtMoney(38000))
    await expect(UCLA_COST_CELL(page)).toHaveText(new RegExp(`^${leads.replace(/[$.]/g, '\\$&')}`))
    await expect(page.getByRole('link', { name: HOME_STATE_PROMPT.link })).toHaveCount(0)
  })
})

test.describe('other ways into Settings', () => {
  test('the prompt carries the Workspace deep link', async ({ page }) => {
    await signIn(page)
    await page.goto('/app/aid')
    const href = await page.getByRole('link', { name: HOME_STATE_PROMPT.link }).getAttribute('href')
    expect(href).toBe(HOME_STATE_SETTINGS_PATH)
  })

  test('no query lands on Profile', async ({ page }) => {
    await signIn(page)
    await page.goto('/app/settings')
    await expect(tab(page, 'Profile')).toHaveAttribute('aria-selected', 'true')
    await expect(homeState(page)).toHaveCount(0)
  })

  test('returning from Stripe (?billing=success) still lands on Billing', async ({ page }) => {
    await signIn(page)
    await page.goto('/app/settings?billing=success')
    await expect(tab(page, 'Billing')).toHaveAttribute('aria-selected', 'true')
  })

  test('an unknown tab falls back to Profile without an error', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await signIn(page)
    await page.goto('/app/settings?tab=nope')
    await expect(tab(page, 'Profile')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    expect(errors).toEqual([])
  })
})
