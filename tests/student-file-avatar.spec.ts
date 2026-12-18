/**
 * Work item #111: the student file header avatar is the student, not the
 * workspace.
 *
 * /app/students/:wsId drew <Avatar name={workspace.name}>, so Cara Nguyen's
 * file read "CA" in a colour hashed from "Cara Nguyen's College App", while the
 * Today roster row (dash/parts.tsx StudentCell) and her task cards read "CN".
 *
 * Invariants:
 *  - the header avatar's initials and colour equal the roster row's for the
 *    same student;
 *  - no owner profile name (null or blank) → the shared fallback
 *    (STUDENT_NAME_FALLBACK, the caseload RPC's coalesce), never the workspace
 *    name;
 *  - no path where, during a workspace switch, the header avatar shows the
 *    previous student's initials or colour;
 *  - h1, "Class of" line and the Message button are unchanged.
 *
 * Signed-in stub (page.route, pattern from student-chat-link.spec.ts); no
 * backend.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { CHAT_COPY } from '../src/lib/chat-copy'
import { firstNameOf } from '../src/lib/brief'
import { avatarColor, initials } from '../src/lib/utils'
import { STUDENT_NAME_FALLBACK, studentDisplayName } from '../src/app/students/student-name'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111111'
const NOW = new Date().toISOString()
const WS_KEY = 'quad:ws'

type Student = { profileName: string | null; ws: string; title: string }
/* Cara and Ned have names whose initials differ from their workspace's
   ("CA"/"NE" vs "CN"/"NO"). Pat has no profile name, Bo a blank one. */
