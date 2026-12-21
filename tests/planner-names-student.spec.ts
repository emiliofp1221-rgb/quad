/**
 * Work item #191: Planner names the student for supporting adults, as
 * Messages does (#91).
 *
 * - A supporting adult (one workspace, or two or more) reads the Planner h1 as
 *   "Planner", a visually hidden PLANNER_COPY.forWho, then the owner's first
 *   name; the tab title is PLANNER_COPY.titleFor(name).
 * - The owner never sees a name: plain heading, PLANNER_COPY.title.
 * - A supporting adult whose student has no name: plain heading, no empty
 *   span, no stray "for".
 * - Invariant: no path where Planner shows a name from a workspace other than
 *   the active one. Switching from Maya's workspace to Priya's, with Priya's
 *   members held back, Maya's name never renders in the h1 or the title.
 *
 * Signed-in stub (pattern: today-desk-facts.spec.ts). A MutationObserver
 * records every h1 text and tab title the page ever shows, so "never" covers
 * the frames between the switch and the members fetch. Asserts PLANNER_COPY,
 * never literal copy.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { PLANNER_COPY } from '../src/lib/planner-copy'
import { DEFAULT_TITLE } from '../src/lib/auth-copy'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const NOW = new Date().toISOString()
const ME = '11111111-1111-4111-8111-111111111191'

type Student = { id: string; ws: string; name: string | null; wsName: string }
const MAYA: Student = {
  id: '22222222-2222-4222-8222-000000000191', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000191',
  name: 'Maya Chen', wsName: "Maya's applications",
}
const PRIYA: Student = {
  id: '22222222-2222-4222-8222-000000000192', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000192',
  name: 'Priya Patel', wsName: "Priya's applications",
}
const NAMELESS: Student = {
  id: '22222222-2222-4222-8222-000000000193', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000193',
  name: null, wsName: 'Applications',
}

type Seed = {
  /** The students whose workspaces I belong to, in membership order; the first is active. */
  students: Student[]
  /** My role in each: 'owner' means I am the (only) student. */
  role: 'owner' | 'advisor' | 'supporter'
  /** Held members responses, by workspace id: resolve to let them land. */
  hold?: Record<string, Promise<void>>
}

