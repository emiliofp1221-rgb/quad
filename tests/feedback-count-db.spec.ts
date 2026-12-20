/**
 * Item #136, done 3: the number on an Essays list row is the number on the
 * Feedback tab when that essay opens.
 *
 * Seed: one essay with two versions (v1 and the active v2), and on it every
 * kind of row: an anchored comment, a suggestion, a praise comment, a question
 * comment, a legacy null-version comment, a resolved thread with an open reply,
 * and an open comment on v1. The rail (v2) shows five open threads. On main the
 * list counted every open row (seven: the reply and the v1 comment too) and the
 * rail badge counted three (anchored comments and suggestions only).
 *
 * The student's read marker is set after the seed, so the row shows "waiting",
 * not "new". Words come from FEEDBACK_COPY. Needs the local database.
 */
import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import { FEEDBACK_COPY } from '../src/lib/feedback-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)

let admin: SupabaseClient
const stamp = Date.now()
const studentEmail = `fbcount-student-${stamp}@quadtest.dev`
const editorEmail = `fbcount-editor-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'
const TITLE = `Feedback count ${stamp}`
/** Open root threads on v2 (incl. the null-version one), hard-coded from the seed. */
const RAIL_OPEN = 5

const userIds: string[] = []
let essayId = ''

test.beforeAll(async () => {
  test.setTimeout(120_000)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const must = <T,>(r: { data: T; error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message)
    return r.data
  }
  const mk = async (email: string, name: string) => {
    const r = await admin.auth.admin.createUser({
      email, password: PASSWORD, email_confirm: true, user_metadata: { name, age_attested: true },
    })
    if (r.error) throw new Error(r.error.message)
    userIds.push(r.data.user!.id)
    return r.data.user!.id
  }
  const sana = await mk(studentEmail, 'Sana Student')
  const eli = await mk(editorEmail, 'Eli Editor')

  const ws = must(await admin.from('workspaces').insert({ name: 'Feedback count', owner_id: sana, grad_year: 2027 }).select().single()) as { id: string }
  must(await admin.from('workspace_members').insert([
    { workspace_id: ws.id, user_id: sana, role: 'owner', perms: {} },
    { workspace_id: ws.id, user_id: eli, role: 'advisor', perms: { essays: 'edit' } },
  ]))

  const text = 'Alpha bravo charlie delta echo foxtrot.'
  const essay = must(await admin.from('essays')
    .insert({ workspace_id: ws.id, title: TITLE, kind: 'other', content: text }).select().single()) as { id: string }
  essayId = essay.id
  // Creating an essay creates its first version.
  const v1 = must(await admin.from('essay_drafts').select('id').eq('essay_id', essayId).eq('draft_number', 1).single()) as { id: string }
  const v2 = must(await admin.from('essay_drafts')
    .insert({ essay_id: essayId, workspace_id: ws.id, draft_number: 2, content: text }).select().single()) as { id: string }
  must(await admin.from('essays').update({ active_draft_id: v2.id }).eq('id', essayId))

  const c = (body: string, extra: Record<string, unknown> = {}) => ({
    workspace_id: ws.id, entity_type: 'essay', entity_id: essayId, author_id: eli, body,
    kind: 'comment', anchor: null, suggestion: null, tag: null, status: 'open', parent_id: null,
    draft_id: v2.id, ...extra,
  })
  must(await admin.from('comments').insert([
    c('anchored on v2', { anchor: { quote: 'bravo' } }),
    c('suggestion on v2', { kind: 'suggestion', anchor: { quote: 'delta' }, suggestion: { original: 'delta', replacement: 'DELTA' } }),
    c('praise on v2', { tag: 'praise' }),
    c('question on v2', { tag: 'question', anchor: { quote: 'echo' } }),
    c('legacy, no version', { draft_id: null }),
    c('open on v1', { draft_id: v1.id }),
  ]))
  const resolved = must(await admin.from('comments')
    .insert(c('resolved on v2', { status: 'resolved', anchor: { quote: 'charlie' } })).select().single()) as { id: string }
  must(await admin.from('comments').insert(c('open reply on a resolved thread', { parent_id: resolved.id, author_id: sana })))

  // Seen everything: the row shows "waiting", not "new".
  must(await admin.from('essay_reads').upsert({
    essay_id: essayId, user_id: sana, workspace_id: ws.id, last_viewed_at: new Date(Date.now() + 60_000).toISOString(),
  }))
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

test('done 3: the Essays list row and the Feedback tab show the same open-feedback number', async ({ page }) => {
  test.setTimeout(90_000)
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto('/app/essays')
  const link = page.getByRole('link', { name: TITLE })
  await expect(link).toBeVisible({ timeout: 20_000 })
  const row = page.locator('.row').filter({ has: link })
  await expect(row.locator('.rsub').filter({ hasText: /feedback/i })).toHaveText(FEEDBACK_COPY.listWaiting(RAIL_OPEN))

  await link.click()
  await page.waitForURL(new RegExp(`/app/essays/${essayId}`))
  const tab = page.getByRole('tab', { name: /Feedback/ })
  await expect(tab.locator('.side-count')).toHaveText(String(RAIL_OPEN), { timeout: 20_000 })
})
