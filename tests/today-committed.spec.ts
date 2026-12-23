/**
 * Work item #197: after a student commits, Today's Next up card names the
 * school and links to the enrollment to-dos still open. No deadline is hidden.
 *
 * Logic tests call composeBrief and enrollmentFor directly. Browser tests stub
 * Supabase with page.route (pattern from today-student-unread.spec.ts); the
 * tasks stub returns every task whatever the title filter, so the page's own
 * rule is what is tested. The live update is in today-committed-db.spec.ts.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { COMMITTED_NAME_MAX, committedSchoolName, composeBrief, type BriefInput } from '../src/lib/brief'
import {
  ALL_CLEAR, FLOURISH, NEXT_ALL_DONE, NEXT_COMMITTED, NEXT_UNDATED, OPEN_DESK, OPEN_DESK_NO_LIST, PEOPLE_COMMENTS, PEOPLE_SOLO,
} from '../src/lib/brief-copy'
import { PLANNER_LINKS } from '../src/lib/deadlines-shape'
import { ENROLL_TASKS, enrollmentFor, type EnrollmentTask } from '../src/lib/enrollment'
import type { Essay, ListSchool } from '../src/lib/types'

/* ---------------- fixtures ---------------- */

const school = (over: Partial<ListSchool> = {}): ListSchool => ({
  id: 's1', workspace_id: 'w', catalog_id: null, name: 'Reed College', city: 'Portland',
  state: 'OR', category: 'target', position: 0, round: 'ea', round_date: null,
  app_status: 'decided', app_platform: null, notes: '', acceptance_rate: null,
  acceptance_rate_ed: null, acceptance_rate_rd: null, sat_low: null, sat_high: null,
  act_low: null, act_high: null, undergrad_population: null, cost: null, app_fee: null,
  fee_waived: false, net_price: null, added_by: null, created_at: '', updated_at: '',
  ...over,
} as ListSchool)

const essay = (over: Partial<Essay> = {}): Essay => ({
  id: 'e1', workspace_id: 'w', title: 'Why Occidental?', prompt: '', word_limit: 150,
  kind: 'supplement', list_school_id: 's2', status: 'not_started', content: '',
  last_edited_by: null, last_edited_at: null, active_draft_id: null,
  on_deck_at: null, due_date: null, activity_entry_id: null, activity_section: null,
  uc_piq_number: null, created_at: '', updated_at: '',
  ...over,
})

const NOW = new Date('2026-12-23T18:00:00')
const rd = {
  id: 'd', rowId: 'd', date: '2027-01-10', title: 'Occidental College — Regular Decision deadline',
  kind: 'round' as const, link: '/app/schools/s2', done: false,
}
const late = { id: 'l', rowId: 'l', date: '2026-12-20', title: 'Mid-year report', kind: 'requirement' as const, link: '/app/schools/s2', done: false }
const five = { school: 'Reed College', open: 5 }

/** An Early Action commitment with a Regular Decision school still to send. */
const base = (over: Partial<BriefInput> = {}): BriefInput => ({
  firstName: 'Dani',
  schools: [school(), school({ id: 's2', name: 'Occidental College', position: 1, round: 'rd', round_date: '2027-01-10', app_status: 'applying' })],
  essays: [],
  dated: [rd],
  incomingComments: [],
  outgoingAsks: [],
  incomingAsks: 0,
  othersInWorkspace: 1,
  userId: 'u1',
  now: NOW,
  lastFlourishOn: null,
  gradYear: 2027,
  committed: true,
  unreadMessages: 0,
  enrollment: five,
  ...over,
})

type Brief = ReturnType<typeof composeBrief>
const work = (b: Brief) => b.items.find((i) => i.lane === 'work')!
const text = (b: Brief) => work(b).body.map((p) => (typeof p === 'string' ? p : p.text)).join('')
const allText = (b: Brief) =>
  [b.headline, b.deck, ...b.items.flatMap((i) => i.body.map((p) => (typeof p === 'string' ? p : p.text)))].join(' ')

