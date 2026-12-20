/**
 * #34: the 2px focus outline from #8 must be visible in full on the tab strips
 * at phone width, and the borderless Notes fields must show more than a caret.
 *
 * - Tabs: at max-width 900px `.tabs` scrolls sideways (overflow-x: auto), which
 *   also clips vertically. Every side of a focused tab's outline must sit inside
 *   every clipping ancestor's visible box: /app/settings, the essay workbench
 *   rail, and the Add a student dialog (done 1, 3).
 * - Notes: .ns-title, .ns-body, .ns-check-text and .cluster-room-name reset
 *   outline:0. Focused, each must draw a 2px solid --focus-color outline that is
 *   not clipped; at rest, no outline, border or shadow (done 4, 5, 6).
 *
 * Real local database: a student (owner, with a note, a checklist row, a
 * cluster and an essay) and an advisor in the same workspace. Both are removed
 * in afterAll.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)

const IVY_600 = 'rgb(31, 94, 71)' // --focus-color (#1f5e47)
const stamp = Date.now()
const studentEmail = `focusclip-student-${stamp}@quadtest.dev`
const advisorEmail = `focusclip-advisor-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'

let admin: SupabaseClient
const userIds: string[] = []
let essayId = ''

test.beforeAll(async () => {
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const mk = async (email: string, name: string) => {
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { name, age_attested: true },
    })
    if (error) throw new Error(error.message)
    userIds.push(data.user!.id)
    return data.user!.id
  }
  const student = await mk(studentEmail, 'Fern Focus')
  const advisor = await mk(advisorEmail, 'Cass Counselor')

  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: 'Focus clip test', owner_id: student, grad_year: 2027 })
    .select()
    .single()
  if (wsErr) throw new Error(wsErr.message)
  const { error: memErr } = await admin.from('workspace_members').insert([
    { workspace_id: ws.id, user_id: student, role: 'owner', perms: {} },
    { workspace_id: ws.id, user_id: advisor, role: 'advisor', perms: { essays: 'edit' } },
  ])
  if (memErr) throw new Error(memErr.message)

  const { data: essay, error: esErr } = await admin
    .from('essays')
    .insert({ workspace_id: ws.id, title: 'Focus test', kind: 'personal', content: 'A line.' })
    .select()
    .single()
  if (esErr) throw new Error(esErr.message)
  essayId = essay.id

  const { data: cluster, error: clErr } = await admin
    .from('note_clusters')
    .insert({ workspace_id: ws.id, author_id: student, name: 'Robotics', x: 420, y: 60 })
    .select()
    .single()
  if (clErr) throw new Error(clErr.message)
  // One insert per row: a bulk insert sends null for keys a row leaves out.
  for (const row of [
    {
      title: 'Loose note',
      body: 'Body text',
      checklist: [{ id: 'c1', text: 'First item', done: false }],
      x: 40,
      y: 40,
    },
    { title: 'In a cluster', cluster_id: cluster.id },
    { title: 'Also clustered', cluster_id: cluster.id },
  ]) {
    const { error } = await admin.from('notes').insert({ workspace_id: ws.id, author_id: student, ...row })
    if (error) throw new Error(error.message)
  }
})

test.afterAll(async () => {
  if (!admin) return
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

async function login(page: Page, email: string) {
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/, { timeout: 15_000 })
}

/** Put the page in keyboard mode, then focus the element so :focus-visible matches. */
async function keyboardFocus(page: Page, el: Locator) {
  await page.keyboard.press('Tab')
  await el.focus()
  await expect(el).toBeFocused()
}

/**
 * For the focused element: its outline box (border box grown by outline width
 * plus offset) and, for every ancestor that clips (overflow other than visible),
 * whether that box fits inside the ancestor's visible padding box. Returns the
 * ancestors that cut it off, so a failure says where.
 */
const clippedBy = (el: Locator) =>
  el.evaluate((node) => {
    const s = getComputedStyle(node)
    const grow = parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset)
    const r = node.getBoundingClientRect()
    const box = { top: r.top - grow, bottom: r.bottom + grow, left: r.left - grow, right: r.right + grow }
    const cuts: string[] = []
    for (let a = node.parentElement; a; a = a.parentElement) {
      const as = getComputedStyle(a)
      if (as.overflowX === 'visible' && as.overflowY === 'visible') continue
      if (a === document.documentElement || a === document.body) continue
      const ar = a.getBoundingClientRect()
      const v = {
        top: ar.top + a.clientTop,
        left: ar.left + a.clientLeft,
        bottom: ar.top + a.clientTop + a.clientHeight,
        right: ar.left + a.clientLeft + a.clientWidth,
      }
      const sides: string[] = []
      if (box.top < v.top - 0.5) sides.push('top')
      if (box.bottom > v.bottom + 0.5) sides.push('bottom')
      if (box.left < v.left - 0.5) sides.push('left')
      if (box.right > v.right + 0.5) sides.push('right')
      if (sides.length) cuts.push(`${a.className || a.tagName}: ${sides.join(',')}`)
    }
    return cuts
  })

