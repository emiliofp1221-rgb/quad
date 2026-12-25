/**
 * Item #220: a class on Profile can be opened for editing with the keyboard.
 *
 * The bug: a class row opened "Edit class" only through an onClick on a plain
 * div, so the row's one focusable control was Delete. The class name is now a
 * button (for people who can edit), and the row keeps its click for mouse and
 * touch.
 *
 * Invariants:
 * - no path where one press opens two dialogs, or where Delete opens Edit;
 * - no path where someone without edit access gets an edit control;
 * - closing the dialog never leaves a keyboard user on the page body, even
 *   when the save moves the class to another grade group (which remounts it).
 *
 * Names come from src/app/row-actions-copy.ts. Setup uses the service role
 * against the local test database; each test seeds its own workspace.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { CLASS_ROW_NAMES } from '../src/app/row-actions-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })
const ENV = process.env

test.skip(!ENV.SUPABASE_SERVICE_ROLE_KEY, 'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)')

let admin: SupabaseClient
const stamp = Date.now()
const PASSWORD = 'quadtest123'
const EMAIL = {
  student: `classkey-student-${stamp}@quadtest.dev`,
  editor: `classkey-editor-${stamp}@quadtest.dev`,
  viewer: `classkey-viewer-${stamp}@quadtest.dev`,
}
const ids: Record<string, string> = {}
let wsId = ''

const LONG = 'Advanced Placement United States Government and Politics with Seminar'
const CLASSES = [
  { name: 'Biology', grade_level: 10, term: 'full_year', grade: 'A-', level: 'honors' },
  { name: LONG, grade_level: 10, term: 's1', grade: 'B+', level: 'ap' },
  { name: 'Algebra 1', grade_level: 9, term: 's2', grade: 'A', level: 'regular' },
]

const must = <T,>(r: { data: T; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message)
  return r.data
}

test.beforeAll(async () => {
  test.setTimeout(120_000) // bug #46: user creation can stall
  expect(CLASS_ROW_NAMES.edit('Biology')).toMatch(/^Edit\b.*\bBiology\b/)
  admin = createClient(ENV.VITE_SUPABASE_URL!, ENV.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  for (const [who, email] of Object.entries(EMAIL)) {
    const r = await admin.auth.admin.createUser({
      email, password: PASSWORD, email_confirm: true, user_metadata: { name: `${who} Person`, age_attested: true },
    })
    if (r.error) throw new Error(r.error.message)
    ids[who] = r.data.user!.id
  }
})

test.beforeEach(async () => {
  must(await admin.from('workspaces').delete().eq('owner_id', ids.student).select())
  const ws = must(
    await admin.from('workspaces').insert({ name: 'Class keys', owner_id: ids.student, grad_year: 2027 }).select().single(),
  ) as { id: string }
  wsId = ws.id
  must(
    await admin.from('workspace_members').insert([
      { workspace_id: ws.id, user_id: ids.student, role: 'owner', perms: {} },
      { workspace_id: ws.id, user_id: ids.editor, role: 'advisor', perms: { profile: 'edit' } },
      { workspace_id: ws.id, user_id: ids.viewer, role: 'advisor', perms: { profile: 'view' } },
    ]).select(),
  )
  must(await admin.from('courses').insert(CLASSES.map((c, position) => ({ ...c, workspace_id: ws.id, position }))).select())
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of Object.values(ids)) await admin.auth.admin.deleteUser(id).catch(() => {})
})

async function openProfile(page: Page, who: keyof typeof EMAIL, width = 1360) {
  await page.setViewportSize({ width, height: 900 })
  await login(page, { email: EMAIL[who], password: PASSWORD, role: who })
  await page.goto('/app/profile')
  await expect(page.locator('.class-row')).toHaveCount(CLASSES.length, { timeout: 15_000 })
}

const dialog = (page: Page) => page.getByRole('dialog')
const rowOf = (page: Page, name: string) => page.locator('.class-row').filter({ has: page.getByText(name, { exact: true }) })
const editOf = (page: Page, name: string) => page.getByRole('button', { name: CLASS_ROW_NAMES.edit(name), exact: true })
const deleteIn = (row: Locator) => row.locator('.class-del')

async function expectSavedValues(page: Page, c: (typeof CLASSES)[number]) {
  await expect(dialog(page)).toHaveCount(1)
  await expect(dialog(page).getByLabel('Class name')).toHaveValue(c.name)
  await expect(dialog(page).getByRole('combobox', { name: /^Grade level/ })).toHaveValue(String(c.grade_level))
}

/** Tab from the top of the Classes section and read what gets focus, row by row. */
async function tabStops(page: Page) {
  await page.getByRole('button', { name: 'Add class' }).focus()
  const stops: string[] = []
  for (let i = 0; i < CLASSES.length * 2; i++) {
    await page.keyboard.press('Tab')
    stops.push(
      await page.evaluate(() => {
        const el = document.activeElement!
        const rows = [...document.querySelectorAll('.class-row')]
        const at = rows.findIndex((r) => r.contains(el))
        return `${at}:${el.classList.contains('class-del') ? 'delete' : 'edit'}`
      }),
    )
  }
  return stops
}

