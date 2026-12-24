/**
 * Before and after pictures for work item #203 (buttons). Nothing in the app
 * loads this file, and the test suite doesn't run it. To take a set:
 *
 *   cp docs/quad/revamp/buttons-203/capture.ts tests/zz-203-capture.spec.ts
 *   SHOTS=<outDir> npx playwright test tests/zz-203-capture.spec.ts --retries=0
 *   rm tests/zz-203-capture.spec.ts
 *
 * Everyone here is invented. Every call to the backend is answered from the
 * rows below, except in the "essay" tests: the essay editor needs a real
 * backend, so those make a throwaway user on the local test database.
 */
import { test, expect, type Browser, type BrowserContext, type Page, type Route } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { login } from './support/login'

config({ path: resolve(process.cwd(), '.env.local') })
const ENV = process.env
const OUT = resolve(ENV.SHOTS ?? 'test-results/shots-203')
mkdirSync(OUT, { recursive: true })
const SUPABASE_URL = ENV.VITE_SUPABASE_URL!
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`

const NOW = new Date('2026-12-27T15:00:00-05:00')
const STAMP = '2026-09-01T14:00:00.000Z'
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const WS = uid(100)
type Role = 'owner' | 'advisor' | 'parent'

const people = {
  owner: { id: uid(1), name: 'Nora Whitfield', email: 'nora@example.test', role_hint: 'student' },
  advisor: { id: uid(2), name: 'Daniel Reyes', email: 'daniel@example.test', role_hint: 'counselor' },
  parent: { id: uid(3), name: 'Ellen Whitfield', email: 'ellen@example.test', role_hint: 'parent' },
}
const profiles = Object.values(people).map((p) => ({ ...p, onboarded: true, created_at: STAMP }))
const schools = [
  ['Tufts University', 'Medford', 'MA', 'reach', '2027-01-01'],
  ['Boston College', 'Chestnut Hill', 'MA', 'reach', '2027-01-01'],
  ['Skidmore College', 'Saratoga Springs', 'NY', 'target', '2027-01-15'],
  ['University of Vermont', 'Burlington', 'VT', 'safety', '2027-01-15'],
].map(([name, city, state, category, round_date], i) => ({
  id: uid(200 + i), workspace_id: WS, catalog_id: null, name, city, state, category, position: i, round: 'rd', round_date,
  app_status: 'applying', app_platform: null, notes: '', acceptance_rate: null, acceptance_rate_ed: null,
  acceptance_rate_rd: null, sat_low: null, sat_high: null, act_low: null, act_high: null, undergrad_population: null,
  cost: null, app_fee: null, fee_waived: false, net_price: null, added_by: uid(1), created_at: STAMP, updated_at: STAMP,
}))
const essays = [['The clock shop', 'personal', 'drafting', null], ['Why Tufts?', 'supplement', 'not_started', uid(200)]].map(
  ([title, kind, status, list_school_id], n) => ({
    id: uid(300 + n), workspace_id: WS, title, prompt: '', word_limit: 650, kind, list_school_id, status,
    content: n ? '' : Array(400).fill('word').join(' '), last_edited_by: null, last_edited_at: null,
    active_draft_id: uid(400 + n), on_deck_at: null, due_date: null, activity_entry_id: null, activity_section: null,
    uc_piq_number: null, created_at: STAMP, updated_at: STAMP,
  }))
const drafts = essays.map((e) => ({ id: e.active_draft_id, essay_id: e.id, draft_number: 1, frozen: false }))
const comments = [{
  id: uid(500), workspace_id: WS, entity_type: 'essay', entity_id: uid(300), parent_id: null, author_id: uid(2),
  body: 'The repair scene is the strongest part. Could it come first?', kind: 'comment', anchor: null, suggestion: null,
  status: 'open', visibility: 'shared', tag: null, draft_id: uid(400), created_at: '2026-12-27T17:00:00.000Z', updated_at: '2026-12-27T17:00:00.000Z',
}]
const tasks = [{
  id: uid(600), workspace_id: WS, title: 'Ask Mr. Lin for the mid-year report', notes: '', assigned_to: uid(1),
  due_date: '2026-12-29', status: 'todo', list_school_id: null, position: 0, created_by: uid(1), created_at: STAMP, updated_at: STAMP,
}]
const notifications = [1, 2, 3].map((n) => ({
  id: uid(800 + n), user_id: uid(1), workspace_id: WS, type: 'comment', title: 'Daniel left a comment', body: '', link: null,
  read_at: null, read: false, created_at: STAMP,
}))
const caseload = ['Nora Whitfield', 'Jamal Okafor', 'Priya Raman', 'Sam Lindqvist'].map((name, k) => ({
  workspace_id: uid(100 + k), workspace_name: name.split(' ')[0], grad_year: 2027, student_id: uid(k ? 20 + k : 1), student_name: name,
  student_email: null, my_role: 'advisor', schools_total: 4 - k, schools_submitted: 0, reqs_total: 6, reqs_done: 2, reqs_overdue: 0,
  overdue_total: k === 1 ? 2 : 0, overdue_oldest: k === 1 ? '2026-12-20' : null, overdue_title: k === 1 ? 'Transcript' : null,
  essays_total: 3, essays_not_started: 1, essays_drafting: 1, essays_in_review: 0, essays_final: 1, drafts_awaiting: k === 0 ? 1 : 0,
  open_comments: 0, my_pending_requests: 0, tasks_assigned_to_me: 0, next_deadline: '2027-01-01',
  next_deadline_title: 'Tufts University', next_deadline_kind: 'round', last_activity_at: STAMP, net_price_total: null,
}))
const seats = [{ id: uid(950), counselor_id: uid(2), workspace_id: WS, status: 'active', created_at: STAMP, workspace: { id: WS, name: 'Nora' } }]

const TABLES: Record<string, unknown[]> = {
  list_schools: schools, essays, essay_drafts: drafts, comments, tasks, notifications, counselor_seats: seats,
}

type Look = { width: number; touch?: boolean; tall?: number }
async function open(browser: Browser, look: Look, role?: Role, wsName = 'Nora’s applications', paid = false) {
  const context = await browser.newContext({
    viewport: { width: look.width, height: look.tall ?? (look.width < 600 ? 812 : 900) },
    ...(look.touch ? { isMobile: true, hasTouch: true } : {}),
    locale: 'en-US', timezoneId: 'America/New_York', reducedMotion: 'reduce', baseURL: 'http://localhost:5199',
  })
  await context.routeWebSocket(/realtime/, () => {})
  if (role) await stub(context, role, wsName)
  if (paid) {
    // Billing as it will be once counselors pay: both switches live in code.
    for (const [file, from, to] of [
      ['billing-prices.ts', 'COUNSELOR_FREE = true', 'COUNSELOR_FREE = false'],
      ['billing.ts', /BILLING_LIVE = [^;\n]+/, 'BILLING_LIVE = true'],
    ] as const) {
      await context.route((u) => u.pathname === `/src/lib/${file}`, async (route) => {
        const res = await route.fetch()
        await route.fulfill({ response: res, body: (await res.text()).replace(from, to) })
      })
    }
  }
  const page = await context.newPage()
  await page.clock.setFixedTime(NOW)
  return { context, page }
}

async function stub(context: BrowserContext, role: Role, wsName: string) {
  const me = profiles.find((p) => p.id === people[role].id)!
  const user = {
    id: me.id, aud: 'authenticated', role: 'authenticated', email: me.email,
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: STAMP,
  }
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 86_400, expires_at: Math.floor(NOW.getTime() / 1000) + 86_400, user,
  }
  await context.addInitScript(([key, value, ws]) => {
    localStorage.setItem(key, value)
    localStorage.setItem('quad:ws', ws)
  }, [STORAGE_KEY, JSON.stringify(session), WS])
  const workspace = { id: WS, name: wsName, owner_id: uid(1), grad_year: 2027, home_state: null, created_at: STAMP }
  const members = (Object.keys(people) as Role[]).map((r) => ({
    workspace_id: WS, user_id: people[r].id, role: r, perms: {}, title: null, created_at: STAMP,
    profile: profiles.find((p) => p.id === people[r].id), workspace,
  }))
  const json = (route: Route, status: number, body: unknown, headers = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
  await context.route((u) => u.href.startsWith(SUPABASE_URL), (route) => {
    const req = route.request()
    const { pathname: path, searchParams } = new URL(req.url())
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})
    if (path.endsWith('/rpc/age_confirmed')) return json(route, 200, true)
    if (path.endsWith('/rpc/chat_unread_total')) return json(route, 200, 0)
    if (path.endsWith('/rpc/student_unread_dm_counts')) return json(route, 200, role === 'advisor' ? [{ workspace_id: WS, unread: 2 }] : [])
    if (path.endsWith('/rpc/caseload_summary')) return json(route, 200, role === 'advisor' ? caseload : role === 'parent' ? [{ ...caseload[0], my_role: 'parent' }] : [])
    if (path.startsWith('/rest/v1/rpc/') || !path.startsWith('/rest/v1/')) return json(route, 200, [])
    if (!['GET', 'HEAD'].includes(req.method())) return json(route, 200, [])
    const table = path.slice('/rest/v1/'.length)
    let rows: unknown[] = TABLES[table] ?? []
    if (table === 'profiles') {
      const id = searchParams.get('id')?.replace(/^eq\./, '')
      rows = profiles.filter((p) => !id || p.id === id)
    }
    if (table === 'workspace_members') rows = searchParams.has('user_id') ? members.filter((m) => m.user_id === me.id) : members
    if (searchParams.get('due_date') === 'not.is.null') rows = rows.filter((r) => (r as { due_date?: string }).due_date)
    if ((req.headers().accept ?? '').includes('vnd.pgrst.object')) {
      return rows.length ? json(route, 200, rows[0]) : json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
    }
    return json(route, 200, rows, { 'content-range': `*/${rows.length}` })
  })
}

/** Full page: the window is stretched, because `fullPage` turns touch off. */
async function shoot(page: Page, name: string, look: Look, whole = true) {
  await page.waitForLoadState('networkidle').catch(() => {})
  await page.evaluate(async () => { await document.fonts.ready })
  if (whole) {
    const h = await page.evaluate(() => document.documentElement.scrollHeight)
    await page.setViewportSize({ width: look.width, height: Math.min(Math.max(h, 600), 16000) })
  }
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(!!look.touch)
  let last = await page.screenshot()
  for (let i = 0; i < 4; i++) {
    const next = await page.screenshot()
    if (next.equals(last)) break
    last = next
  }
  writeFileSync(join(OUT, `${name}.png`), last)
  const m = await page.evaluate(() => ({
    over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    filled: [...document.querySelectorAll<HTMLElement>('.btn-primary, .btn-accent')].filter((b) => b.offsetParent).map((b) => {
      const r = b.getBoundingClientRect()
      return `${b.textContent!.trim()} @${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`
    }),
  }))
  console.log(`${name}: sideways ${m.over}; filled: ${m.filled.join(' | ')}`)
}

async function billingTab(page: Page) {
  await page.getByRole('tab', { name: 'Billing' }).click()
  await page.getByRole('button', { name: 'Add a student' }).waitFor()
}

const PHONE: Look = { width: 375, touch: true }
const LAPTOP: Look = { width: 1360 }
const SCREENS: [name: string, role: Role | undefined, path: string][] = [
  ['signup', undefined, '/signup'],
  ['today', 'owner', '/app'],
  ['counselor', 'advisor', '/app'],
  ['parent', 'parent', '/app'],
  ['schools', 'owner', '/app/schools'],
  ['billing', 'advisor', '/app/settings'],
  ['students', 'advisor', '/app/students'],
  ['people', 'owner', '/app/people'],
  ['materials', 'owner', '/app/materials'],
]
for (const [name, role, path] of SCREENS) {
  for (const look of [PHONE, LAPTOP, { width: 320, touch: true }, { width: 320 }] as Look[]) {
    const id = `${name}-${look.width}${look.width === 320 ? (look.touch ? '-touch' : '-mouse') : ''}`
    test(`app ${id}`, async ({ browser }) => {
      const { context, page } = await open(browser, look, role)
      await page.goto(path)
      await page.locator('.btn:visible, .btn-icon:visible').first().waitFor()
      if (name === 'today') await page.locator('.btn-accent:visible').waitFor()
      if (name === 'billing') await billingTab(page)
      await shoot(page, id, look)
      await context.close()
    })
  }
}

for (const look of [PHONE, LAPTOP, { width: 320, touch: true }] as Look[]) {
  test(`app billing-subscribe-${look.width}`, async ({ browser }) => {
    const { context, page } = await open(browser, look, 'advisor', undefined, true)
    await page.goto('/app/settings')
    await billingTab(page)
    await page.getByRole('button', { name: /Subscribe/ }).waitFor()
    await shoot(page, `billing-subscribe-${look.width}`, look)
    await context.close()
  })
}

test('app masthead-320-touch', async ({ browser }) => {
  const look = { width: 320, touch: true, tall: 200 }
  const { context, page } = await open(browser, look, 'owner', 'Nora Whitfield-Castellanos’s college applications')
  await page.goto('/app/schools')
  await page.locator('.bell-dot').waitFor()
  await shoot(page, 'masthead-320-touch', look, false)
  await context.close()
})

test('app dialogs', async ({ browser }) => {
  const { context, page } = await open(browser, LAPTOP, 'owner')
  await page.goto('/app/schools')
  await page.locator('.btn-accent:visible').first().click()
  await page.getByRole('dialog').waitFor()
  await shoot(page, 'dialog-add-school-1360', LAPTOP, false)
  await page.goto('/app/people')
  await page.locator('.btn-accent:visible, .btn-primary:visible').first().click()
  await page.getByRole('dialog').waitFor()
  await shoot(page, 'dialog-invite-1360', LAPTOP, false)
  await context.close()
})

test('app states', async ({ browser }) => {
  const look = { width: 760, tall: 260 }
  const { context, page } = await open(browser, look, 'owner')
  await page.goto('/app/schools')
  await page.locator('.btn-accent').first().waitFor()
  await page.evaluate(() => {
    const row = (kind: string) => `<div style="display:flex;gap:28px;align-items:center">${['Rest', 'Hover', 'Pressed', 'Focus', 'Disabled']
      .map((s) => `<button id="${kind}-${s}" class="btn btn-${kind}" ${s === 'Disabled' ? 'disabled' : ''}>${s}</button>`).join('')}</div>`
    document.body.innerHTML = `<div style="display:grid;gap:28px;padding:36px;background:var(--surface-page)">${row('accent')}${row('secondary')}</div>`
  })
  const cdp = await context.newCDPSession(page)
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  const { root } = await cdp.send('DOM.getDocument')
  for (const kind of ['accent', 'secondary']) {
    for (const [s, forced] of [['Hover', ['hover']], ['Pressed', ['hover', 'active']], ['Focus', ['focus', 'focus-visible']]] as const) {
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: `#${kind}-${s}` })
      await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [...forced] })
    }
  }
  await shoot(page, 'states', look, false)
  await context.close()
})

