/**
 * The Schools "Sort" (reach / target / safety) menu fits on a phone (work item #61).
 *
 * The shared Menu right-aligns its popover to the trigger, and the definition
 * menu is at least 300px wide, so on a 375px phone it opened at about x=-136
 * and cut the Reach / Target / Safety explanations off mid-word.
 *
 * Backend: a stubbed fake that keeps the list in the test (pattern:
 * schools-add-refresh.spec.ts). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'schools-sort-fit@quadtest.dev'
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
const menu = (page: Page) => page.locator('.menu:has(.menu-item-def)')

async function openSortMenu(page: Page) {
  await chip(page).click()
  await expect(menu(page)).toBeVisible()
  // Let the open animation (and any repositioning) settle before measuring.
  await page.waitForTimeout(300)
}

type Box = { x: number; y: number; width: number; height: number }
const box = async (page: Page, sel: string, i = 0): Promise<Box> => {
  const b = await page.locator(sel).nth(i).boundingBox()
  expect(b, `${sel} #${i} has a box`).not.toBeNull()
  return b as Box
}

for (const vp of [
  { width: 375, height: 812 },
  { width: 320, height: 640 },
]) {
  test(`${vp.width}x${vp.height}: the Sort menu opens inside the viewport`, async ({ page }) => {
    await page.setViewportSize(vp)
    await openSchools(page)
    await openSortMenu(page)

    const m = await box(page, '.menu:has(.menu-item-def)')
    expect(m.x).toBeGreaterThanOrEqual(0)
    expect(m.x + m.width).toBeLessThanOrEqual(vp.width)
  })
}

test('375x812: every label and explanation is fully on screen and unclipped', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await openSchools(page)
  await openSortMenu(page)

  const m = await box(page, '.menu:has(.menu-item-def)')
  const defs = page.locator('.menu-item-def')
  await expect(defs).toHaveCount(3)
  for (let i = 0; i < 3; i++) {
    for (const part of ['.menu-item-def strong', '.menu-item-def .def-blurb']) {
      const b = await box(page, part, i)
      expect(b.x, `${part} #${i} left`).toBeGreaterThanOrEqual(Math.max(0, m.x))
      expect(b.x + b.width, `${part} #${i} right`).toBeLessThanOrEqual(Math.min(375, m.x + m.width))
      // Not cut inside its own box either (the text wraps rather than overflows).
      const overflow = await page
        .locator(part)
        .nth(i)
        .evaluate((el) => el.scrollWidth - el.clientWidth)
      expect(overflow, `${part} #${i} horizontal overflow`).toBeLessThanOrEqual(0)
    }
    // The blurb has real text in it (copy comes from CATEGORY_BLURBS; not asserted literally).
    expect(((await page.locator('.menu-item-def .def-blurb').nth(i).textContent()) ?? '').length).toBeGreaterThan(20)
  }
})

test('1280x800: the Sort menu opens below the chip, right edges aligned, as before', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await openSchools(page)
  await openSortMenu(page)

  const c = await chip(page).boundingBox()
  const m = await box(page, '.menu:has(.menu-item-def)')
  expect(c).not.toBeNull()
  // Main's placement: right: 0 on the chip's wrapper, top: 100% + 6px.
  expect(Math.abs(m.x + m.width - (c!.x + c!.width))).toBeLessThanOrEqual(1)
  expect(Math.abs(m.y - (c!.y + c!.height + 6))).toBeLessThanOrEqual(1)
  // The menu's own transform translate is not used on desktop.
  expect(await menu(page).evaluate((el) => (el as HTMLElement).style.translate)).toBe('')
})

test('375x812: picking Reach, Target, Safety and Clear still sets the category and closes the menu', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const fake = await openSchools(page)

  const picks: Array<[number, string | null]> = [
    [0, 'reach'],
    [1, 'target'],
    [2, 'safety'],
  ]
  for (const [i, want] of picks) {
    await openSortMenu(page)
    await page.locator('.menu-item-def').nth(i).click()
    await expect(menu(page)).toHaveCount(0)
    await expect.poll(() => fake.schools[0].category).toBe(want)
    await expect(chip(page)).toHaveClass(new RegExp(`chip-${want}`))
  }

  await openSortMenu(page)
  await page.locator('.menu .menu-item:not(.menu-item-def)').click()
  await expect(menu(page)).toHaveCount(0)
  await expect.poll(() => fake.schools[0].category).toBeNull()
  await expect(chip(page)).toHaveClass(/chip-outline/)
})

/* The fix lives in the shared Menu, so the AppShell menus (on every /app page)
   must also stay on screen at 375px and must not move at 1280px. */