const look = (el: Locator) =>
  el.evaluate((node) => {
    const s = getComputedStyle(node)
    return {
      outlineStyle: s.outlineStyle,
      outlineWidth: s.outlineWidth,
      outlineColor: s.outlineColor,
      border: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].join(' '),
      shadow: s.boxShadow,
    }
  })

async function expectEveryTabOutlineWhole(page: Page, strip: Locator) {
  const tabs = strip.getByRole('tab')
  const n = await tabs.count()
  expect(n).toBeGreaterThan(1)
  for (let i = 0; i < n; i++) {
    const tab = tabs.nth(i)
    // Real Tab presses, as a keyboard user moves: the strip itself has to bring
    // a partly hidden tab into view (review #285). The spec must not scroll it.
    if (i === 0) await keyboardFocus(page, tab)
    else await page.keyboard.press('Tab')
    await expect(tab).toBeFocused()
    await page.waitForTimeout(500) // let any smooth scroll settle
    const l = await look(tab)
    expect(l.outlineStyle).toBe('solid')
    expect(l.outlineColor).toBe(IVY_600)
    expect(await clippedBy(tab), `tab ${i + 1} of ${n}`).toEqual([])
  }
}

test.describe('tab strips at 320px keep the whole focus outline', () => {
  test.use({ viewport: { width: 320, height: 720 } })

  test('/app/settings', async ({ page }) => {
    await login(page, studentEmail)
    await page.goto('/app/settings')
    const strip = page.locator('.tabs[role="tablist"]')
    await expect(strip.getByRole('tab').first()).toBeVisible()
    await expectEveryTabOutlineWhole(page, strip)
  })

  test('essay workbench rail', async ({ page }) => {
    await login(page, studentEmail)
    await page.goto(`/app/essays/${essayId}`)
    const strip = page.locator('.editor-rail .tabs[role="tablist"]')
    await expect(strip.getByRole('tab').first()).toBeVisible({ timeout: 15_000 })
    await expectEveryTabOutlineWhole(page, strip)
  })

  test('Add a student dialog', async ({ page }) => {
    await login(page, advisorEmail)
    await page.goto('/app/students')
    await page.getByRole('button', { name: 'Add a student' }).first().click()
    const strip = page.getByRole('dialog').locator('.tabs[role="tablist"]')
    await expect(strip.getByRole('tab').first()).toBeVisible()
    await expectEveryTabOutlineWhole(page, strip)
  })
})

for (const width of [1280, 320]) {
  test.describe(`Notes fields show a focus outline, not just a caret (${width}px)`, () => {
    test.use({ viewport: { width, height: 800 } })

    test('title, body, checklist item and cluster name', async ({ page }) => {
      await login(page, studentEmail)
      await page.goto('/app/notes')

      // Note editor, opened from the keyboard.
      const postit = page.getByRole('button').filter({ hasText: 'Loose note' }).first()
      await expect(postit).toBeVisible({ timeout: 15_000 })
      await postit.focus()
      await page.keyboard.press('Enter')
      const fields = [page.locator('.ns-title'), page.locator('.ns-body'), page.locator('.ns-check-text').first()]
      await expect(fields[0]).toBeVisible()

      // At rest (nothing focused): no outline, no border, no shadow — as today.
      await page.locator('body').evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      for (const f of fields) {
        const rest = await look(f)
        expect(rest.outlineStyle).toBe('none')
        expect(rest.border).toBe('0px 0px 0px 0px')
        expect(rest.shadow).toBe('none')
      }
      for (const f of fields) {
        await keyboardFocus(page, f)
        const on = await look(f)
        expect(on.outlineStyle).toBe('solid')
        expect(on.outlineWidth).toBe('2px')
        expect(on.outlineColor).toBe(IVY_600)
        expect(await clippedBy(f)).toEqual([])
      }

      // Cluster room, opened from the keyboard.
      await page.getByRole('button', { name: 'Back to notes' }).click()
      const stack = page.getByRole('button', { name: /^Cluster Robotics/ })
      await expect(stack).toBeVisible()
      await stack.focus()
      await page.keyboard.press('Enter')
      const name = page.getByRole('textbox', { name: 'Cluster name' })
      await expect(name).toBeVisible()
      await page.locator('body').evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      const rest = await look(name)
      expect(rest.outlineStyle).toBe('none')
      expect(rest.border).toBe('0px 0px 0px 0px')
      await keyboardFocus(page, name)
      const on = await look(name)
      expect(on.outlineStyle).toBe('solid')
      expect(on.outlineWidth).toBe('2px')
      expect(on.outlineColor).toBe(IVY_600)
      expect(await clippedBy(name)).toEqual([])
    })
  })
}
