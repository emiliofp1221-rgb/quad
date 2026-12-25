/**
 * The essay's "is here" line after someone goes (#221), against the local
 * Supabase backend: a closed tab, a connection that just stops, and leaving
 * inside the app. Each reader has their own browser session.
 */
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test'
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

/** The plan's limit: the live list's 30 seconds plus a margin. */
const GONE_WITHIN_MS = 45_000
const PASSWORD = 'quadtest123'
const NAMES = ['Sana Student', 'Ms. Rivera', 'Ben Whitfield']

let admin: SupabaseClient
let essayPath = ''
let emails: string[] = []
const userIds: string[] = []
let contexts: BrowserContext[] = []

test.beforeEach(async () => {
  test.setTimeout(240_000) // three sign-ins, each of which can stall locally (bug #46)
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  emails = NAMES.map((_, i) => `presence-${i}-${stamp}@quadtest.dev`)
  const ids: string[] = []
  for (const [i, email] of emails.entries()) {
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { name: NAMES[i], age_attested: true },
    })
    if (error) throw new Error(error.message)
    ids.push(data.user.id)
    userIds.push(data.user.id)
  }
  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: 'Presence test', owner_id: ids[0], grad_year: 2027 })
    .select()
    .single()
  if (wsErr) throw new Error(wsErr.message)
  const { error: memErr } = await admin.from('workspace_members').insert(
    ids.map((user_id, i) => ({
      workspace_id: ws.id,
      user_id,
      role: i === 0 ? 'owner' : 'advisor',
      perms: i === 0 ? {} : { essays: 'edit' },
    })),
  )
  if (memErr) throw new Error(memErr.message)
  const { data: essay, error: esErr } = await admin
    .from('essays')
    .insert({ workspace_id: ws.id, title: 'Presence test', kind: 'personal', content: 'Seed line.' })
    .select()
    .single()
  if (esErr) throw new Error(esErr.message)
  essayPath = `/app/essays/${essay.id}`
})

test.afterEach(async () => {
  for (const c of contexts) await c.close().catch(() => {})
  contexts = []
  for (const id of userIds.splice(0)) await admin.auth.admin.deleteUser(id).catch(() => {})
})

/** Signs reader `i` in and opens the essay. `before` runs before any page loads. */
async function open(browser: Browser, i: number, before?: (page: Page) => Promise<void>): Promise<Page> {
  const ctx = await browser.newContext()
  contexts.push(ctx)
  const page = await ctx.newPage()
  await before?.(page)
  await login(page, { email: emails[i], password: PASSWORD, role: NAMES[i] })
  await page.goto(essayPath)
  await expect(page.locator('.ProseMirror')).toContainText('Seed line', { timeout: 20_000 })
  return page
}

const line = (page: Page) => page.locator('.watchers')
/** The hover text names everyone the line counts. */
const names = (page: Page) =>
  line(page).evaluateAll((els) => (els[0]?.getAttribute('title') ?? '').split(', ').filter(Boolean).sort())
const [, RIVERA, BEN] = NAMES

test('two readers: leaving in the app clears the line at once, closing the tab clears it too', async ({ browser }) => {
  const student = await open(browser, 0)
  const rivera = await open(browser, 1)
  await expect.poll(() => names(student), { timeout: 20_000 }).toEqual([RIVERA])

  await rivera.locator('a[href="/app/essays"]').first().click()
  await expect(line(student)).toHaveCount(0, { timeout: 3_000 })

  await rivera.goBack()
  await expect.poll(() => names(student), { timeout: 20_000 }).toEqual([RIVERA])
  await rivera.close()
  await expect(line(student)).toHaveCount(0, { timeout: GONE_WITHIN_MS })
})

for (const first of ['the one who stays', 'the one who stops']) {
  test(`two readers, ${first} opening first: a connection that just stops clears the line`, async ({ browser }) => {
    // Rivera's name can come from the workspace list before the live list has her.
    // Cut only once her live message is the newest word on her from either list.
    let heardLive = false
    let heartbeats = 0
    let cut = false
    const openStudent = () => open(browser, 0, async (page) => {
      page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
        const text = payload.toString()
        if (text.includes('presence_diff')) heardLive = false
        else if (text.includes('realtime:version:') && text.includes('awareness')) heardLive = true
      }))
    })
    // The sockets stay open and carry nothing, so no goodbye or close is ever sent.
    const openRivera = () => open(browser, 1, (page) =>
      page.routeWebSocket(/\/realtime\//, (ws) => {
        const server = ws.connectToServer()
        ws.onMessage((m) => {
          if (cut) return
          if (String(m).includes('"heartbeat"')) heartbeats++
          server.send(m)
        })
        server.onMessage((m) => { if (!cut) ws.send(m) })
      }),
    )
    let student: Page
    if (first === 'the one who stays') {
      student = await openStudent()
      await openRivera()
    } else {
      await openRivera()
      student = await openStudent()
      // The server drops her about 49s after her last heartbeat (one every 25s). Cut soon
      // after one, so that silence has to clear the line before the server does.
      await expect.poll(() => heartbeats, { timeout: 30_000 }).toBeGreaterThan(0)
      heardLive = false
    }
    await expect.poll(() => names(student), { timeout: 20_000 }).toEqual([RIVERA])
    // A quiet reader speaks every 15 seconds.
    await expect.poll(() => heardLive, { timeout: 20_000 }).toBe(true)
    cut = true
    await expect(line(student)).toHaveCount(0, { timeout: GONE_WITHIN_MS })
    // Cleared by the silence, not by the server dropping her, which can take longer than the limit.
    expect(heardLive).toBe(true)
  })
}

test('three readers: a closed tab leaves both other lines, even where live sync never joined', async ({ browser }) => {
  // The student's live channel is never answered, so their line can only use the
  // workspace list: the "2 here" that stayed in the bug report.
  const student = await open(browser, 0, (page) =>
    page.routeWebSocket(/\/realtime\//, (ws) => {
      const server = ws.connectToServer()
      ws.onMessage((m) => { if (!String(m).includes('realtime:version:')) server.send(m) })
      server.onMessage((m) => ws.send(m))
    }),
  )
  const rivera = await open(browser, 1)
  const ben = await open(browser, 2)
  await expect.poll(() => names(student), { timeout: 20_000 }).toEqual([BEN, RIVERA])
  await expect.poll(() => names(ben), { timeout: 20_000 }).toContain(RIVERA)

  await rivera.close()
  await expect.poll(() => names(student), { timeout: GONE_WITHIN_MS }).toEqual([BEN])
  await expect.poll(() => names(ben), { timeout: GONE_WITHIN_MS }).not.toContain(RIVERA)
})
