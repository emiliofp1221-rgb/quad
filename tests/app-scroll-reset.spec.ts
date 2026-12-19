/**
 * #146: a new /app page opens at the top. AppShell resets window scroll when
 * the pathname changes (a PUSH/REPLACE), as MarketingLayout does.
 *
 * - done 1: Today scrolled down → Materials (a nav link) opens at scrollY 0,
 *   with its heading on the first screen.
 * - done 2: Materials scrolled down → a brag sheet "Start" opens the sheet at
 *   scrollY 0 with its title and "← Materials" link on screen; that link
 *   opens Materials at scrollY 0.
 * - done 5: Back (POP) is not forced to the top.
 * - done 4, 6: source checks: one scroll reset in src/app, in AppShell, keyed
 *   on the pathname only and skipped when the URL has a hash.
 * - done 3 (hash anchor) is the real-database #135 spec,
 *   essay-feedback-anchor.spec.ts, which must stay green.
 *
 * Pages are given extra bottom padding so every one of them can scroll,
 * whatever the stubbed data. Backend: stubbed (pattern:
 * vault-upload-keyboard.spec.ts). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BRAG_CONTROL_NAMES, bragSheetName } from '../src/app/materials-copy'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const SHEET_ID = '00000000-0000-4000-8000-0000000000b1'
const EMAIL = 'scroll-reset@quadtest.dev'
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
  user_metadata: { name: 'Scroll Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Scroll Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }
const membership = {
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'owner',
  perms: {},
  created_at: NOW,
  profile,
  workspace: { id: WS_ID, name: 'Scroll Workspace', owner_id: USER_ID, grad_year: 2027, home_state: 'CA', created_at: NOW },
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function signIn(page: Page) {
  let sheet: Record<string, unknown> | null = null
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
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (path.endsWith('/brag_sheets')) {
      if (req.method() === 'POST') {
        sheet = { id: SHEET_ID, created_at: NOW, updated_at: NOW, ...(req.postDataJSON() as object) }
        return json(route, one ? { id: SHEET_ID } : [{ id: SHEET_ID }], 201)
      }
      if (req.method() === 'GET') {
        const rows = sheet && req.url().includes(SHEET_ID) ? [sheet] : []
        return json(route, one ? rows[0] ?? null : rows)
      }
      return route.fulfill({ status: 204, body: '' })
    }
    return json(route, one ? null : [])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})
  // Every page can scroll, whatever the stubbed data.
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const s = document.createElement('style')
      s.textContent = 'body { padding-bottom: 3000px !important; }'
      document.head.appendChild(s)
    })
  })

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
}

async function scrollDown(page: Page, y = 900) {
  // Scroll inside the poll: the shell may still be mounting after sign-in,
  // and its first mount (a PUSH from /login) rightly resets to the top.
  await expect
    .poll(() =>
      page.evaluate((top) => {
        window.scrollTo({ top, behavior: 'instant' })
        return window.scrollY
      }, y),
    )
    .toBeGreaterThan(y - 10)
}

const scrollY = (page: Page) => page.evaluate(() => window.scrollY)
const materialsHeading = (page: Page) => page.getByRole('heading', { level: 1, name: 'Materials', exact: true })

/** The nav's Materials link, clicked as a person would (the nav rail may hold
    it off screen at 375 px, so the click is dispatched on the element). */
async function clickNavMaterials(page: Page) {
  await page.locator('a[href="/app/materials"]').first().dispatchEvent('click')
}

