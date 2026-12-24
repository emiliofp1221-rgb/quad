/**
 * Item #211: on a laptop, every essay row on /app/essays shows its status,
 * "+ desk" and Adapt whole, with nothing printed over anything else.
 *
 * Before the fix the last column was 96px wide and held all three, so "+ desk"
 * printed over the version count and Adapt shrank to nothing.
 *
 * Boxes are measured by their text (Range rects), not by their grid column, so
 * text that spills out of its column is seen.
 *
 * Backend: stubbed (pattern: essays-empty-uc.spec.ts). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'essay-row-layout@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600
const ACCESS_TOKEN = [
  b64url({ alg: 'HS256', typ: 'JWT' }),
  b64url({ sub: USER_ID, email: EMAIL, role: 'authenticated', aud: 'authenticated', exp }),
  'sig',
].join('.')
const user = {
  id: USER_ID, aud: 'authenticated', role: 'authenticated', email: EMAIL,
  app_metadata: { provider: 'email' }, user_metadata: { name: 'Row Tester' }, identities: [], created_at: NOW,
}
const profile = { id: USER_ID, name: 'Row Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }

type Who = { role: 'owner' | 'supporter'; perms: Record<string, string> }
const STUDENT: Who = { role: 'owner', perms: {} }
const VIEWER: Who = { role: 'supporter', perms: { essays: 'view' } }

/* ---------------- the rows ---------------- */

type Status = 'awaiting_feedback' | 'feedback_in' | 'drafting' | 'final' | 'not_started'
type Seed = { title: string; status: Status; versions: number; desk?: boolean; piq?: number; due?: string; words?: number }

const LONG = 'Describe a community you belong to and the place you have made for yourself within it'
const seeds: Seed[] = []
for (const status of ['awaiting_feedback', 'feedback_in', 'not_started', 'drafting'] as const)
  for (const desk of [false, true])
    for (const versions of [1, 3])
      seeds.push({ title: `Row ${status} ${desk ? 'desk' : 'pile'} ${versions}`, status, versions, desk })
seeds.push({ title: `${LONG} pile`, status: 'awaiting_feedback', versions: 3 })
seeds.push({ title: 'Row eleven versions', status: 'awaiting_feedback', versions: 11 })
seeds.push({ title: 'Row over the limit', status: 'awaiting_feedback', versions: 2, words: 1204 })
seeds.push({ title: 'Row final', status: 'final', versions: 3 })
seeds.push({ title: 'Row PIQ', status: 'awaiting_feedback', versions: 3, piq: 1 })
/* Long titles that grow one short word at a time, so that at every width some
   of them end just where the due date would split. */
for (let n = 0; n < 24; n++)
  seeds.push({ title: `Due ${'an essay of my own '.repeat(2)}${'so '.repeat(n)}${n}`, status: 'drafting', versions: 3, desk: true, due: '2027-01-13' })

const MIRROR = { awaiting_feedback: 'in_review', feedback_in: 'in_review', drafting: 'drafting', final: 'final', not_started: 'not_started' }
const id = (kind: string, i: number, v = 0) => `00000000-0000-4000-${kind}-${String(i * 100 + v).padStart(12, '0')}`

function build() {
  const essays = seeds.map((s, i) => ({
    id: id('8001', i), workspace_id: WS_ID, title: s.title, prompt: '', word_limit: 650, kind: 'supplement',
    list_school_id: null, status: MIRROR[s.status], content: 'word '.repeat(s.words ?? 312).trim(),
    last_edited_by: null, last_edited_at: null,
    // "Not started" is the essay's own label: it shows when no version is active.
    active_draft_id: s.status === 'not_started' ? null : id('8002', i, 1),
    on_deck_at: s.desk ? new Date().toISOString() : null, due_date: s.due ?? null,
    activity_entry_id: null, activity_section: null, uc_piq_number: s.piq ?? null, created_at: NOW, updated_at: NOW,
  }))
  const drafts = seeds.flatMap((s, i) =>
    Array.from({ length: s.versions }, (_, v) => ({
      id: id('8002', i, v + 1), essay_id: id('8001', i), workspace_id: WS_ID, draft_number: v + 1, name: null,
      status: s.status === 'not_started' ? 'drafting' : s.status, content: '', content_rich: null,
      frozen: false, frozen_at: null, created_at: NOW,
    })))
  return { essays, drafts }
}

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

