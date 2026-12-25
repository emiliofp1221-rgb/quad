/**
 * Work item #206, the essay editor's formatting toolbar on narrow screens.
 *
 * "The controls" are Undo, Redo, Check spelling, Bold, Italic, Underline and
 * Expand (Collapse in the expanded view). Each layout is measured in the real
 * editor: every control inside the box and on top, no two overlapping, none
 * over the essay or over the word count.
 *
 * Every measurement also asserts which pointer is on. Touch emulation can drop
 * after a tall screenshot, and mouse-sized buttons would then pass as touch.
 *
 * Backend: the local test database (the essay workbench needs real realtime).
 */
import { test, expect, type Browser, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })
const ENV = process.env

test.skip(
  !ENV.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)

const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
const PASSWORD = 'quadtest123'
const writer = { email: `toolbar-writer-${stamp}@quadtest.dev`, name: 'Maya Toolbar', id: '' }
const reader = { email: `toolbar-reader-${stamp}@quadtest.dev`, name: 'Rae Toolbar', id: '' }
const ESSAY = Array.from(
  { length: 30 },
  (_, i) => `Paragraph ${i + 1}. My grandfather kept forty clocks and none of them agreed, so I wound each one.`,
).join('\n')

let admin: SupabaseClient
let essayId = ''

const must = <T,>(r: { data: T; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message)
  return r.data as NonNullable<T>
}

test.beforeAll(async () => {
  test.setTimeout(120_000)
  admin = createClient(ENV.VITE_SUPABASE_URL!, ENV.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  for (const who of [writer, reader]) {
    const u = await admin.auth.admin.createUser({
      email: who.email, password: PASSWORD, email_confirm: true, user_metadata: { name: who.name, age_attested: true },
    })
    if (u.error) throw new Error(u.error.message)
    who.id = u.data.user.id
  }
  const ws = must(await admin.from('workspaces')
    .insert({ name: 'Toolbar fit', owner_id: writer.id, grad_year: 2027 }).select().single())
  must(await admin.from('workspace_members').insert([
    { workspace_id: ws.id, user_id: writer.id, role: 'owner', perms: {} },
    { workspace_id: ws.id, user_id: reader.id, role: 'viewer', perms: { essays: 'view' } },
  ]).select())
  essayId = must(await admin.from('essays').insert({
    workspace_id: ws.id, title: 'A long title about the clock shop, my grandfather and forty clocks',
    kind: 'personal', content: ESSAY, word_limit: 650,
  }).select().single()).id
})

test.afterAll(async () => {
  // The local auth server can hold a call open for minutes. A stalled clean-up
  // is not a failed layout, so give up on it after 20 seconds.
  const cleanUp = [writer, reader].filter((w) => admin && w.id)
    .map((w) => admin.auth.admin.deleteUser(w.id).catch(() => {}))
  await Promise.race([Promise.all(cleanUp), new Promise((done) => setTimeout(done, 20_000))])
})

async function openEssay(browser: Browser, touch: boolean, width: number, who = writer): Promise<Page> {
  const context = await browser.newContext({
    baseURL: 'http://localhost:5199', reducedMotion: 'reduce', viewport: { width, height: 800 },
    ...(touch ? { hasTouch: true, isMobile: true } : {}),
  })
  const page = await context.newPage()
  await login(page, { email: who.email, password: PASSWORD, role: 'student' })
  await page.goto(`/app/essays/${essayId}`)
  await expect(page.locator('.doc-scroll')).toContainText('Paragraph 30.', { timeout: 30_000 })
  return page
}

async function setExpanded(page: Page, on: boolean) {
  const button = page.locator('.doc-expand')
  if ((await button.getAttribute('aria-pressed')) !== String(on)) await button.click()
  await expect(button).toHaveAttribute('aria-pressed', String(on))
}

type Box = { name: string; l: number; t: number; r: number; b: number; hit: boolean }

/** Everything in the box's top strip, relative to the inside of the box's border. */
const measure = (page: Page) =>
  page.evaluate(async () => {
    // Reduced motion gives every property a 0.01ms transition, so the first
    // read after a change still sees the old size. Let two frames pass.
    for (let i = 0; i < 2; i++) await new Promise((done) => requestAnimationFrame(done))
    const wrap = document.querySelector<HTMLElement>('.doc-wrap')!
    const scroll = document.querySelector<HTMLElement>('.doc-scroll')!
    document.querySelector('.doc-expand')!.scrollIntoView({ block: 'center', behavior: 'instant' })
    const w = wrap.getBoundingClientRect()
    const [x, y] = [w.left + wrap.clientLeft, w.top + wrap.clientTop]
    const box = (el: Element, name: string) => {
      const r = el.getBoundingClientRect()
      const at = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)
      return { name, l: r.left - x, t: r.top - y, r: r.right - x, b: r.bottom - y, hit: !!at && el.contains(at) }
    }
    const visible = (el: Element) => el.getClientRects().length > 0
    const toolbar = document.querySelector('.doc-toolbar')
    const textAt = () => scroll.getBoundingClientRect().top - y
    scroll.scrollTop = 0
    const top = textAt()
    scroll.scrollTop = 600
    const scrolled = { by: scroll.scrollTop, top: textAt() }
    const out = {
      coarse: matchMedia('(pointer: coarse)').matches,
      width: wrap.clientWidth,
      height: wrap.clientHeight,
      sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      toolbarHides: toolbar
        ? toolbar.scrollWidth > toolbar.clientWidth + 1 || toolbar.scrollHeight > toolbar.clientHeight + 1 : false,
      pill: toolbar ? box(toolbar, 'toolbar') : null,
      controls: [...document.querySelectorAll('.doc-toolbar .btn-icon, .doc-expand')].map((el) =>
        box(el, el.getAttribute('aria-label')!)),
      labels: [...document.querySelectorAll('.doc-focus-bar > span')].filter(visible).map((el) => {
        const r = document.createRange()
        r.selectNodeContents(el)
        return { ...box(el, el.textContent!), textWidth: r.getBoundingClientRect().width }
      }),
      top,
      scrolled,
    }
    scroll.scrollTop = 0
    return out
  })
