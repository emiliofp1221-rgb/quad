/**
 * Work item #163: a counselor's Students roster and Today brief show which
 * students were deferred or waitlisted.
 *
 * In counselor pass #2111, Jamal read "On track" on Students with Michigan
 * deferred and two RD rounds still open, and Today said nothing was on the
 * desk. Now a pending outcome (PENDING_OUTCOMES: deferred, waitlisted) is one
 * triageFor() reason: after every urgent reason, before every watch reason,
 * none→watch only. Today names those students through hasPendingOutcome(), apart
 * from #145's deadlineSoon(), in PENDING_OUTCOME_COPY's words, the same per-student
 * text as the roster label.
 *
 * Hidden ≠ none: a hidden Decisions module (RLS returns no rows), a failed
 * query or a query that hasn't landed adds nothing and says nothing.
 *
 * Copy is asserted through the constants, never as literals. Backend: the
 * screen tests are stubbed (template: counselor-last-seen.spec.ts); RLS on
 * decisions is unchanged (init.sql decisions_select, can_view).
 */
import { test, expect, type Page, type Route, type Request } from '@playwright/test'
import {
  deadlineSoon,
  hasPendingOutcome,
  pendingOutcomeReason,
  triageFor,
  withPendingOutcomes,
  type CaseloadRow,
  type DecisionOutcomeRow,
} from '../src/lib/caseload-signals'
import { composeCounselorBrief, type Brief } from '../src/lib/brief'
import { COUNSELOR_DECK, COUNSELOR_ROSTER } from '../src/lib/brief-copy'
import { PENDING_OUTCOME_COPY, PENDING_OUTCOMES } from '../src/app/decisions-copy'

const USER_ID = '00000000-0000-4000-8000-000000000163'
const EMAIL = 'pending-outcomes@quadtest.dev'
const NOW_ISO = '2026-01-01T00:00:00.000Z'
const JAMAL_WS = '00000000-0000-4000-8000-0000000163a1'
const PRIYA_WS = '00000000-0000-4000-8000-0000000163b1'
const OMAR_WS = '00000000-0000-4000-8000-0000000163c1'
const JAMAL_ID = '00000000-0000-4000-8000-0000000163a2'
const PRIYA_ID = '00000000-0000-4000-8000-0000000163b2'
const OMAR_ID = '00000000-0000-4000-8000-0000000163c2'

const DAY = 86_400_000
const isoDay = (from: Date, days: number) => new Date(from.getTime() + days * DAY).toISOString().slice(0, 10)
const ago = (from: Date, days: number) => new Date(from.getTime() - days * DAY).toISOString()

/** A student with a list, open essays, active yesterday, and the next RD round 26 days out: "On track" today. */
const row = (ws: string, id: string, name: string, now: Date, over: Partial<CaseloadRow> = {}): CaseloadRow => ({
  workspace_id: ws, workspace_name: name, grad_year: 2027, student_id: id,
  student_name: name, student_email: null, my_role: 'advisor',
  schools_total: 3, schools_submitted: 1, reqs_total: 0, reqs_done: 0, reqs_overdue: 0,
  essays_total: 3, essays_not_started: 0, essays_drafting: 2, essays_in_review: 0,
  essays_final: 1, drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0,
  tasks_assigned_to_me: 0, next_deadline: isoDay(now, 26), next_deadline_title: 'Ohio State deadline',
  next_deadline_kind: 'round', last_activity_at: ago(now, 1), net_price_total: null,
  student_last_active_at: ago(now, 1), overdue_total: 0, overdue_oldest: null, overdue_title: null,
  ...over,
})

const dec = (ws: string, outcome: DecisionOutcomeRow['outcome'], school: string | null): DecisionOutcomeRow => ({
  workspace_id: ws, outcome, list_schools: school === null ? null : { name: school },
})

const peopleText = (b: Brief) =>
  b.items
    .filter((i) => i.lane === 'people')
    .flatMap((i) => i.body)
    .map((s) => (typeof s === 'string' ? s : s.text))
    .join('')

const briefOf = (rows: CaseloadRow[], now: Date, queueLength = 0) =>
  composeCounselorBrief({
    counselorFirstName: 'Ortiz', rows, queueLength, firstInQueue: null,
    userId: USER_ID, now, lastFlourishOn: null,
  })

