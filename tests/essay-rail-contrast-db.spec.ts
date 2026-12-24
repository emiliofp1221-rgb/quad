/**
 * Work item #202, essay Feedback rail: settled comments and the small labels
 * around them read at 4.5:1 (WCAG 1.4.3), with the settled fold open.
 *
 * Unlike `lowContrast` in text-muted-contrast-browser.spec.ts, the measure here
 * counts opacity: every element's own opacity fades it and all it holds, the
 * way the browser paints it. Without that, a card at opacity 0.7 passes.
 *
 * The label colour and the card fade are separate tests, so each cause fails on
 * its own. Settled-card checks look only inside `.resolved-fold`.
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

const WIDTHS = [375, 1280]
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
const email = `rail-contrast-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'
const NAME = 'Maya Contrast'
const RESOLVED_BODY = 'The second paragraph repeats the first.'
const ACCEPTED_BODY = 'A shorter opening reads better.'

let admin: SupabaseClient
let userId = ''
let essayId = ''

test.beforeAll(async () => {
  // Creating users can stall on the local auth server.
  test.setTimeout(120_000)
  admin = createClient(ENV.VITE_SUPABASE_URL!, ENV.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const u = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: NAME, age_attested: true },
  })
  if (u.error) throw new Error(u.error.message)
  userId = u.data.user!.id
  const ws = await admin
    .from('workspaces')
    .insert({ name: 'Rail contrast', owner_id: userId, grad_year: 2027 })
    .select()
    .single()
  if (ws.error) throw new Error(ws.error.message)
  const mem = await admin
    .from('workspace_members')
    .insert([{ workspace_id: ws.data.id, user_id: userId, role: 'owner', perms: {} }])
  if (mem.error) throw new Error(mem.error.message)
  const essay = await admin
    .from('essays')
    .insert({ workspace_id: ws.data.id, title: 'Contrast statement', kind: 'personal', content: 'A draft to read.' })
    .select()
    .single()
  if (essay.error) throw new Error(essay.error.message)
  essayId = essay.data.id
  const base = { workspace_id: ws.data.id, entity_type: 'essay', entity_id: essayId, author_id: userId }
  const rows = await admin.from('comments').insert([
    { ...base, body: 'Strong ending.', status: 'open', suggestion: null, kind: 'comment' },
    { ...base, body: RESOLVED_BODY, status: 'resolved', suggestion: null, kind: 'comment' },
    {
      ...base,
      body: ACCEPTED_BODY,
      status: 'accepted',
      suggestion: { original: 'A draft', replacement: 'Draft' },
      kind: 'suggestion',
    },
  ])
  if (rows.error) throw new Error(rows.error.message)
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (admin && userId) await admin.auth.admin.deleteUser(userId).catch(() => {})
})

async function openFold(page: Page) {
  await login(page, { email, password: PASSWORD, role: 'student' })
  await page.goto(`/app/essays/${essayId}`)
  const fold = page.locator('.rail-body .resolved-fold')
  await expect(fold).toHaveCount(1, { timeout: 15_000 })
  await fold.locator('summary').click()
  await expect(fold.locator('.note-card')).toHaveCount(2)
  await expect(fold.getByText(RESOLVED_BODY)).toBeVisible()
  return fold
}

type Measured = { sel: string; text: string; ratio: number; need: number }

/** Contrast of every visible text-owning element inside `within`, opacity included. */
async function measure(page: Page, within: string): Promise<Measured[]> {
  return page.evaluate((within) => {
    type RGBA = [number, number, number, number]
    const cv = document.createElement('canvas')
    cv.width = cv.height = 1
    const ctx = cv.getContext('2d', { willReadFrequently: true })!
    // Let the browser parse any colour syntax.
    const parse = (c: string): RGBA => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = c
      ctx.fillRect(0, 0, 1, 1)
      const d = ctx.getImageData(0, 0, 1, 1).data
      return [d[0], d[1], d[2], d[3] / 255]
    }
    const over = (t: RGBA, u: RGBA): RGBA => {
      const a = t[3] + u[3] * (1 - t[3])
      if (a === 0) return [0, 0, 0, 0]
      const mix = (i: number) => (t[i] * t[3] + u[i] * u[3] * (1 - t[3])) / a
      return [mix(0), mix(1), mix(2), a]
    }
    const lum = (c: RGBA) => {
      const f = (v: number) => {
        v /= 255
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])
    }
    const out: Measured[] = []
    for (const root of Array.from(document.querySelectorAll(within))) {
      for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
        if (!Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent!.trim())) continue
        const cs = getComputedStyle(el)
        const r = el.getBoundingClientRect()
        if (r.width <= 1 || r.height <= 1 || cs.visibility !== 'visible') continue
        // WCAG 1.4.3 exempts disabled controls.
        if (el.closest(':disabled, [aria-disabled="true"]')) continue
        // Paint from the text outwards: each ancestor's fill goes behind, then
        // its opacity fades everything painted so far.
        let fg = parse(cs.color)
        let bg: RGBA = [0, 0, 0, 0]
        for (let e: Element | null = el; e; e = e.parentElement) {
          const s = getComputedStyle(e)
          const fill = parse(s.backgroundColor)
          const o = Number(s.opacity)
          fg = over(fg, fill)
          bg = over(bg, fill)
          fg = [fg[0], fg[1], fg[2], fg[3] * o]
          bg = [bg[0], bg[1], bg[2], bg[3] * o]
        }
        const a = lum(over(fg, [255, 255, 255, 1]))
        const b = lum(over(bg, [255, 255, 255, 1]))
        const px = parseFloat(cs.fontSize)
        const large = px >= 24 || (px >= 18.66 && Number(cs.fontWeight) >= 700)
        out.push({
          sel: `${el.tagName.toLowerCase()}.${(el.getAttribute('class') ?? '').trim().split(/\s+/).join('.')}`,
          text: el.textContent!.trim().slice(0, 50),
          ratio: Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100,
          need: large ? 3 : 4.5,
        })
      }
    }
    return out
  }, within)
}

