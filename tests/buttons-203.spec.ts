/**
 * Work item #203, slice 1 of the revamp: buttons follow the design rules
 * (docs/quad/design-rules.md, C1, P1 to P4) in the app, and the public website
 * keeps the look it had.
 *
 * Sizes are written out here on purpose: they are the rule, so a changed token
 * must fail. Colours are compared with the token they should come from.
 *
 * Real buttons are measured where a stubbed page has one. Sizes that only show
 * on screens a stub can't open (the essay toolbar) are measured on a probe with
 * the same classes, added to the running page.
 *
 * Backend: stubbed. No database.
 */
import { test, expect, type Locator, type Page, type Route } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { BRAG_CONTROL_NAMES } from '../src/app/materials-copy'
import { BUILTIN_BRAG_TEMPLATES } from '../src/lib/bragsheets'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const NOW = '2026-09-01T14:00:00.000Z'
const ME = '11111111-1111-4111-8111-111111111111'
const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'

async function signIn(page: Page, role: 'owner' | 'advisor') {
  const user = {
    id: ME, aud: 'authenticated', role: 'authenticated', email: 'buttons@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = {
    id: ME, name: 'Dana Rivera', email: user.email, role_hint: role === 'owner' ? 'student' : 'counselor',
    onboarded: true, created_at: NOW,
  }
  const workspace = {
    id: WS, name: 'Dana', owner_id: role === 'owner' ? ME : '22222222-2222-4222-8222-222222222222',
    grad_year: 2027, home_state: null, created_at: NOW,
  }
  const member = { workspace_id: WS, user_id: ME, role, perms: {}, title: null, created_at: NOW, profile, workspace }
  const school = {
    id: '33333333-3333-4333-8333-333333333333', workspace_id: WS, catalog_id: null, name: 'Tufts University',
    city: 'Medford', state: 'MA', category: 'reach', position: 0, round: 'rd', round_date: null, app_status: 'applying',
    notes: '', created_at: NOW, updated_at: NOW,
  }
  const seat = { id: '44444444-4444-4444-8444-444444444444', counselor_id: ME, workspace_id: WS, status: 'active', created_at: NOW, workspace }
  const tables: Record<string, unknown[]> = {
    profiles: [profile], workspace_members: [member], list_schools: [school], counselor_seats: [seat],
  }
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 86_400, expires_at: Math.floor(Date.now() / 1000) + 86_400, user,
  }
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [STORAGE_KEY, JSON.stringify(session)] as const)
  await page.routeWebSocket(/realtime/, () => {})
  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
  await page.route((u) => u.href.startsWith(SUPABASE_URL), (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path === '/rest/v1/rpc/chat_unread_total') return json(route, 200, 0)
    if (!path.startsWith('/rest/v1/') || path.includes('/rpc/')) return json(route, 200, [])
    const rows = tables[path.slice('/rest/v1/'.length)] ?? []
    if ((req.headers().accept ?? '').includes('vnd.pgrst.object')) {
      return rows.length
        ? json(route, 200, rows[0])
        : json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
    }
    return json(route, 200, rows, { 'content-range': `*/${rows.length}` })
  })
}

async function openSchools(page: Page) {
  await signIn(page, 'owner')
  await page.goto('/app/schools')
  await expect(page.locator('.btn-accent:visible')).toHaveCount(1)
}

/** Width and height as laid out, so a press or hover transform can't change them. */
const size = (loc: Locator) => loc.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight])
const height = async (loc: Locator) => (await size(loc))[1]

/** The size of a button with these classes, inside `within`, in the open page. */
const probe = (page: Page, cls: string, within = '') =>
  page.evaluate(([cls, within]) => {
    const box = document.createElement('div')
    box.className = within
    box.innerHTML = `<button class="${cls}"><svg></svg></button>`
    document.body.append(box)
    const b = box.firstElementChild as HTMLElement
    const out = [b.offsetWidth, b.offsetHeight]
    box.remove()
    return out
  }, [cls, within])

/** What a colour token computes to at the top of the page. */
const token = (page: Page, name: string) =>
  page.evaluate((name) => {
    if (!getComputedStyle(document.documentElement).getPropertyValue(name)) throw new Error(`no token ${name}`)
    const s = document.createElement('span')
    s.style.color = `var(${name})`
    document.documentElement.append(s)
    const c = getComputedStyle(s).color
    s.remove()
    return c
  }, name)

const isCoarse = (page: Page) => page.evaluate(() => matchMedia('(pointer: coarse)').matches)