type Measured = Awaited<ReturnType<typeof measure>>

const overlap = (a: Box, b: Box) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5

/** Everything wrong with a layout, in words. Empty means it is right. */
function problems(m: Measured, touch: boolean, expanded: boolean, controls = 7): string[] {
  const bad: string[] = []
  if (m.coarse !== touch) bad.push(`pointer: coarse is ${m.coarse}`)
  if (m.controls.length !== controls) bad.push(`${m.controls.length} controls`)
  if (m.sideways > 0) bad.push(`the page scrolls ${m.sideways}px sideways`)
  if (m.toolbarHides) bad.push('the toolbar hides some of its content')
  const size = touch ? 44 : 36
  for (const [i, c] of m.controls.entries()) {
    const at = `${c.name} (${[c.l, c.t, c.r, c.b].map(Math.round).join(', ')})`
    if (c.l < 0 || c.t < 0 || c.r > m.width || c.b > m.height) bad.push(`${at} is cut off by the ${m.width}px box`)
    if (!c.hit) bad.push(`${at} is covered`)
    if (Math.abs(c.r - c.l - size) > 0.5 || Math.abs(c.b - c.t - size) > 0.5) bad.push(`${at} is not ${size}px`)
    if (c.b > m.top + 0.5) bad.push(`${at} covers the essay, which starts at ${m.top}`)
    if (c.b > m.scrolled.top + 0.5) bad.push(`${at} covers the scrolled essay`)
    for (const other of m.controls.slice(i + 1)) if (overlap(c, other)) bad.push(`${at} overlaps ${other.name}`)
    for (const label of m.labels) if (overlap(c, label)) bad.push(`${at} covers "${label.name}"`)
  }
  const expand = m.controls.find((c) => /editor/.test(c.name))
  // The two boxes may share a strip on phones, where neither has an edge to see.
  if (m.pill && expand && overlap(m.pill, expand)) bad.push('the toolbar box overlaps Expand')
  if (m.scrolled.by < 100) bad.push('the essay did not scroll')
  if (expanded && m.labels.length < 2) bad.push('the word count or save state is missing')
  for (const l of m.labels) {
    if (l.l < 0 || l.r > m.width || l.t < 0 || l.b > m.top + 0.5) bad.push(`"${l.name}" leaves the strip`)
    if (m.pill && overlap(l, m.pill)) bad.push(`"${l.name}" is under the toolbar`)
  }
  for (const l of m.labels.slice(-2)) if (l.textWidth > l.r - l.l + 1) bad.push(`"${l.name}" is cut short`)
  return bad
}

/** The longest count and save state the app can show. */
const longLabels = (page: Page) =>
  page.evaluate(() => {
    const spans = [...document.querySelectorAll('.doc-focus-bar > .doc-focus-meta:not(.doc-focus-version)')]
    for (const [i, text] of ['10000 / 4000 characters', 'Unsaved…'].entries())
      spans[i].childNodes.forEach((n, k) => (n.nodeValue = k === 0 ? text : ''))
  })

