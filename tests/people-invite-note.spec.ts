/**
 * Work item #150: People tells a non-owner who can invite.
 *
 * Done statements covered:
 *  1. A non-owner (advisor, supporter) sees exactly one sentence in the .ph
 *     header, INVITE_OWNER_ONLY.named(owner first name), as plain text.
 *  2. The owner's page is unchanged: Invite button and Open invites, no sentence.
 *  4. Before members for the active workspace land, the slot renders nothing;
 *     with no owner name, the nameless form shows.
 *  5. Invariant: no path where the sentence names someone other than the owner
 *     of the workspace on screen. Switching A -> B with B's members delayed
 *     never shows A's owner after the switch.
 *  6. A non-owner sends no request to `invites` and sees no Open invites.
 *
 * Signed-in stub (pattern from notification-workspace.spec.ts); no backend.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { INVITE_OWNER_ONLY } from '../src/app/people-copy'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111111'
const NOW = new Date().toISOString()
const WS_KEY = 'quad:ws'

type Ws = { ws: string; owner: string; ownerName: string; myRole: 'owner' | 'advisor' | 'supporter' }
const ANA: Ws = { ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', owner: '22222222-2222-4222-8222-000000000001', ownerName: 'Ana Reyes', myRole: 'advisor' }
const BEN: Ws = { ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002', owner: '22222222-2222-4222-8222-000000000002', ownerName: 'Ben Cho', myRole: 'advisor' }
const NONAME: Ws = { ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003', owner: '22222222-2222-4222-8222-000000000003', ownerName: '', myRole: 'supporter' }
const MINE: Ws = { ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004', owner: USER_ID, ownerName: 'Luis Ortiz', myRole: 'owner' }
const wsName = (w: Ws) => `${w.ownerName || 'Somebody'}'s College App`
const first = (w: Ws) => w.ownerName.split(' ')[0]

async function setup(page: Page, opts: { current: Ws; all: Ws[]; hold?: string }) {
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'someone@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const roleHint = opts.current.myRole === 'owner' ? 'student' : 'counselor'
  const profile = { id: USER_ID, name: 'Luis Ortiz', email: user.email, role_hint: roleHint, onboarded: true, created_at: NOW }
  const ownerProfile = (w: Ws) =>
    w.owner === USER_ID ? profile : { id: w.owner, name: w.ownerName, email: null, role_hint: 'student', onboarded: true, created_at: NOW }
  const workspaceOf = (w: Ws) => ({ id: w.ws, name: wsName(w), owner_id: w.owner, grad_year: 2027, home_state: null, created_at: NOW })
  const mineIn = (w: Ws) => ({ workspace_id: w.ws, user_id: USER_ID, role: w.myRole, perms: {}, title: null, created_at: NOW })
  const memberships = opts.all.map((w) => ({ ...mineIn(w), workspace: workspaceOf(w) }))
  const membersOf = (ws: string) => {
    const w = opts.all.find((x) => x.ws === ws)
    if (!w) return []
    if (w.myRole === 'owner') return [{ ...mineIn(w), profile }]
    return [
      { workspace_id: w.ws, user_id: w.owner, role: 'owner', perms: {}, title: null, created_at: NOW, profile: ownerProfile(w) },
      { ...mineIn(w), profile },
    ]
  }
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(
    ([key, value, wsKey, ws]) => {
      localStorage.setItem(key, value)
      localStorage.setItem(wsKey, ws)
    },
    [STORAGE_KEY, JSON.stringify(session), WS_KEY, opts.current.ws] as const,
  )
  let release: () => void = () => {}
  const held = new Promise<void>((r) => (release = r))
  const invitesRequests: string[] = []
  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
  const eq = (url: URL, key: string) => url.searchParams.get(key)?.replace(/^eq\./, '') ?? null
  await page.routeWebSocket(/realtime/, () => {})
  await page.route(`${SUPABASE_URL}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const method = req.method()
    if (method === 'OPTIONS') return route.fulfill({ status: 204 })
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path === '/rest/v1/rpc/caseload_summary' || path === '/rest/v1/rpc/review_queue') return json(route, 200, [])
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, null)
    if (path.startsWith('/rest/v1/')) {
      const table = path.slice('/rest/v1/'.length)
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      let rows: unknown[] = []
      if (table === 'profiles') {
        const id = eq(url, 'id')
        rows = [profile, ...opts.all.filter((w) => w.owner !== USER_ID).map(ownerProfile)].filter((p) => !id || p.id === id)
      } else if (table === 'workspace_members') {
        if (url.searchParams.has('user_id')) rows = memberships
        else {
          const ws = eq(url, 'workspace_id') ?? ''
          if (opts.hold && ws === opts.hold) await held
          rows = membersOf(ws)
        }
      } else if (table === 'invites') {
        invitesRequests.push(url.search)
      }
      if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
        if (rows.length === 0) {
          if (url.searchParams.get('limit') === '1' || /maybe/i.test(req.headers()['prefer'] ?? '')) return json(route, 200, null)
          return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        }
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    return json(route, 404, {})
  })
  return { release, invitesRequests }
}

const header = (page: Page) => page.locator('.ph')
const anyNote = (page: Page) =>
  header(page).getByText(/can invite people to this workspace/)
const invitesHeading = (page: Page) => page.getByRole('heading', { name: 'Open invites' })

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 900 })
})

test('1: a counselor sees who can invite, as plain text, and no Open invites', async ({ page }) => {
  const { invitesRequests } = await setup(page, { current: ANA, all: [ANA, BEN] })
  await page.goto('/app/people')
  const note = header(page).getByText(INVITE_OWNER_ONLY.named(first(ANA)), { exact: true })
  await expect(note).toBeVisible()
  await expect(anyNote(page)).toHaveCount(1)
  // Plain text: no button or link in the header, and the note itself isn't interactive.
  await expect(header(page).getByRole('button')).toHaveCount(0)
  await expect(header(page).getByRole('link')).toHaveCount(0)
  expect(await note.evaluate((el) => el.closest('a,button,[role="button"],[tabindex]:not([tabindex="-1"])') === null)).toBe(true)
  await expect(page.getByRole('button', { name: 'Invite' })).toHaveCount(0)
  await expect(invitesHeading(page)).toHaveCount(0)
  expect(invitesRequests).toEqual([])
})

test('2: a parent sees the nameless form when the owner has no name', async ({ page }) => {
  await setup(page, { current: NONAME, all: [NONAME] })
  await page.goto('/app/people')
  await expect(header(page).getByText(INVITE_OWNER_ONLY.nameless, { exact: true })).toBeVisible()
  await expect(anyNote(page)).toHaveCount(1)
  await expect(invitesHeading(page)).toHaveCount(0)
})

test("3: the owner's page is unchanged: Invite and Open invites, no sentence", async ({ page }) => {
  const { invitesRequests } = await setup(page, { current: MINE, all: [MINE] })
  await page.goto('/app/people')
  await expect(page.getByRole('button', { name: 'Invite' })).toBeVisible()
  await expect(invitesHeading(page)).toBeVisible()
  await expect.poll(() => invitesRequests.length).toBeGreaterThan(0)
  await expect(anyNote(page)).toHaveCount(0)
})

test("4: switching A -> B never shows A's owner on B, even while B's members are slow", async ({ page }) => {
  const { release } = await setup(page, { current: ANA, all: [ANA, BEN], hold: BEN.ws })
  await page.goto('/app/people')
  await expect(header(page).getByText(INVITE_OWNER_ONLY.named(first(ANA)), { exact: true })).toBeVisible()

  // Record, on every DOM change, the workspace on screen and the header text.
  await page.evaluate(() => {
    const w = window as unknown as { zzSeen: [string, string][] }
    w.zzSeen = []
    const snap = () =>
      w.zzSeen.push([
        document.querySelector('.mast-ws')?.textContent ?? '',
        document.querySelector('.ph')?.textContent ?? '',
      ])
    new MutationObserver(snap).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  await page.getByRole('button', { name: 'Switch workspace' }).click()
  await page.getByRole('button', { name: new RegExp(wsName(BEN)) }).click()
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText(wsName(BEN))

  // B's members are held: the slot must be empty, not A's owner and not a fallback.
  await page.waitForTimeout(400)
  await expect(anyNote(page)).toHaveCount(0)

  release()
  await expect(header(page).getByText(INVITE_OWNER_ONLY.named(first(BEN)), { exact: true })).toBeVisible()
  await expect(anyNote(page)).toHaveCount(1)

  const seen = await page.evaluate(() => (window as unknown as { zzSeen: [string, string][] }).zzSeen)
  const onBen = seen.filter(([mast]) => mast.includes(wsName(BEN)))
  expect(onBen.length).toBeGreaterThan(0)
  for (const [, ph] of onBen) {
    expect(ph).not.toContain(INVITE_OWNER_ONLY.named(first(ANA)))
    expect(ph).not.toContain(INVITE_OWNER_ONLY.nameless)
  }
})

test('5: switching from a non-owner workspace to your own never shows the sentence there', async ({ page }) => {
  const { release } = await setup(page, { current: ANA, all: [ANA, MINE], hold: MINE.ws })
  await page.goto('/app/people')
  await expect(header(page).getByText(INVITE_OWNER_ONLY.named(first(ANA)), { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Switch workspace' }).click()
  await page.getByRole('button', { name: new RegExp(wsName(MINE)) }).click()
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText(wsName(MINE))
  await page.waitForTimeout(400)
  await expect(anyNote(page)).toHaveCount(0)
  release()
  await expect(page.getByRole('button', { name: 'Invite' })).toBeVisible()
  await expect(anyNote(page)).toHaveCount(0)
})

test('6: on a phone the sentence stacks under the subtitle', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await setup(page, { current: ANA, all: [ANA, BEN] })
  await page.goto('/app/people')
  const note = header(page).getByText(INVITE_OWNER_ONLY.named(first(ANA)), { exact: true })
  await expect(note).toBeVisible()
  const sub = await header(page).locator('.ph-sub').boundingBox()
  const box = await note.boundingBox()
  expect(box!.y).toBeGreaterThanOrEqual(sub!.y + sub!.height)
  expect(box!.x + box!.width).toBeLessThanOrEqual(390)
})
