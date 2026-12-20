/**
 * Item #85: icon buttons in repeated rows name their row. With two or more rows
 * on screen, each row-specific name finds exactly one button, on Profile
 * (activities/honors, test scores), Materials (recommenders, documents), the
 * essay workbench comment rail and CommentThread (school page). On main every
 * one of these was a bare verb ("Delete", "Edit"…), so these lookups found none.
 *
 * Names come from src/app/row-actions-copy.ts; the spec never hard-codes them.
 * Setup uses the service role against the local test database.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'
import {
  COMMENT_ROW_NAMES,
  DOCUMENT_ROW_NAMES,
  ENTRY_ROW_NAMES,
  RECOMMENDER_ROW_NAMES,
  SCORE_ROW_NAMES,
} from '../src/app/row-actions-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)
let admin: SupabaseClient

const stamp = Date.now()
const studentEmail = `rownames-student-${stamp}@quadtest.dev`
const editorEmail = `rownames-editor-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'
const STUDENT = 'Sana Student'
const EDITOR = 'Eli Editor'

const userIds: string[] = []
let essayId = ''
let schoolId = ''

const ACTIVITIES = ['Robotics Club', 'Debate Team']
const HONORS = ['National Merit', 'AP Scholar']
const RECOMMENDERS = ['Ms. Rivera', 'Mr. Chen']
const DOCUMENTS = ['Resume link', 'Portfolio link']
// #89: three open CommentThread comments by one author, with different bodies.
const SANA_THREAD = ['thread from sana', 'sana asks about the deadline', 'sana notes the campus visit']
const DEFAULT_SUG_BODY = 'Suggested edit' // the body the workbench gives a suggestion with no note
const DEFAULT_SUG_REPLACEMENT = 'Aleph'
// #140: settled cards. A resolved comment, and a resolved suggestion with an
// empty body whose Reopen name falls back to its replacement text.
const SETTLED_COMMENT = 'settled from eli'
const SETTLED_SUG_REPLACEMENT = 'Deltoid'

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
  const sana = await mk(studentEmail, STUDENT)
  const eli = await mk(editorEmail, EDITOR)

  const must = <T,>(r: { data: T; error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message)
    return r.data
  }
  const ws = must(await admin.from('workspaces').insert({ name: 'Row names', owner_id: sana, grad_year: 2027 }).select().single()) as {
    id: string
  }
  must(
    await admin.from('workspace_members').insert([
      { workspace_id: ws.id, user_id: sana, role: 'owner', perms: {} },
      { workspace_id: ws.id, user_id: eli, role: 'advisor', perms: { essays: 'edit', schools: 'edit' } },
    ]),
  )

  must(
    await admin.from('activities_entries').insert([
      ...ACTIVITIES.map((title, position) => ({ workspace_id: ws.id, kind: 'activity', title, position })),
      ...HONORS.map((title, position) => ({ workspace_id: ws.id, kind: 'honor', title, position })),
    ]),
  )
  must(
    await admin
      .from('test_scores')
      .insert([
        { workspace_id: ws.id, kind: 'sat', subject: '', section1: 700, section2: 750, position: 0 },
        { workspace_id: ws.id, kind: 'sat', subject: '', section1: 720, section2: 780, position: 1 },
        { workspace_id: ws.id, kind: 'ap', subject: 'Biology', section1: 5, position: 2 },
        { workspace_id: ws.id, kind: 'ap', subject: 'Chemistry', section1: 5, position: 3 },
      ]),
  )
  must(
    await admin
      .from('recommenders')
      .insert(RECOMMENDERS.map((name) => ({ workspace_id: ws.id, name, relationship: 'Teacher' }))),
  )
  must(
    await admin
      .from('documents')
      .insert(DOCUMENTS.map((name, i) => ({ workspace_id: ws.id, name, url: `https://example.com/${i}` }))),
  )

  const essay = must(
    await admin
      .from('essays')
      .insert({ workspace_id: ws.id, title: 'Row names', kind: 'other', content: 'Alpha bravo charlie delta echo.' })
      .select()
      .single(),
  ) as { id: string }
  essayId = essay.id
  const c = (author: string, body: string, extra: Record<string, unknown> = {}) => ({
    workspace_id: ws.id,
    entity_type: 'essay',
    entity_id: essayId,
    author_id: author,
    body,
    // A bulk insert sends every key on every row, so give each one its default.
    kind: 'comment',
    anchor: null,
    suggestion: null,
    status: 'open',
    ...extra,
  })
  must(
    await admin.from('comments').insert([
      c(sana, 'sug from sana', { kind: 'suggestion', anchor: { quote: 'bravo' }, suggestion: { original: 'bravo', replacement: 'BRAVO' } }),
      c(eli, 'sug from eli', { kind: 'suggestion', anchor: { quote: 'echo' }, suggestion: { original: 'echo', replacement: 'ECHO' } }),
      c(sana, 'inline from sana', { anchor: { quote: 'charlie' } }),
      c(eli, 'inline from eli', { anchor: { quote: 'delta' } }),
      c(sana, 'general from sana'),
      c(eli, 'general from eli'),
      // #89: a suggestion left with the default body. The card hides that body
      // and shows the suggestion text, so the name quotes the replacement.
      c(sana, DEFAULT_SUG_BODY, {
        kind: 'suggestion',
        anchor: { quote: 'Alpha' },
        suggestion: { original: 'Alpha', replacement: DEFAULT_SUG_REPLACEMENT },
      }),
      c(eli, SETTLED_COMMENT, { status: 'resolved' }),
      c(sana, '', {
        kind: 'suggestion',
        status: 'resolved',
        anchor: { quote: 'delta' },
        suggestion: { original: 'delta', replacement: SETTLED_SUG_REPLACEMENT },
      }),
    ]),
  )

  const school = must(
    await admin.from('list_schools').insert({ workspace_id: ws.id, name: 'Row Names College' }).select().single(),
  ) as { id: string }
  schoolId = school.id
  must(
    await admin.from('comments').insert([
      ...SANA_THREAD.map((body) => ({
        workspace_id: ws.id,
        entity_type: 'school',
        entity_id: schoolId,
        author_id: sana,
        body,
        status: 'open',
      })),
      {
        workspace_id: ws.id,
        entity_type: 'school',
        entity_id: schoolId,
        author_id: eli,
        body: 'thread from eli',
        status: 'resolved',
      },
    ]),
  )
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

const one = (scope: Page | Locator, name: string) =>
  expect(scope.getByRole('button', { name, exact: true }), name).toHaveCount(1)

/** Every icon button with a tooltip keeps the tooltip word first (WCAG 2.5.3). */
async function tipLeadsName(scope: Locator) {
  const tipped = scope.locator('button.btn-icon[data-tip]')
  const n = await tipped.count()
  expect(n).toBeGreaterThan(0)
  for (let i = 0; i < n; i++) {
    const b = tipped.nth(i)
    const tip = (await b.getAttribute('data-tip'))!
    const label = (await b.getAttribute('aria-label'))!
    expect(label.startsWith(`${tip} `), `${label} should start with ${tip}`).toBe(true)
  }
}

