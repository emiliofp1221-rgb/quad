/**
 * Item #224: "Suggest edit" on an essay puts the cursor in the replacement box,
 * and a suggestion that changes nothing can't be sent.
 *
 * The write checks read the comments table, not only the Send button: the
 * keyboard shortcut in the reason box submits without going through it.
 * Every test starts from a fresh essay. Needs the local database.
 */
import { test, expect, type Page } from '@playwright/test'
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
// Independent tests that reset one shared workspace: in order, never at once.
test.describe.configure({ mode: 'default', timeout: 120_000 })

let admin: SupabaseClient
const stamp = Date.now()
const PASSWORD = 'quadtest123'
const FIRST = 'Alpha bravo charlie delta.'
const SECOND = 'Echo foxtrot golf hotel.'
const email = {
  student: `suggest-student-${stamp}@quadtest.dev`,
  counselor: `suggest-counselor-${stamp}@quadtest.dev`,
}
const ids = { ws: '', essay: '' }
const userIds: string[] = []

const must = <T,>(r: { data: T; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message)
  return r.data
}

test.beforeAll(async () => {
  test.setTimeout(120_000)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const mk = async (address: string, name: string) => {
    const r = await admin.auth.admin.createUser({
      email: address, password: PASSWORD, email_confirm: true, user_metadata: { name, age_attested: true },
    })
    if (r.error) throw new Error(r.error.message)
    userIds.push(r.data.user!.id)
    return r.data.user!.id
  }
  const student = await mk(email.student, 'Sana Student')
  const counselor = await mk(email.counselor, 'Cal Counselor')
  ids.ws = (must(await admin.from('workspaces')
    .insert({ name: 'Suggest edit', owner_id: student, grad_year: 2027 }).select().single()) as { id: string }).id
  must(await admin.from('workspace_members').insert([
    { workspace_id: ids.ws, user_id: student, role: 'owner', perms: {} },
    // Comment access only: the essay is read-only and suggesting is the only way to change it.
    { workspace_id: ids.ws, user_id: counselor, role: 'advisor', perms: { essays: 'comment' } },
  ]))
})

test.beforeEach(async () => {
  must(await admin.from('comments').delete().eq('workspace_id', ids.ws))
  must(await admin.from('essays').delete().eq('workspace_id', ids.ws))
  ids.essay = (must(await admin.from('essays')
    .insert({ workspace_id: ids.ws, title: 'Suggest edit', kind: 'other', content: `${FIRST}\n${SECOND}` })
    .select().single()) as { id: string }).id
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

type Row = { kind: string; body: string; suggestion: { original: string; replacement: string } | null }
const stored = async () =>
  must(await admin.from('comments').select('kind, body, suggestion').eq('entity_id', ids.essay)) as Row[]

const card = (page: Page) => page.locator('.compose-card')
const replacement = (page: Page) => page.getByLabel('Replacement text')
/** The lower box: the reason for a suggestion, or the message of a comment. */
const message = (page: Page) => card(page).locator('.composer-input')
const send = (page: Page) => card(page).getByRole('button', { name: 'Send' })
const suggestBtn = (page: Page) => page.getByRole('button', { name: 'Suggest edit' })
const commentBtn = (page: Page) => page.locator('.sel-bar').getByRole('button', { name: 'Comment', exact: true })

async function openEssay(page: Page, who: keyof typeof email = 'counselor') {
  await login(page, { email: email[who], password: PASSWORD, role: who })
  await page.goto(`/app/essays/${ids.essay}`)
  await expect(page.locator('.ProseMirror')).toContainText(SECOND, { timeout: 20_000 })
}

/** Select from the start of `a` to the end of `b` (one word when only `a` is given). */
async function select(page: Page, a: string, b = a) {
  await page.evaluate(([first, last]) => {
    type Node = { isText: boolean; text?: string }
    const el = document.querySelector('.ProseMirror') as Element & {
      editor: {
        state: { doc: { descendants: (f: (n: Node, pos: number) => void) => void } }
        commands: { setTextSelection: (r: { from: number; to: number }) => boolean }
      }
    }
    let from = -1
    let to = -1
    el.editor.state.doc.descendants((n, pos) => {
      const i = n.isText ? n.text!.indexOf(first) : -1
      const j = n.isText ? n.text!.indexOf(last) : -1
      if (from < 0 && i >= 0) from = pos + i
      if (to < 0 && j >= 0) to = pos + j + last.length
    })
    if (from < 0 || to < 0) throw new Error(`not found: ${first} / ${last}`)
    el.editor.commands.setTextSelection({ from, to })
  }, [a, b])
}

const caret = (page: Page) =>
  replacement(page).evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.value.length])