/** The three date cases, with the sentence each one adds. */
const cases: Array<[string, Partial<BriefInput>, string]> = [
  ['a date ahead', {}, NEXT_COMMITTED.nextDate(rd.title, 'in eighteen days')],
  ['nothing ever dated', { dated: [] }, NEXT_COMMITTED.undated],
  ['everything dated is done', { dated: [{ ...rd, done: true }] }, NEXT_COMMITTED.noneAhead],
]
const people: Array<[string, Partial<BriefInput>]> = [
  ['settled', {}],
  ['alone', { othersInWorkspace: 0 }],
  ['stale ask', { outgoingAsks: [{ essayId: 'e1', of: 'Ms. Rivera', days: 9 }] }],
  ['unread loading', { unreadMessages: null }],
  ['unread', { unreadMessages: 2 }],
  ['asked to read', { incomingAsks: 1 }],
]

/* ---------------- the card ---------------- */

test.describe('#197 the commitment card (logic)', () => {
  for (const [name, over, tail] of cases) {
    for (const open of [5, 1]) {
      test(`${name}, ${open} open: names the school, keeps the date facts, one action to the to-dos`, () => {
        const b = composeBrief(base({ ...over, enrollment: { school: 'Reed College', open } }))
        expect(text(b)).toBe(`${NEXT_COMMITTED.committed('Reed College', open)} ${tail}`)
        const w = work(b)
        expect(w.done).toBeFalsy()
        expect(w.action).toEqual({ label: NEXT_COMMITTED.action, to: PLANNER_LINKS.todos })
        expect(w.alt).toBeUndefined()
      })
    }
  }

  test('hard-coded seed: an EA commitment with an RD deadline ahead still shows its title and day count', () => {
    const t = text(composeBrief(base()))
    for (const fact of ['Reed College', 'five', 'Occidental College — Regular Decision deadline', 'in eighteen days']) expect(t).toContain(fact)
    expect(PLANNER_LINKS.todos).toBe('/app/planner?view=todos')
  })

  test('no round changes the card', () => {
    const want = text(composeBrief(base()))
    for (const round of ['ed', 'ed2', 'ea', 'rea', 'rd', 'rolling'] as ListSchool['round'][]) {
      const [a, b] = base().schools
      expect(text(composeBrief(base({ schools: [{ ...a, round }, b] })))).toBe(want)
    }
  })

  test('late work, the desk and open writing lead with the same words, commitment or not', () => {
    const states: Partial<BriefInput>[] = [
      { dated: [late, rd] },
      { essays: [essay({ on_deck_at: NOW.toISOString() })] },
      { essays: [essay()] },
      { essays: [essay({ kind: 'personal', title: 'Personal statement', list_school_id: null })] },
    ]
    for (const s of states) {
      const b = composeBrief(base(s))
      expect(work(b).eyebrow).not.toBe('Next up')
      expect(b).toEqual(composeBrief(base({ ...s, enrollment: null })))
    }
  })

  test('with no enrollment fact, Next up is the card from before', () => {
    const none = (over: Partial<BriefInput>) => work(composeBrief(base({ ...over, enrollment: null })))
    expect(none({})).toMatchObject({ done: true, action: { to: '/app/planner' } })
    expect(none({ dated: [] }).body).toEqual([NEXT_UNDATED.bodySchools])
    expect(none({ dated: [{ ...rd, done: true }] })).toMatchObject({ done: true, body: [NEXT_ALL_DONE.body] })
  })
})

/* ---------------- headline and deck ---------------- */