test('Profile: activity, honor and test-score rows each have their own button names', async ({ page }) => {
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto('/app/profile')
  await expect(page.getByText(ACTIVITIES[0]).first()).toBeVisible({ timeout: 15_000 })

  for (const [list, kind] of [
    [ACTIVITIES, 'activity'],
    [HONORS, 'honor'],
  ] as const) {
    // The Activities and Honors lists may sit on separate tabs; open the one that holds the list.
    if (!(await page.getByText(list[0], { exact: true }).isVisible())) {
      await page.getByRole('tab', { name: kind === 'honor' ? /Honors/ : /Activities/ }).click()
    }
    for (const title of list) {
      await one(page, ENTRY_ROW_NAMES.moveUp(title, kind))
      await one(page, ENTRY_ROW_NAMES.moveDown(title, kind))
      await one(page, ENTRY_ROW_NAMES.edit(title, kind))
      await one(page, ENTRY_ROW_NAMES.remove(title, kind))
    }
  }

  const scoresTab = page.getByRole('tab', { name: /Test/ })
  if (await scoresTab.count()) await scoresTab.first().click()
  // The score labels come from the app's own formatter (src/lib/profile.ts
  // imports the Supabase client, so a spec can't load it). Instead: every
  // score row has one Edit and one Delete, each name is unique on the page,
  // starts with its verb, and names the row's test (and AP subject).
  const rows = page.locator('.score-row')
  await expect(rows).toHaveCount(4)
  const seen = new Set<string>()
  for (let i = 0; i < 4; i++) {
    const row = rows.nth(i)
    const rowText = (await row.innerText()).replace(/\s+/g, ' ')
    for (const verb of ['Edit', 'Delete']) {
      const btn = row.locator(`button[aria-label^="${verb} "]`)
      await expect(btn).toHaveCount(1)
      const name = (await btn.getAttribute('aria-label'))!
      expect(seen.has(name), `${name} is used twice`).toBe(false)
      seen.add(name)
      await one(page, name)
      expect(name).not.toBe(SCORE_ROW_NAMES[verb === 'Edit' ? 'edit' : 'remove'](null, null, null))
      for (const word of ['SAT', 'Biology', 'Chemistry']) if (rowText.includes(word)) expect(name).toContain(word)
    }
  }
  await expect(page.locator('.entry-row, .score-row').getByRole('button', { name: /^(Delete|Edit)$/ })).toHaveCount(0)
})

