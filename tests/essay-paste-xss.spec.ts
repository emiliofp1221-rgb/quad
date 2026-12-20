/**
 * #41 done #6 invariant: no path where HTML pasted into the essay editor runs
 * script or keeps an event-handler attribute. Pastes hostile HTML through a real
 * paste event (the path prosemirror-view's paste-handling advisory,
 * GHSA-c8x8-7fp4-3x9w, is about) into the live essay editor, then checks that
 * no handler ran, no on* attribute and no non-schema element reached the DOM,
 * and that the harmless text and marks did arrive (so the paste was handled).
 */
import { test, expect, type BrowserContext, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)
let admin: SupabaseClient

const stamp = Date.now()
const email = `paste-student-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'
let essayId = ''
let userId = ''

let session: Awaited<ReturnType<BrowserContext['storageState']>>

test.beforeAll(async ({ browser }) => {
  admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const u = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: 'Pia Paste', age_attested: true }, // confirmed 13+ like an email sign-up (#13)
  })
  if (u.error) throw new Error(u.error.message)
  userId = u.data.user!.id
  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: 'Paste test', owner_id: userId, grad_year: 2027 })
    .select()
    .single()
  if (wsErr) throw new Error(wsErr.message)
  const { error: memErr } = await admin
    .from('workspace_members')
    .insert({ workspace_id: ws.id, user_id: userId, role: 'owner', perms: {} })
  if (memErr) throw new Error(memErr.message)
  const { data: essay, error: esErr } = await admin
    .from('essays')
    .insert({ workspace_id: ws.id, title: 'Paste test', kind: 'other', content: 'Start.' })
    .select()
    .single()
  if (esErr) throw new Error(esErr.message)
  essayId = essay.id

  // Sign in once per worker and reuse the session, so each payload doesn't add
  // another sign-in (the local auth server sometimes stalls: #46).
  const ctx = await browser.newContext()
  await login(await ctx.newPage())
  session = await ctx.storageState()
  await ctx.close()
})

test.afterAll(async () => {
  // Best-effort cleanup on the throwaway DB. The local auth server can stall
  // (#46), and a stalled delete must not turn a passing paste check red.
  if (admin && userId) {
    await Promise.race([
      admin.auth.admin.deleteUser(userId).catch(() => {}),
      new Promise((r) => setTimeout(r, 10_000)),
    ])
  }
})

async function login(page: Page) {
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/, { timeout: 15_000 })
}

// Each payload marks window.__pwned41 if any of its handlers runs.
const RUN = 'window.__pwned41=(window.__pwned41||0)+1'
const PAYLOADS: Record<string, string> = {
  'img onerror': `<p>KEEP1 <strong>bold</strong></p><img src="x" onerror="${RUN}">`,
  'on* on schema nodes': `<p onclick="${RUN}" onmouseover="${RUN}">KEEP2 <em onfocus="${RUN}">it</em> <u onmouseenter="${RUN}">un</u><br onload="${RUN}"></p>`,
  'svg onload and script': `<p>KEEP3</p><svg onload="${RUN}"><script>${RUN}</script></svg><script>${RUN}</script>`,
  'iframe srcdoc and javascript: link': `<p>KEEP4 <a href="javascript:${RUN}">link</a></p><iframe srcdoc="<script>parent.${RUN}</script>"></iframe>`,
  'details ontoggle and video source': `<p>KEEP5</p><details open ontoggle="${RUN}"><summary>s</summary></details><video><source onerror="${RUN}"></video>`,
  'pm-slice wrapper': `<div data-pm-slice="0 0 []"><p>KEEP6</p><img src="x" onerror="${RUN}"></div>`,
}

for (const [name, html] of Object.entries(PAYLOADS)) {
  test(`pasted HTML runs nothing and keeps no handler: ${name}`, async ({ browser }) => {
    const context = await browser.newContext({ storageState: session })
    const page = await context.newPage()
    await page.goto(`/app/essays/${essayId}`)
    const editor = page.locator('.ProseMirror')
    await expect(editor).toContainText('Start.', { timeout: 15_000 })
    await editor.click()
    await page.keyboard.press('End')

    const marker = (html.match(/KEEP\d/) ?? [''])[0]
    await editor.evaluate((el, h) => {
      const dt = new DataTransfer()
      dt.setData('text/html', h)
      dt.setData('text/plain', 'plain fallback')
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    }, html)

    // The paste was handled as HTML: its harmless text arrived.
    await expect(editor).toContainText(marker)
    // Give an image error, a toggle or a load event time to fire.
    await page.waitForTimeout(750)

    const report = await page.evaluate(() => {
      const root = document.querySelector('.ProseMirror')!
      const handlerAttrs: string[] = []
      const tags = new Set<string>()
      for (const el of Array.from(root.querySelectorAll('*'))) {
        // ProseMirror's own trailing-break separator is an <img>; it is not pasted content.
        if (!el.classList.contains('ProseMirror-separator')) tags.add(el.tagName.toLowerCase())
        for (const a of Array.from(el.attributes)) {
          if (/^on/i.test(a.name) || /^\s*javascript:/i.test(a.value)) handlerAttrs.push(`${el.tagName}.${a.name}`)
        }
      }
      // Anything the paste parser built in the live document, even if it never
      // reached the editor, would show up here too.
      const stray = Array.from(document.querySelectorAll('img[onerror], svg[onload], iframe[srcdoc], details[ontoggle]')).length
      return {
        ran: (window as unknown as { __pwned41?: number }).__pwned41 ?? 0,
        handlerAttrs,
        tags: [...tags],
        stray,
      }
    })

    expect(report.ran, 'a pasted handler ran').toBe(0)
    expect(report.handlerAttrs).toEqual([])
    expect(report.stray).toBe(0)
    for (const t of ['img', 'script', 'svg', 'iframe', 'details', 'video', 'source']) {
      expect(report.tags, `<${t}> reached the editor`).not.toContain(t)
    }
    await context.close()
  })
}
