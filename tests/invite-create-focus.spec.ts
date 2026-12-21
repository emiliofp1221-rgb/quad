/**
 * Work item #193, Invite dialog (People → Invite): after Create link or Create
 * code, focus stays inside the dialog instead of falling to <body>.
 *
 * Done statement 4, both kinds:
 *  - success puts focus on the result's copy control (the first control of the
 *    result view), never BODY;
 *  - a failed request keeps focus on the Create button;
 *  - while busy, Create has aria-disabled="true" and no `disabled`, and a
 *    double Enter sends exactly one request.
 *
 * Backend: stubbed (sign-in pattern from essay-start-personal-title.spec.ts).
 * The invites POST and create_invite_code RPC are counted, and can be held
 * open or made to fail. The essay Share dialog half is
 * essay-share-create-focus-db.spec.ts (its editor needs real realtime).
 */
import { test, expect, type Page, type Route } from '@playwright/test'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'invite-focus@quadtest.dev'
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
  user_metadata: { name: 'Maya Lin' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Maya Lin', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

type Backend = {
  posts: { invites: number; codes: number }
  /** Make the next create answer 500. */
  failNext: () => void
  /** Hold every create until the returned function is called. */
  hold: () => () => void
}

async function signIn(page: Page): Promise<Backend> {
  const posts = { invites: 0, codes: 0 }
  let fail = false
  let gate: Promise<void> | null = null
  const membership = {
    workspace_id: WS_ID,
    user_id: USER_ID,
    role: 'owner',
    perms: {},
    created_at: NOW,
    profile,
    workspace: { id: WS_ID, name: 'Maya’s College App', owner_id: USER_ID, grad_year: 2027, home_state: 'CA', created_at: NOW },
  }
  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, { access_token: ACCESS_TOKEN, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user })
    if (url.includes('/user')) return json(route, user)
    return json(route, {})
  })
  await page.route('**/rest/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const method = req.method()
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    // true when the create should succeed; answers the failure itself otherwise.
    const proceed = async () => {
      if (gate) await gate
      if (!fail) return true
      fail = false
      await json(route, { code: 'XX000', message: 'boom', details: null, hint: null }, 500)
      return false
    }
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path === '/rest/v1/rpc/create_invite_code') {
      posts.codes++
      if (!(await proceed())) return
      return json(route, { code: 'K7MP2Q', expires_at: new Date(Date.now() + 15 * 60_000).toISOString() })
    }
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (path.endsWith('/invites') && method === 'POST') {
      posts.invites++
      if (!(await proceed())) return
      const body = req.postDataJSON() as Record<string, unknown>
      const row = { id: '00000000-0000-4000-8000-000000000701', token: 'cd'.repeat(16), use_count: 0, created_at: NOW, ...body }
      return json(route, one ? row : [row], 201)
    }
    return json(route, one ? null : [], 200, { 'content-range': '*/0' })
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)

  return {
    posts,
    failNext: () => {
      fail = true
    },
    hold: () => {
      let release: () => void = () => {}
      gate = new Promise<void>((r) => (release = r))
      return () => {
        gate = null
        release()
      }
    },
  }
}

const dialog = (page: Page) => page.getByRole('dialog')
const activeTag = (page: Page) => page.evaluate(() => document.activeElement?.tagName ?? null)

async function openInvite(page: Page, kind: 'link' | 'code') {
  await page.goto('/app/people')
  await page.getByRole('button', { name: 'Invite', exact: true }).click()
  await expect(dialog(page)).toBeVisible()
  if (kind === 'code') await dialog(page).getByRole('tab', { name: 'Code' }).click()
  const create = dialog(page).getByRole('button', { name: kind === 'link' ? 'Create link' : 'Create code' })
  await expect(create).toBeVisible()
  return create
}

test.use({ viewport: { width: 375, height: 812 } })

for (const kind of ['link', 'code'] as const) {
  const copyName = kind === 'link' ? 'Copy link' : 'Copy code'
  // The toasts have no copy constant; these are PeoplePage's strings as they stand.
  const failToast = kind === 'link' ? 'Could not create invite' : 'Could not create code'
  const count = (b: Backend) => (kind === 'link' ? b.posts.invites : b.posts.codes)

  test(`4 (${kind}): success puts focus on the result’s copy control`, async ({ page }) => {
    const backend = await signIn(page)
    const create = await openInvite(page, kind)
    await create.focus()
    await page.keyboard.press('Enter')
    const copy = dialog(page).getByRole('button', { name: copyName })
    await expect(copy).toBeVisible()
    await expect(copy).toBeFocused()
    expect(await activeTag(page)).not.toBe('BODY')
    expect(count(backend)).toBe(1)
  })

  test(`4 (${kind}): failure keeps focus on Create`, async ({ page }) => {
    const backend = await signIn(page)
    const create = await openInvite(page, kind)
    backend.failNext()
    await create.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByText(failToast)).toBeVisible()
    await expect(create).toBeFocused()
    await expect(create).not.toHaveAttribute('aria-disabled', 'true')
  })

  test(`4 (${kind}): busy Create is aria-disabled, not disabled, and a double Enter sends one request`, async ({ page }) => {
    const backend = await signIn(page)
    const create = await openInvite(page, kind)
    const release = backend.hold()
    await create.focus()
    await page.keyboard.press('Enter')
    await expect(create).toHaveAttribute('aria-disabled', 'true')
    await expect(create).not.toHaveAttribute('disabled')
    await expect(create).toBeFocused()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await expect.poll(() => count(backend)).toBe(1)
    release()
    await expect(dialog(page).getByRole('button', { name: copyName })).toBeFocused()
    // Give any stray second request time to land before counting.
    await page.waitForTimeout(300)
    expect(count(backend)).toBe(1)
  })
}