test.describe('triage and brief logic', () => {
  const now = new Date('2026-12-20T15:00:00.000Z')
  const jamal = row(JAMAL_WS, JAMAL_ID, 'Jamal Quadtest', now)
  const jamalDeferred = withPendingOutcomes([jamal], [dec(JAMAL_WS, 'deferred', 'Michigan')])[0]

  test('deferred plus an open RD round reads watch with the copy text, not "On track"', () => {
    expect(triageFor(jamal, now).label).toBe('On track') // the #2111 state, before any outcome
    const t = triageFor(jamalDeferred, now)
    expect(t.level).toBe('watch')
    expect(t.label).toBe(PENDING_OUTCOME_COPY.reason([{ outcome: 'deferred', school: 'Michigan' }]))
    expect(t.label).not.toBe('On track')
  })

  test('past due and a deadline inside a week outrank it, and it never makes a student urgent', () => {
    const late = withPendingOutcomes(
      [row(JAMAL_WS, JAMAL_ID, 'Jamal Quadtest', now, { overdue_total: 2 })],
      [dec(JAMAL_WS, 'deferred', 'Michigan')],
    )[0]
    const t = triageFor(late, now)
    expect(t.level).toBe('urgent')
    expect(t.reasons[0]).toMatch(/past due/)
    expect(t.reasons[1]).toBe(pendingOutcomeReason(late))

    const close = withPendingOutcomes(
      [row(JAMAL_WS, JAMAL_ID, 'Jamal Quadtest', now, { next_deadline: isoDay(now, 3) })],
      [dec(JAMAL_WS, 'deferred', 'Michigan')],
    )[0]
    const c = triageFor(close, now)
    expect(c.level).toBe('urgent')
    expect(c.reasons[0]).toMatch(/^deadline in 3d with/)
    expect(c.reasons[1]).toBe(pendingOutcomeReason(close))
  })

  test('it outranks "deadline in Nd" (8-21d) at watch, and Need you is the same with and without it', () => {
    const base = row(JAMAL_WS, JAMAL_ID, 'Jamal Quadtest', now, { next_deadline: isoDay(now, 15) })
    const withIt = withPendingOutcomes([base], [dec(JAMAL_WS, 'waitlisted', 'Purdue')])[0]
    const t = triageFor(withIt, now)
    expect(t.level).toBe('watch')
    expect(t.reasons[0]).toBe(pendingOutcomeReason(withIt))
    expect(t.reasons[1]).toBe('deadline in 15d')
    // #145's predicate is untouched by outcomes.
    expect(deadlineSoon(withIt, now)).toBe(deadlineSoon(base, now))

    // Need you is urgent-only: a caseload where everyone is deferred has the same urgent set.
    const all = [
      row(JAMAL_WS, JAMAL_ID, 'Jamal Quadtest', now),
      row(PRIYA_WS, PRIYA_ID, 'Priya Quadtest', now, { next_deadline: isoDay(now, 15) }),
      row(OMAR_WS, OMAR_ID, 'Omar Quadtest', now, { overdue_total: 1 }),
    ]
    const merged = withPendingOutcomes(all, all.map((r) => dec(r.workspace_id, 'deferred', 'Michigan')))
    const urgent = (rs: CaseloadRow[]) => rs.filter((r) => triageFor(r, now).level === 'urgent').map((r) => r.workspace_id)
    expect(urgent(merged)).toEqual(urgent(all))
  })

  test('waitlisted counts, denied and accepted do not', () => {
    const w = withPendingOutcomes([jamal], [dec(JAMAL_WS, 'waitlisted', 'Purdue')])[0]
    expect(triageFor(w, now).level).toBe('watch')
    expect(triageFor(w, now).label).toBe(PENDING_OUTCOME_COPY.reason([{ outcome: 'waitlisted', school: 'Purdue' }]))

    const d = withPendingOutcomes(
      [jamal],
      [dec(JAMAL_WS, 'denied', 'Michigan'), dec(JAMAL_WS, 'accepted', 'Purdue'), dec(JAMAL_WS, null, 'Ohio State')],
    )[0]
    expect(hasPendingOutcome(d)).toBe(false)
    expect(triageFor(d, now)).toEqual(triageFor(jamal, now))
    expect(briefOf([d], now)).toEqual(briefOf([jamal], now))
  })

  test('two or more, or a school name the caller cannot read, use the count form', () => {
    const two = withPendingOutcomes(
      [jamal],
      [dec(JAMAL_WS, 'deferred', 'Michigan'), dec(JAMAL_WS, 'waitlisted', 'Purdue'), dec(JAMAL_WS, 'denied', 'Ohio State')],
    )[0]
    expect(two.pending_outcomes).toHaveLength(2)
    expect(triageFor(two, now).label).toBe(
      PENDING_OUTCOME_COPY.reason([{ outcome: 'deferred', school: 'Michigan' }, { outcome: 'waitlisted', school: 'Purdue' }]),
    )
    const nameless = withPendingOutcomes([jamal], [dec(JAMAL_WS, 'deferred', null)])[0]
    expect(triageFor(nameless, now).label).toBe(PENDING_OUTCOME_COPY.reason([{ outcome: 'deferred', school: null }]))
    expect(triageFor(nameless, now).label).not.toContain('null')
  })

  test('hidden or failed decisions (no rows) change nothing: triage and Today as on main', () => {
    const rows = [jamal, row(PRIYA_WS, PRIYA_ID, 'Priya Quadtest', now, { next_deadline: isoDay(now, 15) })]
    const merged = withPendingOutcomes(rows, [])
    expect(merged).toEqual(rows)
    expect(merged.map((r) => triageFor(r, now))).toEqual(rows.map((r) => triageFor(r, now)))
    expect(briefOf(merged, now)).toEqual(briefOf(rows, now))
    // Rows for workspaces outside the caseload attach to nobody.
    expect(withPendingOutcomes(rows, [dec(OMAR_WS, 'deferred', 'Michigan')])).toEqual(rows)
  })

  test("Today names the student in the roster label's words, and never says nothing slipped or Take the win", () => {
    const b = briefOf([jamalDeferred, row(PRIYA_WS, PRIYA_ID, 'Priya Quadtest', now)], now)
    const label = triageFor(jamalDeferred, now).label
    expect(peopleText(b)).toContain(PENDING_OUTCOME_COPY.today([{ who: 'Jamal', reason: label }], 1))
    const all = `${b.headline} ${b.deck} ${peopleText(b)}`
    expect(all).not.toContain('slipped')
    expect(all).not.toContain('Take the win')
    expect(peopleText(b)).not.toContain(COUNSELOR_ROSTER.allClear)
    expect(b.deck).toBe(PENDING_OUTCOME_COPY.deck(1))
    expect(b.items.find((i) => i.lane === 'people')!.done).toBeFalsy()
  })

  test('Today: up to two names, then the rest counted; and the #145 deck stays when a deadline is soon', () => {
    const three = withPendingOutcomes(
      [
        row(JAMAL_WS, JAMAL_ID, 'Jamal Quadtest', now),
        row(PRIYA_WS, PRIYA_ID, 'Priya Quadtest', now),
        row(OMAR_WS, OMAR_ID, 'Omar Quadtest', now),
      ],
      [dec(JAMAL_WS, 'deferred', 'Michigan'), dec(PRIYA_WS, 'waitlisted', 'Purdue'), dec(OMAR_WS, 'deferred', 'Rice')],
    )
    const b = briefOf(three, now)
    expect(peopleText(b)).toContain(
      PENDING_OUTCOME_COPY.today(
        [
          { who: 'Jamal', reason: triageFor(three[0], now).label },
          { who: 'Priya', reason: triageFor(three[1], now).label },
        ],
        3,
      ),
    )
    expect(peopleText(b)).not.toContain('Omar')

    const soonToo = withPendingOutcomes(
      [jamal, row(PRIYA_WS, PRIYA_ID, 'Priya Quadtest', now, { next_deadline: isoDay(now, 15) })],
      [dec(JAMAL_WS, 'deferred', 'Michigan')],
    )
    const s = briefOf(soonToo, now)
    expect(s.deck).toBe(COUNSELOR_DECK.deadlineSoon(1))
    expect(peopleText(s)).toContain(COUNSELOR_ROSTER.soon(1))
    expect(peopleText(s)).toContain(PENDING_OUTCOME_COPY.today([{ who: 'Jamal', reason: triageFor(soonToo[0], now).label }], 1))
  })

  test('when a student leads, the people lane still names the deferred one', () => {
    const rows = withPendingOutcomes(
      [jamal, row(OMAR_WS, OMAR_ID, 'Omar Quadtest', now, { overdue_total: 1 })],
      [dec(JAMAL_WS, 'deferred', 'Michigan')],
    )
    const b = briefOf(rows, now)
    expect(b.items.find((i) => i.lane === 'people')!.eyebrow).toBe('Omar')
    expect(peopleText(b)).toContain(PENDING_OUTCOME_COPY.today([{ who: 'Jamal', reason: triageFor(rows[0], now).label }], 1))
  })

  test('no copy states a student has no pending outcome', () => {
    for (const s of [PENDING_OUTCOME_COPY.reason([]), PENDING_OUTCOME_COPY.deck(1)]) {
      expect(s).not.toMatch(/\bno (deferr|waitlist)|nobody (was )?(deferred|waitlisted)/i)
    }
    expect([...PENDING_OUTCOMES].sort()).toEqual(['deferred', 'waitlisted'])
  })
})

