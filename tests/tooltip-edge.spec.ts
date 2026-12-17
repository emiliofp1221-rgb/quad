/**
 * A shown hover tooltip ([data-tip]) stays inside the screen (work item #84).
 *
 * The CSS-only tooltip (`[data-tip]::after` in src/styles/ui.css) is centred
 * on its control. Near a screen edge it ran past the edge while it showed: the
 * School page's "Remove school" tooltip hung 24px past the right edge at 375
 * and 16px at 901/1024, and Counselor Today's "Message {Name}" did the same.
 * Where the browser has CSS anchor positioning, the tooltip is now a fixed box
 * in `position-area: top` of its control, which keeps it centred on the
 * control but slides it back inside the screen.
 *
 * A pseudo-element has no getBoundingClientRect, and under position-area its
 * computed `left` is not its place on screen, so `showTip` measures the
 * tooltip from the pixels it changes in a band just above its control.
 * A tooltip cut off by an edge shows narrower than its text needs.
 *
 * Backend: stubbed (pattern: app-pages-reflow.spec.ts). No database.
 */
import { test, expect, type Page, type Route, type Locator } from '@playwright/test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const SCHOOL_ID = '00000000-0000-4000-8000-0000000000b1'
const EMAIL = 'tooltip-edge@quadtest.dev'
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
  user_metadata: { name: 'Tip Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Tip Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }
const membership = {
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'owner',
  perms: {},
  created_at: NOW,
  profile,
  workspace: { id: WS_ID, name: 'Tip Test Workspace', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW },
}
const school = {
  id: SCHOOL_ID,
  workspace_id: WS_ID,
  catalog_id: null,
  name: 'Quadtest Hill College',
  category: null,
  position: 0,
  hidden_at: null,
  notes: null,
  created_at: NOW,
}

// A counselor's /app (Today) has tooltips: "Message {Name}" at the end of each
// roster row. A student's /app has none, so the /app walk signs in as one.
const counselorProfile = { ...profile, role_hint: 'counselor' }
const counselorMembership = { ...membership, role: 'advisor', profile: counselorProfile }
const caseRow = (n: number, name: string, next: string | null) => ({
  workspace_id: `00000000-0000-4000-8000-0000000000c${n}`, workspace_name: `Quadtest ${name}`, grad_year: 2027,
  student_id: `00000000-0000-4000-8000-0000000000d${n}`, student_name: `Quadtest ${name}`, student_email: null,
  my_role: 'advisor', schools_total: 2, schools_submitted: 0, reqs_total: 0, reqs_done: 0, reqs_overdue: 0,
  essays_total: 1, essays_not_started: 0, essays_drafting: 1, essays_in_review: 0, essays_final: 0,
  drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0, tasks_assigned_to_me: 0,
  next_deadline: next, next_deadline_title: next ? `Quadtest ${name} deadline` : null,
  last_activity_at: NOW, net_price_total: null,
})
const isoDays = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10)
const caseload = [caseRow(1, 'Ben', isoDays(5)), caseRow(2, 'Anastasia Longname', isoDays(9)), caseRow(3, 'Cara', null)]

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

async function signIn(page: Page, as: 'student' | 'counselor' = 'student') {
  const prof = as === 'counselor' ? counselorProfile : profile
  const mem = as === 'counselor' ? counselorMembership : membership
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
    if (path === '/rest/v1/rpc/caseload_summary') return json(route, as === 'counselor' ? caseload : [])
    if (path === '/rest/v1/rpc/review_queue') return json(route, [])
    if (path.endsWith('/profiles')) return json(route, one ? prof : [prof])
    if (path.endsWith('/workspace_members')) return json(route, one ? mem : [mem])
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
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(1500)
}

const SCHOOL_PAGE = `/app/schools/${SCHOOL_ID}`
const removeSchool = (page: Page) => page.getByRole('button', { name: 'Remove school' })
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
// The 350ms delay plus the fade.
const SETTLE = 700

type Shown = {
  /** The tooltip's pixels on screen, in CSS px: first and one-past-last column it changed. */
  left: number
  right: number
  /** The width its text needs (a probe with the same font and padding). */
  natural: number
  controlCentre: number
  vw: number
  content: string
  opacity: string
}