for (const vp of [
  { width: 375, height: 812 },
  { width: 1280, height: 800 },
]) {
  for (const name of ['Switch workspace', 'Account']) {
    test(`${vp.width}x${vp.height}: the "${name}" menu is inside the viewport${vp.width > 1000 ? ' and not moved' : ''}`, async ({
      page,
    }) => {
      await page.setViewportSize(vp)
      await openSchools(page)
      const trigger = page.getByRole('button', { name, exact: true })
      await trigger.click()
      const open = trigger.locator('xpath=..').locator('> .menu')
      await expect(open).toBeVisible()
      await page.waitForTimeout(300)
      const m = (await open.boundingBox()) as Box
      expect(m.x).toBeGreaterThanOrEqual(0)
      expect(m.x + m.width).toBeLessThanOrEqual(vp.width)
      if (vp.width > 1000) {
        expect(await open.evaluate((el) => (el as HTMLElement).style.translate)).toBe('')
      }
    })
  }
}

/* #65: the Reach / Target / Safety explanations reach 4.5:1 (WCAG 1.4.3, 12px text)
   on the white menu and on a hovered item (--paper-deep). axe isn't a dependency of
   Quad, so this computes the same WCAG ratio from the browser's computed colours
   (pattern: auth-onboarding-a11y.spec.ts). */
async function contrast(page: Page, sel: string, i: number): Promise<number> {
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'))
  return page
    .locator(sel)
    .nth(i)
    .evaluate((node) => {
      const parse = (c: string) => {
        const m = c.match(/rgba?\(([^)]+)\)/)
        if (!m) throw new Error(`unparsed colour ${c}`)
        const [r, g, b, a = '1'] = m[1].split(/[,\s/]+/).filter(Boolean)
        return { r: +r, g: +g, b: +b, a: +a }
      }
      let bg = { r: 255, g: 255, b: 255, a: 1 }
      for (let n: Element | null = node; n; n = n.parentElement) {
        const c = parse(getComputedStyle(n).backgroundColor)
        if (c.a > 0) {
          bg = c
          break
        }
      }
      const fg = parse(getComputedStyle(node).color)
      let alpha = fg.a
      for (let n: Element | null = node; n; n = n.parentElement) alpha *= +getComputedStyle(n).opacity
      const mix = (f: number, b: number) => f * alpha + b * (1 - alpha)
      const lum = (r: number, g: number, b: number) => {
        const ch = (v: number) => {
          const s = v / 255
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
        }
        return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)
      }
      const L1 = lum(mix(fg.r, bg.r), mix(fg.g, bg.g), mix(fg.b, bg.b))
      const L2 = lum(bg.r, bg.g, bg.b)
      return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05)
    })
}

/** The computed rgb() of a CSS token, resolved by the browser the same way a rule would. */
const tokenColour = (page: Page, token: string) =>
  page.evaluate((token) => {
    const probe = document.createElement('span')
    probe.style.color = `var(${token})`
    document.body.appendChild(probe)
    const c = getComputedStyle(probe).color
    probe.remove()
    return c
  }, token)

const BLURB = '.menu-item-def .def-blurb'

test('375x812: every Reach / Target / Safety explanation is at least 4.5:1 on the open menu', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await openSchools(page)
  await openSortMenu(page)
  // Park the pointer outside the menu so no item is hovered.
  await page.mouse.move(1, 1)
  await expect(page.locator(BLURB)).toHaveCount(3)
  for (let i = 0; i < 3; i++) {
    expect(await contrast(page, BLURB, i), `blurb #${i} at rest`).toBeGreaterThanOrEqual(4.5)
  }
})

test('375x812: each explanation stays at least 4.5:1 while its item is hovered', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await openSchools(page)
  await openSortMenu(page)
  const hoverBg = await tokenColour(page, '--paper-deep')
  for (let i = 0; i < 3; i++) {
    await page.locator('.menu-item-def').nth(i).hover()
    // The hover background is really behind the text, so the ratio is the hovered one.
    await expect(page.locator('.menu-item-def').nth(i)).toHaveCSS('background-color', hoverBg)
    expect(await contrast(page, BLURB, i), `blurb #${i} hovered`).toBeGreaterThanOrEqual(4.5)
  }
})

test('375x812: the explanations use --ink-2; size, weight, line height and the --ink name are unchanged', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await openSchools(page)
  await openSortMenu(page)
  const ink2 = await tokenColour(page, '--ink-2')
  const ink = await tokenColour(page, '--ink')
  for (let i = 0; i < 3; i++) {
    const blurb = page.locator(BLURB).nth(i)
    await expect(blurb).toHaveCSS('color', ink2)
    await expect(blurb).toHaveCSS('font-size', '12px')
    await expect(blurb).toHaveCSS('font-weight', '400')
    await expect(blurb).toHaveCSS('line-height', `${12 * 1.45}px`)
    await expect(page.locator('.menu-item-def strong').nth(i)).toHaveCSS('color', ink)
  }
})