/* ---------------- screens (stubbed backend) ---------------- */

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600
const ACCESS_TOKEN = [
  b64url({ alg: 'HS256', typ: 'JWT' }),
  b64url({ sub: USER_ID, email: EMAIL, role: 'authenticated', aud: 'authenticated', exp }),
  'sig',
].join('.')
const user = {
  id: USER_ID, aud: 'authenticated', role: 'authenticated', email: EMAIL,
  app_metadata: { provider: 'email' }, user_metadata: { name: 'Quadtest Ortiz' }, identities: [], created_at: NOW_ISO,
}
const profile = { id: USER_ID, name: 'Quadtest Ortiz', email: EMAIL, role_hint: 'counselor', onboarded: true, created_at: NOW_ISO }
const member = (ws: string, owner: string, name: string) => ({
  workspace_id: ws, user_id: USER_ID, role: 'advisor', perms: {}, created_at: NOW_ISO, profile,
  workspace: { id: ws, name, owner_id: owner, grad_year: 2027, home_state: null, created_at: NOW_ISO },
})
const memberships = [member(JAMAL_WS, JAMAL_ID, 'Jamal Quadtest'), member(PRIYA_WS, PRIYA_ID, 'Priya Quadtest')]

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** decisions: the rows to answer, or a status code to fail with. */
async function signIn(page: Page, caseload: CaseloadRow[], decisions: DecisionOutcomeRow[] | number, seen: Request[]) {
  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, { access_token: ACCESS_TOKEN, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user })
    if (url.includes('/user')) return json(route, user)
    return json(route, {})
  })
  await page.route('**/rest/v1/**', (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path === '/rest/v1/rpc/caseload_summary') return json(route, caseload)
    if (path === '/rest/v1/rpc/student_last_chat_at') return json(route, [])
    if (path === '/rest/v1/rpc/review_queue') return json(route, [])
    if (path === '/rest/v1/decisions') {
      seen.push(req)
      return typeof decisions === 'number' ? json(route, { message: 'nope' }, decisions) : json(route, decisions)
    }
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? memberships[0] : memberships)
    return json(route, one ? null : [])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})
  await page.setViewportSize({ width: 1360, height: 900 })
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
}