const CARA: Student = { profileName: 'Cara Nguyen', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', title: "Cara Nguyen's College App" }
const NED: Student = { profileName: 'Ned Okafor', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002', title: "Ned Okafor's College App" }
const PAT: Student = { profileName: null, ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003', title: 'Pat Quinn App' }
const BO: Student = { profileName: '   ', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004', title: 'Bo Tran App' }
const STUDENTS = [CARA, NED, PAT, BO]
const ownerId = (k: number) => `22222222-2222-4222-8222-00000000000${k}`

async function setup(page: Page, opts: { current: string; slowMembersFor?: string }) {
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'someone@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Luis Ortiz', email: user.email, role_hint: 'counselor', onboarded: true, created_at: NOW }
  const workspaceOf = (s: Student) => ({
    id: s.ws, name: s.title, owner_id: ownerId(STUDENTS.indexOf(s)), grad_year: 2027, home_state: null, created_at: NOW,
  })
  const mineIn = (ws: string) => ({ workspace_id: ws, user_id: USER_ID, role: 'advisor', perms: {}, title: null, created_at: NOW })
  const memberships = STUDENTS.map((s) => ({ ...mineIn(s.ws), workspace: workspaceOf(s) }))
  const membersOf = (ws: string) => {
    const k = STUDENTS.findIndex((s) => s.ws === ws)
    if (k < 0) return []
    return [
      { ...mineIn(ws), profile },
      {
        workspace_id: ws, user_id: ownerId(k), role: 'owner', perms: {}, title: null, created_at: NOW,
        profile: { id: ownerId(k), name: STUDENTS[k].profileName, email: null, role_hint: 'student', onboarded: true, created_at: NOW },
      },
    ]
  }
  // As the caseload RPC: student_name = coalesce(pr.name, 'Student').
  const caseload = STUDENTS.map((s) => ({
    workspace_id: s.ws, workspace_name: s.title, grad_year: 2027,
    student_id: ownerId(STUDENTS.indexOf(s)), student_name: s.profileName ?? 'Student', student_email: null,
    my_role: 'advisor', schools_total: 1, schools_submitted: 0, reqs_total: 0, reqs_done: 0, reqs_overdue: 0,
    overdue_total: 0, overdue_oldest: null, overdue_title: null,
    essays_total: 0, essays_not_started: 0, essays_drafting: 0, essays_in_review: 0, essays_final: 0,
    drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0, tasks_assigned_to_me: 0,
    next_deadline: null, next_deadline_title: null, next_deadline_kind: null,
    last_activity_at: NOW, net_price_total: null,
  }))
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(
    ([key, value, wsKey, ws]) => {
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
    if (path === '/rest/v1/rpc/review_queue') return json(route, 200, [])
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, null)
    if (path.startsWith('/rest/v1/')) {
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      const table = path.slice('/rest/v1/'.length)
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') {
        if (url.searchParams.has('user_id')) rows = memberships
        else {
          const ws = (url.searchParams.get('workspace_id') ?? '').replace(/^eq\./, '')
          // Widen the window in which `members` still holds the previous student.
          if (ws === opts.slowMembersFor) await new Promise((r) => setTimeout(r, 1500))
          rows = membersOf(ws)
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

const headerAvatar = (page: Page) => page.locator('.detail-head .avatar')
const look = (loc: ReturnType<Page['locator']>) =>
  loc.evaluate((el) => ({ text: el.textContent ?? '', bg: getComputedStyle(el).backgroundColor }))
/** What <Avatar name={name}> draws, rendered by the page's own CSS. */
const expected = async (page: Page, name: string) =>
  page.evaluate(
    ([text, color]) => {
      const probe = document.createElement('span')
      probe.className = 'avatar'
      probe.style.background = color
      document.body.append(probe)
      const bg = getComputedStyle(probe).backgroundColor
      probe.remove()
      return { text, bg }
    },
    [initials(name), avatarColor(name)] as const,
  )

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 900 })
})

test('studentDisplayName: the profile name, else the fallback; never empty', () => {
  expect(studentDisplayName('Cara Nguyen')).toBe('Cara Nguyen')
  expect(studentDisplayName(null)).toBe(STUDENT_NAME_FALLBACK)
  expect(studentDisplayName(undefined)).toBe(STUDENT_NAME_FALLBACK)
  expect(studentDisplayName('  \t ')).toBe(STUDENT_NAME_FALLBACK)
  expect(STUDENT_NAME_FALLBACK.trim()).not.toBe('')
})

test('the file header avatar matches the Today roster row for the same student', async ({ page }) => {
  await setup(page, { current: NED.ws })
  await page.goto('/app')
  const row = page.locator(`table tbody a.roster-who[href="/app/students/${CARA.ws}"]`)
  const rosterLook = await look(row.locator('.avatar'))
  // Seed facts, so a change in the helper can't move both sides.
  expect(rosterLook.text).toBe('CN')
  expect(rosterLook).toEqual(await expected(page, 'Cara Nguyen'))

  await row.click()
  await expect(page).toHaveURL(new RegExp(`/app/students/${CARA.ws}$`))
  await expect(page.locator('h1.page-title')).toHaveText(CARA.title)
  await expect(headerAvatar(page)).toHaveCount(1)
  expect(await look(headerAvatar(page))).toEqual(rosterLook)
  expect(await look(headerAvatar(page))).not.toEqual(await expected(page, CARA.title))
})

for (const s of [PAT, BO]) {
  test(`no profile name (${JSON.stringify(s.profileName)}) → the fallback, never the workspace name`, async ({ page }) => {
    await setup(page, { current: s.ws })
    await page.goto(`/app/students/${s.ws}`)
    await expect(page.locator('h1.page-title')).toHaveText(s.title)
    const got = await look(headerAvatar(page))
    expect(got).toEqual(await expected(page, STUDENT_NAME_FALLBACK))
    expect(got).not.toEqual(await expected(page, s.title))
    if (s.profileName === null) {
      // Same as the roster row, which reads the RPC's coalesce.
      await page.goto('/app')
      const roster = page.locator(`table tbody a.roster-who[href="/app/students/${s.ws}"] .avatar`)
      expect(await look(roster)).toEqual(got)
    }
  })
}

test('switching from one student file to another never shows the previous student in the avatar', async ({ page }) => {
  await setup(page, { current: CARA.ws, slowMembersFor: NED.ws })
  // Record every look the header avatar takes, with the route it showed on.
  await page.addInitScript(() => {
    const seen: Array<{ path: string; text: string; bg: string }> = []
    ;(window as unknown as { __avatarLooks: typeof seen }).__avatarLooks = seen
    const snap = () => {
      const el = document.querySelector('.detail-head .avatar') as HTMLElement | null
      if (el) seen.push({ path: location.pathname, text: el.textContent ?? '', bg: el.style.background })
    }
    new MutationObserver(snap).observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
  })
  await page.goto(`/app/students/${CARA.ws}`)
  await expect(headerAvatar(page)).toHaveText('CN')
  const cara = await page.evaluate(() => (document.querySelector('.detail-head .avatar') as HTMLElement).style.background)

  // In-app: back to the roster, then Ned's file.
  await page.getByRole('button', { name: 'Back' }).click()
  await page.locator(`a.roster-who[href="/app/students/${NED.ws}"]`).click()
  await expect(page.locator('h1.page-title')).toHaveText(NED.title)
  await expect(headerAvatar(page)).toHaveText('NO')

  const looks = await page.evaluate(
    () => (window as unknown as { __avatarLooks: Array<{ path: string; text: string; bg: string }> }).__avatarLooks,
  )
  const onNed = looks.filter((l) => l.path.endsWith(NED.ws))
  expect(onNed.length).toBeGreaterThan(0)
  for (const l of onNed) {
    expect(l.text).not.toBe('CN')
    expect(l.bg).not.toBe(cara)
  }
})

test('h1, "Class of" line and the Message button are unchanged', async ({ page }) => {
  await setup(page, { current: CARA.ws })
  await page.goto(`/app/students/${CARA.ws}`)
  await expect(page.locator('h1.page-title')).toHaveText(CARA.title)
  await expect(page.locator('.detail-head .ph-sub')).toContainText('Class of 2027 · ')
  await expect(
    page.locator('.detail-actions').getByRole('link', { name: CHAT_COPY.message(firstNameOf('Cara Nguyen')), exact: true }),
  ).toBeVisible()
  // The Message fallback stays the workspace name (only the avatar changed).
  await page.goto(`/app/students/${PAT.ws}`)
  await expect(page.locator('h1.page-title')).toHaveText(PAT.title)
  await expect(
    page.locator('.detail-actions').getByRole('link', { name: CHAT_COPY.message(PAT.title), exact: true }),
  ).toBeVisible()
})