const tooFaint = (all: Measured[]) =>
  all.filter((m) => m.ratio < m.need).map((m) => `${m.ratio}:1 ${m.sel} "${m.text}"`)

test('the section labels and the fold summary reach 4.5:1', async ({ page }) => {
  await openFold(page)
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 })
    for (const sel of ['.rail-body .u-caps', '.rail-body .resolved-fold summary']) {
      const seen = await measure(page, sel)
      expect(seen.length, `${sel} at ${width}`).toBeGreaterThan(0)
      expect(tooFaint(seen), `${sel} at ${width}`).toEqual([])
    }
  }
})

test('every word in a settled card reaches 4.5:1, opacity counted', async ({ page }) => {
  const fold = await openFold(page)
  // The state is still said in words.
  await expect(fold.locator('.note-card', { hasText: RESOLVED_BODY }).locator('.chip')).toHaveText('resolved')
  await expect(fold.locator('.note-card', { hasText: ACCEPTED_BODY }).locator('.chip')).toHaveText('accepted')
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 })
    const seen = await measure(page, '.rail-body .resolved-fold .note-card')
    // Each part of the card was really measured.
    for (const part of [/\.avatar/, /^strong/, /\.chip/, /^p\./, /^button/])
      expect(seen.some((m) => part.test(m.sel)), `${part} measured at ${width}`).toBe(true)
    expect(tooFaint(seen), `settled cards at ${width}`).toEqual([])
  }
})

test('all text in the Feedback rail reaches 4.5:1 with the fold open', async ({ page }) => {
  await openFold(page)
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 })
    expect(tooFaint(await measure(page, '.rail-body')), `rail at ${width}`).toEqual([])
  }
})

test('a settled card looks quieter than an open one without fading', async ({ page }) => {
  const fold = await openFold(page)
  await page.mouse.move(0, 0) // an open card under the pointer gets its own look
  const look = (el: Element) => {
    const s = getComputedStyle(el)
    return { background: s.backgroundColor, shadow: s.boxShadow, opacity: s.opacity }
  }
  const settled = await fold.locator('.note-card', { hasText: RESOLVED_BODY }).evaluate(look)
  const open = await page.locator('.rail-body > .note-card:not(.settled)').first().evaluate(look)
  expect(settled.opacity).toBe('1')
  expect(settled.background).not.toBe(open.background)
  expect(open.shadow).not.toBe('none')
  expect(settled.shadow).toBe('none')
  // The status chip must not vanish into the card.
  const chip = await fold.locator('.note-card .chip').first().evaluate(look)
  expect(chip.background).not.toBe(settled.background)
})
