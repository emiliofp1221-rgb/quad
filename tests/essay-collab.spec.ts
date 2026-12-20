/**
 * Live co-editing: two users type in the same essay simultaneously; CRDT
 * merging must converge in both views, carets must show peer names, and the
 * merged doc must survive a reload. Setup uses the service role for speed.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login } from './support/login'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

// Setup needs the service-role admin client against the local test database.
// Without the key, skip with a clear reason instead of aborting the whole run.
// The client is built in beforeAll, not at load time: a top-level createClient
// with no key throws while Playwright loads specs and takes every file down.
test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)
let admin: SupabaseClient

const stamp = Date.now()
const studentEmail = `collab-student-${stamp}@quadtest.dev`
const editorEmail = `collab-editor-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'

let essayId = ''
let anchorEssayId = ''
let versionsEssayId = ''
let replyEssayId = ''
const userIds: string[] = []

test.beforeAll(async () => {
  // Creating users can stall on the local auth server for 30-60s (bug #46).
  test.setTimeout(120_000)
  admin = createClient(
    process.env.VITE_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  )
  const a = await admin.auth.admin.createUser({
    email: studentEmail,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: 'Sana Student', age_attested: true }, // confirmed 13+ like an email sign-up (#13)
  })
  const b = await admin.auth.admin.createUser({
    email: editorEmail,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: 'Eli Editor', age_attested: true }, // confirmed 13+ like an email sign-up (#13)
  })
  userIds.push(a.data.user!.id, b.data.user!.id)

  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: 'Collab test', owner_id: a.data.user!.id, grad_year: 2027 })
    .select()
    .single()
  if (wsErr) throw new Error(wsErr.message)
  const { error: memErr } = await admin.from('workspace_members').insert([
    { workspace_id: ws.id, user_id: a.data.user!.id, role: 'owner', perms: {} },
    { workspace_id: ws.id, user_id: b.data.user!.id, role: 'advisor', perms: { essays: 'edit' } },
  ])
  if (memErr) throw new Error(memErr.message)
  const { data: essay, error: esErr } = await admin
    .from('essays')
    .insert({ workspace_id: ws.id, title: 'Co-writing test', kind: 'personal', content: 'Seed line from the past.' })
    .select()
    .single()
  if (esErr) throw new Error(esErr.message)
  essayId = essay.id

  const { data: essay2, error: es2Err } = await admin
    .from('essays')
    .insert({ workspace_id: ws.id, title: 'Anchor test', kind: 'other', content: 'Alpha bravo charlie delta echo.' })
    .select()
    .single()
  if (es2Err) throw new Error(es2Err.message)
  anchorEssayId = essay2.id

  // The versions test seeds its own starting text instead of inheriting what
  // the anchored-suggestion test typed: run alone, or after that test fails
  // (a failure restarts the worker and beforeAll seeds afresh), it still has
  // the "PREFIX …" state it checks for.
  const { data: essay3, error: es3Err } = await admin
    .from('essays')
    .insert({ workspace_id: ws.id, title: 'Versions test', kind: 'other', content: 'PREFIX Alpha bravo CHARLIE9 delta echo.' })
    .select()
    .single()
  if (es3Err) throw new Error(es3Err.message)
  versionsEssayId = essay3.id

  const { data: essay4, error: es4Err } = await admin
    .from('essays')
    .insert({ workspace_id: ws.id, title: 'Reply test', kind: 'other', content: 'Golf hotel india juliet.' })
    .select()
    .single()
  if (es4Err) throw new Error(es4Err.message)
  replyEssayId = essay4.id
})

test.afterAll(async () => {
  // Deleting users can stall the same way; failures stay caught below.
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

test('two people type at once: merge, carets, persistence', async ({ browser }) => {
  const ctxA = await browser.newContext()
  const ctxB = await browser.newContext()
  const pageA = await ctxA.newPage()
  const pageB = await ctxB.newPage()

  await login(pageA, { email: studentEmail, password: PASSWORD, role: 'student' })
  await pageA.goto(`/app/essays/${essayId}`)
  await expect(pageA.locator('.ProseMirror')).toContainText('Seed line', { timeout: 15_000 })

  await login(pageB, { email: editorEmail, password: PASSWORD, role: 'editor' })
  await pageB.goto(`/app/essays/${essayId}`)
  await expect(pageB.locator('.ProseMirror')).toContainText('Seed line', { timeout: 15_000 })

  // Concurrent typing at opposite ends of the paragraph.
  await Promise.all([
    (async () => {
      await pageA.locator('.ProseMirror').click()
      await pageA.keyboard.press('Home')
      await pageA.keyboard.type('ALPHA ')
    })(),
    (async () => {
      await pageB.locator('.ProseMirror').click()
      await pageB.keyboard.press('End')
      await pageB.keyboard.type(' OMEGA')
    })(),
  ])

  for (const p of [pageA, pageB]) {
    await expect(p.locator('.ProseMirror')).toContainText('ALPHA', { timeout: 15_000 })
    await expect(p.locator('.ProseMirror')).toContainText('OMEGA', { timeout: 15_000 })
    await expect(p.locator('.ProseMirror')).toContainText('Seed line from the past.')
  }

  // Peer caret with name, and the live watchers chip.
  await pageB.locator('.ProseMirror').click()
  await expect(pageA.locator('.yjs-caret-label')).toContainText('Eli', { timeout: 15_000 })
  await expect(pageA.locator('.watchers')).toContainText('Eli')

  // The merged doc is durable: reload restores it from snapshot + tail.
  await pageA.reload()
  await expect(pageA.locator('.ProseMirror')).toContainText('ALPHA', { timeout: 15_000 })
  await expect(pageA.locator('.ProseMirror')).toContainText('OMEGA')

  await ctxA.close()
  await ctxB.close()
})

/** Select a word inside the (single-paragraph) editor via a native DOM range. */
async function selectWord(page: Page, word: string) {
  /* #40: this used a native DOM range, which ProseMirror only adopts when an
     async `selectionchange` reaches it, and not at all when the editor isn't
     focused (e.g. right after clicking Accept). Then the Comment / Suggest
     edit bar, driven by Tiptap's onSelectionUpdate, never appeared. Setting
     the selection through Tiptap's editor (exposed as `dom.editor`) dispatches
     the selection transaction the app listens for, synchronously. */
  await page.evaluate((w) => {
    type Node = { isText: boolean; text?: string }
    const el = document.querySelector('.ProseMirror') as
      | (Element & {
          editor?: {
            state: { doc: { descendants: (f: (n: Node, pos: number) => void) => void } }
            commands: { setTextSelection: (r: { from: number; to: number }) => boolean }
          }
        })
      | null
    if (!el?.editor) throw new Error('no tiptap editor on .ProseMirror')
    let from = -1
    el.editor.state.doc.descendants((n, pos) => {
      if (from < 0 && n.isText && n.text) {
        const i = n.text.indexOf(w)
        if (i >= 0) from = pos + i
      }
    })
    if (from < 0) throw new Error(`word not found: ${w}`)
    el.editor.commands.setTextSelection({ from, to: from + w.length })
  }, word)
}