test('Materials: recommender and document rows each have their own button names', async ({ page }) => {
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto('/app/materials')
  await expect(page.getByText(RECOMMENDERS[0]).first()).toBeVisible({ timeout: 15_000 })
  for (const r of RECOMMENDERS) {
    await one(page, RECOMMENDER_ROW_NAMES.edit(r))
    await one(page, RECOMMENDER_ROW_NAMES.remove(r))
  }
  await page.getByText(DOCUMENTS[0]).first().scrollIntoViewIfNeeded()
  for (const d of DOCUMENTS) {
    await one(page, DOCUMENT_ROW_NAMES.open(d))
    await one(page, DOCUMENT_ROW_NAMES.remove(d))
  }
  await expect(page.locator('.rec-card, tr').getByRole('button', { name: /^(Delete|Edit|Open)$/ })).toHaveCount(0)
})

test('Essay workbench: each comment card names its author and its text on Delete', async ({ page }) => {
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto(`/app/essays/${essayId}`)
  await expect(page.locator('.ProseMirror')).toContainText('charlie', { timeout: 15_000 })

  for (const [body, author] of [
    ['sug from sana', STUDENT],
    ['sug from eli', EDITOR],
    ['inline from sana', STUDENT],
    ['inline from eli', EDITOR],
    ['general from sana', STUDENT],
    ['general from eli', EDITOR],
  ] as const) {
    const card = page.locator('.sug-card, .note-card').filter({ hasText: body })
    await expect(card, body).toHaveCount(1, { timeout: 10_000 })
    // #89: the name carries the card's own text, so each author's three cards
    // (suggestion, inline, general) get three names, one button each on the page.
    const name = COMMENT_ROW_NAMES.remove(author, body)
    expect(name).not.toBe(COMMENT_ROW_NAMES.remove(author))
    await one(card, name)
    await one(page, name)
    await tipLeadsName(card)
  }
  // On #85's code every card by one author had the same, author-only name.
  for (const author of [STUDENT, EDITOR]) {
    await expect(page.getByRole('button', { name: COMMENT_ROW_NAMES.remove(author), exact: true })).toHaveCount(0)
  }
  // A suggestion with the default body: the card hides the body, so the name
  // quotes the suggestion text the card shows, never the hidden body.
  const sug = page.locator('.sug-card').filter({ hasText: DEFAULT_SUG_REPLACEMENT })
  await expect(sug).toHaveCount(1)
  await expect(sug.getByText(DEFAULT_SUG_BODY, { exact: true })).toHaveCount(0)
  const sugName = COMMENT_ROW_NAMES.remove(STUDENT, DEFAULT_SUG_REPLACEMENT)
  await one(sug, sugName)
  await one(page, sugName)
  const label = (await sug.locator('button.comment-del').getAttribute('aria-label'))!
  expect(label).not.toContain(DEFAULT_SUG_BODY)
  await expect(page.locator('.comment-del').getByText('Delete', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0)
})

test('Essay workbench: Accept, Pass and Reopen name the card they act on (#140)', async ({ page }) => {
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto(`/app/essays/${essayId}`)
  await expect(page.locator('.ProseMirror')).toContainText('charlie', { timeout: 15_000 })

  // Each open suggestion card: [text the card shows, author]. Sana has two.
  const SUGS = [
    ['sug from sana', STUDENT],
    [DEFAULT_SUG_REPLACEMENT, STUDENT],
    ['sug from eli', EDITOR],
  ] as const
  for (const [verb, f] of [
    ['Accept', COMMENT_ROW_NAMES.accept],
    ['Pass', COMMENT_ROW_NAMES.pass],
  ] as const) {
    // Seed facts, not taken from the helper under test: one author's two cards differ.
    expect(f(STUDENT, SUGS[0][0])).not.toBe(f(STUDENT, SUGS[1][0]))
    for (const [text, author] of SUGS) {
      const name = f(author, text)
      expect(name.startsWith(`${verb} `), name).toBe(true) // label in name (WCAG 2.5.3)
      expect(name).toContain(text)
      expect(name).toContain(author)
      const card = page.locator('.sug-card').filter({ hasText: text })
      await expect(card, text).toHaveCount(1, { timeout: 10_000 })
      await one(card, name)
      await one(page, name)
      // The visible word is unchanged.
      await expect(card.getByRole('button', { name, exact: true })).toHaveText(verb)
    }
  }

  // Settled fold: open it so its buttons are in the accessibility tree.
  await page.locator('.resolved-fold > summary').click()
  const reopenComment = COMMENT_ROW_NAMES.reopen(EDITOR, SETTLED_COMMENT)
  // An empty-bodied suggestion quotes its replacement, never "… from Sana" with nothing after.
  const reopenSug = COMMENT_ROW_NAMES.reopen(STUDENT, SETTLED_SUG_REPLACEMENT)
  expect(reopenSug).not.toBe(COMMENT_ROW_NAMES.reopen(STUDENT))
  expect(reopenSug).toContain(SETTLED_SUG_REPLACEMENT)
  for (const [name, text] of [
    [reopenComment, SETTLED_COMMENT],
    [reopenSug, SETTLED_SUG_REPLACEMENT],
  ] as const) {
    expect(name.startsWith('Reopen '), name).toBe(true)
    await one(page, name)
    await expect(page.locator('.resolved-fold').getByRole('button', { name, exact: true }), text).toHaveText('Reopen')
  }

  // Invariant: no button on the workbench is named by its verb alone.
  for (const verb of ['Accept', 'Pass', 'Reopen']) {
    await expect(page.getByRole('button', { name: verb, exact: true, includeHidden: true }), verb).toHaveCount(0)
  }
})

test('CommentThread: Reply, Resolve, Reopen and Delete name the comment author', async ({ page }) => {
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto(`/app/schools/${schoolId}`)
  const sanaRow = page.locator('.comment').filter({ hasText: SANA_THREAD[0] })
  const eliRow = page.locator('.comment').filter({ hasText: 'thread from eli' })
  await expect(sanaRow).toBeVisible({ timeout: 15_000 })
  // Resolved comments sit in a closed fold; open it so the Reopen button is reachable.
  await page.locator('.resolved-fold > summary').click()
  await expect(eliRow).toBeVisible()

  // The row tools show on hover (or on touch screens); hover one row at a time,
  // so each lookup can only see that row's buttons.
  // #89: three comments by one author; each of their buttons has its own name.
  for (const body of SANA_THREAD) {
    const row = page.locator('.comment').filter({ has: page.getByText(body, { exact: true }) })
    await expect(row).toHaveCount(1)
    await row.locator('.comment-head').hover()
    for (const name of [
      COMMENT_ROW_NAMES.reply(STUDENT, body),
      COMMENT_ROW_NAMES.resolve(STUDENT, body),
      COMMENT_ROW_NAMES.remove(STUDENT, body),
    ]) {
      await one(page, name)
      await one(row, name)
      await expect(page.getByRole('button', { name, exact: true, includeHidden: true }), name).toHaveCount(1)
    }
    await tipLeadsName(row)
    await expect(row.getByRole('button', { name: /^(Reply|Resolve|Reopen|Delete)$/ })).toHaveCount(0)
  }
  for (const f of [COMMENT_ROW_NAMES.reply, COMMENT_ROW_NAMES.resolve, COMMENT_ROW_NAMES.remove]) {
    await expect(page.getByRole('button', { name: f(STUDENT), exact: true, includeHidden: true })).toHaveCount(0)
  }

  await eliRow.locator('.comment-head').hover()
  await one(page, COMMENT_ROW_NAMES.reopen(EDITOR, 'thread from eli'))
  await one(page, COMMENT_ROW_NAMES.remove(EDITOR, 'thread from eli'))
  await one(eliRow, COMMENT_ROW_NAMES.remove(EDITOR, 'thread from eli'))
  await tipLeadsName(eliRow)
  await expect(eliRow.getByRole('button', { name: /^(Reply|Resolve|Reopen|Delete)$/ })).toHaveCount(0)

  // Both rows' names, counted with hidden tools included, are one per row.
  for (const name of [
    ...SANA_THREAD.map((b) => COMMENT_ROW_NAMES.remove(STUDENT, b)),
    COMMENT_ROW_NAMES.remove(EDITOR, 'thread from eli'),
  ]) {
    await expect(page.getByRole('button', { name, exact: true, includeHidden: true })).toHaveCount(1)
  }
})
