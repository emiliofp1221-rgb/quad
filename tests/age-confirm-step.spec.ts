/**
 * #13: the one-time 13+ step's screen behaviour, with Supabase stubbed in the
 * browser (no database, no accounts). The record's rules and the real flow are
 * in age-confirm-db.spec.ts; this covers what needs canned answers: the Google
 * callback, the invite pages, owned workspaces, failures, focus and layout.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AGE_COPY } from '../src/lib/age-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

const SUPABASE_URL = process.env.VITE_SUPABASE_URL!
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '00000000-0000-4000-8000-000000000013'
const EMAIL = 'age-step@quadtest.dev'

function fakeJwt() {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const exp = Math.floor(Date.now() / 1000) + 3600
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: USER_ID, role: 'authenticated', exp })}.sig`
}

const user = {
  id: USER_ID,
  aud: 'authenticated',
  role: 'authenticated',
  email: EMAIL,
  app_metadata: { provider: 'google' },
  user_metadata: {},
  created_at: new Date().toISOString(),
}
const session = () => ({
  access_token: fakeJwt(),
  refresh_token: 'stub-refresh',
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user,
})

interface Opts {
  signedIn?: boolean
  confirmed?: boolean
  /** Names of workspaces this account owns. */
  owned?: string[]
  membershipsFail?: boolean
  confirmFails?: boolean
  deleteFails?: boolean
}

/** Answers every Supabase call the step and its gates make; keeps state so
    assertions check what the app really asked for. */
async function stub(page: Page, opts: Opts = {}) {
  const state = {
    confirmed: opts.confirmed ?? false,
    calls: [] as string[],
  }
  if (opts.signedIn !== false) {
    await page.addInitScript(
      ([key, value]) => window.localStorage.setItem(key, value),
      [STORAGE_KEY, JSON.stringify(session())] as const,
    )
  }
  const memberships = (opts.owned ?? []).map((name, i) => {
    const id = `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`
    return {
      workspace_id: id,
      user_id: USER_ID,
      role: 'owner',
      created_at: new Date().toISOString(),
      workspace: { id, name, owner_id: USER_ID },
    }
  })
  const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

  await page.route(
    (u) => u.href.startsWith(SUPABASE_URL),
    async (route) => {
      const req = route.request()
      const { pathname } = new URL(req.url())
      state.calls.push(pathname)
      if (pathname === '/auth/v1/token') return json(route, session())
      if (pathname.startsWith('/auth/v1/user')) return json(route, user)
      if (pathname.startsWith('/auth/v1/')) return json(route, {})
      if (pathname === '/rest/v1/rpc/age_confirmed') return json(route, state.confirmed)
      if (pathname === '/rest/v1/rpc/confirm_age') {
        if (opts.confirmFails) return json(route, { message: 'boom' }, 500)
        state.confirmed = true
        return route.fulfill({ status: 204 })
      }
      if (pathname === '/rest/v1/rpc/delete_account') {
        if (opts.deleteFails) return json(route, { message: 'boom' }, 500)
        return json(route, { workspaces_deleted: memberships.length, workspaces_left: 0 })
      }
      if (pathname === '/rest/v1/rpc/get_invite_info') {
        return json(route, { valid: true, workspace_name: 'Maya’s plan', inviter_name: 'Maya', role: 'viewer' })
      }
      if (pathname === '/rest/v1/rpc/get_counselor_invite_info') {
        return json(route, { valid: true, counselor_name: 'Ms. Ortiz', org_name: 'North High' })
      }
      if (pathname === '/rest/v1/workspace_members') {
        if (opts.membershipsFail) return json(route, { message: 'boom' }, 500)
        return json(route, memberships)
      }
      if (pathname === '/rest/v1/profiles') {
        const profile = { id: USER_ID, name: 'Age Step', onboarded: false }
        const wantsObject = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
        return json(route, wantsObject ? profile : [profile])
      }
      if (pathname.startsWith('/storage/v1/object/list/')) return json(route, [])
      if (pathname.startsWith('/rest/v1/')) return json(route, [], 200, { 'content-range': '*/0' })
      return route.abort()
    },
  )
  return state
}

