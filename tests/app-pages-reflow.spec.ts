/**
 * Signed-in pages don't scroll sideways at 375 and 320 px (work item #80).
 *
 * The School page was 24px wider than a 375px screen. The source was the
 * CSS-only tooltip on the "Remove school" button: `[data-tip]::after` is
 * centred on its button and stayed in the layout while invisible (opacity 0).
 * That button ends the page head, so half of its 108px tooltip hung past the
 * screen's right edge. The tooltip now exists only while it shows
 * (`content: none` at rest, in src/styles/ui.css).
 *
 * The masthead is shared by every /app page, so the same check runs on the
 * other pages it heads, and the rail is checked to still scroll inside itself.
 *
 * Backend: stubbed (pattern: school-req-actions.spec.ts). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { isUCSchool } from '../src/lib/uc-facts'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const SCHOOL_ID = '00000000-0000-4000-8000-0000000000b1'
const EMAIL = 'app-pages-reflow@quadtest.dev'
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
  user_metadata: { name: 'Reflow Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Reflow Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }
const membership = {
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'owner',
  perms: {},
  created_at: NOW,
  profile,
  workspace: { id: WS_ID, name: 'Reflow Test Workspace', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW },
}

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

const REGULAR = 'Quadtest Hill College'
const UC = 'UC Berkeley'

async function signIn(page: Page, schoolName = REGULAR) {
  const school = {
    id: SCHOOL_ID,
    workspace_id: WS_ID,
    catalog_id: null,
    name: schoolName,
    category: null,
    position: 0,
    hidden_at: null,
    notes: null,
    created_at: NOW,
  }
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
    if (path.endsWith('/list_schools')) {
      if (req.method() === 'HEAD') return route.fulfill({ status: 200, headers: { 'content-range': '*/1' }, body: '' })
      return json(route, one ? school : [school], 200, { 'content-range': '0-0/1' })
    }
    if (req.method() === 'HEAD') return route.fulfill({ status: 200, headers: { 'content-range': '*/0' }, body: '' })
    if (req.method() === 'POST') return route.fulfill({ status: 201, body: '' })
    return json(route, one ? null : [], 200, { 'content-range': '*/0' })
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
}

async function open(page: Page, path: string) {
  if (new URL(page.url()).pathname !== path) await page.goto(path)
  await expect(page.getByRole('button', { name: 'Account' })).toBeVisible()
  await expect(page.locator('.page, .psheet').first()).toBeVisible()
  // Let fonts, data and the rail's fades settle before measuring.
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(1500)
}

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

const removeSchool = (page: Page) => page.getByRole('button', { name: 'Remove school' })

const PHONES = [
  { width: 375, height: 812 },
  { width: 320, height: 640 },
]

test('the UC fixture really is a UC campus', () => {
  expect(isUCSchool({ name: UC })).toBe(true)
  expect(isUCSchool({ name: REGULAR })).toBe(false)
})

