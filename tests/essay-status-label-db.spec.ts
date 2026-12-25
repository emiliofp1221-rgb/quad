/**
 * #225, end to end on the real local database: essays made through the app read
 * "Not started" on the Essays list, the student file and the activity writing
 * page until the student types, then "Drafting" on the next load.
 *
 * The first version comes from the database's own trigger, so this also proves
 * the pair the stubbed spec (essay-status-label.spec.ts) seeds by hand is real.
 */
import { test, expect, type Browser, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)

const stamp = Date.now()
const PASSWORD = 'quadtest123'
const studentEmail = `essay-label-s-${stamp}@quadtest.dev`
const counselorEmail = `essay-label-c-${stamp}@quadtest.dev`
const TITLE = `Honors essay ${stamp}`

let admin: SupabaseClient
let wsId = ''
let entryId = ''
const userIds: string[] = []

const must = <T,>(r: { data: T; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message)
  return r.data
}

test.beforeAll(async () => {
  test.setTimeout(120_000) // creating users can stall on the local auth server (bug #46)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const mk = async (email: string, name: string) => {
    const r = await admin.auth.admin.createUser({
      email, password: PASSWORD, email_confirm: true, user_metadata: { name, age_attested: true },
    })
    if (r.error) throw new Error(r.error.message)
    userIds.push(r.data.user!.id)
    return r.data.user!.id
  }
  const studentId = await mk(studentEmail, 'Priya Label')
  const counselorId = await mk(counselorEmail, 'Cora Counselor')
  const ws = must(
    await admin.from('workspaces').insert({ name: `Label ${stamp}`, owner_id: studentId, grad_year: 2027 }).select().single(),
  ) as { id: string }
  wsId = ws.id
  must(await admin.from('workspace_members').insert([
    { workspace_id: wsId, user_id: studentId, role: 'owner', perms: {} },
    { workspace_id: wsId, user_id: counselorId, role: 'advisor', perms: {} },
  ]))
  const entry = must(
    await admin.from('activities_entries').insert({ workspace_id: wsId, kind: 'honor', title: '' }).select().single(),
  ) as { id: string }
  entryId = entry.id
})

test.afterAll(async () => {
  if (!admin) return
  for (const uid of userIds) await admin.auth.admin.deleteUser(uid).catch(() => {})
})

async function signedInPage(browser: Browser, email: string, role: string) {
  const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage()
  await login(page, { email, password: PASSWORD, role })
  await page.evaluate((ws) => localStorage.setItem('quad:ws', ws), wsId)
  return page
}

type Row = { id: string; status: string; active: { status: string } | null }
const stored = async (match: Record<string, string>): Promise<Row> =>
  must(await admin.from('essays').select('id, status, active:essay_drafts!essays_active_draft_id_fkey(status)')
    .eq('workspace_id', wsId).match(match).single()) as unknown as Row

/** Types into an essay and waits until its text has reached the database. */
async function write(page: Page, essayId: string) {
  await page.goto(`/app/essays/${essayId}`)
  const editor = page.locator('.ProseMirror')
  await expect(editor).toHaveAttribute('contenteditable', 'true', { timeout: 15_000 })
  await editor.click()
  await page.keyboard.type('My first sentence.')
  await expect.poll(async () => (await stored({ id: essayId })).status, { timeout: 20_000 }).toBe('drafting')
}

test('a new essay and a new writing box read "Not started" until the student types', async ({ browser }) => {
  test.setTimeout(200_000) // two sign-ins that can each stall (bug #46)
  const student = await signedInPage(browser, studentEmail, 'student')
  const counselor = await signedInPage(browser, counselorEmail, 'counselor')
  const l = await student.evaluate(async () => {
    // @ts-ignore: a dev-server path, resolved by Vite
    const m = await import('/src/lib/essays.ts')
    return { notStarted: m.ESSAY_STATUS_LABELS.not_started, drafting: m.DRAFT_STATUS_LABELS.drafting }
  })

  // New essay, named and created, nothing written.
  await student.goto('/app/essays')
  await student.getByRole('button', { name: 'New essay' }).first().click()
  const dialog = student.getByRole('dialog')
  await dialog.getByLabel('Title').fill(TITLE)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await student.waitForURL(/\/app\/essays\/[0-9a-f-]{36}/)
  const essay = await stored({ title: TITLE })
  expect(essay).toMatchObject({ status: 'not_started', active: { status: 'drafting' } })

  // The first visit makes the entry's two boxes.
  await student.goto(`/app/essays/activity/${entryId}`)
  await expect(student.locator('a.aw-box')).toHaveCount(2, { timeout: 15_000 })
  const box = await stored({ activity_entry_id: entryId, activity_section: 'description' })
  expect(box).toMatchObject({ status: 'not_started', active: { status: 'drafting' } })

  const expectEverywhere = async (label: string) => {
    await student.goto('/app/essays')
    await expect(student.locator('main .row').filter({ hasText: TITLE }).locator('.essay-actions .tag'))
      .toHaveText(label, { timeout: 15_000 })
    await counselor.goto(`/app/students/${wsId}`)
    await expect(counselor.locator(`.detail-essay[href$="${essay.id}"] .chip`)).toHaveText(label, { timeout: 15_000 })
    for (const page of [student, counselor]) {
      await page.goto(`/app/essays/activity/${entryId}`)
      await expect(page.locator(`.aw-box[href$="${box.id}"] .chip`)).toHaveText(label, { timeout: 15_000 })
    }
  }

  await expectEverywhere(l.notStarted)
  await write(student, essay.id)
  await write(student, box.id)
  await expectEverywhere(l.drafting)
})

test('words saved by switching version right after typing read "Drafting"', async ({ browser }) => {
  test.setTimeout(120_000) // a sign-in that can stall (bug #46)
  const title = `Switched ${stamp}`
  const essay = must(
    await admin.from('essays').insert({ workspace_id: wsId, title }).select('id').single(),
  ) as { id: string }
  must(await admin.from('essay_drafts').insert({ essay_id: essay.id, workspace_id: wsId, draft_number: 2 }))

  const student = await signedInPage(browser, studentEmail, 'student')
  const label = await student.evaluate(async () => {
    // @ts-ignore: a dev-server path, resolved by Vite
    return (await import('/src/lib/essays.ts')).DRAFT_STATUS_LABELS.drafting
  })
  await student.goto(`/app/essays/${essay.id}`)
  const editor = student.locator('.ProseMirror')
  await expect(editor).toHaveAttribute('contenteditable', 'true', { timeout: 15_000 })
  const other = student.getByRole('tablist', { name: 'Versions' }).getByRole('tab', { selected: false })
  await expect(other).toHaveCount(1)
  await editor.click()
  await student.keyboard.insertText('My first sentence.')
  await other.click() // sooner than the autosave, which is what moves the essay's status

  await expect.poll(async () => (must(
    await admin.from('essays').select('content').eq('id', essay.id).single(),
  ) as { content: string }).content, { timeout: 15_000 }).toContain('My first sentence.')
  test.info().annotations.push({ type: 'stored status', description: (await stored({ id: essay.id })).status })

  await student.goto('/app/essays')
  await expect(student.locator('main .row').filter({ hasText: title }).locator('.essay-actions .tag'))
    .toHaveText(label, { timeout: 15_000 })
})