test.describe('at 375×740', () => {
  test.use({ viewport: { width: 375, height: 740 } })

  test('done 1: Today scrolled down → Materials opens at the top, heading on the first screen', async ({ page }) => {
    await signIn(page)
    await expect(page).toHaveURL(/\/app\/?$/)
    await expect(page.locator('a[href="/app/materials"]').first()).toBeAttached()
    await scrollDown(page)
    await clickNavMaterials(page)
    await expect(page).toHaveURL(/\/app\/materials$/)
    await expect(materialsHeading(page)).toBeVisible()
    expect(await scrollY(page)).toBe(0)
    await expect(materialsHeading(page)).toBeInViewport()
  })

  test('done 2: Materials scrolled → Start opens the brag sheet at the top; "← Materials" opens Materials at the top', async ({ page }) => {
    await signIn(page)
    await clickNavMaterials(page)
    await expect(materialsHeading(page)).toBeVisible()
    // A template card's Start button (#147 names it after its card).
  const startPrefix = BRAG_CONTROL_NAMES.start('').slice(0, -bragSheetName('').length)
  const start = page.getByRole('button', { name: new RegExp(`^${startPrefix}`) }).last()
    await start.evaluate((el) => el.scrollIntoView({ behavior: 'instant', block: 'end' }))
    await scrollDown(page, Math.max(900, await scrollY(page)))
    await start.dispatchEvent('click')
    await expect(page).toHaveURL(new RegExp(`/app/brag-sheets/${SHEET_ID}$`))
    // The URL changes before the sheet renders: wait for the sheet's own crumb.
    const crumb = page.locator('a.crumb[href="/app/materials"]')
    await expect(crumb).toBeAttached()
    await expect(page.getByRole('heading', { level: 1 })).not.toHaveText('Materials')
    expect(await scrollY(page)).toBe(0)
    await expect(page.getByRole('heading', { level: 1 })).toBeInViewport()
    await expect(crumb).toBeInViewport()

    await scrollDown(page)
    await crumb.dispatchEvent('click')
    await expect(materialsHeading(page)).toBeVisible()
    expect(await scrollY(page)).toBe(0)
  })

  test('done 5: Back is not forced to the top', async ({ page }) => {
    await signIn(page)
    await clickNavMaterials(page)
    await expect(materialsHeading(page)).toBeVisible()
    // Scroll Materials itself, so its history entry holds a position to
    // restore. Then go on to another page at a different position, and press
    // Back: the reset must not run on a POP, so Materials comes back where it
    // was, not at the top (and not at Schools' position either).
    await scrollDown(page, 600)
    const before = await scrollY(page)
    expect(before).toBeGreaterThan(0)
    await page.locator('a[href="/app/schools"]').first().dispatchEvent('click')
    await expect(page).toHaveURL(/\/app\/schools$/)
    await scrollDown(page, 1500)
    await page.goBack()
    await expect(page).toHaveURL(/\/app\/materials$/)
    await expect(materialsHeading(page)).toBeAttached()
    // The browser restores with a smooth scroll (html has scroll-behavior:
    // smooth), starting from Schools' position: wait until it settles near
    // Materials' own position, then check it holds for 500 ms, so a reset
    // that lands after the restore fails too.
    const near = (y: number) => Math.abs(y - before) < 50
    await expect.poll(async () => near(await scrollY(page)), { timeout: 3000 }).toBe(true)
    const samples = await page.evaluate(async () => {
      const ys: number[] = []
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 50))
        ys.push(window.scrollY)
      }
      return ys
    })
    expect(samples.every(near), `scrollY after Back: ${samples.join(', ')}`).toBe(true)
  })
})

test('done 4, 6: one scroll reset for /app, in AppShell, on the pathname only, skipped with a hash', () => {
  const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '../src/app')
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const hits = readdirSync(appDir, { recursive: true })
    .map(String)
    .filter((f) => /\.tsx?$/.test(f))
    .filter((f) => /scrollTo\(\s*(0|\{\s*top:\s*0)/.test(strip(readFileSync(resolve(appDir, f), 'utf8'))))
  expect(hits).toEqual(['AppShell.tsx'])

  const shell = strip(readFileSync(resolve(appDir, 'AppShell.tsx'), 'utf8'))
  const effect = shell.match(/useEffect\(\(\) => \{[^}]*window\.scrollTo\([^)]*\)[^}]*\},\s*\[([^\]]*)\]\)/)
  expect(effect, 'the reset effect').not.toBeNull()
  expect(effect![0]).toMatch(/location\.hash/)
  expect(effect![0]).toMatch(/'POP'/)
  expect(effect![1].trim()).toBe('location.pathname')
})
