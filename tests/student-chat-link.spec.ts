/**
 * Work item #91: a "Message {Name}" door into one student's Messages.
 *
 * /app/students/:wsId/chat adopts :wsId only when the user is a member of it,
 * then forwards to /app/chat. Invariant: no path where that route changes the
 * current workspace to, or shows Messages for, a wsId the user is not a member
 * of. After a non-member visit the masthead and the stored workspace are the
 * same as before, and stay so after a reload.
 *
 * Also: every Today row that names one student, the one-student brief lanes
 * and the student page carry a Message link whose accessible name includes
 * the student; and Messages names the current student for users with 2+
 * workspaces only.
 *
 * Signed-in stub (page.route, pattern from roster-next-deadline.spec.ts); no
 * backend. Asserts studentChatPath and CHAT_COPY, never literal copy.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { studentChatPath } from '../src/lib/caseload-signals'
import { CHAT_COPY, messageName } from '../src/lib/chat-copy'
import { firstNameOf } from '../src/lib/brief'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111111'
const NOW = new Date().toISOString()
const WS_KEY = 'quad:ws'

const isoDaysFromToday = (d: number) => {
  const t = new Date()
  t.setDate(t.getDate() + d)
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}
const agoIso = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()

/* Cara: late. Ned: quiet for 20 days, deadline in 5 days. Una: late, deadline
   in 20 days (the "after that" line), and an essay waiting on the counselor. */
const STUDENTS = [
  { name: 'Cara Lin', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', late: 1, next: null as string | null, seen: agoIso(1) },
  { name: 'Ned Okafor', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002', late: 0, next: isoDaysFromToday(5), seen: agoIso(20) },
  { name: 'Una Reyes', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003', late: 2, next: isoDaysFromToday(20), seen: agoIso(2) },
]
const [CARA, NED, UNA] = STUDENTS
/** A real-looking workspace this counselor does not advise. */
const STRANGER_WS = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000009'
const ownerId = (k: number) => `22222222-2222-4222-8222-00000000000${k}`
const wsName = (s: (typeof STUDENTS)[number]) => `${s.name}'s College App`

async function setup(page: Page, opts: { current: string; single?: boolean }) {
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'someone@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Luis Ortiz', email: user.email, role_hint: 'counselor', onboarded: true, created_at: NOW }
  const advised = opts.single ? [CARA] : STUDENTS
  const workspaceOf = (s: (typeof STUDENTS)[number]) => ({
    id: s.ws, name: wsName(s), owner_id: ownerId(STUDENTS.indexOf(s)), grad_year: 2027, home_state: null, created_at: NOW,
  })
  const mineIn = (ws: string) => ({ workspace_id: ws, user_id: USER_ID, role: 'advisor', perms: {}, title: null, created_at: NOW })
  const memberships = advised.map((s) => ({ ...mineIn(s.ws), workspace: workspaceOf(s) }))
  const membersOf = (ws: string) => {
    const k = STUDENTS.findIndex((s) => s.ws === ws)
    if (k < 0 || !advised.includes(STUDENTS[k])) return []
    const s = STUDENTS[k]
    return [
      { ...mineIn(ws), profile },
      {
        workspace_id: ws, user_id: ownerId(k), role: 'owner', perms: {}, title: null, created_at: NOW,
        profile: { id: ownerId(k), name: s.name, email: null, role_hint: 'student', onboarded: true, created_at: NOW },
      },
    ]
  }
  const caseload = advised.map((s) => ({
    workspace_id: s.ws, workspace_name: wsName(s), grad_year: 2027,
    student_id: ownerId(STUDENTS.indexOf(s)), student_name: s.name, student_email: null,
    my_role: 'advisor', schools_total: 1, schools_submitted: 0, reqs_total: 0, reqs_done: 0, reqs_overdue: 0,
    overdue_total: s.late, overdue_oldest: s.late ? isoDaysFromToday(-10) : null,
    overdue_title: s.late ? 'Stanford University' : null,
    essays_total: 2, essays_not_started: 0, essays_drafting: 2, essays_in_review: 0, essays_final: 0,
    drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0, tasks_assigned_to_me: 0,
    next_deadline: s.next, next_deadline_title: s.next ? 'Boston University — Regular Decision' : null,
    next_deadline_kind: s.next ? 'round' : null,
    last_activity_at: s.seen, net_price_total: null,
  }))
  const queue = opts.single
    ? []
    : [{
        essay_id: 'cccccccc-cccc-4ccc-8ccc-000000000001', workspace_id: UNA.ws, workspace_name: wsName(UNA),
        student_name: UNA.name, title: 'Why Boston', prompt: '', kind: 'supplement', word_limit: 250,
        word_count: 180, school_name: 'Boston University', draft_id: null, draft_number: null,
        draft_status: 'awaiting_feedback', requested: true, requested_at: NOW, requested_note: null,
        open_comments: 0, last_edited_at: NOW, due_date: null,
      }]
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(
    ([key, value, wsKey, ws]) => {
      // Only on the first load: a reload must show what the app stored.
      if (sessionStorage.getItem('zz-seeded')) return
      sessionStorage.setItem('zz-seeded', '1')
      localStorage.setItem(key, value)
      localStorage.setItem(wsKey, ws)
    },
    [STORAGE_KEY, JSON.stringify(session), WS_KEY, opts.current] as const,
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
    if (path === '/rest/v1/rpc/caseload_summary') return json(route, 200, caseload)
    if (path === '/rest/v1/rpc/review_queue') return json(route, 200, queue)
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, null)
    if (path.startsWith('/rest/v1/')) {
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      const table = path.slice('/rest/v1/'.length)
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') {
        if (url.searchParams.has('user_id')) rows = memberships
        else rows = membersOf((url.searchParams.get('workspace_id') ?? '').replace(/^eq\./, ''))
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

const masthead = (page: Page) => page.getByRole('button', { name: 'Switch workspace' })
const listHeading = (page: Page) => page.locator('.chat-list-head h1')
const storedWs = (page: Page) => page.evaluate((k) => localStorage.getItem(k), WS_KEY)

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 900 })
})

