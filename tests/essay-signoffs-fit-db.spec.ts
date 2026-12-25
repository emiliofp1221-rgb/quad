/**
 * Work item #233, the sign-off names in the footer under an essay.
 *
 * Each person who signs off gets a chip. The row of chips must move names to a
 * second line on a narrow screen, not push the page wider than the window, and
 * must stay on one line on a laptop.
 *
 * One sign-off is real. The others are copies of its chip with another name, so
 * the spec needs one account. Icon sizes are left to #232.
 *
 * Backend: the local test database (the essay workbench needs real realtime).
 */
import { test, expect, type Page } from '@playwright/test'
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

const PASSWORD = 'quadtest123'
const writer = {
  email: `signoffs-${Date.now()}-${Math.floor(Math.random() * 1e6)}@quadtest.dev`, name: 'Maya Signoff', id: '',
}
const FOUR = ['Maya', 'Rosalind', 'Theodore', 'Counselor']
const THREE_LONG = ['Alexandria', 'Christopher', 'Maximiliano']

let admin: SupabaseClient
let essayId = ''

const must = <T,>(r: { data: T; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message)
  return r.data as NonNullable<T>
}

test.beforeAll(async () => {
  test.setTimeout(120_000)
  admin = createClient(ENV.VITE_SUPABASE_URL!, ENV.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const u = await admin.auth.admin.createUser({
    email: writer.email, password: PASSWORD, email_confirm: true,
    user_metadata: { name: writer.name, age_attested: true },
  })
  if (u.error) throw new Error(u.error.message)
  writer.id = u.data.user.id
  const ws = must(await admin.from('workspaces')
    .insert({ name: 'Sign-offs fit', owner_id: writer.id, grad_year: 2027 }).select().single())
  must(await admin.from('workspace_members')
    .insert({ workspace_id: ws.id, user_id: writer.id, role: 'owner', perms: {} }).select())
  essayId = must(await admin.from('essays').insert({
    workspace_id: ws.id, title: 'Forty clocks', kind: 'personal',
    content: 'My grandfather kept forty clocks and none of them agreed.', word_limit: 650,
  }).select().single()).id
  must(await admin.from('essay_reviews')
    .insert({ essay_id: essayId, user_id: writer.id, workspace_id: ws.id }).select())
})

test.afterAll(async () => {
  // The local auth server can hold a call open for minutes: give up after 20 seconds.
  if (!admin || !writer.id) return
  await Promise.race([
    admin.auth.admin.deleteUser(writer.id).catch(() => {}),
    new Promise((done) => setTimeout(done, 20_000)),
  ])
})

const chips = (page: Page) => page.locator('.editor-foot .chip')

async function openEssay(page: Page, width: number) {
  await page.setViewportSize({ width, height: 800 })
  await login(page, { email: writer.email, password: PASSWORD, role: 'student' })
  await page.goto(`/app/essays/${essayId}`)
  await expect(page.locator('.doc-scroll')).toContainText('forty clocks', { timeout: 30_000 })
  await expect(chips(page)).toHaveCount(1)
  await expect(chips(page)).toContainText('Maya')
  await page.evaluate(() => document.fonts.ready)
}

/** Copy the real chip until there is one per name. */
async function signOffAs(page: Page, names: string[]) {
  await chips(page).first().evaluate((real, all) => {
    const named = (chip: Element, name: string) => {
      const words = [...chip.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE)
      words.forEach((n, i) => (n.nodeValue = i === words.length - 1 ? name : ' '))
    }
    for (const name of all.slice(1)) {
      const copy = real.cloneNode(true) as Element
      named(copy, name)
      real.parentElement!.append(copy)
    }
    named(real, all[0])
  }, names)
  expect((await chips(page).allTextContents()).map((t) => t.trim())).toEqual(names)
}

const measure = (page: Page) =>
  page.evaluate(() => {
    const foot = document.querySelector<HTMLElement>('.editor-foot')!
    const box = (el: Element) => {
      const { left, right, top, bottom } = el.getBoundingClientRect()
      return { name: el.textContent!.trim(), left, right, top, bottom }
    }
    const style = getComputedStyle(foot)
    const outer = box(foot)
    return {
      window: window.innerWidth,
      page: document.documentElement.scrollWidth,
      foot: outer,
      height: foot.offsetHeight,
      inner: {
        left: outer.left + parseFloat(style.paddingLeft),
        right: outer.right - parseFloat(style.paddingRight),
      },
      count: box(foot.firstElementChild!),
      chips: [...foot.querySelectorAll('.chip')].map((chip) => {
        const text = document.createRange()
        text.selectNodeContents(chip)
        const t = text.getBoundingClientRect()
        return { ...box(chip), textLeft: t.left, textRight: t.right }
      }),
    }
  })
type Measured = Awaited<ReturnType<typeof measure>>

/** Every way a name could fail to show whole, in words. Empty means all do. */
function hiddenNames(m: Measured): string[] {
  const bad: string[] = []
  for (const [i, c] of m.chips.entries()) {
    if (c.left < m.foot.left - 0.5 || c.right > m.foot.right + 0.5) bad.push(`${c.name} leaves the footer`)
    if (c.textLeft < c.left - 0.5 || c.textRight > c.right + 0.5) bad.push(`${c.name} spills out of its chip`)
    for (const o of m.chips.slice(i + 1))
      if (c.left < o.right - 0.5 && o.left < c.right - 0.5 && c.top < o.bottom - 0.5 && o.top < c.bottom - 0.5)
        bad.push(`${c.name} overlaps ${o.name}`)
  }
  return bad
}

const lines = (m: Measured) => new Set(m.chips.map((c) => Math.round(c.top))).size

for (const [what, names] of [['four names', FOUR], ['three long names', THREE_LONG]] as const) {
  test(`at 320px, ${what} wrap and the page does not scroll sideways`, async ({ page }) => {
    await openEssay(page, 320)
    await signOffAs(page, names)
    const m = await measure(page)
    expect(m.window).toBe(320)
    expect(m.page, 'page width').toBe(m.window)
    expect(hiddenNames(m)).toEqual([])
    expect(lines(m), 'lines of names').toBe(2)
  })
}

test('at 1280px, four names stay on one line at the right, level with the word count', async ({ page }) => {
  await openEssay(page, 1280)
  const one = await measure(page)
  await signOffAs(page, FOUR)
  const m = await measure(page)
  expect(m.page).toBe(m.window)
  expect(hiddenNames(m)).toEqual([])
  expect(lines(m), 'lines of names').toBe(1)
  expect(Math.abs(m.chips.at(-1)!.right - m.inner.right), 'gap at the right end').toBeLessThanOrEqual(0.5)
  const middle = (b: { top: number; bottom: number }) => (b.top + b.bottom) / 2
  expect(Math.abs(middle(m.chips[0]) - middle(m.count)), 'level with the word count').toBeLessThanOrEqual(1)
  expect(m.height, 'footer height, the same as with one name').toBe(one.height)
})