for (const who of ['student', 'editor'] as const) {
  test(`${who}: Tab reaches one edit button per class, before Delete; Enter and Space open that class`, async ({ page }) => {
    await openProfile(page, who)
    expect(await tabStops(page)).toEqual(CLASSES.flatMap((_, i) => [`${i}:edit`, `${i}:delete`]))
    for (const [i, c] of CLASSES.entries()) {
      const edit = editOf(page, c.name)
      await expect(edit).toHaveCount(1)
      await expect(edit).toHaveText(c.name)
      await edit.focus()
      await page.keyboard.press(i % 2 ? 'Space' : 'Enter')
      await expectSavedValues(page, c)
      await page.keyboard.press('Escape')
      await expect(dialog(page)).toHaveCount(0)
      await expect(edit).toBeFocused()
      await page.keyboard.press(i % 2 ? 'Enter' : 'Space')
      await expectSavedValues(page, c)
      await dialog(page).getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog(page)).toHaveCount(0)
      await expect(edit).toBeFocused()
    }
  })
}

test('saving from the keyboard gives focus back, also when the class moves to another grade', async ({ page }) => {
  await openProfile(page, 'student')
  // A changed grade: the row stays where it is.
  await editOf(page, 'Biology').focus()
  await page.keyboard.press('Enter')
  await dialog(page).getByLabel('Grade', { exact: true }).fill('B')
  await page.keyboard.press('Tab')
  await dialog(page).locator('.dialog-foot .btn-primary').press('Enter')
  await expect(dialog(page)).toHaveCount(0)
  await expect(rowOf(page, 'Biology').locator('.class-grade')).toHaveText('B', { timeout: 15_000 })
  await expect(editOf(page, 'Biology')).toBeFocused()

  // A changed grade level: the row is rebuilt in another group.
  await editOf(page, 'Biology').evaluate((el) => el.setAttribute('data-old', ''))
  await page.keyboard.press('Enter')
  await dialog(page).getByRole('combobox', { name: /^Grade level/ }).selectOption('12')
  await dialog(page).locator('.dialog-foot .btn-primary').press('Enter')
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.locator('.class-row').first()).toContainText('Biology', { timeout: 15_000 })
  await expect(page.locator('[data-old]')).toHaveCount(0)
  await expect(editOf(page, 'Biology')).toBeFocused()

  // Someone who has moved on keeps their place: a later refetch doesn't pull focus back.
  await page.getByRole('button', { name: 'Add class' }).focus()
  must(await admin.from('courses').update({ grade: 'C' }).eq('workspace_id', wsId).eq('name', 'Biology').eq('grade_level', 12).select())
  await expect(rowOf(page, 'Biology').locator('.class-grade')).toHaveText('C', { timeout: 15_000 })
  await expect(page.getByRole('button', { name: 'Add class' })).toBeFocused()
})

test('someone who moves on before the moved class arrives keeps their place', async ({ page }) => {
  await openProfile(page, 'student')
  // Hold every read of the classes, so the row is rebuilt only when we say so.
  let release = () => {}
  const held = new Promise<void>((r) => { release = r })
  await page.route(/\/rest\/v1\/courses\?/, async (route) => {
    if (route.request().method() === 'GET') await held
    await route.continue()
  })
  await editOf(page, 'Biology').evaluate((el) => el.setAttribute('data-old', ''))
  await editOf(page, 'Biology').focus()
  await page.keyboard.press('Enter')
  await dialog(page).getByRole('combobox', { name: /^Grade level/ }).selectOption('12')
  await dialog(page).locator('.dialog-foot .btn-primary').press('Enter')
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.locator('[data-old]')).toHaveCount(1)
  const add = page.getByRole('button', { name: 'Add class' })
  await add.focus()
  release()
  await expect(page.locator('[data-old]')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('.class-row').first()).toContainText('Biology')
  await expect(add).toBeFocused()
})