for (const vp of PHONES) {
  for (const name of [REGULAR, UC]) {
    test(`${vp.width}x${vp.height} School page (${name}): no sideways scroll`, async ({ page }) => {
      await page.setViewportSize(vp)
      await signIn(page, name)
      await open(page, `/app/schools/${SCHOOL_ID}`)
      await expect(removeSchool(page)).toBeVisible()
      expect(await overflow(page), 'scrollWidth - innerWidth').toBeLessThanOrEqual(0)
    })
  }

  test(`${vp.width}x${vp.height} School page: the Remove school tooltip has no box at rest, and still shows on hover and focus`, async ({
    page,
  }) => {
    await page.setViewportSize(vp)
    await signIn(page)
    await open(page, `/app/schools/${SCHOOL_ID}`)
    const btn = removeSchool(page)
    const tip = () =>
      btn.evaluate((el) => {
        const s = getComputedStyle(el, '::after')
        return { content: s.content, opacity: s.opacity }
      })
    expect((await tip()).content, 'no tooltip box at rest').toBe('none')

    // Still delayed: not yet visible just after the pointer arrives.
    await btn.hover()
    await page.waitForTimeout(100)
    expect((await tip()).content).toBe(`"${await btn.getAttribute('data-tip')}"`)
    expect(Number((await tip()).opacity), 'still waiting out the delay').toBeLessThan(0.5)
    await page.waitForTimeout(700) // the 350ms delay plus the fade
    expect(await tip()).toEqual({ content: `"${await btn.getAttribute('data-tip')}"`, opacity: '1' })

    // Gone again when the pointer leaves, so the page is its own width.
    await page.mouse.move(5, vp.height - 5)
    await expect.poll(async () => (await tip()).content).toBe('none')
    expect(await overflow(page)).toBeLessThanOrEqual(0)

    // Keyboard focus shows it too.
    await page.keyboard.press('Tab') // keyboard modality, so focus is :focus-visible
    await btn.focus()
    await expect(btn).toBeFocused()
    expect(await btn.evaluate((el) => el.matches(':focus-visible'))).toBe(true)
    await page.waitForTimeout(700)
    expect(await tip()).toEqual({ content: `"${await btn.getAttribute('data-tip')}"`, opacity: '1' })
  })

  for (const path of ['/app', '/app/schools', '/app/essays', '/app/settings']) {
    test(`${vp.width}x${vp.height} ${path}: no sideways scroll`, async ({ page }) => {
      await page.setViewportSize(vp)
      await signIn(page)
      await open(page, path)
      expect(await overflow(page), 'scrollWidth - innerWidth').toBeLessThanOrEqual(0)
    })
  }
}

test('320x640 School page: the rail still scrolls inside itself to Settings, fades on the side with more', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await signIn(page)
  await open(page, `/app/schools/${SCHOOL_ID}`)
  const rail = page.locator('.mast-rail')
  const dims = await rail.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
  expect(dims.scroll, 'rail has more than fits').toBeGreaterThan(dims.client)
  await expect(rail).toHaveClass(/fade-end/)
  await expect(rail).not.toHaveClass(/fade-start/)

  await rail.evaluate((el) => el.scrollTo({ left: el.scrollWidth }))
  await expect(rail).toHaveClass(/fade-start/)
  await expect(rail).not.toHaveClass(/fade-end/)
  const settings = rail.getByRole('link', { name: 'Settings' })
  const b = await settings.boundingBox()
  expect(b).not.toBeNull()
  expect(b!.x).toBeGreaterThanOrEqual(0)
  expect(b!.x + b!.width).toBeLessThanOrEqual(320)
  expect(await overflow(page)).toBeLessThanOrEqual(0)
})

test('1280x800 School page: masthead rail spacing and the Remove button are as before', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await signIn(page)
  await open(page, `/app/schools/${SCHOOL_ID}`)
  const rail = page.locator('.mast-rail')
  await expect(rail).toHaveCSS('padding-left', '32px')
  await expect(rail).toHaveCSS('padding-right', '32px')
  await expect(rail).toHaveCSS('column-gap', '22px')
  expect(await overflow(page)).toBeLessThanOrEqual(0)
  // The tooltip, once shown, sits where it always did: centred above its button.
  const btn = removeSchool(page)
  await btn.hover()
  await page.waitForTimeout(700)
  const t = await btn.evaluate((el) => {
    const s = getComputedStyle(el, '::after')
    return { position: s.position, left: s.left, width: s.width, x: new DOMMatrix(s.transform).m41, opacity: s.opacity, bottom: s.bottom }
  })
  expect(t.opacity).toBe('1')
  // With anchor positioning (#84) the tooltip is a fixed box in position-area,
  // whose computed `left` isn't its place on screen: tooltip-edge.spec.ts
  // measures its centring from the pixels. Without it, the centred base rule.
  if (t.position !== 'fixed') {
    expect(t.left).toBe(`${(await btn.boundingBox())!.width / 2}px`)
    expect(t.x).toBeCloseTo(-parseFloat(t.width) / 2, 0)
  }
})

// Between phone and desktop, at rest.
for (const width of [901, 1024]) {
  test(`${width}x800 School page: no sideways scroll`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await signIn(page)
    await open(page, `/app/schools/${SCHOOL_ID}`)
    expect(await overflow(page)).toBeLessThanOrEqual(0)
  })
}
