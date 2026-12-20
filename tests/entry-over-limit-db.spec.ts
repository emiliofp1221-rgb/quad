/**
 * Item #98: an activity or honor saved with a field over its Common App limit
 * says so on its Profile row, one note per over-limit field, for the student
 * and for a counselor who can only view the Profile. A row with every field at
 * or under its limit (exactly 150 included) shows no note.
 *
 * Words come from src/app/entry-limits.ts; the spec never hard-codes them.
 * Setup uses the service role against the local test database.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { CA_LIMITS, ENTRY_OVER_LIMIT, overLimitFields } from '../src/app/entry-limits'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)
let admin: SupabaseClient

const stamp = Date.now()
const studentEmail = `overlimit-student-${stamp}@quadtest.dev`
const counselorEmail = `overlimit-counselor-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'
const userIds: string[] = []

const x = (n: number) => 'x'.repeat(n)

// Over-limit activity: description 171 (21 over), organization 101 (1 over).
const LONG = { kind: 'activity', title: 'Long Robotics', organization: x(101), description: x(171), position: 0 }
// Every field exactly at its limit: no note.
const AT = {
  kind: 'activity',
  title: `At ${x(CA_LIMITS.title - 3)}`,
  organization: x(CA_LIMITS.organization),
  description: x(CA_LIMITS.description),
  position: 1,
}
// Over-limit honor title (51 chars).
const HONOR_LONG = { kind: 'honor', title: `Honor ${x(45)}`, organization: '', description: '', position: 0 }
const HONOR_OK = { kind: 'honor', title: 'AP Scholar', organization: '', description: 'Short.', position: 1 }

test.beforeAll(async () => {
  // Creating users can stall on the local auth server for 30-60s (bug #46).
  test.setTimeout(120_000)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const mk = async (email: string, name: string) => {
    const r = await admin.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { name, age_attested: true },
    })
    if (r.error) throw new Error(r.error.message)
    userIds.push(r.data.user!.id)
    return r.data.user!.id
  }
  const sana = await mk(studentEmail, 'Sana Student')
  const cole = await mk(counselorEmail, 'Cole Counselor')
  const must = <T,>(r: { data: T; error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message)
    return r.data
  }
  const ws = must(await admin.from('workspaces').insert({ name: 'Over limit', owner_id: sana, grad_year: 2027 }).select().single()) as {
    id: string
  }
  must(
    await admin.from('workspace_members').insert([
      { workspace_id: ws.id, user_id: sana, role: 'owner', perms: {} },
      { workspace_id: ws.id, user_id: cole, role: 'advisor', perms: { profile: 'view' } },
    ]),
  )
  must(
    await admin
      .from('activities_entries')
      .insert([LONG, AT, HONOR_LONG, HONOR_OK].map((e) => ({ workspace_id: ws.id, ...e }))),
  )
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

test('overLimitFields: over, at and under each limit', () => {
  const base = { kind: 'activity' as const, title: 'a', organization: '', description: '' }
  expect(overLimitFields({ ...base, description: x(171) })).toEqual([{ field: 'description', over: 21 }])
  expect(overLimitFields({ ...base, description: x(150) })).toEqual([])
  expect(overLimitFields({ ...base, title: x(50), organization: x(100) })).toEqual([])
  expect(overLimitFields({ ...base, title: x(51), organization: x(101), description: x(151) })).toEqual([
    { field: 'title', over: 1 },
    { field: 'organization', over: 1 },
    { field: 'description', over: 1 },
  ])
  // Missing values never count as over.
  expect(overLimitFields({ kind: 'honor', title: 'a', organization: null, description: undefined })).toEqual([])
  // Each note names its field and the count; activity and honor titles use their dialog labels.
  const d = ENTRY_OVER_LIMIT.note('description', 21, 'activity')
  expect(d).toContain(ENTRY_OVER_LIMIT.fields.description)
  expect(d).toContain('21')
  expect(ENTRY_OVER_LIMIT.note('title', 1, 'honor')).toContain(ENTRY_OVER_LIMIT.fields.title.honor)
  expect(ENTRY_OVER_LIMIT.note('title', 1, 'activity')).toContain(ENTRY_OVER_LIMIT.fields.title.activity)
  expect(ENTRY_OVER_LIMIT.note('description', 1, 'activity')).not.toBe(ENTRY_OVER_LIMIT.note('description', 2, 'activity'))
})

const row = (page: Page, title: string) =>
  page.locator('.entry-row').filter({ has: page.locator('strong', { hasText: title }) })

async function openTab(page: Page, title: string, kind: 'activity' | 'honor') {
  if (!(await page.getByText(title, { exact: true }).isVisible())) {
    await page.getByRole('tab', { name: kind === 'honor' ? /Honors/ : /Activities/ }).click()
  }
  await expect(row(page, title)).toBeVisible()
}

function contrast(fg: string, bg: string) {
  const lum = (c: string) => {
    const [r, g, b] = c.match(/[\d.]+/g)!.slice(0, 3).map(Number).map((v) => {
      const s = v / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const [a, b] = [lum(fg), lum(bg)].sort((p, q) => q - p)
  return (a + 0.05) / (b + 0.05)
}

/** Every row shows exactly the notes overLimitFields predicts, as text, with readable contrast. */
async function checkRows(page: Page) {
  await page.goto('/app/profile')
  await expect(page.getByText(LONG.title).first()).toBeVisible({ timeout: 15_000 })
  for (const e of [LONG, AT, HONOR_LONG, HONOR_OK]) {
    const kind = e.kind as 'activity' | 'honor'
    await openTab(page, e.title, kind)
    const r = row(page, e.title)
    const want = overLimitFields(e).map((o) => ENTRY_OVER_LIMIT.note(o.field, o.over, kind))
    const notes = r.locator('.entry-over-limit')
    await expect(notes, e.title).toHaveText(want)
    for (const text of want) {
      // In the row's text, so a screen reader reading the row hears it.
      expect(await r.innerText()).toContain(text)
    }
    if (want.length) {
      const ratio = await notes.first().evaluate((el) => {
        const fg = getComputedStyle(el).color
        let n: Element | null = el
        let bg = 'rgba(0, 0, 0, 0)'
        while (n && /rgba\(.*, 0\)$|transparent/.test(bg)) {
          bg = getComputedStyle(n).backgroundColor
          n = n.parentElement
        }
        return { fg, bg }
      })
      expect(contrast(ratio.fg, ratio.bg), JSON.stringify(ratio)).toBeGreaterThanOrEqual(4.5)
    }
  }
  // The seeds really cover over, at-limit and under-limit rows.
  expect(overLimitFields(LONG).length).toBe(2)
  expect(overLimitFields(AT).length).toBe(0)
  expect(overLimitFields(HONOR_LONG)).toEqual([{ field: 'title', over: 1 }])
}

test('student: over-limit fields are flagged on the Profile row, at-limit rows are not', async ({ page }) => {
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await checkRows(page)
})

test('counselor with view-only Profile sees the same notes', async ({ page }) => {
  await login(page, { email: counselorEmail, password: PASSWORD, role: 'counselor' })
  await checkRows(page)
  // Read-only: no edit tools on the rows.
  await expect(page.locator('.entry-row .btn-icon')).toHaveCount(0)
})