test('mouse: the name, the rest of the row and Delete each do one thing', async ({ page }) => {
  await openProfile(page, 'student')
  // Count every dialog that is ever added, not just the ones still open.
  await page.evaluate(() => {
    const w = window as unknown as { opened: number }
    w.opened = 0
    new MutationObserver((ms) => {
      for (const m of ms) for (const n of m.addedNodes)
        if (n instanceof HTMLElement && (n.matches('[role="dialog"]') || n.querySelector('[role="dialog"]'))) w.opened++
    }).observe(document.body, { childList: true, subtree: true })
  })
  const opened = () => page.evaluate(() => (window as unknown as { opened: number }).opened)
  const [bio] = CLASSES
  const row = rowOf(page, bio.name)
  let want = 0
  for (const target of [row.getByText(bio.name, { exact: true }), row.locator('.lvl-chip'), row.locator('.class-grade')]) {
    await target.click()
    await expectSavedValues(page, bio)
    expect(await opened()).toBe(++want)
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toHaveCount(0)
  }
  // Delete, by mouse and by keyboard, never opens Edit class (it may ask first, #217).
  const editing = dialog(page).getByLabel('Class name')
  await row.hover()
  await deleteIn(row).click()
  await page.waitForTimeout(300)
  await expect(editing).toHaveCount(0)
  await page.reload()
  await expect(page.locator('.class-row').first()).toBeVisible({ timeout: 15_000 })
  await deleteIn(rowOf(page, 'Algebra 1')).focus()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  await expect(editing).toHaveCount(0)
})

test('someone who can only view gets plain text and a row that does nothing', async ({ page }) => {
  await openProfile(page, 'viewer')
  await expect(page.locator('.class-row').locator('button, a, [tabindex], [role]')).toHaveCount(0)
  for (const c of CLASSES) {
    await expect(editOf(page, c.name)).toHaveCount(0)
    await rowOf(page, c.name).getByText(c.name, { exact: true }).click()
    await rowOf(page, c.name).locator('.class-grade').click()
  }
  await expect(dialog(page)).toHaveCount(0)
})

for (const width of [320, 375, 1360]) {
  test(`${width} px: the name button looks like the plain name and its focus ring is not cut off`, async ({ page }) => {
    await openProfile(page, 'student', width)
    for (const c of CLASSES) {
      // Swap the button for the plain span a viewer gets, in place, and compare.
      const [button, span] = await editOf(page, c.name).evaluate((el) => {
        const measure = (n: HTMLElement) => {
          const s = getComputedStyle(n)
          const b = n.getBoundingClientRect()
          const range = document.createRange()
          range.selectNodeContents(n)
          const t = range.getBoundingClientRect()
          const row = n.closest('.class-row')!.getBoundingClientRect()
          return {
            font: [s.fontFamily, s.fontSize, s.fontWeight, s.fontStyle, s.lineHeight, s.letterSpacing, s.color, s.textAlign === 'start' ? 'left' : s.textAlign].join('|'),
            box: [b.x, b.y, b.width, b.height],
            text: [t.x, t.y, t.width, t.height],
            row: [row.width, row.height],
            cut: n.scrollWidth > n.clientWidth,
            ellipsis: [s.overflowX, s.textOverflow, s.whiteSpace].join('|'),
            background: s.backgroundColor,
          }
        }
        const before = measure(el as HTMLElement)
        const plain = document.createElement('span')
        plain.className = 'class-name'
        plain.textContent = el.textContent
        el.replaceWith(plain)
        const after = measure(plain)
        plain.replaceWith(el)
        return [before, after]
      })
      expect(button).toEqual(span)

      // The ring: 2px outline drawn outside the button and inside everything that clips it.
      await editOf(page, c.name).focus()
      const ring = await editOf(page, c.name).evaluate((el) => {
        const s = getComputedStyle(el)
        const reach = parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset)
        const b = el.getBoundingClientRect()
        const clippedBy: string[] = []
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
          const ps = getComputedStyle(p)
          if (ps.overflowX === 'visible' && ps.overflowY === 'visible') continue
          const r = p.getBoundingClientRect()
          if (b.left - reach < r.left || b.right + reach > r.right || (p.matches('.class-group') && (b.top - reach < r.top || b.bottom + reach > r.bottom)))
            clippedBy.push(p.className)
        }
        return { style: s.outlineStyle, width: parseFloat(s.outlineWidth), clippedBy }
      })
      expect(ring).toEqual({ style: 'solid', width: 2, clippedBy: [] })
    }
  })
}