test.describe('the copy and the path', () => {
  test('studentChatPath and CHAT_COPY.message', () => {
    expect(studentChatPath(UNA.ws)).toBe(`/app/students/${UNA.ws}/chat`)
    expect(CHAT_COPY.message('  Una   Reyes ')).toBe(CHAT_COPY.message('Una Reyes'))
    expect(CHAT_COPY.message('Una Reyes')).toContain('Una Reyes')
    for (const blank of ['', '   ', null, undefined]) {
      expect(messageName(blank)).toBe(CHAT_COPY.fallbackName)
      expect(CHAT_COPY.message(blank)).not.toMatch(/undefined|null|\s$/)
    }
  })
})

test.describe('/app/students/:wsId/chat', () => {
  test('an advised student lands in their Messages, masthead and heading in sync', async ({ page }) => {
    await setup(page, { current: CARA.ws })
    await page.goto(studentChatPath(UNA.ws))
    await expect(page).toHaveURL(new RegExp(`/app/chat\\?with=${ownerId(2)}$`)) // #190: names the student
    await expect(masthead(page)).toContainText(wsName(UNA))
    await expect(listHeading(page)).toContainText(UNA.name)
    await expect(listHeading(page)).toHaveAccessibleName(`${CHAT_COPY.heading}${CHAT_COPY.forWho}${UNA.name}`.replace(/\s+/g, ' '))
    expect(await storedWs(page)).toBe(UNA.ws)

    // "New message" offers this student's people, not the earlier student's.
    await page.getByRole('button', { name: 'New message' }).click()
    const picker = page.locator('.chat-picker')
    await expect(picker.getByRole('button', { name: UNA.name })).toBeVisible()
    await expect(picker.getByRole('button', { name: CARA.name })).toHaveCount(0)

  })

  for (const [label, bad] of [
    ['a workspace this counselor does not advise', STRANGER_WS],
    ['a made-up id', 'not-a-workspace'],
  ] as const) {
    test(`${label} ends on /app/students with the workspace unchanged, also after a reload`, async ({ page }) => {
      // Current is NOT memberships[0]: a guardless setWsId(bad) would fall back
      // to memberships[0] (Cara) and the masthead would change.
      await setup(page, { current: NED.ws })
      await page.goto(studentChatPath(bad))
      await expect(page).toHaveURL(/\/app\/students$/)
      await expect(masthead(page)).toContainText(wsName(NED))
      expect(await storedWs(page)).toBe(NED.ws)

      await page.reload()
      await expect(page).toHaveURL(/\/app\/students$/)
      await expect(masthead(page)).toContainText(wsName(NED))
      expect(await storedWs(page)).toBe(NED.ws)

      // And Messages still covers Ned, never the requested workspace.
      await page.goto('/app/chat')
      await expect(listHeading(page)).toContainText(NED.name)
    })
  }
})

test.describe('the Messages heading', () => {
  test('a one-workspace user sees the heading exactly as before', async ({ page }) => {
    await setup(page, { current: CARA.ws, single: true })
    await page.goto('/app/chat')
    await expect(listHeading(page)).toHaveText(CHAT_COPY.heading)
    await expect(page.locator('.chat-list-who')).toHaveCount(0)
  })

  test('with 2+ workspaces it names the current student', async ({ page }) => {
    await setup(page, { current: CARA.ws })
    await page.goto('/app/chat')
    await expect(page.locator('.chat-list-who')).toHaveText(`${CHAT_COPY.forWho}${CARA.name}`)
    await expect(page.locator('.chat-list-who .visually-hidden')).toHaveText(CHAT_COPY.forWho)
  })
})

