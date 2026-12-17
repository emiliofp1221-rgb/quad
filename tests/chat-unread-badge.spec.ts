/**
 * The unread count in a Messages conversation row stays a small round badge
 * (work item #90).
 *
 * `.chat-convo-sub span` was meant for the preview text but also matched the
 * badge `<span class="chat-unread">`, and out-ranked `.chat-unread` on
 * specificity. The badge got flex: 1 and stretched into a ~150px pill that
 * squeezed the preview, and it took the preview's muted colour and small font
 * instead of its own inverse colour and 10px.
 *
 * Backend: stubbed (pattern: masthead-reflow.spec.ts). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const COUNSELOR_ID = '00000000-0000-4000-8000-000000000002'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const GROUP_ID = '00000000-0000-4000-8000-0000000000c1'
const DM_ONE = '00000000-0000-4000-8000-0000000000c2'
const DM_MANY = '00000000-0000-4000-8000-0000000000c3'
const EMAIL = 'chat-unread-badge@quadtest.dev'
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
  user_metadata: { name: 'Ana Student' },
  identities: [],
  created_at: NOW,
}

const profile = {
  id: USER_ID,
  name: 'Ana Student',
  email: EMAIL,
  role_hint: 'student',
  onboarded: true,
  created_at: NOW,
}
const counselorProfile = {
  id: COUNSELOR_ID,
  name: 'Daniel Counselor',
  email: 'chat-unread-counselor@quadtest.dev',
  role_hint: 'counselor',
  onboarded: true,
  created_at: NOW,
}

const workspace = { id: WS_ID, name: 'Ana', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW }
const membership = {
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'owner',
  perms: {},
  created_at: NOW,
  profile,
  workspace,
}
const counselorMember = {
  workspace_id: WS_ID,
  user_id: COUNSELOR_ID,
  role: 'editor',
  perms: {},
  created_at: NOW,
  profile: counselorProfile,
  workspace,
}

const conversations = [
  { id: GROUP_ID, workspace_id: WS_ID, kind: 'group', created_at: NOW },
  { id: DM_ONE, workspace_id: WS_ID, kind: 'direct', created_at: NOW },
  { id: DM_MANY, workspace_id: WS_ID, kind: 'direct', created_at: NOW },
]
const participants = [DM_ONE, DM_MANY].flatMap((conversation_id) =>
  [USER_ID, COUNSELOR_ID].map((user_id) => ({ conversation_id, workspace_id: WS_ID, user_id, created_at: NOW })),
)

const LONG_BODY =
  'Hi Ana, your Boston University supplement is due on Friday, so let us look at the second draft together tomorrow.'
const at = (i: number) => new Date(Date.parse(NOW) + i * 60_000).toISOString()
const message = (conversation_id: string, i: number, body: string) => ({
  id: `00000000-0000-4000-8000-${String(1000 + i).padStart(12, '0')}`,
  conversation_id,
  workspace_id: WS_ID,
  author_id: COUNSELOR_ID,
  body,
  created_at: at(i),
})
// One unread message in the team chat (the reported case, previewed as
// "Daniel: Hi Ana, …"); twelve in DM_MANY; none in DM_ONE.
const messages = [
  ...Array.from({ length: 12 }, (_, i) => message(DM_MANY, i, `Note ${i + 1}`)),
  message(GROUP_ID, 20, LONG_BODY),
].sort((a, b) => b.created_at.localeCompare(a.created_at))

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

async function stubBackend(page: Page) {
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
    const url = new URL(req.url())
    const path = url.pathname
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path === '/rest/v1/rpc/open_group_conversation') return json(route, GROUP_ID)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) {
      if (url.searchParams.has('user_id')) return json(route, one ? membership : [membership])
      return json(route, [membership, counselorMember])
    }
    if (req.method() === 'GET' && path.endsWith('/conversations')) return json(route, conversations)
    if (req.method() === 'GET' && path.endsWith('/conversation_participants')) return json(route, participants)
    if (req.method() === 'GET' && path.endsWith('/chat_messages')) {
      const conv = url.searchParams.get('conversation_id')?.replace(/^eq\./, '')
      const rows = conv ? messages.filter((m) => m.conversation_id === conv).reverse() : messages
      return json(route, rows)
    }
    if (req.method() === 'HEAD') return route.fulfill({ status: 200, headers: { 'content-range': '*/0' }, body: '' })
    if (req.method() === 'POST') return route.fulfill({ status: 201, body: '' })
    return json(route, one ? null : [], 200, { 'content-range': '*/0' })
  })

  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})
}

async function openMessages(page: Page) {
  await stubBackend(page)
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/chat')
  await expect(page.locator('.chat-unread')).toHaveCount(2)
  await page.evaluate(() => document.fonts.ready)
}

/** The conversation row (.chat-convo-sub) whose badge reads `count`. */
const subWithBadge = (page: Page, count: string) =>
  page.locator('.chat-convo-sub').filter({ has: page.locator('.chat-unread', { hasText: count }) })

type Box = { x: number; y: number; width: number; height: number }
async function box(page: Page, loc: ReturnType<Page['locator']>): Promise<Box> {
  await loc.evaluate((el) => el.scrollIntoView({ behavior: 'instant', block: 'center' }))
  const b = await loc.boundingBox()
  expect(b).not.toBeNull()
  return b as Box
}