/** Opens the Essays page; returns the essay updates the page sends. */
async function openEssays(page: Page, who: Who = STUDENT) {
  const { essays, drafts } = build()
  const updates: Array<{ id: string; body: Record<string, unknown> }> = []
  const membership = {
    workspace_id: WS_ID, user_id: USER_ID, role: who.role, perms: who.perms, created_at: NOW, profile,
    workspace: { id: WS_ID, name: 'Row Test Workspace', owner_id: USER_ID, grad_year: 2027, home_state: 'CA', created_at: NOW },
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
    const url = new URL(req.url())
    const path = url.pathname
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (path.endsWith('/essays') && req.method() === 'PATCH') {
      const target = (url.searchParams.get('id') ?? '').replace('eq.', '')
      const body = req.postDataJSON() as Record<string, unknown>
      updates.push({ id: target, body })
      Object.assign(essays.find((e) => e.id === target) ?? {}, body)
      return route.fulfill({ status: 204, body: '' })
    }
    if (path.endsWith('/essays') && req.method() === 'GET') return json(route, one ? essays[0] : essays)
    if (path.endsWith('/essay_drafts') && req.method() === 'GET') return json(route, one ? drafts[0] : drafts)
    return json(route, one ? null : [], 200, { 'content-range': '*/0' })
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/essays')
  await expect(rows(page)).toHaveCount(seeds.length)
  await page.evaluate(() => document.fonts.ready)
  return { updates }
}

const rows = (page: Page) => page.locator('main .rows .row').filter({ has: page.locator('.essay-row-title') })
const rowOf = (page: Page, title: string) =>
  rows(page).filter({ has: page.getByRole('link', { name: title, exact: true }) })
const deskIn = (page: Page, title: string) => rowOf(page, title).locator('.desk-add')
const adaptIn = (page: Page, title: string) => rowOf(page, title).locator('.essay-reuse')

/* ---------------- measuring ---------------- */

type Box = { l: number; t: number; r: number; b: number }
type RowBoxes = {
  title: string
  /** What each part prints, line by line. A part the row doesn't show is []. */
  parts: { title: Box[]; words: Box[]; versions: Box[]; desk: Box[]; adapt: Box[]; status: Box[] }
  titleColumn: number
  titleHeight: number
  deskLines: number
  dueLines: number
}

/** Every essay row's boxes, relative to the row's own top left corner. */
const measure = (page: Page): Promise<RowBoxes[]> =>
  rows(page).evaluateAll((els) =>
    els.map((row) => {
      const o = row.getBoundingClientRect()
      const rel = (r: DOMRect) => ({ l: r.left - o.left, t: r.top - o.top, r: r.right - o.left, b: r.bottom - o.top })
      const text = (el: Element | null | undefined) => {
        if (!el) return []
        const range = document.createRange()
        range.selectNodeContents(el)
        return [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).map(rel)
      }
      // A control or pill counts whole, plus any text that spills out of it.
      const whole = (el: Element | null | undefined) => (el ? [rel(el.getBoundingClientRect()), ...text(el)] : [])
      const lines = (boxes: Array<{ t: number }>) => new Set(boxes.map((b) => Math.round(b.t))).size
      const cell = row.firstElementChild!
      const metas = row.querySelectorAll('.meta')
      const desk = row.querySelector('.desk-add')
      const tags = [...row.querySelectorAll('.tag')].filter((t) => !cell.contains(t))
      const due = [...cell.querySelectorAll('.rsub')].find((s) => /^due /.test(s.textContent ?? ''))
      return {
        title: row.querySelector('strong')!.textContent!,
        parts: {
          title: text(cell), words: text(metas[0]), versions: text(metas[1]),
          desk: whole(desk), adapt: whole(row.querySelector('.essay-reuse')), status: whole(tags[0]),
        },
        titleColumn: cell.getBoundingClientRect().width,
        titleHeight: cell.getBoundingClientRect().height,
        deskLines: lines(text(desk)),
        dueLines: lines(text(due)),
      }
    }),
  )

/** "title: a over b" for every pair of different parts that share more than half a pixel. */
function overlaps(all: RowBoxes[]): string[] {
  const out: string[] = []
  for (const row of all) {
    const parts = Object.entries(row.parts)
    parts.forEach(([a, as], i) => {
      for (const [b, bs] of parts.slice(i + 1))
        if (as.some((x) => bs.some((y) =>
          Math.min(x.r, y.r) - Math.max(x.l, y.l) > 0.5 && Math.min(x.b, y.b) - Math.max(x.t, y.t) > 0.5)))
          out.push(`${row.title}: ${a} over ${b}`)
    })
  }
  return out
}

function expectWhole(all: RowBoxes[], who: Who) {
  expect(all).toHaveLength(seeds.length)
  expect(overlaps(all)).toEqual([])
  for (const row of all) {
    const seed = seeds.find((s) => s.title === row.title)!
    const edits = who === STUDENT
    expect(row.parts.status.length, `${row.title}: status`).toBeGreaterThan(0)
    expect(row.parts.versions.length > 0, `${row.title}: version count`).toBe(seed.versions > 1)
    expect(row.deskLines, `${row.title}: lines of + desk`).toBe(edits && !seed.desk && seed.status !== 'final' ? 1 : 0)
    expect(row.parts.adapt.length > 0, `${row.title}: offers Adapt`).toBe(edits && !seed.piq)
    const [adapt] = row.parts.adapt
    if (adapt) {
      expect(adapt.r - adapt.l, `${row.title}: Adapt width`).toBeGreaterThanOrEqual(26)
      expect(adapt.b - adapt.t, `${row.title}: Adapt height`).toBeGreaterThanOrEqual(26)
    }
  }
}

function expectAligned(all: RowBoxes[]) {
  const same = (xs: number[], what: string) => expect(Math.max(...xs) - Math.min(...xs), what).toBeLessThan(0.5)
  same(all.map((r) => r.parts.words[0].l), 'word counts start together')
  same(all.filter((r) => r.parts.versions.length).map((r) => r.parts.versions[0].l), 'version counts start together')
  same(all.map((r) => r.parts.status[0].r), 'statuses end together')
}

/* ---------------- laptop, mouse ---------------- */

const AWAITING = 'Row awaiting_feedback pile 3'

/** Width of the window, and of the title column before #211 (measured at 586c1b0). */
for (const [width, titleBefore] of [[901, 493], [1024, 616], [1360, 712]] as const) {
  test.describe(`${width}px, mouse`, () => {
    test.use({ viewport: { width, height: 850 } })

    test('done 1, 2, 3, 4: nothing overlaps, Adapt is whole, and the columns line up', async ({ page }) => {
      await openEssays(page)
      const atRest = await measure(page)
      expectWhole(atRest, STUDENT)
      expectAligned(atRest)
      for (const r of atRest) expect(r.titleColumn, r.title).toBeGreaterThanOrEqual(titleBefore - 40)
    })

    test('done 1: hover and keyboard focus show the controls and move nothing', async ({ page }) => {
      await openEssays(page)
      const atRest = await measure(page)
      await expect(adaptIn(page, AWAITING)).toHaveCSS('opacity', '0')

      await rowOf(page, AWAITING).hover()
      await expect(deskIn(page, AWAITING)).toHaveCSS('opacity', '1')
      await expect(adaptIn(page, AWAITING)).toHaveCSS('opacity', '1')
      expect(await measure(page)).toEqual(atRest)
      expect(overlaps(await measure(page))).toEqual([])

      await page.mouse.move(0, 0)
      await rowOf(page, AWAITING).getByRole('link').focus()
      for (const control of [deskIn(page, AWAITING), adaptIn(page, AWAITING)]) {
        await page.keyboard.press('Tab')
        await expect(control).toBeFocused()
        await expect(control).toHaveCSS('opacity', '1')
        expect(await measure(page)).toEqual(atRest)
      }
    })

    test('done 2: a mouse click on Adapt opens the dialog, and on + desk puts the essay on the desk', async ({ page }) => {
      const { updates } = await openEssays(page)
      await clickMiddle(page, AWAITING, '.essay-reuse')
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toHaveCount(0)

      await clickMiddle(page, AWAITING, '.desk-add')
      await expect(deskIn(page, AWAITING)).toHaveCount(0)
      await expect(rowOf(page, AWAITING).locator('.tag-clay')).toBeVisible()
      const target = id('8001', seeds.findIndex((s) => s.title === AWAITING))
      await expect.poll(() => updates.map((u) => [u.id, typeof u.body.on_deck_at])).toEqual([[target, 'string']])
    })

    test('done 5: read only, the status is clear of the counts', async ({ page }) => {
      await openEssays(page, VIEWER)
      const all = await measure(page)
      expectWhole(all, VIEWER)
      expectAligned(all)
    })

    test('done 8: a due date stays on one line, and keeping it whole adds no line to a row that had it whole', async ({ page }) => {
      await openEssays(page)
      const dated = seeds.filter((s) => s.due).length
      const now = (await measure(page)).filter((r) => r.dueLines > 0)
      expect(now).toHaveLength(dated)
      expect(now.filter((r) => r.dueLines > 1).map((r) => r.title)).toEqual([])

      // The same rows with the date free to split, as it was.
      await page.addStyleTag({ content: '.row .rsub { white-space: normal !important; }' })
      const free = (await measure(page)).filter((r) => r.dueLines > 0)
      expect(free.some((r) => r.dueLines > 1), 'the titles reach the splitting point').toBe(true)
      free.forEach((r, i) => { if (r.dueLines === 1) expect(now[i].titleHeight, r.title).toBeCloseTo(r.titleHeight, 0) })
    })
  })
}

/** A real click at the control's middle, with no waiting for it to become clickable. */
async function clickMiddle(page: Page, title: string, control: string) {
  await rowOf(page, title).scrollIntoViewIfNeeded()
  await rowOf(page, title).hover()
  const at = await rowOf(page, title).locator(control).boundingBox()
  expect(at!.width, `${control} has a width`).toBeGreaterThan(0)
  await page.mouse.click(at!.x + at!.width / 2, at!.y + at!.height / 2)
}

/* ---------------- wide touch screen ---------------- */

test.describe('1024px, touch', () => {
  test.use({ viewport: { width: 1024, height: 850 }, hasTouch: true, isMobile: true })

  test('done 6: both controls always show, whole and clear of everything, and a tap works', async ({ page }) => {
    await openEssays(page)
    expect(await page.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches)).toBe(false)
    await expect(deskIn(page, AWAITING)).toHaveCSS('opacity', '1')
    await expect(adaptIn(page, AWAITING)).toHaveCSS('opacity', '1')
    const all = await measure(page)
    expectWhole(all, STUDENT)
    expectAligned(all)

    await adaptIn(page, AWAITING).tap({ timeout: 5000 })
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await deskIn(page, AWAITING).tap({ timeout: 5000 })
    await expect(deskIn(page, AWAITING)).toHaveCount(0)
  })
})

/* ---------------- phone: a guard, passes before and after ---------------- */

for (const width of [320, 375]) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 812 } })
    test('done 7: the two counts still share a line on a phone', async ({ page }) => {
      await openEssays(page)
      for (const r of (await measure(page)).filter((x) => x.parts.versions.length)) {
        expect(r.parts.versions[0].t, r.title).toBeCloseTo(r.parts.words[0].t, 0)
        expect(r.parts.versions[0].l, r.title).toBeGreaterThan(r.parts.words[0].r)
      }
    })
  })
}