test.describe('#197 headline and deck agree with the card (logic)', () => {
  test('every other lane done: no all-clear and no flourish', () => {
    for (const [name, over] of cases) {
      const b = composeBrief(base(over))
      expect(b.items.filter((i) => !i.done).map((i) => i.lane), name).toEqual(['work'])
      expect(b.headline, name).toBe(NEXT_COMMITTED.headline(5))
      expect(b.deck, name).toBe(NEXT_COMMITTED.deck(5, name === 'a date ahead'))
      expect(b.headline).not.toContain(ALL_CLEAR.headline('Dani'))
      expect(FLOURISH.allClear.some((f) => b.headline.includes(f))).toBe(false)
      // The same desk without the to-dos does reach it, so the fixture is a real test.
      if (name !== 'nothing ever dated') {
        expect(composeBrief(base({ ...over, enrollment: null })).headline).toContain(ALL_CLEAR.headline('Dani'))
      }
    }
  })

  test('alone, a stale ask or unread still loading: the deck never counts one loose end', () => {
    const singles = [OPEN_DESK, OPEN_DESK_NO_LIST].flatMap((d) => [d.undated, d.nudge, d.solo, d.unread, d.pending, d.other].map((x) => x.deck as string))
    for (const [, dateOver] of cases) {
      for (const [name, over] of people) {
        for (const categorised of [true, false]) {
          const schools = base().schools.map((s) => (categorised ? s : { ...s, category: null }))
          const b = composeBrief(base({ ...dateOver, ...over, schools }))
          expect(singles, name).not.toContain(b.deck)
          expect(b.deck, name).not.toMatch(/\bone thing\b|\bthe one loose end\b/i)
          expect([OPEN_DESK.undated.headline, OPEN_DESK_NO_LIST.undated.headline] as string[], name).not.toContain(b.headline)
        }
      }
    }
  })

  test('alone in the workspace: the commitment leads and the People lane still asks for someone', () => {
    const b = composeBrief(base({ othersInWorkspace: 0 }))
    expect(b).toMatchObject({ headline: NEXT_COMMITTED.headline(5), deck: NEXT_COMMITTED.deck(5, true) })
    expect(b.items[0].body).toEqual([PEOPLE_SOLO.body])
  })

  test('someone waiting on the student outranks the commitment', () => {
    expect(composeBrief(base({ incomingAsks: 1, unreadMessages: 2 }))).toMatchObject(OPEN_DESK.asks)
    for (const open of [1, 5]) {
      expect(composeBrief(base({ unreadMessages: 2, enrollment: { ...five, open } })))
        .toMatchObject({ headline: OPEN_DESK.unread.headline, deck: NEXT_COMMITTED.unreadDeck(open) })
    }
    const fb = composeBrief(base({ incomingComments: [{ essayId: 'e1', author: 'Ms. Rivera', body: 'x', at: '' }] }))
    expect(fb.deck).toBe(PEOPLE_COMMENTS.deck(1, 1))
  })

  test('claims scan: nothing says the student has finished applying', () => {
    for (const [, dateOver] of cases) {
      for (const [, over] of people) {
        const t = allText(composeBrief(base({ ...dateOver, ...over })))
        expect(t).not.toMatch(/finished|done applying|all set|everything (with a date|that needed)|no more (applications|deadlines)|last step/i)
      }
    }
  })
})

/* ---------------- the shared rule ---------------- */

const task = (over: Partial<EnrollmentTask> = {}): EnrollmentTask => ({ title: ENROLL_TASKS[0], list_school_id: 's1', status: 'todo', ...over })