/** Diffs two same-sized screenshots: the columns where any pixel changed. */
const changedColumns = (page: Page, a: Buffer, z: Buffer, band: { y: number; height: number }) =>
  page.evaluate(
    async ([a64, z64, by, bh]) => {
      const load = async (b64: string) => {
        const img = new Image()
        img.src = `data:image/png;base64,${b64}`
        await img.decode()
        const c = document.createElement('canvas')
        c.width = img.width
        c.height = img.height
        const g = c.getContext('2d')!
        g.drawImage(img, 0, 0)
        return { d: g.getImageData(0, 0, img.width, img.height).data, w: img.width, h: img.height }
      }
      const A = await load(a64)
      const Z = await load(z64)
      const k = A.w / window.innerWidth
      const y0 = Math.round(by * k)
      const y1 = Math.round((by + bh) * k)
      let first = -1
      let last = -1
      for (let x = 0; x < A.w; x++) {
        for (let y = y0; y < y1; y++) {
          const i = (y * A.w + x) * 4
          const diff = Math.abs(A.d[i] - Z.d[i]) + Math.abs(A.d[i + 1] - Z.d[i + 1]) + Math.abs(A.d[i + 2] - Z.d[i + 2])
          if (diff > 60) {
            if (first < 0) first = x
            last = x
            break
          }
        }
      }
      return { first, last, w: A.w }
    },
    [a.toString('base64'), z.toString('base64'), band.y, band.height] as const,
  )

/**
 * Shows the control's tooltip (by hover, or by keyboard focus so :focus-visible
 * applies) and measures it from the screen's pixels. A pseudo-element has no
 * getBoundingClientRect, and under position-area its computed `left` is not its
 * place on screen, so the pixels are the measure: a band through the pill's
 * middle (it ends 7px above the control), before and after it shows.
 */
async function showTip(page: Page, ctl: Locator, how: 'hover' | 'focus'): Promise<Shown> {
  const vw = await page.evaluate(() => window.innerWidth)
  if (how === 'focus') await page.keyboard.press('Tab') // keyboard modality
  await ctl.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await page.mouse.move(0, 0)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await expect.poll(() => ctl.evaluate((el) => getComputedStyle(el, '::after').content)).toBe('none')
  await page.waitForTimeout(150)

  const b = (await ctl.boundingBox())!
  const band = { x: 0, y: b.y - 20, width: vw, height: 11 }
  expect(band.y, 'room above the control to see its tooltip').toBeGreaterThanOrEqual(0)
  const before = await page.screenshot()

  if (how === 'hover') await ctl.hover()
  else {
    await ctl.focus()
    await expect(ctl).toBeFocused()
    expect(await ctl.evaluate((el) => el.matches(':focus-visible')), ':focus-visible').toBe(true)
  }
  await page.waitForTimeout(SETTLE)
  const after = await page.screenshot()
  const cols = await changedColumns(page, before, after, band)
  expect(cols.first, 'the tooltip shows above its control').toBeGreaterThanOrEqual(0)
  const scale = cols.w / vw

  const facts = await ctl.evaluate((el) => {
    const s = getComputedStyle(el, '::after')
    const probe = document.createElement('span')
    probe.textContent = el.getAttribute('data-tip')
    for (const p of ['font-family', 'font-size', 'font-weight', 'letter-spacing', 'padding-left', 'padding-right', 'white-space'])
      probe.style.setProperty(p, s.getPropertyValue(p))
    probe.style.position = 'absolute'
    probe.style.visibility = 'hidden'
    document.body.append(probe)
    const natural = probe.getBoundingClientRect().width
    probe.remove()
    const r = el.getBoundingClientRect()
    return { natural, controlCentre: r.left + r.width / 2, content: s.content, opacity: s.opacity }
  })
  return { left: cols.first / scale, right: (cols.last + 1) / scale, vw, ...facts }
}