async function setup(page: Page, seed: Seed) {
  const user = {
    id: ME, aud: 'authenticated', role: 'authenticated', email: 'me-191@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const isOwner = seed.role === 'owner'
  const myName = isOwner ? seed.students[0].name : 'Dana Ortiz'
  const profile = {
    id: ME, name: myName, email: user.email, role_hint: isOwner ? 'student' : 'counselor', onboarded: true, created_at: NOW,
  }
  const workspaceOf = (s: Student) => ({
    id: s.ws, name: s.wsName, owner_id: isOwner ? ME : s.id, grad_year: 2027, home_state: null, created_at: NOW,
  })
  const myRow = (s: Student) => ({
    workspace_id: s.ws, user_id: ME, role: seed.role, perms: {}, title: null, created_at: NOW,
  })
  const membersOf = (s: Student) =>
    isOwner
      ? [{ ...myRow(s), profile }]
      : [
          {
            workspace_id: s.ws, user_id: s.id, role: 'owner', perms: {}, title: null, created_at: NOW,
            profile: { id: s.id, name: s.name, email: null, role_hint: 'student', onboarded: true, created_at: NOW },
          },
          { ...myRow(s), profile },
        ]
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(
    ([key, value, ws]) => {
      localStorage.setItem(key, value)
      localStorage.setItem('quad:ws', ws)
      // Record every heading text and tab title the page ever shows.
      const seen: string[] = []
      ;(window as unknown as { __seen: string[] }).__seen = seen
      const note = () => {
        const h1 = document.querySelector('h1.page-title')
        if (h1) seen.push(`h1:${h1.textContent}`)
        seen.push(`title:${document.title}`)
      }
      new MutationObserver(note).observe(document, { subtree: true, childList: true, characterData: true })
    },
    [STORAGE_KEY, JSON.stringify(session), seed.students[0].ws] as const,
  )
  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
  await page.routeWebSocket(/realtime/, () => {})
  await page.route(`${SUPABASE_URL}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const method = req.method()
    if (method === 'OPTIONS') return route.fulfill({ status: 204 })
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, [])
    if (path.startsWith('/rest/v1/')) {
      const table = path.slice('/rest/v1/'.length)
      if (method !== 'GET' && method !== 'HEAD') return route.fulfill({ status: 204, body: '' })
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') {
        if (url.searchParams.has('user_id')) {
          rows = seed.students.map((s) => ({ ...myRow(s), workspace: workspaceOf(s) }))
        } else {
          const ws = (url.searchParams.get('workspace_id') ?? '').replace(/^eq\./, '')
          const s = seed.students.find((x) => x.ws === ws)
          if (s && seed.hold?.[ws]) await seed.hold[ws]
          rows = s ? membersOf(s) : []
        }
      }
      if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
        if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    return json(route, 404, {})
  })
}

const first = (s: Student) => s.name!.split(' ')[0]
const heading = (page: Page) => page.getByRole('heading', { level: 1 })
const seen = (page: Page) => page.evaluate(() => (window as unknown as { __seen: string[] }).__seen)

async function openPlanner(page: Page) {
  await page.goto('/app/planner')
  await expect(page.locator('.seg')).toBeVisible()
}

async function expectNamed(page: Page, s: Student) {
  await expect(heading(page)).toHaveAccessibleName(PLANNER_COPY.heading + PLANNER_COPY.forWho + first(s))
  await expect(page.locator('h1.page-title .visually-hidden')).toHaveText(PLANNER_COPY.forWho, { useInnerText: false })
  await expect(page).toHaveTitle(PLANNER_COPY.titleFor(first(s)))
}

async function expectPlain(page: Page) {
  await expect(heading(page)).toHaveAccessibleName(PLANNER_COPY.heading)
  await expect(heading(page)).toHaveText(PLANNER_COPY.heading)
  await expect(page.locator('h1.page-title span')).toHaveCount(0)
  await expect(page).toHaveTitle(PLANNER_COPY.title)
}

test.describe('#191 Planner names the student', () => {
  test('(a) the owner sees no name, in the heading or the title', async ({ page }) => {
    await setup(page, { students: [MAYA], role: 'owner' })
    await openPlanner(page)
    await expectPlain(page)
    expect((await seen(page)).filter((t) => t.includes(first(MAYA)))).toEqual([])
  })

  test('(b) a supporting adult with one workspace sees the name', async ({ page }) => {
    await setup(page, { students: [MAYA], role: 'supporter' })
    await openPlanner(page)
    await expectNamed(page, MAYA)
  })

  test('(c) a supporting adult with two or more workspaces sees the name', async ({ page }) => {
    await setup(page, { students: [MAYA, PRIYA], role: 'advisor' })
    await openPlanner(page)
    await expectNamed(page, MAYA)
  })

  test('a supporting adult whose student has no name sees the plain heading', async ({ page }) => {
    await setup(page, { students: [NAMELESS], role: 'advisor' })
    await openPlanner(page)
    await expectPlain(page)
  })

  test('(d) right after a switch, the old name never shows; the new one shows once its members land', async ({ page }) => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    await setup(page, { students: [MAYA, PRIYA], role: 'advisor', hold: { [PRIYA.ws]: held } })
    await openPlanner(page)
    await expectNamed(page, MAYA)

    await page.getByRole('button', { name: 'Switch workspace' }).click()
    // Mark once the menu is open, so everything from the switch on is checked.
    const mark = (await seen(page)).length
    await page.getByRole('button', { name: new RegExp(PRIYA.wsName) }).click()
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText(PRIYA.wsName)

    // Priya's members are still held: nobody's name, and never Maya's.
    await expectPlain(page)
    await page.waitForTimeout(300)
    expect((await seen(page)).slice(mark).filter((t) => t.includes(first(MAYA)))).toEqual([])

    release()
    await expectNamed(page, PRIYA)
    expect((await seen(page)).slice(mark).filter((t) => t.includes(first(MAYA)))).toEqual([])
  })

  test('leaving Planner puts the default title back', async ({ page }) => {
    await setup(page, { students: [MAYA], role: 'supporter' })
    await openPlanner(page)
    await expectNamed(page, MAYA)
    await page.getByRole('link', { name: /^Schools$/ }).first().click()
    await expect(page).toHaveTitle(DEFAULT_TITLE)
  })
})

test.describe('#191 at 375 px', () => {
  test.use({ viewport: { width: 375, height: 800 } })

  test('a 20-character first name wraps inside the header; the view tabs stay on screen', async ({ page }) => {
    const LONG: Student = { ...MAYA, name: 'Maximilianalexandria Chen' }
    expect(first(LONG)).toHaveLength(20)
    await setup(page, { students: [LONG], role: 'advisor' })
    await openPlanner(page)
    await expectNamed(page, LONG)

    const ph = await page.locator('.ph').boundingBox()
    const who = await page.locator('.ph-who').boundingBox()
    expect(who!.x).toBeGreaterThanOrEqual(ph!.x)
    expect(who!.x + who!.width).toBeLessThanOrEqual(ph!.x + ph!.width + 0.5)
    for (const tab of await page.locator('.seg button').all()) {
      const b = (await tab.boundingBox())!
      expect(b.x).toBeGreaterThanOrEqual(0)
      expect(b.x + b.width).toBeLessThanOrEqual(375)
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(0)
    await page.locator('.ph').screenshot({ path: `${process.env.TMPDIR ?? 'test-results'}/planner-191-375.png` })
  })
})