/** Rest, hover and pressed fills. The mouse moves off before letting go, so nothing is clicked. */
async function expectFills(page: Page, button: Locator, [rest, hover, active]: [string, string, string]) {
  await button.scrollIntoViewIfNeeded()
  await expect(button).toHaveCSS('background-color', await token(page, rest))
  await button.hover()
  await expect(button).toHaveCSS('background-color', await token(page, hover))
  await page.mouse.down()
  await expect(button).toHaveCSS('background-color', await token(page, active))
  await page.mouse.move(0, 0)
  await page.mouse.up()
}

test.describe('app, touch screen', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 812 } })

  test('buttons are at least 44px high; the small ones stay as they were', async ({ page }) => {
    await openSchools(page)
    expect(await isCoarse(page), 'pointer: coarse emulated').toBe(true)
    expect(await height(page.locator('.btn-accent:visible'))).toBe(44)
    expect(await size(page.locator('.bell-btn'))).toEqual([44, 44])
    expect((await probe(page, 'btn btn-lg'))[1]).toBe(48)
    // Left undecided by the design rules, so held: 34px and 38px on touch.
    expect((await probe(page, 'btn btn-sm'))[1]).toBe(34)
    expect(await probe(page, 'btn-icon btn-icon-sm')).toEqual([38, 38])
  })

  test('a large button on sign-up is 48px high', async ({ page }) => {
    await page.goto('/signup')
    const lg = page.locator('.btn-lg:visible')
    await expect(lg.first()).toBeVisible()
    for (const b of await lg.all()) expect(await height(b)).toBe(48)
  })

  test('buttons with their own size rule: Messages send and the roster icon reach 44px', async ({ page }) => {
    await openSchools(page)
    expect(await probe(page, 'btn btn-primary', 'chat-composer')).toEqual([44, 44])
    const [w, h] = await probe(page, 'btn-icon has-count')
    expect(w).toBeGreaterThanOrEqual(44)
    expect(h).toBe(44)
  })

  // The one named exception to 44px: bigger icons would push Undo out of the
  // toolbar at 320 and 375px. The toolbar needs its own layout first.
  test('the essay toolbar and Expand keep 38px icons', async ({ page }) => {
    await openSchools(page)
    expect(await probe(page, 'btn-icon', 'doc-toolbar')).toEqual([38, 38])
    // Expand has its own 1px border, inside the same box.
    expect(await probe(page, 'btn-icon doc-expand', 'doc-wrap')).toEqual([38, 38])
  })
})

test.describe('app, mouse', () => {
  test('button heights', async ({ page }) => {
    await openSchools(page)
    expect(await isCoarse(page)).toBe(false)
    expect(await height(page.locator('.btn-accent:visible'))).toBe(40)
    expect(await size(page.locator('.bell-btn'))).toEqual([36, 36])
    expect((await probe(page, 'btn btn-lg'))[1]).toBe(44)
    expect((await probe(page, 'btn btn-sm'))[1]).toBe(30)
    expect(await probe(page, 'btn-icon btn-icon-sm')).toEqual([26, 26])
    expect((await probe(page, 'btn-icon has-count'))[0]).toBeGreaterThanOrEqual(36)
    expect(await probe(page, 'btn-icon', 'doc-toolbar')).toEqual([32, 32])
    expect(await probe(page, 'btn-icon doc-expand', 'doc-wrap')).toEqual([32, 32])
  })

  test('the main button is the brand colour at rest, on hover and pressed', async ({ page }) => {
    await openSchools(page)
    const main = page.locator('.btn-accent:visible')
    await expect(main).toHaveCSS('color', await token(page, '--on-accent'))
    await expectFills(page, main, ['--brand', '--brand-hover', '--brand-active'])
  })

  test('no resting shadow, and the keyboard focus outline still shows', async ({ page }) => {
    await openSchools(page)
    await page.evaluate(() => {
      const box = document.createElement('div')
      box.id = 'kinds'
      box.innerHTML = ['primary', 'accent', 'secondary'].map((k) => `<button class="btn btn-${k}">${k}</button>`).join('')
      document.body.prepend(box)
    })
    const kinds = page.locator('#kinds button')
    for (const b of await kinds.all()) await expect(b).toHaveCSS('box-shadow', 'none')
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('Tab')
      await expect(kinds.nth(i)).toBeFocused()
      await expect(kinds.nth(i)).toHaveCSS('outline-style', 'solid')
      await expect(kinds.nth(i)).toHaveCSS('outline-width', '2px')
    }
  })
})