const NARROW = [320, 359, 360, 375, 700]
const WIDE = [701, 768, 800, 801, 980, 981, 1024, 1200, 1201, 1360]

for (const touch of [true, false]) {
  const pointer = touch ? 'touch' : 'mouse'
  for (const [name, widths] of [['narrow', NARROW], ['wide', WIDE]] as const) {
    test(`${pointer}, ${name}: every control fits and covers nothing`, async ({ browser }) => {
      test.setTimeout(120_000)
      const page = await openEssay(browser, touch, widths[0])
      const bad: string[] = []
      for (const expanded of [false, true]) {
        await setExpanded(page, expanded)
        for (const width of widths) {
          await page.setViewportSize({ width, height: 800 })
          const found = problems(await measure(page), touch, expanded)
          if (expanded) {
            await longLabels(page)
            found.push(...problems(await measure(page), touch, expanded).map((p) => `long count: ${p}`))
          }
          bad.push(...found.map((p) => `${width}px${expanded ? ' expanded' : ''}: ${p}`))
        }
      }
      expect(bad).toEqual([])
      await page.context().close()
    })
  }
}

test('at 320px the box keeps the 290px the toolbar needs, and Undo comes first', async ({ browser }) => {
  const page = await openEssay(browser, true, 320)
  const m = await measure(page)
  expect(m.coarse).toBe(true)
  expect(m.width).toBeGreaterThanOrEqual(290)
  const [expand, undo, ...rest] = m.controls
  expect(expand.name).toMatch(/editor/)
  expect(undo.name).toBe('Undo')
  for (const c of rest) expect(c.t > undo.t || c.l > undo.l, `${c.name} comes after Undo`).toBe(true)
  await page.context().close()
})

test('reading only: the strip is one row, with no empty toolbar row', async ({ browser }) => {
  const page = await openEssay(browser, true, 375, reader)
  await expect(page.locator('.doc-toolbar')).toHaveCount(0)
  for (const expanded of [false, true]) {
    await setExpanded(page, expanded)
    const m = await measure(page)
    expect(problems(m, true, expanded, 1)).toEqual([])
    expect(m.top - m.controls[0].b, 'space between Expand and the essay').toBeLessThan(12)
  }
  await page.context().close()
})

test('with a keyboard, the focus outline sits inside each control and Tab order holds', async ({ browser }) => {
  const page = await openEssay(browser, false, 320)
  // Type first, so Undo is enabled; then undo once, so Redo is too.
  await page.locator('.doc-scroll .ProseMirror').click()
  await page.keyboard.type('Two words')
  await page.waitForTimeout(700) // the history groups typing within 500ms
  await page.keyboard.type(' more')
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeEnabled()
  await page.locator('.doc-expand').focus()
  const seen: string[] = []
  for (let i = 0; i < 7; i++) {
    if (i) await page.keyboard.press('Tab')
    const f = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement
      const s = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      const w = document.querySelector('.doc-wrap')!.getBoundingClientRect()
      const out = parseFloat(s.outlineOffset) + parseFloat(s.outlineWidth)
      return {
        name: el.getAttribute('aria-label')!, style: s.outlineStyle, reach: out,
        inside: r.left >= w.left && r.right <= w.right && r.top >= w.top && r.bottom <= w.bottom,
      }
    })
    seen.push(f.name)
    if (i) expect(f.style, `${f.name} shows its outline`).toBe('solid')
    expect(f.reach, `${f.name}: outline past its own edge`).toBeLessThanOrEqual(0)
    expect(f.inside, `${f.name} is inside the box`).toBe(true)
  }
  expect(seen.slice(1)).toEqual(['Undo', 'Redo', 'Check spelling', 'Bold', 'Italic', 'Underline'])
  await page.context().close()
})

test('Bold keeps the text selection at 320px on touch', async ({ browser }) => {
  const page = await openEssay(browser, true, 320)
  await page.locator('.doc-scroll .ProseMirror p').first().click({ clickCount: 3 })
  const selected = () => page.evaluate(() => getSelection()!.toString().trim())
  const before = await selected()
  expect(before).toContain('Paragraph 1.')
  const bold = page.getByRole('button', { name: 'Bold', exact: true })
  await bold.click()
  await expect(bold).toHaveAttribute('aria-pressed', 'true')
  expect(await selected()).toBe(before)
  await page.context().close()
})
