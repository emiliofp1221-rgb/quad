/**
 * Work item #226: the counselor's roster tables (Today and Students) sit straight
 * on the cream page, but `.table-scroll` (ui.css) covers its scroll shadows in
 * white, so a 24px white band ran down both edges even when nothing scrolled.
 *
 *   - at 1360px the table fits and its wrapper is one flat colour, edge to edge;
 *   - at 375px the table overflows and the scroll shadows still say so (#72, #83);
 *   - the website's counselor page draws the same table on a white screen, so its
 *     covers stay white.
 *
 * Backend: stubbed caseload (pattern: today-roster-lane.spec.ts). No database.
 */
import { test, expect, type Page, type Route, type Locator } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111111'
const NOW = new Date(Date.now() - 86_400_000).toISOString()

const STUDENTS = ['Abe Calm', 'Jamal Soon', 'Priya Final', 'Sam Nolist'].map((name, k) => ({
  name,
  ws: `aaaaaaaa-aaaa-4aaa-8aaa-00000000000${k}`,
}))

async function setup(page: Page) {
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'roster-edges@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Dana Rivera', email: user.email, role_hint: 'counselor', onboarded: true, created_at: NOW }
  const ws0 = STUDENTS[0].ws
  const workspace = { id: ws0, name: 'Abe', owner_id: '22222222-2222-4222-8222-222222222222', grad_year: 2027, home_state: null, created_at: NOW }
  const mine = { workspace_id: ws0, user_id: USER_ID, role: 'advisor', perms: {}, title: null, created_at: NOW }
  const caseload = STUDENTS.map((s, k) => ({
    workspace_id: s.ws, workspace_name: s.name.split(' ')[0], grad_year: 2027,
    student_id: `22222222-2222-4222-8222-00000000000${k}`, student_name: s.name, student_email: null,
    my_role: 'advisor', schools_total: 4, schools_submitted: 0, reqs_total: 0, reqs_done: 0, reqs_overdue: 0,
    overdue_total: 0, overdue_oldest: null, overdue_title: null,
    essays_total: 2, essays_not_started: 0, essays_drafting: 1, essays_in_review: 0, essays_final: 1,
    drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0, tasks_assigned_to_me: 0,
    next_deadline: null, next_deadline_title: null, next_deadline_kind: null,
    last_activity_at: NOW, net_price_total: null,
  }))
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(
    ([key, value]) => localStorage.setItem(key, value),
    [STORAGE_KEY, JSON.stringify(session)] as const,
  )
  await page.routeWebSocket(/realtime/, () => {})
  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
  await page.route(`${SUPABASE_URL}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const method = req.method()
    if (method === 'OPTIONS') return route.fulfill({ status: 204 })
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})
    if (path === '/rest/v1/rpc/caseload_summary') return json(route, 200, caseload)
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, [])
    if (path.startsWith('/rest/v1/')) {
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      const table = path.slice('/rest/v1/'.length)
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') {
        rows = url.searchParams.has('user_id') ? [{ ...mine, workspace }] : [{ ...mine, profile }]
      }
      if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
        if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    if (path.startsWith('/storage/')) return json(route, 200, [])
    return json(route, 404, {})
  })
}

/** Opens a counselor page and returns the scroll wrapper of its roster table. */
async function openRoster(page: Page, path: string): Promise<Locator> {
  await setup(page)
  await page.goto(path)
  const wrap = page.locator('.table-scroll')
  await expect(wrap).toHaveCount(1)
  await expect(wrap.locator('tbody tr')).toHaveCount(STUDENTS.length)
  await page.evaluate(async () => void (await document.fonts.ready))
  // The page fades in (.rise-in); measure it settled.
  await expect
    .poll(() => wrap.evaluate((el) => document.getAnimations().filter((a) => a.effect instanceof KeyframeEffect && a.effect.target?.contains(el)).length))
    .toBe(0)
  return wrap
}

const widths = (wrap: Locator) => wrap.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }))

/**
 * Mean brightness of 1px columns of the wrapper's own background (left edge,
 * middle, right edge) with the table hidden. Same probe as
 * psheet-table-scroll-shadow.spec.ts.
 */
async function edgeBrightness(wrap: Locator): Promise<{ left: number; mid: number; right: number }> {
  const box = (await wrap.elementHandle())!
  await box.evaluate((el) => (el.querySelector('table')!.style.visibility = 'hidden'))
  const png = await box.screenshot()
  await box.evaluate((el) => (el.querySelector('table')!.style.visibility = ''))
  return wrap.page().evaluate(async (b64) => {
    const img = new Image()
    img.src = `data:image/png;base64,${b64}`
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.width
    c.height = img.height
    const ctx = c.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    const col = (x: number) => {
      const d = ctx.getImageData(x, Math.floor(img.height * 0.25), 1, Math.floor(img.height * 0.5)).data
      let sum = 0
      for (let i = 0; i < d.length; i += 4) sum += (d[i] + d[i + 1] + d[i + 2]) / 3
      return sum / (d.length / 4)
    }
    return { left: col(3), mid: col(Math.floor(img.width / 2)), right: col(img.width - 4) }
  }, png.toString('base64'))
}

for (const [name, path] of [
  ['Today', '/app'],
  ['Students', '/app/students'],
] as const) {
  test.describe(`the roster on ${name}`, () => {
    test('at 1360px, where the table fits, has no band at either edge', async ({ page }) => {
      await page.setViewportSize({ width: 1360, height: 900 })
      const wrap = await openRoster(page, path)
      const m = await widths(wrap)
      expect(m.sw).toBeLessThanOrEqual(m.cw)

      const flat = await edgeBrightness(wrap)
      expect(Math.abs(flat.mid - flat.left), JSON.stringify(flat)).toBeLessThan(2)
      expect(Math.abs(flat.mid - flat.right), JSON.stringify(flat)).toBeLessThan(2)
    })

    test('at 375px, where it overflows, shows a shadow only at the edge with more to see', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 800 })
      const wrap = await openRoster(page, path)
      const m = await widths(wrap)
      expect(m.sw).toBeGreaterThan(m.cw)

      const start = await edgeBrightness(wrap)
      expect(start.mid - start.right, JSON.stringify(start)).toBeGreaterThan(8)
      expect(Math.abs(start.mid - start.left), JSON.stringify(start)).toBeLessThan(2)

      await wrap.evaluate((el) => (el.scrollLeft = el.scrollWidth))
      const end = await edgeBrightness(wrap)
      expect(end.mid - end.left, JSON.stringify(end)).toBeGreaterThan(8)
      expect(Math.abs(end.mid - end.right), JSON.stringify(end)).toBeLessThan(2)
    })
  })
}

test('the roster on the website keeps white covers, the colour of the screen it is drawn on', async ({ page }) => {
  await page.goto('/for-counselors')
  const wrap = page.locator('.ed-screen .cboard .table-scroll')
  await expect(wrap).toHaveCount(1)
  const got = await wrap.evaluate((el) => {
    // Resolve the tokens to the rgb() form computed styles use.
    const probe = document.createElement('i')
    el.append(probe)
    const rgb = (token: string) => {
      probe.style.color = `var(${token})`
      return getComputedStyle(probe).color
    }
    const out = { image: getComputedStyle(el).backgroundImage, card: rgb('--surface-card'), paper: rgb('--paper') }
    probe.remove()
    return out
  })
  expect(got.card).not.toBe(got.paper)
  expect(got.image.split(got.card).length - 1).toBe(2)
  expect(got.image).not.toContain(got.paper)
})