/** Put the caret at the very start of the paragraph.
 *
 *  This was `keyboard.press('Home')`, which does not move the caret on macOS —
 *  Home is "scroll to the top of the document" there, not "go to line start".
 *  So the "type above the anchored region" step typed at the END instead, and
 *  the test asserted against text it had not actually produced: it read
 *  `Alpha bravo CHARLIE9 delta echo.PREFIX` and failed on the ordering while
 *  the behaviour under test — an anchor surviving an edit ABOVE it — was never
 *  exercised at all. The editor's own focus('start') is the same on every
 *  platform. */
async function caretToStart(page: Page) {
  /* #40: setting a native DOM range raced ProseMirror. It only adopts a DOM
     selection when the async `selectionchange` event reaches it, so keystrokes
     sent straight after could still land at the old caret (the end), giving
     "Alpha bravo CHARLIE9 delta echo.PREFIX ". Tiptap exposes its editor on the
     editor element (`dom.editor`); `focus('start')` sets ProseMirror's own
     selection synchronously, so the next key lands at position 0. */
  await page.evaluate(() => {
    const el = document.querySelector('.ProseMirror') as
      | (Element & { editor?: { commands: { focus: (pos: 'start') => boolean } } })
      | null
    if (!el?.editor) throw new Error('no tiptap editor on .ProseMirror')
    el.editor.commands.focus('start')
  })
}