/** Done 1 + 2: all of it on screen, its own size, no sideways scroll; centred unless an edge stops it. */
async function expectInside(page: Page, ctl: Locator, t: Shown, label: string) {
  const at = `${label} (${JSON.stringify(t)})`
  expect(t.opacity, `${at}: faded in`).toBe('1')
  expect(t.content, `${at}: its own text`).toBe(`"${await ctl.getAttribute('data-tip')}"`)
  // Pixels stop at the screen's edge, so a tooltip cut off there shows narrower than its text needs.
  expect(Math.abs(t.right - t.left - t.natural), `${at}: whole tooltip on screen`).toBeLessThanOrEqual(3)
  expect(t.left, `${at}: left edge`).toBeGreaterThanOrEqual(0)
  expect(t.right, `${at}: right edge`).toBeLessThanOrEqual(t.vw)
  expect(await overflow(page), `${at}: scrollWidth - innerWidth`).toBe(0)
  const centre = (t.left + t.right) / 2
  // Centred on its control, or else pushed by the edge it touches, away from that edge.
  if (Math.abs(centre - t.controlCentre) > 2) {
    const pushedRight = t.left <= 2 && centre > t.controlCentre
    const pushedLeft = t.right >= t.vw - 2 && centre < t.controlCentre
    expect(pushedRight || pushedLeft, `${at}: off-centre only where a screen edge stops it`).toBe(true)
  }
}

test('375 School page: "Remove from list" shows whole (screenshot attached)', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await signIn(page)
  await open(page, SCHOOL_PAGE)
  const btn = removeSchool(page)
  const t = await showTip(page, btn, 'hover')
  const shot = await page.screenshot({ path: join(tmpdir(), 'tooltip-edge-375.png') })
  await testInfo.attach('remove-from-list-375', { body: shot, contentType: 'image/png' })
  await expectInside(page, btn, t, 'hover')
})

test('1024x800: a tooltip away from the edges is centred above its control and looks as before', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 800 })
  await signIn(page)
  await open(page, SCHOOL_PAGE)
  // The control nearest the middle of the screen.
  const controls = page.locator('[data-tip]:visible')
  const n = await controls.count()
  let best = -1
  let bestDist = Infinity
  for (let i = 0; i < n; i++) {
    const r = await controls.nth(i).boundingBox()
    if (!r) continue
    const d = Math.abs(r.x + r.width / 2 - 512)
    if (d < bestDist) {
      bestDist = d
      best = i
    }
  }
  expect(best, 'a [data-tip] control on the page').toBeGreaterThanOrEqual(0)
  const ctl = controls.nth(best)
  const t = await showTip(page, ctl, 'hover')
  expect(t.left).toBeGreaterThan(2)
  expect(t.right).toBeLessThan(1022)
  expect(Math.abs((t.left + t.right) / 2 - t.controlCentre), 'centred within 2px').toBeLessThanOrEqual(2)
  await expectInside(page, ctl, t, 'mid-screen')
  const look = await ctl.evaluate((el) => {
    const s = getComputedStyle(el, '::after')
    const v = getComputedStyle(document.documentElement)
    return {
      colour: s.color,
      background: s.backgroundColor,
      ink: v.getPropertyValue('--ink').trim(),
      paper: v.getPropertyValue('--paper').trim(),
      fontWeight: s.fontWeight,
      padding: s.padding,
      borderRadius: s.borderRadius,
      whiteSpace: s.whiteSpace,
      pointerEvents: s.pointerEvents,
      zIndex: s.zIndex,
      animation: `${s.animationName} ${s.animationDelay}`,
    }
  })
  expect(look).toMatchObject({
    fontWeight: '550',
    padding: '4px 9px',
    borderRadius: '6px',
    whiteSpace: 'nowrap',
    pointerEvents: 'none',
    zIndex: '70',
    animation: 'tip-in 0.35s',
  })
})