async function expectCaretAtEnd(page: Page) {
  await expect(replacement(page)).toBeFocused()
  const [start, end, length] = await caret(page)
  expect(length).toBeGreaterThan(0)
  expect([start, end]).toEqual([length, length])
}

for (const how of ['mouse', 'Enter', 'Space'] as const) {
  test(`Suggest edit by ${how} puts the caret at the end of the replacement text`, async ({ page }) => {
    await openEssay(page)
    await select(page, 'bravo')
    if (how === 'mouse') await suggestBtn(page).click()
    else {
      await suggestBtn(page).focus()
      await page.keyboard.press(how)
    }
    await expect(replacement(page)).toHaveValue('bravo')
    await expectCaretAtEnd(page)
    // Typing at once edits the sentence and keeps what was there.
    await page.keyboard.type('X')
    await expect(replacement(page)).toHaveValue('bravoX')
    await expect(message(page)).toHaveValue('')
  })
}

test('it also works while the rail shows another tab', async ({ page }) => {
  await openEssay(page)
  await page.getByRole('tab', { name: 'Details' }).click()
  await select(page, 'bravo')
  await suggestBtn(page).click()
  await expectCaretAtEnd(page)
})

test('Send is off while the text is unchanged, whatever the reason says', async ({ page }) => {
  await openEssay(page)
  await select(page, 'bravo')
  await suggestBtn(page).click()
  await expect(send(page)).toBeDisabled()
  await message(page).fill('because')
  await expect(send(page)).toBeDisabled()
  await replacement(page).fill('bravo!')
  await expect(send(page)).toBeEnabled()
  await replacement(page).fill('bravo')
  await expect(send(page)).toBeDisabled()
})

for (const [name, from, to, text] of [
  ['one word', 'bravo', 'bravo', 'bravo'],
  ['two paragraphs', 'charlie', 'foxtrot', 'charlie delta.\nEcho foxtrot'],
] as const) {
  test(`no shortcut stores an unchanged suggestion (${name})`, async ({ page }) => {
    await openEssay(page)
    await select(page, from, to)
    await suggestBtn(page).click()
    await expect(replacement(page)).toHaveValue(text)
    await message(page).fill('my reason')
    for (const key of ['Control+Enter', 'Meta+Enter']) {
      await message(page).press(key)
      await page.waitForTimeout(1_000) // long enough for a write to land
      expect(await stored()).toEqual([])
      await expect(replacement(page)).toHaveValue(text)
      await expect(message(page)).toHaveValue('my reason')
    }
    // Changed, the same shortcut sends it: the refusal was about the text.
    await replacement(page).fill(`${text}!`)
    await message(page).press('Control+Enter')
    await expect(card(page)).toHaveCount(0, { timeout: 10_000 })
    expect(await stored()).toEqual([
      { kind: 'suggestion', body: 'my reason', suggestion: { original: text, replacement: `${text}!` } },
    ])
  })
}

test('a deletion can be sent, with no reason', async ({ page }) => {
  await openEssay(page)
  await select(page, 'bravo')
  await suggestBtn(page).click()
  await replacement(page).fill('')
  await send(page).click()
  await expect(card(page)).toHaveCount(0, { timeout: 10_000 })
  expect((await stored()).map((r) => r.suggestion)).toEqual([{ original: 'bravo', replacement: '' }])
})

test('the student, who can edit, gets the same caret and the same guard', async ({ page }) => {
  await openEssay(page, 'student')
  await select(page, 'golf')
  await suggestBtn(page).click()
  await expectCaretAtEnd(page)
  await expect(send(page)).toBeDisabled()
  await page.keyboard.type('er')
  await send(page).click()
  await expect(card(page)).toHaveCount(0, { timeout: 10_000 })
  expect((await stored()).map((r) => r.suggestion)).toEqual([{ original: 'golf', replacement: 'golfer' }])
})

test('Comment and Reply still start in the message box, with Send off while it is empty', async ({ page }) => {
  await openEssay(page)
  await select(page, 'bravo')
  await commentBtn(page).click()
  await expect(message(page)).toBeFocused()
  await expect(send(page)).toBeDisabled()
  await message(page).press('Control+Enter')
  await page.keyboard.type('nice word')
  await send(page).click()
  await expect(card(page)).toHaveCount(0, { timeout: 10_000 })
  expect(await stored()).toEqual([{ kind: 'comment', body: 'nice word', suggestion: null }])

  const note = page.locator('.note-card')
  await note.locator('.reply-btn').click()
  await expect(note.locator('.composer-input')).toBeFocused()
  await expect(note.getByRole('button', { name: 'Send' })).toBeDisabled()
  await page.keyboard.type('and a reply')
  await expect(note.getByRole('button', { name: 'Send' })).toBeEnabled()
})