test('anchored suggestion survives edits above it; tags, filters, replies', async ({ page }) => {
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto(`/app/essays/${anchorEssayId}`)
  await expect(page.locator('.ProseMirror')).toContainText('charlie', { timeout: 15_000 })

  // Suggest replacing "charlie" (relative-position anchor captured on click).
  await selectWord(page, 'charlie')
  await page.getByRole('button', { name: 'Suggest edit' }).click()
  await page.getByLabel('Replacement text').fill('CHARLIE9')
  await page.locator('.compose-card').getByRole('button', { name: 'Send' }).click()
  await expect(page.locator('.sug-card')).toBeVisible({ timeout: 10_000 })

  // Type above the anchored region, then accept — it must land exactly.
  // Click first so the editor already has focus: focus('start') then only
  // moves the selection and doesn't wait on a deferred focus.
  await page.locator('.ProseMirror').click()
  await caretToStart(page)
  await page.keyboard.type('PREFIX ')
  await page.getByRole('button', { name: 'Accept' }).click()
  await expect(page.locator('.ProseMirror')).toContainText('PREFIX Alpha bravo CHARLIE9 delta echo.', {
    timeout: 10_000,
  })

  // Praise-tagged comment on "delta", then filter to praise only.
  await selectWord(page, 'delta')
  await page.getByRole('button', { name: 'Comment', exact: true }).click()
  await page.locator('.compose-card').getByRole('button', { name: /Praise/ }).click()
  await page.getByPlaceholder('Your comment — @ to mention').fill('lovely rhythm here')
  await page.locator('.compose-card').getByRole('button', { name: 'Send' }).click()
  await expect(page.locator('.note-card:not(.settled)')).toContainText('lovely rhythm here', { timeout: 10_000 })
  await expect(page.locator('.note-card:not(.settled) .chip', { hasText: 'Praise' })).toBeVisible()

  await page.locator('.filter-row').getByRole('button', { name: 'Questions' }).click()
  await expect(page.locator('.note-card:not(.settled)')).toHaveCount(0)
  await page.locator('.filter-row').getByRole('button', { name: /^Praise$/ }).click()
  await expect(page.locator('.note-card:not(.settled)')).toHaveCount(1)

  // Threaded reply on the praise comment.
  await page.getByRole('button', { name: 'Reply' }).click()
  await page.getByPlaceholder('Reply…').fill('thanks — kept it')
  await page.locator('.note-card:not(.settled)').getByRole('button', { name: 'Send' }).click()
  await expect(page.locator('.reply-item')).toContainText('thanks — kept it', { timeout: 10_000 })
})

/* Regression for #40. The reply box lived inside a component declared in the
   workbench's render body, so every re-render of the workbench (an autosave
   finishing, a filter change, a peer's update) gave it a new component type:
   React remounted the composer and threw the typed reply away, leaving Send
   disabled. Changing the filter is a deterministic re-render that keeps the
   comment on screen. */
