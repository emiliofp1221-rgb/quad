/**
 * #139: the Add a student dialog (invite mode) says, before Create, what the
 * optional student email does. One p.field-help under the email input, its
 * text from ADD_STUDENT_COPY.emailHelp, linked by aria-describedby, in the
 * 4.5:1 secondary ink. Also checks the words stay inside what the code does.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ADD_STUDENT_COPY } from '../src/app/add-student-copy'

const here = dirname(fileURLToPath(import.meta.url))
config({ path: resolve(here, '../.env.local') })

const stamp = Date.now()
const advisorEmail = `emailhelp-advisor-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'
let admin: SupabaseClient
const userIds: string[] = []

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
  const student = await mk(`emailhelp-student-${stamp}@quadtest.dev`, 'Sami Student')
  const advisor = await mk(advisorEmail, 'Hana Helpline')
  // The Students page offers "Add a student" only to someone who advises a workspace.
  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: 'Email help test', owner_id: student, grad_year: 2027 })
    .select()
    .single()
  if (wsErr) throw new Error(wsErr.message)
  const { error: memErr } = await admin.from('workspace_members').insert([
    { workspace_id: ws.id, user_id: student, role: 'owner', perms: {} },
    { workspace_id: ws.id, user_id: advisor, role: 'advisor', perms: {} },
  ])
  if (memErr) throw new Error(memErr.message)
})

test.afterAll(async () => {
  if (!admin) return
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

async function openInviteDialog(page: Page) {
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(advisorEmail)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/, { timeout: 15_000 })
  await page.goto('/app/students')
  await page.getByRole('button', { name: 'Add a student' }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('tab', { name: /Invite a new student/ })).toHaveAttribute('aria-selected', 'true')
  return dialog
}

test.describe('#139 student email help line', () => {
  test('help line sits under the email input, says the copy constant, and describes the input', async ({ page }) => {
    const dialog = await openInviteDialog(page)
    const email = dialog.getByRole('textbox', { name: /^Student email/ })
    await expect(email).toBeVisible()

    // Done 2 and 6b: the input is described by the help line.
    const describedBy = await email.getAttribute('aria-describedby')
    expect(describedBy, 'email input has aria-describedby').toBeTruthy()
    const help = page.locator(`[id="${describedBy}"]`)
    await expect(help).toHaveCount(1)
    await expect(email).toHaveAccessibleDescription(ADD_STUDENT_COPY.emailHelp)

    // Done 1 and 6a: a visible p.field-help with the constant's text.
    await expect(help).toBeVisible()
    await expect(help).toHaveText(ADD_STUDENT_COPY.emailHelp)
    expect(await help.evaluate((n) => n.tagName)).toBe('P')
    await expect(help).toHaveClass(/\bfield-help\b/)

    // Done 1: directly under the email input, above Label (DOM and layout).
    const label = dialog.getByRole('textbox', { name: /^Label/ })
    const order = await help.evaluate((h) => {
      const all = Array.from(document.querySelectorAll('[role="dialog"] input, [role="dialog"] p.field-help'))
      return all.map((n) => (n === h ? 'help' : (n as HTMLInputElement).placeholder))
    })
    const i = order.indexOf('help')
    expect(order[i - 1]).toBe('student@example.com')
    expect(order[i + 1]).toMatch(/^e\.g\./)
    const [eb, hb, lb] = await Promise.all([email.boundingBox(), help.boundingBox(), label.boundingBox()])
    expect(hb!.y).toBeGreaterThanOrEqual(eb!.y + eb!.height - 1)
    expect(lb!.y).toBeGreaterThan(hb!.y + hb!.height - 1)

    // Done 1: no other help line is added to the dialog.
    await expect(dialog.locator('.field-help')).toHaveCount(1)

    // Done 4: the line uses the secondary ink (stone-600), not the default ink-3.
    const { color, secondary } = await help.evaluate((n) => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--text-secondary)'
      document.body.appendChild(probe)
      const secondary = getComputedStyle(probe).color
      probe.remove()
      return { color: getComputedStyle(n).color, secondary }
    })
    expect(color).toBe(secondary)
  })
})

test.describe('#139 words stay inside what the code does', () => {
  test('emailHelp says no email is sent and claims no pre-fill, sign-up or search', () => {
    const w = ADD_STUDENT_COPY.emailHelp
    expect(w).toMatch(/won.t email/i)
    expect(w, 'voice rule: curly apostrophes').not.toContain("'")
    for (const banned of [/pre-?fill/i, /sign[- ]?up/i, /search/i, /roster/i, /caseload/i]) {
      expect(w, String(banned)).not.toMatch(banned)
    }
  })

  test('the dialog renders the constant, not a literal; the join page no longer types student_email', () => {
    const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    const dialog = strip(readFileSync(resolve(here, '../src/app/billing/AddStudentDialog.tsx'), 'utf8'))
    expect(dialog).toContain('ADD_STUDENT_COPY.emailHelp')
    expect(dialog).not.toContain(ADD_STUDENT_COPY.emailHelp)
    const join = strip(readFileSync(resolve(here, '../src/auth/CounselorJoinPage.tsx'), 'utf8'))
    expect(join).not.toMatch(/student_email/)
  })
})
