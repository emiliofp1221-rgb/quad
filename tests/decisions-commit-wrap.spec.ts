/**
 * The "Commit to {school}" button fits its card on a phone (work item #69).
 *
 * .btn never wraps and has a fixed height, so on /app/decisions a long school
 * name pushed the Commit button past its card and the whole page scrolled
 * sideways at 375 and 320px. The button now wraps inside the card, grows to
 * fit, keeps the Flag on the first line and the school name in its name.
 * Nothing else that is a .btn changes.
 *
 * Backend: stubbed (pattern: masthead-reflow.spec.ts). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'decisions-wrap@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'

const LONG = 'University of North Carolina at Chapel Hill'
const SHORT = 'Reed College'
const DONE = 'Carleton College'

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
  user_metadata: { name: 'Wrap Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Wrap Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }
const membership = {
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'owner',
  perms: {},
  created_at: NOW,
  profile,
  workspace: { id: WS_ID, name: 'Wrap Workspace', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW },
}

const school = (n: number, name: string) => ({
  id: `00000000-0000-4000-8000-00000000010${n}`,
  workspace_id: WS_ID,
  catalog_id: null,
  name,
  city: null,
  state: null,
  category: null,
  position: n,
  round: null,
  round_date: null,
  app_status: 'decided',
  app_platform: null,
  created_at: NOW,
})
const decision = (s: { id: string }, committed: boolean) => ({
  list_school_id: s.id,
  workspace_id: WS_ID,
  outcome: 'accepted',
  decided_on: '2026-03-20',
  aid_grants: null,
  aid_loans: null,
  aid_work_study: null,
  coa: null,
  deposit_deadline: null,
  committed,
  notes: '',
  updated_at: NOW,
})

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

async function signIn(page: Page, opts: { withCommitted?: boolean } = {}) {
  const schools = [school(1, LONG), school(2, SHORT)]
  if (opts.withCommitted) schools.push(school(3, DONE))
  const decisions = schools.map((s) => decision(s, s.name === DONE))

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
  await page.route('**/rest/v1/**', (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (req.method() === 'GET' && path.endsWith('/list_schools')) return json(route, schools)
    if (req.method() === 'GET' && path.endsWith('/decisions')) return json(route, decisions)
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
  await page.goto('/app/decisions')
  await expect(commitButton(page, LONG)).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(200)
}

const commitButton = (page: Page, name: string) => page.getByRole('button', { name: `Commit to ${name}`, exact: true })

/** Geometry of a button, its card, its icon and the lines of its label. */
const measure = (page: Page, name: string) =>
  commitButton(page, name).evaluate((btn) => {
    const r = (e: Element) => e.getBoundingClientRect()
    const card = btn.closest('.decision-card') as Element
    const svg = btn.querySelector('svg') as Element
    const range = document.createRange()
    range.selectNodeContents(btn)
    // One rect per line box of the label's text (the svg has no text).
    const lines: Array<{ top: number; bottom: number; left: number; right: number }> = []
    for (const t of Array.from(btn.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE)) {
      const tr = document.createRange()
      tr.selectNodeContents(t)
      for (const q of Array.from(tr.getClientRects())) {
        if (q.width < 1) continue
        const same = lines.find((l) => Math.abs(l.top - q.top) < 4)
        if (same) {
          same.left = Math.min(same.left, q.left)
          same.right = Math.max(same.right, q.right)
        } else lines.push({ top: q.top, bottom: q.bottom, left: q.left, right: q.right })
      }
    }
    lines.sort((a, b) => a.top - b.top)
    const cs = getComputedStyle(btn)
    return {
      btn: r(btn).toJSON() as DOMRect,
      card: r(card).toJSON() as DOMRect,
      svg: r(svg).toJSON() as DOMRect,
      lines,
      textOverflow: cs.textOverflow,
      overflowX: cs.overflowX,
      scrollW: btn.scrollWidth,
      clientW: btn.clientWidth,
      scrollH: btn.scrollHeight,
      clientH: btn.clientHeight,
    }
  })