/** Both choices' boxes from one frame (the card animates in). */
async function choiceBoxes(page: Page) {
  await yes(page).waitFor()
  return page.evaluate(() => {
    const [y, n] = Array.from(document.querySelectorAll('.age-choices > button')).map((b) => b.getBoundingClientRect())
    return { y: { y: y.y, height: y.height, width: y.width }, n: { y: n.y, height: n.height, width: n.width } }
  })
}

const heading = (page: Page) => page.getByRole('heading', { level: 1, name: AGE_COPY.heading })
const yes = (page: Page) => page.getByRole('button', { name: AGE_COPY.yes })
const no = (page: Page) => page.getByRole('button', { name: AGE_COPY.no })

test.describe('after Google returns', () => {
  test.beforeEach(async ({ page }) => {
    // The PKCE verifier this browser would have stored before leaving for Google.
    await page.addInitScript((key) => window.localStorage.setItem(`${key}-code-verifier`, JSON.stringify('v')), STORAGE_KEY)
  })

  for (const [from, next] of [
    ['/signup or /login', null],
    ['a /join invite', '/join/tok-1'],
    ['the counselor invite', '/counselor-invite/tok-2'],
  ] as const) {
    test(`an unconfirmed account from ${from} lands on the step, carrying next`, async ({ page }) => {
      const state = await stub(page, { signedIn: false })
      const q = next ? `&next=${encodeURIComponent(next)}` : ''
      await page.goto(`/auth/callback?code=abc${q}`)
      await expect(heading(page)).toBeFocused()
      expect(new URL(page.url()).searchParams.get('next')).toBe(next ?? '/app')
      expect(state.calls).not.toContain('/rest/v1/rpc/accept_invite')
      expect(state.calls).not.toContain('/rest/v1/rpc/accept_counselor_invite')
    })
  }

  test('a confirmed account goes straight on', async ({ page }) => {
    await stub(page, { signedIn: false, confirmed: true })
    await page.goto(`/auth/callback?code=abc&next=${encodeURIComponent('/join/tok-1')}`)
    await expect(page).toHaveURL(/\/join\/tok-1$/)
    await expect(page.getByRole('button', { name: 'Accept invite' })).toBeVisible()
  })

  test('a failed status read is treated as unconfirmed', async ({ page }) => {
    await stub(page, { signedIn: false, confirmed: true })
    await page.route('**/rest/v1/rpc/age_confirmed', (r) => r.fulfill({ status: 500, body: '{}' }))
    await page.goto('/auth/callback?code=abc')
    await expect(page).toHaveURL(/\/confirm-age/)
  })
})

test.describe('invite pages', () => {
  for (const path of ['/join/tok-1', '/counselor-invite/tok-2']) {
    test(`${path}: no Accept while unconfirmed; Yes returns to the invite`, async ({ page }) => {
      const state = await stub(page)
      await page.goto(path)
      await expect(page).toHaveURL(new RegExp(`/confirm-age\\?next=${encodeURIComponent(path)}$`))
      await yes(page).click()
      await expect(page).toHaveURL(new RegExp(`${path}$`))
      expect(state.calls).toContain('/rest/v1/rpc/confirm_age')
      expect(state.calls).not.toContain('/rest/v1/rpc/accept_invite')
      expect(state.calls).not.toContain('/rest/v1/rpc/accept_counselor_invite')
    })
  }
})