test.describe('counselor Today', () => {
  test('every row that names one student has its Message link, outside the row link', async ({ page }) => {
    await setup(page, { current: CARA.ws })
    await page.goto('/app')
    await expect(page.locator('table tbody tr')).toHaveCount(3)

    const byWs = new Map(STUDENTS.map((s) => [studentChatPath(s.ws), s]))
    const links = page.locator('.cboard a[href^="/app/students/"][href$="/chat"]:not(.golink)')
    // past due (Cara, Una) + roster (3) + waiting on you (Una) + next fourteen days (Ned) + after that (Una)
    await expect(links).toHaveCount(8)
    for (const link of await links.all()) {
      const s = byWs.get((await link.getAttribute('href'))!)
      expect(s).toBeTruthy()
      await expect(link).toHaveAccessibleName(CHAT_COPY.message(s!.name))
      await expect(link).toBeVisible()
    }
    // Per section, by the student each row names.
    const roster = page.locator('table tbody')
    for (const s of STUDENTS) {
      await expect(roster.getByRole('link', { name: CHAT_COPY.message(s.name), exact: true })).toHaveAttribute('href', studentChatPath(s.ws))
    }
    await expect(page.locator('.queue-list').getByRole('link', { name: CHAT_COPY.message(UNA.name), exact: true })).toHaveCount(1)

    // Nothing interactive nested inside another link or button.
    await expect(page.locator('a a, a button, button a, button button')).toHaveCount(0)
  })

  test('lanes that name one student offer "Message {first}"', async ({ page }) => {
    await setup(page, { current: CARA.ws })
    await page.goto('/app')
    const lanes = page.locator('.clanes')
    await expect(lanes.locator('.clane')).toHaveCount(3)
    // The quiet lane names only Ned. (A .golink's accessible name ends in a
    // CSS arrow, so match its text instead.)
    const laneLinks = lanes.locator('a.golink[href^="/app/students/"][href$="/chat"]')
    await expect(laneLinks.filter({ hasText: CHAT_COPY.message(firstNameOf(NED.name)) })).toHaveAttribute(
      'href', studentChatPath(NED.ws),
    )
    // Every lane chat link names the student its href opens.
    await expect(laneLinks).toHaveCount(2) // the people lane's lead, and Ned
    for (const link of await laneLinks.all()) {
      const href = await link.getAttribute('href')
      const s = STUDENTS.find((x) => studentChatPath(x.ws) === href)!
      await expect(link).toHaveText(CHAT_COPY.message(firstNameOf(s.name)))
    }
  })

  test('the roster Message link opens Messages, not the student page', async ({ page }) => {
    await setup(page, { current: CARA.ws })
    await page.goto('/app')
    await page.locator('table tbody').getByRole('link', { name: CHAT_COPY.message(NED.name), exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/app/chat\\?with=${ownerId(1)}$`)) // #190: names the student
    await expect(masthead(page)).toContainText(wsName(NED))
    await expect(listHeading(page)).toContainText(NED.name)
  })
})

test('the student page has "Message {first}" to that student\'s Messages', async ({ page }) => {
  await setup(page, { current: CARA.ws })
  await page.goto(`/app/students/${UNA.ws}`)
  const link = page.locator('.detail-actions').getByRole('link', { name: CHAT_COPY.message(firstNameOf(UNA.name)), exact: true })
  await expect(link).toHaveAttribute('href', studentChatPath(UNA.ws))
  await link.click()
  await expect(page).toHaveURL(new RegExp(`/app/chat\\?with=${ownerId(2)}$`)) // #190: names the student
  await expect(listHeading(page)).toContainText(UNA.name)
})

test('375 px: no Today row with a Message link overflows its line', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await setup(page, { current: CARA.ws })
  await page.goto('/app')
  const lines = page.locator('.cboard .row-line')
  await expect(lines).toHaveCount(5) // past due 2, waiting on you 1, next fourteen days 1, after that 1
  for (const line of await lines.all()) {
    const fit = await line.evaluate((el) => {
      const box = el.getBoundingClientRect()
      const icon = el.querySelector('a[href$="/chat"]')!.getBoundingClientRect()
      return { over: el.scrollWidth - el.clientWidth, iconInside: icon.right <= box.right + 0.5 && icon.left >= box.left - 0.5 }
    })
    expect(fit.over).toBeLessThanOrEqual(0)
    expect(fit.iconInside).toBe(true)
  }
})