for (const [name, path] of [['home', '/'], ['counselors', '/for-counselors'], ['pricing', '/pricing'], ['privacy', '/privacy'], ['terms', '/terms']]) {
  for (const look of [PHONE, LAPTOP]) {
    test(`web ${name}-${look.width}`, async ({ browser }) => {
      test.setTimeout(240_000)
      const { context, page } = await open(browser, look)
      await page.goto(path)
      await page.locator('.mk .btn:visible').first().waitFor()
      // Scroll through once so sections that appear on scroll have appeared.
      await page.evaluate(async () => {
        for (let y = 0; y < document.documentElement.scrollHeight; y += 400) {
          window.scrollTo({ top: y, behavior: 'instant' })
          await new Promise((r) => setTimeout(r, 60))
        }
        window.scrollTo({ top: 0, behavior: 'instant' })
      })
      await shoot(page, `web-${name}-${look.width}`, look)
      const main = page.locator('.mk .btn-accent:visible, .mk .btn-primary:visible').first()
      if (!look.touch && (await main.count())) {
        await main.hover()
        await shoot(page, `web-${name}-hover-${look.width}`, look, false)
      }
      await context.close()
    })
  }
}

test.describe('essay', () => {
  const email = `buttons-203-${Date.now()}-${Math.floor(Math.random() * 1e6)}@quadtest.dev`
  const password = 'quadtest123'
  let admin: SupabaseClient
  let userId = ''
  let essayId = ''
  const must = <T,>(r: { data: T; error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message)
    return r.data as NonNullable<T>
  }
  test.beforeAll(async () => {
    test.setTimeout(120_000)
    admin = createClient(SUPABASE_URL, ENV.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
    const u = must(await admin.auth.admin.createUser({
      email, password, email_confirm: true, user_metadata: { name: 'Nora Whitfield', age_attested: true },
    }))
    userId = u.user!.id
    const ws = must(await admin.from('workspaces').insert({ name: 'Nora’s applications', owner_id: userId, grad_year: 2027 }).select().single())
    must(await admin.from('workspace_members').insert([{ workspace_id: ws.id, user_id: userId, role: 'owner', perms: {} }]).select())
    const e = must(await admin.from('essays').insert({
      workspace_id: ws.id, title: 'The clock shop', kind: 'personal',
      content: 'My grandfather kept forty clocks and none of them agreed. On Saturdays I wound each one and wrote down how far it had drifted.',
    }).select().single())
    essayId = e.id
    must(await admin.from('comments').insert({
      workspace_id: ws.id, entity_type: 'essay', entity_id: essayId, author_id: userId,
      body: 'The repair scene is the strongest part.', status: 'open', kind: 'comment', suggestion: null,
    }).select())
  })
  test.afterAll(async () => {
    if (admin && userId) await admin.auth.admin.deleteUser(userId).catch(() => {})
  })
  for (const [id, look] of [['375', PHONE], ['1360', LAPTOP], ['320-touch', { width: 320, touch: true }], ['320-mouse', { width: 320 }]] as [string, Look][]) {
    test(`essay ${id}`, async ({ browser }) => {
      test.setTimeout(100_000)
      const context = await browser.newContext({
        viewport: { width: look.width, height: look.width < 600 ? 812 : 900 }, ...(look.touch ? { isMobile: true, hasTouch: true } : {}),
        reducedMotion: 'reduce', baseURL: 'http://localhost:5199',
      })
      const page = await context.newPage()
      await login(page, { email, password, role: 'student' })
      await page.goto(`/app/essays/${essayId}`)
      await page.locator('.doc-toolbar .btn-icon').first().waitFor({ timeout: 30_000 })
      await page.waitForTimeout(1500)
      await shoot(page, `essay-${id}`, look, false)
      console.log(`essay-${id} toolbar:`, JSON.stringify(await page.evaluate(() => {
        const box = (e: Element | null) => { const r = e!.getBoundingClientRect(); return [r.left, r.right, r.width].map(Math.round) }
        return { wrap: box(document.querySelector('.doc-wrap')), bar: box(document.querySelector('.doc-toolbar')), expand: box(document.querySelector('.doc-expand')) }
      })))
      await context.close()
    })
  }
})