test.describe('#197 one rule for an open enrollment to-do (logic)', () => {
  const schools = [{ id: 's1', name: 'Reed College' }, { id: 's2', name: 'Occidental College' }]
  const committed = [{ list_school_id: 's1', committed: true }, { list_school_id: 's2', committed: false }]
  const open = (tasks: EnrollmentTask[]) => enrollmentFor(committed, tasks, schools)

  test('the five titles, on the committed school, not done', () => {
    expect(ENROLL_TASKS).toHaveLength(5)
    expect(open(ENROLL_TASKS.map((title) => task({ title })))).toEqual(five)
    expect(open([task({ status: 'doing' })])?.open).toBe(1)
  })
  test('another open task on that school does not count', () => {
    expect(open([task({ title: 'Email the coach' })])).toBeNull()
    expect(open([task(), task({ title: 'Email the coach' })])?.open).toBe(1)
  })
  test('an enrollment title on another school, or on none, does not count', () => {
    expect(open([task({ list_school_id: 's2' }), task({ list_school_id: null })])).toBeNull()
  })
  test('a done one does not count', () => {
    expect(open([task({ status: 'done' })])).toBeNull()
  })
  test('no commitment, or a committed school that is not loaded: null', () => {
    expect(enrollmentFor([{ list_school_id: 's1', committed: false }], [task()], schools)).toBeNull()
    expect(enrollmentFor(committed, [task()], [schools[1]])).toBeNull()
  })
  test('source: Decisions and Today keep no titles or rule of their own', () => {
    for (const f of ['src/app/DecisionsPage.tsx', 'src/app/dash/StudentDashboard.tsx']) {
      const src = readFileSync(resolve(root, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
      expect(src, f).toMatch(/from '(\.\.\/)+lib\/enrollment'/)
      expect(src, f).toContain('whereOpenEnrollment(')
      for (const t of ENROLL_TASKS) expect(src, f).not.toContain(t)
    }
  })
})

/* ---------------- the school name ---------------- */

const LONG = 'California Polytechnic State University, San Luis Obispo'

test.describe('#197 the committed school name (logic)', () => {
  test('40 characters or fewer stays whole; longer is shortened, then cut at a word', () => {
    expect(COMMITTED_NAME_MAX).toBe(40)
    expect(committedSchoolName('Boston College')).toBe('Boston College')
    expect(committedSchoolName('University of North Carolina at Chapel Hill')).toBe('North Carolina at Chapel Hill')
    expect(committedSchoolName(LONG)).toBe('California Polytechnic State University…')
    expect(committedSchoolName('x'.repeat(60))).toBe(`${'x'.repeat(39)}…`)
    expect(committedSchoolName('x'.repeat(40))).toBe('x'.repeat(40))
  })
  test('invariant: never over the cap, never a dangling space or comma', () => {
    for (let n = 1; n <= 70; n++) {
      const got = committedSchoolName(`${'Abcdef, '.repeat(9).slice(0, n).trim()}`)
      expect(got.length).toBeLessThanOrEqual(40)
      expect(got).not.toMatch(/[\s,]…$/)
    }
  })
  test('the card uses it', () => {
    expect(text(composeBrief(base({ enrollment: { school: LONG, open: 5 } })))).toContain(NEXT_COMMITTED.committed(committedSchoolName(LONG), 5))
  })
})

/* ---------------- browser: the dashboard wiring ---------------- */

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111197'
const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0197'
const STAMP = '2026-12-11T00:00:00.000Z'
const isoIn = (days: number) => {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

interface Stub {
  perms?: Record<string, string>
  committed?: boolean
  schoolName?: string
  tasks?: EnrollmentTask[]
  tasksFail?: boolean
}

async function setup(page: Page, stub: Stub = {}) {
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'student-197@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: STAMP,
  }
  const profile = { id: USER_ID, name: 'Dani Test', email: user.email, role_hint: 'student', onboarded: true, created_at: STAMP }
  const workspace = { id: WS, name: 'My applications', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: STAMP }
  const mine = { workspace_id: WS, user_id: USER_ID, role: 'owner', perms: stub.perms ?? {}, title: null, created_at: STAMP }
  const schools = [
    school({ workspace_id: WS, name: stub.schoolName ?? 'Reed College' }),
    school({ id: 's2', workspace_id: WS, name: 'University of North Carolina at Chapel Hill', position: 1, round: 'rd', round_date: isoIn(18), app_status: 'applying' }),
  ]
  const tasks = stub.tasks ?? ENROLL_TASKS.map((title) => task({ title }))
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(([key, value, ws]) => {
    localStorage.setItem(key, value)
    localStorage.setItem('quad:ws', ws)
  }, [STORAGE_KEY, JSON.stringify(session), WS] as const)
  /** Reads of the enrollment to-dos: any tasks GET that isn't fetchDatedItems' dated one. */
  const enrollmentReads: string[] = []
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
    if (path === '/rest/v1/rpc/chat_unread_total') return json(route, 200, 0)
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, [])
    if (!path.startsWith('/rest/v1/')) return json(route, 404, {})
    if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
    const table = path.slice('/rest/v1/'.length)
    let rows: unknown[] = []
    if (table === 'profiles') rows = [profile]
    else if (table === 'workspace_members') rows = url.searchParams.has('user_id') ? [{ ...mine, workspace }] : [{ ...mine, profile }]
    else if (table === 'list_schools') rows = schools
    else if (table === 'decisions') rows = [{ list_school_id: 's1', outcome: 'accepted', committed: stub.committed ?? true }]
    else if (table === 'tasks' && !url.searchParams.has('due_date')) {
      enrollmentReads.push(url.search)
      if (stub.tasksFail) return json(route, 500, { code: 'XX000', message: 'stub failure', details: null, hint: null })
      rows = tasks
    }
    if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
      if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
      return json(route, 200, rows[0])
    }
    return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
  })
  return { enrollmentReads }
}

const card = (page: Page) => page.locator('section.brief-item').filter({ hasText: 'Next up' })
/** Not exact: a .golink's accessible name ends with its arrow. */
const todosLink = (page: Page) => card(page).getByRole('link', { name: NEXT_COMMITTED.action })