test.describe('the step', () => {
  test('keyboard: focus on the heading, then Yes, then No', async ({ page }) => {
    await stub(page)
    await page.goto('/confirm-age?next=/app')
    await expect(heading(page)).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(yes(page)).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(no(page)).toBeFocused()
    await expect(page.getByText(AGE_COPY.noImpactPlain)).toBeVisible()
    await expect(page.locator('.set-impact')).toHaveCount(0)
    await expect(page.getByText(EMAIL)).toBeVisible()
    expect(await page.title()).toBe(AGE_COPY.pageTitle)
  })

  test('next can’t leave Quad', async ({ page }) => {
    await stub(page)
    await page.goto(`/confirm-age?next=${encodeURIComponent('https://evil.example/x')}`)
    await yes(page).click()
    await expect(page).toHaveURL(/\/onboarding$/)
  })

  test('Yes failing keeps the account here, says so, and keeps focus', async ({ page }) => {
    await stub(page, { confirmFails: true })
    await page.goto('/confirm-age?next=/app')
    await yes(page).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('alert')).toHaveText(AGE_COPY.yesFailed)
    await expect(yes(page)).toBeFocused()
    await expect(page).toHaveURL(/\/confirm-age/)
    await page.goto('/app')
    await expect(page).toHaveURL(/\/confirm-age/)
  })

  test('No failing keeps the account signed in on the question', async ({ page }) => {
    await stub(page, { deleteFails: true })
    await page.goto('/confirm-age?next=/app')
    await no(page).click()
    await expect(page.getByRole('alert')).toHaveText(AGE_COPY.noFailed)
    await expect(heading(page)).toBeVisible()
    const stored = await page.evaluate((k) => window.localStorage.getItem(k), STORAGE_KEY)
    expect(stored).not.toBeNull()
  })

  for (const names of [['Maya’s applications'], ['Maya’s applications', 'Second plan', 'Third plan']]) {
    test(`owning ${names.length} workspace(s): the step names them before No, and No sweeps each`, async ({ page }) => {
      const state = await stub(page, { owned: names })
      await page.goto('/confirm-age?next=/app')
      const block = page.locator('.set-impact.set-impact-danger')
      await expect(block).toContainText(names.length === 1 ? AGE_COPY.impactHeadOne : AGE_COPY.impactHeadMany)
      await expect(block.getByRole('listitem')).toHaveText(names)
      await expect(page.getByText(AGE_COPY.noImpactPlain)).toHaveCount(0)
      await no(page).click()
      await expect(page.getByRole('heading', { level: 1, name: AGE_COPY.removedHeading })).toBeFocused()
      expect(state.calls.filter((c) => c.startsWith('/storage/v1/object/list/'))).toHaveLength(names.length)
      expect(state.calls).toContain('/rest/v1/rpc/delete_account')
      // Signed out in this browser.
      expect(await page.evaluate((k) => window.localStorage.getItem(k), STORAGE_KEY)).toBeNull()
    })
  }

  test('memberships failed: No is disabled and the reason is announced; Yes still works', async ({ page }) => {
    const state = await stub(page, { membershipsFail: true })
    await page.goto('/confirm-age?next=/app')
    await expect(page.getByRole('alert')).toHaveText(AGE_COPY.membershipsFailed, { timeout: 15000 })
    await expect(no(page)).toBeDisabled()
    await expect(yes(page)).toBeEnabled()
    await no(page).click({ force: true })
    expect(state.calls).not.toContain('/rest/v1/rpc/delete_account')
  })

  test('signed out on the step goes to sign-in', async ({ page }) => {
    await stub(page, { signedIn: false })
    await page.goto('/confirm-age?next=/app')
    await expect(page).toHaveURL(/\/login/)
  })

  for (const width of [375, 320]) {
    test(`at ${width}px the choices stack, Yes first, with no sideways scroll`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await stub(page, { owned: ['A workspace with a very long name that keeps going and going and going'] })
      await page.goto('/confirm-age?next=/app')
      const { y, n } = await choiceBoxes(page)
      expect(n.y).toBeGreaterThan(y.y + y.height - 1)
      expect(Math.round(n.width)).toBe(Math.round(y.width))
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      expect(overflow).toBeLessThanOrEqual(0)
    })
  }

  test('at 1360px (and 200% zoom, 680px) the choices sit side by side at equal width', async ({ page }) => {
    await stub(page)
    for (const width of [1360, 680]) {
      await page.setViewportSize({ width, height: 800 })
      await page.goto('/confirm-age?next=/app')
      const { y, n } = await choiceBoxes(page)
      expect(Math.abs(n.y - y.y)).toBeLessThan(1)
      expect(Math.round(n.width)).toBe(Math.round(y.width))
    }
  })
})