/** WCAG contrast ratio of two CSS rgb()/rgba() colours (alpha ignored). */
function contrast(a: string, b: string): number {
  const lum = (c: string) => {
    const [r, g, bl] = (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number)
    const ch = (v: number) => {
      const s = v / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(bl)
  }
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** Resolve a custom property to its computed colour with a probe span. */
const tokenColor = (page: Page, token: string) =>
  page.evaluate((t) => {
    const s = document.createElement('span')
    s.style.color = `var(${t})`
    document.body.appendChild(s)
    const c = getComputedStyle(s).color
    s.remove()
    return c
  }, token)
const tokenFontSize = (page: Page, token: string) =>
  page.evaluate((t) => {
    const s = document.createElement('span')
    s.style.fontSize = `var(${t})`
    document.body.appendChild(s)
    const f = getComputedStyle(s).fontSize
    s.remove()
    return f
  }, token)

for (const viewport of [
  { width: 375, height: 740 },
  { width: 1280, height: 800 },
]) {
  test(`${viewport.width}px: a 1-unread badge is small, at the row's right end, and the preview takes the rest`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport)
    await openMessages(page)

    const sub = subWithBadge(page, '1').first()
    const badge = sub.locator('.chat-unread')
    const preview = sub.locator(':scope > .u-truncate')
    await expect(badge).toHaveText('1')

    const s = await box(page, sub)
    const b = await box(page, badge)
    const p = await box(page, preview)
    expect(b.width, 'badge width').toBeLessThanOrEqual(24)
    expect(Math.abs(b.x + b.width - (s.x + s.width)), 'badge at the right end').toBeLessThanOrEqual(1)

    const gap = await sub.evaluate((el) => parseFloat(getComputedStyle(el).columnGap) || 0)
    expect(p.width, 'preview wider than badge').toBeGreaterThan(b.width)
    expect(p.width, 'preview uses the rest of the row').toBeGreaterThanOrEqual(s.width - b.width - gap - 2)

    // The badge must not grow to share the row.
    expect(await badge.evaluate((el) => getComputedStyle(el).flexGrow)).toBe('0')
  })
}

test('375px: the preview in the reported case shows more than "…your Bost"', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 })
  await openMessages(page)
  const preview = subWithBadge(page, '1').first().locator(':scope > .u-truncate')
  await expect(preview).toHaveText(`Daniel: ${LONG_BODY}`)
  // How many characters fit: the cut-off text keeps the visible part only.
  const shown = await preview.evaluate((el) => {
    const range = document.createRange()
    const text = el.firstChild as Text
    const right = el.getBoundingClientRect().right
    let n = 0
    for (let i = 1; i <= text.length; i++) {
      range.setStart(text, 0)
      range.setEnd(text, i)
      if (range.getBoundingClientRect().right > right) break
      n = i
    }
    return n
  })
  // Before the fix about 26 characters showed ("Daniel: Hi Ana, your Bost…"); the
  // whole school name now fits with room to spare.
  expect(shown, 'characters of the preview on screen').toBeGreaterThanOrEqual(
    'Daniel: Hi Ana, your Boston University'.length,
  )
})

test('the badge keeps its own colour and 10px, with at least 4.5:1 contrast', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 })
  await openMessages(page)
  const badge = subWithBadge(page, '1').first().locator('.chat-unread')
  const style = await badge.evaluate((el) => {
    const cs = getComputedStyle(el)
    return { color: cs.color, bg: cs.backgroundColor, fontSize: cs.fontSize }
  })
  expect(style.color).toBe(await tokenColor(page, '--text-inverse'))
  expect(style.fontSize).toBe('10px')
  expect(contrast(style.color, style.bg), `${style.color} on ${style.bg}`).toBeGreaterThanOrEqual(4.5)
})

test('a "9+" badge fits on one line, unclipped, and is at most 32px wide', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 })
  await openMessages(page)
  const badge = subWithBadge(page, '9+').first().locator('.chat-unread')
  await expect(badge).toHaveText('9+')
  const b = await box(page, badge)
  expect(b.width).toBeLessThanOrEqual(32)
  const fit = await badge.evaluate((el) => ({
    sw: el.scrollWidth,
    cw: el.clientWidth,
    sh: el.scrollHeight,
    ch: el.clientHeight,
  }))
  expect(fit.sw, 'no horizontal clipping').toBeLessThanOrEqual(fit.cw)
  expect(fit.sh, 'one line, no vertical clipping').toBeLessThanOrEqual(fit.ch)
})

test('a row with no unread messages has no badge and the preview keeps its muted small text', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 })
  await openMessages(page)
  // DM_ONE has no messages, so it has nothing unread.
  const sub = page.locator('.chat-convo-sub').filter({ hasNot: page.locator('.chat-unread') }).first()
  await expect(sub).toBeVisible()
  await expect(sub.locator('.chat-unread')).toHaveCount(0)
  const preview = sub.locator(':scope > .u-truncate')
  const style = await preview.evaluate((el) => {
    const cs = getComputedStyle(el)
    return { color: cs.color, fontSize: cs.fontSize }
  })
  expect(style.color).toBe(await tokenColor(page, '--text-muted'))
  expect(style.fontSize).toBe(await tokenFontSize(page, '--text-xs'))
})