for (const width of [320, 375, 1360]) {
  test(`${width}px: a long school name and a dated item both fit, and the link opens the to-dos (browser, stubbed)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await setup(page, { schoolName: LONG })
    await page.goto('/app')
    const p = card(page).locator('p')
    await expect(p).toContainText(NEXT_COMMITTED.committed(committedSchoolName(LONG), 5))
    await expect(p).toContainText('University of North Carolina at Chapel Hill')
    await expect(p).toContainText('in eighteen days')
    await expect(card(page)).not.toHaveClass(/is-done/)
    await expect(page.locator('.brief-headline')).toHaveText(NEXT_COMMITTED.headline(5))
    await expect(page.locator('.brief-deck')).toHaveText(NEXT_COMMITTED.deck(5, true))
    await expect(page.locator('main')).toContainText(PEOPLE_SOLO.body)
    for (const el of [p, page.locator('.brief-headline')]) {
      expect(await el.evaluate((n) => [n.scrollWidth - n.clientWidth, n.scrollHeight - n.clientHeight])).toEqual([0, 0])
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
    await page.locator('section.brief-item').first().scrollIntoViewIfNeeded()
    await page.screenshot({ path: `test-results/shots/197-${width}.png` })
    const link = todosLink(page)
    await expect(link).toBeVisible()
    await expect(card(page).getByRole('link')).toHaveCount(1)
    await link.click()
    await expect(page).toHaveURL(new RegExp(`${PLANNER_LINKS.todos.replace('?', '\\?')}$`))
  })
}

test('320px: an unbroken 60-character date title wraps inside the card (browser, stubbed)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await setup(page)
  await page.route(`${SUPABASE_URL}/rest/v1/tasks**`, (route) => {
    if (!new URL(route.request().url()).searchParams.has('due_date')) return route.fallback()
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify([{ id: 't9', workspace_id: WS, title: 'W'.repeat(60), due_date: isoIn(2), status: 'todo', list_school_id: null }]),
    })
  })
  await page.goto('/app')
  const p = card(page).locator('p')
  await expect(p).toContainText('W'.repeat(60))
  expect(await p.evaluate((n) => n.scrollWidth - n.clientWidth)).toBe(0)
})

test('both permissions: one read of the enrollment to-dos per load, filtered by title and status', async ({ page }) => {
  const { enrollmentReads } = await setup(page)
  await page.goto('/app')
  await expect(todosLink(page)).toBeVisible()
  expect(enrollmentReads.length).toBeGreaterThan(0)
  for (const q of enrollmentReads) {
    const s = new URLSearchParams(q)
    expect(s.get('workspace_id')).toBe(`eq.${WS}`)
    expect(s.get('status')).toBe('neq.done')
    for (const t of ENROLL_TASKS) expect(s.get('title')).toContain(t)
  }
})

const quiet: Array<[string, Stub, boolean]> = [
  ['no Decisions view', { perms: { decisions: 'none' } }, false],
  ['no Planning view', { perms: { planning: 'none' } }, false],
  ['neither', { perms: { decisions: 'none', planning: 'none' } }, false],
  ['after an un-commit', { committed: false }, true],
  ['the to-dos are done', { tasks: ENROLL_TASKS.map((title) => task({ title, status: 'done' })) }, true],
  ['the read fails', { tasksFail: true }, true],
]
for (const [name, stub, mayRead] of quiet) {
  test(`${name}: Today reads as it did before (browser, stubbed)`, async ({ page }) => {
    const { enrollmentReads } = await setup(page, stub)
    await page.goto('/app')
    await expect(card(page)).toContainText('The next thing is University of North Carolina at Chapel Hill')
    await expect(card(page)).toHaveClass(/is-done/)
    await expect(card(page).getByRole('link')).toHaveAttribute('href', '/app/planner')
    await expect(page.locator('.brief-headline')).toHaveText(OPEN_DESK.solo.headline)
    await expect(page.locator('.brief-deck')).toHaveText(OPEN_DESK.solo.deck)
    await expect(page.locator('main')).not.toContainText(/enrollment to-do/)
    if (!mayRead) {
      await page.waitForLoadState('networkidle')
      expect(enrollmentReads).toEqual([])
    } else expect(enrollmentReads.length).toBeGreaterThan(0)
  })
}
