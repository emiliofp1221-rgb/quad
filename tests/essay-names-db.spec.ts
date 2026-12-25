/**
 * Work item #219: how the essay page shortens people's names.
 *
 * Someone saved as "Ms. Rivera" must never be shown as just "Ms.", in the
 * "is here" line or on a review chip in the footer.
 *
 * Backend: the local test database (the line needs real realtime).
 */
import { test, expect, type Browser, type Page } from '@playwright/test'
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

const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
const PASSWORD = 'quadtest123'
const person = (key: string, name: string) => ({ email: `names-${key}-${stamp}@quadtest.dev`, name, id: '' })
const writer = person('writer', 'Maya Okafor')
const titled = person('titled', 'Ms. Rivera')
const plain = person('plain', 'Ben Whitfield')
/** Reviewed the essay, but is not in the workspace, so the page can't find a name. */
const gone = person('gone', 'Lee Former')
const everyone = [writer, titled, plain, gone]

let admin: SupabaseClient
let essayId = ''
/** A second essay, so nobody who just left the first one is still counted. */
let quietEssayId = ''

const must = <T,>(r: { data: T; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message)
  return r.data as NonNullable<T>
}

test.beforeAll(async () => {
  test.setTimeout(120_000)
  admin = createClient(ENV.VITE_SUPABASE_URL!, ENV.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  for (const who of everyone) {
    const u = await admin.auth.admin.createUser({
      email: who.email, password: PASSWORD, email_confirm: true, user_metadata: { name: who.name, age_attested: true },
    })
    if (u.error) throw new Error(u.error.message)
    who.id = u.data.user.id
  }
  const ws = must(await admin.from('workspaces')
    .insert({ name: 'Essay names', owner_id: writer.id, grad_year: 2027 }).select().single())
  must(await admin.from('workspace_members').insert([
    { workspace_id: ws.id, user_id: writer.id, role: 'owner', perms: {} },
    { workspace_id: ws.id, user_id: titled.id, role: 'viewer', perms: { essays: 'view' } },
    { workspace_id: ws.id, user_id: plain.id, role: 'viewer', perms: { essays: 'view' } },
  ]).select())
  const addEssay = async (title: string) => must(await admin.from('essays').insert({
    workspace_id: ws.id, title, kind: 'personal', content: 'Forty clocks.', word_limit: 650,
  }).select().single()).id as string
  essayId = await addEssay('The clock shop')
  quietEssayId = await addEssay('The quiet clock')
  must(await admin.from('essay_reviews').insert(
    [titled, plain, gone].map((who) => ({ essay_id: essayId, user_id: who.id, workspace_id: ws.id })),
  ).select())
})

test.afterAll(async () => {
  // The local auth server can hold a call open for minutes; that is not a failure of the page.
  const cleanUp = everyone.filter((w) => admin && w.id)
    .map((w) => admin.auth.admin.deleteUser(w.id).catch(() => {}))
  await Promise.race([Promise.all(cleanUp), new Promise((done) => setTimeout(done, 20_000))])
})

async function openEssay(browser: Browser, who: typeof writer, width = 1360, id = essayId): Promise<Page> {
  const context = await browser.newContext({
    baseURL: 'http://localhost:5199', reducedMotion: 'reduce', viewport: { width, height: 800 },
  })
  const page = await context.newPage()
  await login(page, { email: who.email, password: PASSWORD, role: who === writer ? 'student' : 'reader' })
  await page.goto(`/app/essays/${id}`)
  await expect(page.locator('.doc-scroll')).toContainText('Forty clocks.', { timeout: 30_000 })
  return page
}

test('review chips keep a title with its surname, and show ? for an unknown reviewer', async ({ browser }) => {
  const page = await openEssay(browser, writer)
  const chips = page.locator('.editor-foot .chip-safety')
  await expect(chips).toHaveCount(3)
  const names = (await chips.allTextContents()).map((t) => t.trim()).sort()
  expect(names).toEqual(['?', 'Ben', 'Ms. Rivera'])
  await page.context().close()
})

test('the "is here" line keeps a title, counts two or more, and fits at 320px', async ({ browser }) => {
  test.setTimeout(180_000)
  const page = await openEssay(browser, writer, 320)
  const line = page.locator('.watchers')
  await expect(line).toHaveCount(0)

  const titledPage = await openEssay(browser, titled)
  await expect(line).toHaveText('Ms. Rivera is here', { timeout: 20_000 })
  await expect(line).toBeInViewport({ ratio: 1 })
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(sideways, 'px the page scrolls sideways').toBe(0)

  const plainPage = await openEssay(browser, plain)
  await expect(line).toHaveText('2 here', { timeout: 20_000 })
  const listed = (await line.getAttribute('title'))!.split(', ').sort()
  expect(listed).toEqual([plain.name, titled.name])

  for (const p of [titledPage, plainPage, page]) await p.context().close()
})

test('the "is here" line shortens a name without a title to the first name', async ({ browser }) => {
  test.setTimeout(120_000)
  const page = await openEssay(browser, writer, 1360, quietEssayId)
  const plainPage = await openEssay(browser, plain, 1360, quietEssayId)
  await expect(page.locator('.watchers')).toHaveText('Ben is here', { timeout: 20_000 })
  for (const p of [plainPage, page]) await p.context().close()
})