for (const vp of [
  { width: 320, height: 640 },
  { width: 375, height: 812 },
]) {
  test(`${vp.width}px: no sideways scroll, and the long Commit button wraps inside its card`, async ({ page }) => {
    await page.setViewportSize(vp)
    await signIn(page)

    // Done 1: the page is exactly as wide as the screen.
    const page_ = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      inner: window.innerWidth,
    }))
    expect(page_.scroll, 'document scrollWidth vs innerWidth').toBe(page_.inner)

    // Done 2: inside the card, on two or more lines, nothing clipped.
    const m = await measure(page, LONG)
    expect(m.btn.right, 'button right vs card right').toBeLessThanOrEqual(m.card.right)
    expect(m.lines.length, 'label lines').toBeGreaterThanOrEqual(2)
    expect(m.textOverflow).not.toBe('ellipsis')
    expect(m.scrollW, 'no hidden width').toBeLessThanOrEqual(m.clientW)
    for (const l of m.lines) {
      expect(l.right, 'line right vs button right').toBeLessThanOrEqual(m.btn.right)
      expect(l.bottom, 'line bottom vs button bottom').toBeLessThanOrEqual(m.btn.bottom + 0.5)
      expect(l.top, 'line top vs button top').toBeGreaterThanOrEqual(m.btn.top - 0.5)
    }

    // Done 3: grows to fit; the Flag sits on the first line; text is left-aligned.
    expect(m.btn.height, 'button grows past one line').toBeGreaterThan(m.lines[0].bottom - m.lines[0].top + 12)
    expect(m.scrollH, 'no hidden height').toBeLessThanOrEqual(m.clientH)
    const first = m.lines[0]
    const iconMid = m.svg.top + m.svg.height / 2
    expect(iconMid, 'icon centre within the first line').toBeGreaterThanOrEqual(first.top)
    expect(iconMid, 'icon centre within the first line').toBeLessThanOrEqual(first.bottom)
    expect(m.svg.bottom, 'icon above the second line').toBeLessThanOrEqual(m.lines[1].top + 2)
    for (const l of m.lines) expect(Math.abs(l.left - first.left), 'lines share a left edge').toBeLessThanOrEqual(1)
    expect(first.left - m.svg.right, 'text starts just after the icon').toBeLessThanOrEqual(12)
  })
}

test('each Commit button is named for its school, and no two share a name (done 4)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await signIn(page)
  await expect(commitButton(page, LONG)).toHaveCount(1)
  await expect(commitButton(page, SHORT)).toHaveCount(1)
  const names = await page
    .getByRole('button', { name: /^Commit to / })
    .evaluateAll((els) => els.map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()))
  expect(names.length).toBe(2)
  expect(new Set(names).size, 'distinct names').toBe(names.length)
})

test('1280px: a short-name Commit button is one line, same size as a plain .btn-sm (done 5)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await signIn(page)
  const m = await measure(page, SHORT)
  expect(m.lines.length).toBe(1)
  // The same button with only `btn btn-primary btn-sm`, as it was before #69.
  const plain = await commitButton(page, SHORT).evaluate((btn) => {
    const c = btn.cloneNode(true) as HTMLElement
    c.className = 'btn btn-primary btn-sm'
    btn.parentElement!.appendChild(c)
    const r = c.getBoundingClientRect().toJSON() as DOMRect
    c.remove()
    return r
  })
  expect(Math.abs(m.btn.height - plain.height), `height ${m.btn.height} vs ${plain.height}`).toBeLessThanOrEqual(0.5)
  expect(Math.abs(m.btn.width - plain.width), `width ${m.btn.width} vs ${plain.width}`).toBeLessThanOrEqual(0.5)
  // Icon and label sit on the same centre line, as before.
  const iconMid = m.svg.top + m.svg.height / 2
  const lineMid = (m.lines[0].top + m.lines[0].bottom) / 2
  expect(Math.abs(iconMid - lineMid), 'icon and text centred together').toBeLessThanOrEqual(1.5)
})

test('320px: the Uncommit row and other buttons keep .btn as it was (done 5, 6)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await signIn(page, { withCommitted: true })
  for (const name of ['Uncommit', 'Undo']) {
    const b = page.getByRole('button', { name, exact: true })
    await expect(b).toBeVisible()
    await expect(b).toHaveCSS('white-space', 'nowrap')
    const fixed = await b.evaluate((el) => getComputedStyle(el).height)
    // .btn-sm's fixed height: 30px, or 34px on a coarse pointer.
    expect(['30px', '34px']).toContain(fixed)
  }
})

test.describe('on a touch screen (pointer: coarse)', () => {
  test.use({ hasTouch: true, isMobile: true })

  test('320px: the long button still wraps inside its card; a short one matches a plain .btn-sm', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await signIn(page)
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), 'coarse pointer').toBe(true)
    const w = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }))
    expect(w.scroll).toBe(w.inner)
    const long = await measure(page, LONG)
    expect(long.btn.right).toBeLessThanOrEqual(long.card.right)
    expect(long.lines.length).toBeGreaterThanOrEqual(2)
    expect(long.scrollH).toBeLessThanOrEqual(long.clientH)

    const short = await measure(page, SHORT)
    expect(short.lines.length).toBe(1)
    const plainH = await commitButton(page, SHORT).evaluate((btn) => {
      const c = btn.cloneNode(true) as HTMLElement
      c.className = 'btn btn-primary btn-sm'
      btn.parentElement!.appendChild(c)
      const h = c.getBoundingClientRect().height
      c.remove()
      return h
    })
    expect(Math.abs(short.btn.height - plainH), `height ${short.btn.height} vs ${plainH}`).toBeLessThanOrEqual(0.5)
    // One line sits in the middle of the taller touch button, not at its top.
    const btnMid = short.btn.top + short.btn.height / 2
    const lineMid = (short.lines[0].top + short.lines[0].bottom) / 2
    expect(Math.abs(lineMid - btnMid), 'label centred vertically').toBeLessThanOrEqual(1)
  })
})