test.describe('no two filled buttons side by side', () => {
  /** Billing as a counselor sees it; `paid` is the day counselors start to pay. */
  async function openBilling(page: Page, paid: boolean) {
    await signIn(page, 'advisor')
    if (paid) {
      const edits: [string, RegExp, string][] = [
        ['billing-prices.ts', /COUNSELOR_FREE = true/, 'COUNSELOR_FREE = false'],
        ['billing.ts', /BILLING_LIVE = [^;\n]+/, 'BILLING_LIVE = true'],
      ]
      for (const [file, from, to] of edits) {
        await page.route((u) => u.pathname === `/src/lib/${file}`, async (route) => {
          const res = await route.fetch()
          const body = await res.text()
          if (!from.test(body)) throw new Error(`${file}: the switch this test flips has moved`)
          await route.fulfill({ response: res, body: body.replace(from, to) })
        })
      }
    }
    await page.goto('/app/settings')
    await page.getByRole('tab', { name: 'Billing' }).click()
    const pair = page.locator('.u-row').filter({ has: page.getByRole('button', { name: 'Add a student' }) }).last()
    await expect(pair.getByRole('button')).toHaveCount(2)
    return pair
  }
  const filled = '.btn-primary, .btn-accent'

  test('Billing: while Subscribe shows, only Subscribe is filled', async ({ page }) => {
    const pair = await openBilling(page, true)
    await expect(pair.locator(filled)).toHaveCount(1)
    await expect(pair.locator(filled)).toHaveText(/Subscribe/)
    await expect(pair.getByRole('button', { name: 'Add a student' })).toHaveClass(/\bbtn-secondary\b/)
  })

  test('Billing: while Manage billing shows, only Add a student is filled', async ({ page }) => {
    const pair = await openBilling(page, false)
    await expect(pair.locator(filled)).toHaveCount(1)
    await expect(pair.locator(filled)).toHaveText(/Add a student/)
  })

  test('Materials: every brag-sheet format has the same outlined Start', async ({ page }) => {
    await signIn(page, 'owner')
    await page.goto('/app/materials')
    const starts = page.locator('.brag-templates .btn')
    await expect(starts).toHaveCount(BUILTIN_BRAG_TEMPLATES.length)
    await expect(starts.first()).toHaveAccessibleName(BRAG_CONTROL_NAMES.start(BUILTIN_BRAG_TEMPLATES[0].name))
    await expect(page.locator('.brag-templates').locator(filled)).toHaveCount(0)
    for (const b of await starts.all()) await expect(b).toHaveClass(/\bbtn-secondary\b/)
  })
})

test.describe('the public website keeps its look', () => {
  const large = (page: Page) => page.locator('.mk .btn-accent.btn-lg:visible').first()
  const nav = (page: Page) => page.locator('.mk-nav .btn-primary')

  test('mouse: clay main button, old heights and shadow', async ({ page }) => {
    await page.goto('/')
    await expectFills(page, large(page), ['--accent-fill', '--accent-hover', '--accent-active'])
    expect(await height(large(page))).toBe(44)
    expect(await height(nav(page))).toBe(36)
    expect(await page.evaluate(() => {
      const box = document.createElement('div')
      box.innerHTML = '<button class="btn-icon"></button>'
      document.querySelector('.mk')!.append(box)
      const w = (box.firstChild as HTMLElement).offsetWidth
      box.remove()
      return w
    })).toBe(32)
    for (const b of [large(page), nav(page)]) await expect(b).not.toHaveCSS('box-shadow', 'none')
  })

  test.describe('touch', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 812 } })
    test('old touch heights', async ({ page }) => {
      await page.goto('/')
      await expect(large(page)).toBeVisible()
      expect(await isCoarse(page)).toBe(true)
      expect(await height(large(page))).toBe(48)
      expect(await height(nav(page))).toBe(40)
    })
  })

  // contrast-108.spec.ts reads the app's colours; this covers the held ones.
  test('white text on each clay state is at least 4.5:1', () => {
    const css = readFileSync(resolve(root, 'src/styles/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const value = (block: string, name: string) => block.match(new RegExp(`${name}\\s*:\\s*([^;]+);`))?.[1].trim()
    const hex = (v: string | undefined): string => {
      const ref = v?.match(/^var\((--[\w-]+)\)$/)
      if (ref) return hex(value(css, ref[1]))
      expect(v).toMatch(/^#[0-9a-f]{6}$/i)
      return v!
    }
    const lum = (h: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(h.slice(i, i + 2), 16) / 255
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const held = css.match(/(?:^|\})\s*\.mk\s*\{([^}]*)\}/)?.[1] ?? ''
    for (const name of ['--btn-accent-bg', '--btn-accent-bg-hover', '--btn-accent-bg-active']) {
      const ratio = 1.05 / (lum(hex(value(held, name))) + 0.05)
      expect(ratio, name).toBeGreaterThanOrEqual(4.5)
    }
  })
})