// Design review #621: a page sheet (.psheet.page.rise-in) that keeps a transform
// after its entrance becomes the containing block of the fixed tooltip, so a
// control near the sheet's side (not the screen's) had its tooltip pushed 16px
// off-centre on a wide screen. With plenty of screen, it stays centred.
test('1360x800: a control near the page sheet\'s side, far from the screen edge, keeps its tooltip centred', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1360, height: 800 })
  await signIn(page)
  await open(page, SCHOOL_PAGE)
  const btn = removeSchool(page)
  await expect(btn).toBeVisible()
  const sheet = page.locator('.rise-in').first()
  await expect.poll(() => sheet.evaluate((el) => getComputedStyle(el).transform), 'entrance leaves no transform').toBe('none')
  const b = (await btn.boundingBox())!
  expect(1360 - (b.x + b.width), 'button is well away from the screen edge').toBeGreaterThan(100)
  for (const how of ['hover', 'focus'] as const) {
    const t = await showTip(page, btn, how)
    expect(Math.abs((t.left + t.right) / 2 - t.controlCentre), `${how}: centred on its control within 1px (${JSON.stringify(t)})`).toBeLessThanOrEqual(1)
    await expectInside(page, btn, t, how)
  }
})

for (const vp of [
  { width: 320, height: 800 },
  { width: 375, height: 812 },
  { width: 901, height: 800 },
  { width: 1024, height: 800 },
]) {
  test(`${vp.width}x${vp.height} School page: "Remove school" tooltip stays inside the screen on hover and on keyboard focus`, async ({
    page,
  }) => {
    await page.setViewportSize(vp)
    await signIn(page)
    await open(page, SCHOOL_PAGE)
    const btn = removeSchool(page)
    await expect(btn).toBeVisible()
    await expectInside(page, btn, await showTip(page, btn, 'hover'), 'hover')
    await expectInside(page, btn, await showTip(page, btn, 'focus'), 'keyboard focus')
  })
}

// The pitch's 320 case (the row wraps and puts "Remove school" at the left)
// no longer happens on today's layout, so pin the button near the left edge to
// prove the tooltip slides right too. `position: absolute` moves it without
// making it the containing block of its own fixed tooltip, as a transform would.
test('320x800: a control near the left edge: its tooltip slides right, inside the screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await signIn(page)
  await open(page, SCHOOL_PAGE)
  const btn = removeSchool(page)
  await btn.evaluate((el) => {
    el.style.position = 'absolute'
    el.style.left = '0px'
  })
  const r = (await btn.boundingBox())!
  expect(r.x + r.width / 2, 'control centre closer to the edge than half its tooltip').toBeLessThan(54)
  const t = await showTip(page, btn, 'hover')
  await expectInside(page, btn, t, 'hover')
  expect(t.left, 'stopped at the left edge').toBeLessThanOrEqual(2)
  await expectInside(page, btn, await showTip(page, btn, 'focus'), 'keyboard focus')
})

for (const width of [375, 320]) {
  for (const [path, as] of [
    ['/app', 'counselor'],
    [SCHOOL_PAGE, 'student'],
  ] as const) {
    test(`${width} ${path} (${as}): every visible [data-tip] control's tooltip stays inside the screen on keyboard focus`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 })
      await signIn(page, as)
      await open(page, path)
      const controls = page.locator('[data-tip]:visible')
      const n = await controls.count()
      expect(n, 'the walk finds controls').toBeGreaterThan(0)
      let walked = 0
      for (let i = 0; i < n; i++) {
        const ctl = controls.nth(i)
        const focusable = await ctl.evaluate((el) => (el as HTMLElement).tabIndex >= 0)
        if (!focusable) continue
        const tip = await ctl.getAttribute('data-tip')
        await expectInside(page, ctl, await showTip(page, ctl, 'focus'), `"${tip}"`)
        walked++
      }
      expect(walked, 'focusable controls walked').toBeGreaterThan(0)
    })
  }
}

test.describe('touch phone', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 375, height: 812 } })
  test('(hover: none): no tooltip shows on a tapped control', async ({ page }) => {
    await signIn(page)
    await open(page, SCHOOL_PAGE)
    expect(await page.evaluate(() => matchMedia('(hover: none)').matches), 'emulated touch phone').toBe(true)
    const btn = removeSchool(page)
    await btn.focus()
    await page.waitForTimeout(SETTLE)
    expect(await btn.evaluate((el) => getComputedStyle(el, '::after').display)).toBe('none')
  })
})