/** The Students roster's Status cell for the row naming `who`. */
async function statusCell(page: Page, who: string) {
  await expect(page.locator('table tbody tr', { hasText: who }).first()).toBeVisible()
  return page.evaluate((who) => {
    for (const t of Array.from(document.querySelectorAll('table'))) {
      const heads = Array.from(t.querySelectorAll('thead th')).map((th) => (th.textContent ?? '').trim())
      const i = heads.indexOf('Status')
      if (i < 0) continue
      const tr = Array.from(t.querySelectorAll('tbody tr')).find((r) => (r.textContent ?? '').includes(who))
      if (tr) {
        const td = tr.querySelectorAll('td')[i]
        return { text: (td?.textContent ?? '').trim(), watch: !!td?.querySelector('.chip-outline') }
      }
    }
    return null
  }, who)
}

test.describe('screens', () => {
  const now = new Date()
  const JAMAL = row(JAMAL_WS, JAMAL_ID, 'Jamal Quadtest', now)
  const PRIYA = row(PRIYA_WS, PRIYA_ID, 'Priya Quadtest', now)
  const DECISIONS = [dec(JAMAL_WS, 'deferred', 'Michigan'), dec(PRIYA_WS, 'denied', 'Rice')]
  const jamalText = PENDING_OUTCOME_COPY.reason([{ outcome: 'deferred', school: 'Michigan' }])

  test('Students and Today say the same words for Jamal; Priya (denied) stays On track; one query over the caseload', async ({ page }) => {
    const seen: Request[] = []
    await signIn(page, [JAMAL, PRIYA], DECISIONS, seen)
    await page.goto('/app/students')
    expect(await statusCell(page, 'Jamal Quadtest')).toEqual({ text: jamalText, watch: true })
    expect((await statusCell(page, 'Priya Quadtest'))!.text).toBe('On track')

    await page.goto('/app')
    await expect(page.locator('main')).toContainText(PENDING_OUTCOME_COPY.today([{ who: 'Jamal', reason: jamalText }], 1))
    const main = (await page.locator('main').textContent()) ?? ''
    expect(main).not.toContain('Priya (')
    expect(main).not.toContain('Take the win')
    expect(main).not.toContain('slipped its date')

    expect(seen.length).toBeGreaterThan(0)
    for (const r of seen) {
      const q = new URL(r.url()).searchParams
      expect(q.get('workspace_id')).toBe(`in.(${JAMAL_WS},${PRIYA_WS})`)
    }
  })

  test('a failed decisions query adds nothing: Jamal reads On track and Today names nobody', async ({ page }) => {
    const seen: Request[] = []
    await signIn(page, [JAMAL, PRIYA], 500, seen)
    await page.goto('/app/students')
    expect((await statusCell(page, 'Jamal Quadtest'))!.text).toBe('On track')
    await page.goto('/app')
    await expect(page.locator('main')).toContainText(COUNSELOR_ROSTER.allClear)
    expect((await page.locator('main').textContent()) ?? '').not.toContain(jamalText)
    expect(seen.length).toBeGreaterThan(0)
  })
})