test('a half-typed reply survives the comment rail re-rendering', async ({ page }) => {
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto(`/app/essays/${replyEssayId}`)
  await expect(page.locator('.ProseMirror')).toContainText('hotel', { timeout: 15_000 })

  await selectWord(page, 'hotel')
  await page.getByRole('button', { name: 'Comment', exact: true }).click()
  await page.getByPlaceholder('Your comment — @ to mention').fill('check this word')
  await page.locator('.compose-card').getByRole('button', { name: 'Send' }).click()
  const card = page.locator('.note-card:not(.settled)')
  await expect(card).toContainText('check this word', { timeout: 10_000 })

  await card.getByRole('button', { name: 'Reply' }).click()
  const replyBox = page.getByPlaceholder('Reply…')
  await replyBox.fill('half-typed reply')

  // Re-render the workbench; the comment stays visible under "Comments".
  await page.locator('.filter-row').getByRole('button', { name: /^Comments$/ }).click()
  await expect(card).toHaveCount(1)
  await expect(replyBox).toHaveValue('half-typed reply')

  await card.getByRole('button', { name: 'Send' }).click()
  await expect(page.locator('.reply-item')).toContainText('half-typed reply', { timeout: 10_000 })
})

test('parallel versions: fork, diverge, switch, Latest follows the edit, compare', async ({ page }) => {
  await login(page, { email: studentEmail, password: PASSWORD, role: 'student' })
  await page.goto(`/app/essays/${versionsEssayId}`)
  await expect(page.locator('.ProseMirror')).toContainText('PREFIX', { timeout: 15_000 })

  // Starts with a single active version.
  await expect(page.locator('.version-tab')).toHaveCount(1)
  await expect(page.locator('.version-tab.is-open')).toContainText('Version 1')
  await expect(page.locator('.version-tab-badge')).toBeVisible()

  // Per-version status.
  await page.getByLabel('Version status').selectOption('awaiting_feedback')

  // Fork the open version into a second, parallel vision.
  await page.getByRole('button', { name: 'New version' }).click()
  await page.getByRole('menuitem', { name: /Fork/ }).click()
  await expect(page.locator('.version-tab')).toHaveCount(2, { timeout: 10_000 })
  // The fork opens; "Latest" is still on Version 1, because a fork is not an
  // edit and nothing has been typed into Version 2 yet.
  await expect(page.locator('.version-tab.is-open')).toContainText('Version 2')
  await expect(
    page.locator('.version-tab', { hasText: 'Version 1' }).locator('.version-tab-badge'),
  ).toBeVisible()
  // The fork carries the source text over.
  await expect(page.locator('.ProseMirror')).toContainText('PREFIX', { timeout: 10_000 })

  // Diverge Version 2 without touching Version 1.
  await page.locator('.ProseMirror').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' DIVERGENCE-TWO')
  await expect(page.locator('.editor-foot')).toContainText('Saved', { timeout: 10_000 })

  // Version 1 is unchanged.
  await page.locator('.version-tab', { hasText: 'Version 1' }).click()
  await expect(page.locator('.ProseMirror')).toContainText('PREFIX', { timeout: 10_000 })
  await expect(page.locator('.ProseMirror')).not.toContainText('DIVERGENCE-TWO')

  // Version 2 kept its divergence.
  await page.locator('.version-tab', { hasText: 'Version 2' }).click()
  await expect(page.locator('.ProseMirror')).toContainText('DIVERGENCE-TWO', { timeout: 10_000 })

  /* "Latest" FOLLOWS THE EDIT. The user-chosen active version and its
     `set_active_version` RPC were removed in v0.22.0 — `active_draft_id` now
     auto-tracks whichever version was written to most recently. This spec still
     clicked a "Make active" button that has not existed since, and had been
     failing on main ever since. What is worth guarding is the replacement
     behaviour: typing into Version 2 above should have moved the badge on its
     own, with nothing to click. */
  await expect(page.getByRole('button', { name: 'Make active' })).toHaveCount(0)
  await expect(
    page.locator('.version-tab', { hasText: 'Version 2' }).locator('.version-tab-badge'),
  ).toBeVisible({ timeout: 10_000 })
  await expect(
    page.locator('.version-tab', { hasText: 'Version 1' }).locator('.version-tab-badge'),
  ).toHaveCount(0)

  // Compare the two visions in History.
  await page.getByRole('tab', { name: 'History' }).click()
  await page.getByLabel('Compare to').selectOption({ label: 'Version 1' })
  await page.getByRole('button', { name: 'Compare' }).click()
  await expect(page.locator('.version-diff')).toBeVisible()
})
