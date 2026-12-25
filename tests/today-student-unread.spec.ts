/**
 * Work item #186: student Today said "nobody is waiting on a reply" and marked
 * lane 1 done while messages to the student sat unread.
 *
 * Done statements covered:
 *  1. BriefInput.unreadMessages; unread 1 with every other people input empty
 *     → lane 1 not done, not PEOPLE_CLEAR, action to /app/chat.
 *  2. unread ≥ 1 → lane 1 counts the messages (1 / 3), action PEOPLE_UNREAD;
 *     feedback and incoming asks still win lane 1; no lane reads done for it.
 *  3. Invariant: every headline branch (late, desk/open writing, unsorted,
 *     all-clear) with unread 2 and null never says nobody is waiting.
 *  4. unread ≥ 1 or null → no ALL_CLEAR, no flourish.
 *  5. unread 0 → byte-for-byte the old brief (brief.spec passes unchanged).
 *  6. "From your people" never says "Nothing unanswered." while unread ≥ 1 or
 *     before the count lands; with unread ≥ 1 it points to Messages.
 *
 * Work item #241: the late deck, the writing deck and the unsorted headline
 * ignored incoming requests, so they said nobody was waiting above a lane that
 * said someone was. See the second describe block.
 *
 * Logic tests call composeBrief directly. Browser tests stub Supabase with
 * page.route (pattern from today-people-solo.spec.ts) and hold or answer
 * chat_unread_total, the Messages badge's RPC. No backend.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { composeBrief, type BriefInput } from '../src/lib/brief'
import {
  ALL_CLEAR, FLOURISH, FROM_YOUR_PEOPLE, OPEN_DESK, OPEN_DESK_NO_LIST, PEOPLE_ASKS, PEOPLE_CLEAR, PEOPLE_COMMENTS, PEOPLE_NONE_WAITING,
  PEOPLE_UNREAD, todayKey,
} from '../src/lib/brief-copy'
import type { Essay, ListSchool } from '../src/lib/types'

/* ---------------- fixtures (as in brief.spec.ts) ---------------- */

const school = (over: Partial<ListSchool> = {}): ListSchool => ({
  id: 's1', workspace_id: 'w', catalog_id: null, name: 'Tufts University', city: 'Medford',
  state: 'MA', category: 'reach', position: 0, round: 'ed', round_date: '2026-11-01',
  app_status: 'applying', app_platform: null, notes: '', acceptance_rate: 0.1,
  acceptance_rate_ed: null, acceptance_rate_rd: null, sat_low: 1420, sat_high: 1550,
  act_low: null, act_high: null, undergrad_population: null, cost: null, app_fee: null,
  fee_waived: false, net_price: null, added_by: null, created_at: '', updated_at: '',
  ...over,
})

const essay = (over: Partial<Essay> = {}): Essay => ({
  id: 'e1', workspace_id: 'w', title: 'Why Tufts?', prompt: '', word_limit: 150,
  kind: 'supplement', list_school_id: 's1', status: 'not_started', content: '',
  last_edited_by: null, last_edited_at: null, active_draft_id: null,
  on_deck_at: null, due_date: null, activity_entry_id: null, activity_section: null,
  uc_piq_number: null,
  created_at: '', updated_at: '',
  ...over,
})

const NOW = new Date('2026-10-13T18:00:00')
const upcoming = { id: 'd', rowId: 'd', date: '2026-11-01', title: 'Tufts ED', kind: 'round' as const, link: '/app/schools/s1', done: false }
const late = { id: 'l', rowId: 'l', date: '2026-10-01', title: 'Common App form', kind: 'requirement' as const, link: '/app/schools/s1', done: false }

const base = (over: Partial<BriefInput> = {}): BriefInput => ({
  firstName: 'Emma',
  schools: [school()],
  essays: [],
  dated: [upcoming],
  incomingComments: [],
  outgoingAsks: [],
  incomingAsks: 0,
  othersInWorkspace: 1,
  userId: 'u1',
  now: NOW,
  lastFlourishOn: null,
  gradYear: null,
  committed: false,
  unreadMessages: 0,
  ...over,
})

type Brief = ReturnType<typeof composeBrief>
const lane1 = (b: Brief) => b.items.find((i) => i.lane === 'people')!
const text = (body: Brief['items'][number]['body']) =>
  body.map((p) => (typeof p === 'string' ? p : p.text)).join('')
/** The claim the bug made, in any of its forms (a claims scan, so the phrases are literal). */
const NOBODY_WAITING = /nobody is waiting|nothing is waiting on you|waiting on a reply/i

/* Every headline branch the plan names. At unread 0 each one carries the claim
   (checked below, so a fixture that stops reaching its branch fails loudly). */
const branches: Array<[string, Partial<BriefInput>]> = [
  ['late work', { dated: [late] }],
  ['two late things, open supplements', { dated: [late, { ...late, id: 'l2', rowId: 'l2', title: 'Mid-year report' }], essays: [essay()] }],
  ['open writing', { essays: [essay()] }],
  ['on the desk tonight', { essays: [essay({ on_deck_at: NOW.toISOString(), status: 'drafting' })] }],
  ['a school to sort', { schools: [school({ category: null })] }],
  ['all-clear', {}],
  ['all-clear, list not categorised', { schools: [school({ category: null, app_status: 'submitted' })], committed: true }],
]

test.describe('composeBrief with unread messages (logic)', () => {
  test('unread 1, no other people input: lane 1 is open, not the all-clear, and opens Messages', () => {
    const l = lane1(composeBrief(base({ unreadMessages: 1 })))
    expect(l.done).toBeUndefined()
    expect(l.body).not.toEqual([PEOPLE_CLEAR.body])
    expect(text(l.body)).toBe(PEOPLE_UNREAD.body(1))
    expect(l.action).toMatchObject({ label: PEOPLE_UNREAD.action, to: '/app/chat' })
  })

  test('the count reads singular and plural', () => {
    expect(text(lane1(composeBrief(base({ unreadMessages: 1 }))).body)).toBe(PEOPLE_UNREAD.body(1))
    expect(text(lane1(composeBrief(base({ unreadMessages: 3 }))).body)).toBe(PEOPLE_UNREAD.body(3))
    expect(PEOPLE_UNREAD.body(1)).toMatch(/^One unread message is /)
    expect(PEOPLE_UNREAD.body(3)).toMatch(/^Three unread messages are /)
  })

  test('feedback and incoming asks still win lane 1; unread never makes a lane done', () => {
    const fb = composeBrief(base({
      unreadMessages: 2,
      incomingComments: [{ essayId: 'e1', author: 'Ms. Rivera', body: 'Cut the intro', at: NOW.toISOString() }],
    }))
    expect(text(lane1(fb).body)).toContain(PEOPLE_COMMENTS.left('Ms. Rivera', 1))
    expect(lane1(fb).done).toBeUndefined()
    const asks = composeBrief(base({ unreadMessages: 2, incomingAsks: 1 }))
    expect(lane1(asks).action?.to).toBe('/app/essays')
    expect(lane1(asks).done).toBeUndefined()
    for (const [, over] of branches) {
      const zero = composeBrief(base(over))
      const two = composeBrief(base({ ...over, unreadMessages: 2 }))
      // Lanes 2 and 3 are the same with or without unread messages.
      expect(two.items.filter((i) => i.lane !== 'people')).toEqual(zero.items.filter((i) => i.lane !== 'people'))
      expect(lane1(two).done).toBeUndefined()
    }
  })

  test('before the count lands (null): lane 1 is neither done nor the all-clear', () => {
    const l = lane1(composeBrief(base({ unreadMessages: null })))
    expect(l.done).toBeUndefined()
    expect(text(l.body)).toBe(PEOPLE_UNREAD.pendingBody)
    expect(l.action?.to).toBe('/app/chat')
  })

  test('every branch carries the claim at unread 0 (the fixtures reach their branch)', () => {
    for (const [name, over] of branches) {
      const b = composeBrief(base(over))
      const all = `${b.headline} ${b.deck} ${text(lane1(b).body)}`
      expect(all, name).toMatch(NOBODY_WAITING)
    }
  })

  for (const unread of [1, 2, null] as const) {
    test(`invariant: no branch says nobody is waiting with unread ${unread}`, () => {
      for (const [name, over] of branches) {
        const b = composeBrief(base({ ...over, unreadMessages: unread }))
        expect(b.headline, `${name}: headline`).not.toMatch(NOBODY_WAITING)
        expect(b.deck, `${name}: deck`).not.toMatch(NOBODY_WAITING)
        expect(text(lane1(b).body), `${name}: lane 1`).not.toMatch(NOBODY_WAITING)
        for (const i of b.items) expect(text(i.body), `${name}: ${i.lane}`).not.toMatch(NOBODY_WAITING)
      }
    })

    test(`no all-clear and no flourish with unread ${unread}`, () => {
      for (const [name, over] of branches) {
        const b = composeBrief(base({ ...over, unreadMessages: unread }))
        expect(b.headline.startsWith(ALL_CLEAR.headline('Emma')), name).toBe(false)
        expect([ALL_CLEAR.deck, ALL_CLEAR.deckNoList], name).not.toContain(b.deck)
        expect(FLOURISH.allClear.some((f) => b.headline.includes(f)), name).toBe(false)
        expect(b.items.every((i) => i.done), name).toBe(false)
      }
    })
  }

  test('a settled desk with unread messages gets the unread pair; null gets the pending pair', () => {
    expect(composeBrief(base({ unreadMessages: 2 }))).toMatchObject({ headline: OPEN_DESK.unread.headline, deck: OPEN_DESK.unread.deck })
    expect(composeBrief(base({ unreadMessages: null }))).toMatchObject({ headline: OPEN_DESK.pending.headline, deck: OPEN_DESK.pending.deck })
    const noList = { schools: [school({ category: null, app_status: 'submitted' as const })], committed: true }
    expect(composeBrief(base({ ...noList, unreadMessages: 2 }))).toMatchObject(OPEN_DESK_NO_LIST.unread)
    expect(composeBrief(base({ ...noList, unreadMessages: null }))).toMatchObject(OPEN_DESK_NO_LIST.pending)
  })

  test('the late, writing and unsorted lines name the unread count', () => {
    expect(composeBrief(base({ dated: [late], unreadMessages: 2 })).deck).toBe(PEOPLE_UNREAD.lateDeck(2, 0))
    expect(composeBrief(base({ dated: [late], essays: [essay()], unreadMessages: 1 })).deck).toBe(PEOPLE_UNREAD.lateDeck(1, 1))
    expect(composeBrief(base({ essays: [essay()], unreadMessages: 2 })).deck).toBe(PEOPLE_UNREAD.writingDeck(2))
    expect(composeBrief(base({ schools: [school({ category: null })], unreadMessages: 3 })).headline).toBe(PEOPLE_UNREAD.unsortedHeadline(3))
    expect(PEOPLE_UNREAD.lateDeck(2, 0)).toContain(PEOPLE_UNREAD.body(2).slice(0, -1))
  })

  test('unread 0 keeps the genuine all-clear and its flourish', () => {
    const b = composeBrief(base({ unreadMessages: 0 }))
    expect(b.items.every((i) => i.done === true)).toBe(true)
    expect(text(lane1(b).body)).toBe(PEOPLE_CLEAR.body)
    expect(FLOURISH.allClear.some((f) => b.headline.includes(f))).toBe(true)
    const again = composeBrief(base({ unreadMessages: 0, lastFlourishOn: todayKey(NOW) }))
    expect(again.headline).toBe(ALL_CLEAR.headline('Emma'))
  })
})

/* ---------------- #241: requests to read, in and out ---------------- */

/** The line of each branch that speaks about people. */
const LATE = { dated: [late] }
const LATE_SUPPS = { dated: [late], essays: [essay(), essay({ id: 'e2' })] }
const WRITING = { essays: [essay()] }
const DESK = { essays: [essay({ on_deck_at: NOW.toISOString(), status: 'drafting' as const })] }
const UNSORTED = { schools: [school({ category: null })] }
const SOMEONE_WAITING = /someone is waiting on your read/i

test.describe('composeBrief with requests to read (logic, #241)', () => {
  for (const unread of [0, 2, null] as const) {
    for (const incomingAsks of [1, 3]) {
      test(`invariant: no branch says nobody is waiting with ${incomingAsks} asked, unread ${unread}`, () => {
        for (const [name, over] of branches) {
          const b = composeBrief(base({ ...over, incomingAsks, unreadMessages: unread }))
          expect.soft(b.headline, `${name}: headline`).not.toMatch(NOBODY_WAITING)
          expect.soft(b.deck, `${name}: deck`).not.toMatch(NOBODY_WAITING)
          for (const i of b.items) expect.soft(text(i.body), `${name}: ${i.lane}`).not.toMatch(NOBODY_WAITING)
          expect.soft(`${b.headline} ${b.deck}`, `${name}: says someone is waiting`).toMatch(SOMEONE_WAITING)
        }
      })
    }

    test(`a request comes before unread ${unread}, and the rest of each line stays`, () => {
      const at = (over: Partial<BriefInput>) => composeBrief(base({ ...over, incomingAsks: 1, unreadMessages: unread }))
      expect.soft(at(LATE).deck).toBe(PEOPLE_ASKS.lateDeck(0))
      expect.soft(at(LATE_SUPPS).deck).toBe(PEOPLE_ASKS.lateDeck(2))
      expect.soft(at(WRITING).deck).toBe(PEOPLE_ASKS.writingDeck)
      expect.soft(at(DESK).deck).toBe(PEOPLE_ASKS.writingDeck)
      expect.soft(at(UNSORTED).headline).toBe(PEOPLE_ASKS.unsortedHeadline)
      // The other half of each pair doesn't depend on who is waiting.
      for (const over of [LATE, LATE_SUPPS, WRITING, DESK]) expect.soft(at(over).headline).toBe(composeBrief(base(over)).headline)
      expect.soft(at(UNSORTED).deck).toBe(composeBrief(base(UNSORTED)).deck)
    })
  }

  test('the request lines keep the supplement count, "nothing late" and the writing night, and count no people', () => {
    expect(PEOPLE_ASKS.lateDeck(0)).not.toMatch(/supplement/)
    expect(PEOPLE_ASKS.lateDeck(1)).toMatch(/one supplement sits/)
    expect(PEOPLE_ASKS.lateDeck(2)).toMatch(/two supplements sit /)
    expect(PEOPLE_ASKS.writingDeck).toMatch(/nothing is late.*writing night/i)
    for (const s of [PEOPLE_ASKS.lateDeck(0), PEOPLE_ASKS.writingDeck, PEOPLE_ASKS.unsortedHeadline]) {
      expect(s).not.toMatch(/\b(one|two|three|person|people)\b/i)
    }
  })

  test('nothing asked, unread 0: nobody is waiting "on you", also with the own request of the student nine days old', () => {
    for (const outgoingAsks of [[], [{ of: 'Ms. Rivera', days: 9 }]]) {
      const at = (over: Partial<BriefInput>) => composeBrief(base({ ...over, outgoingAsks }))
      expect.soft(at(LATE).deck).toBe(PEOPLE_NONE_WAITING.lateDeck(0))
      expect.soft(at(LATE_SUPPS).deck).toBe(PEOPLE_NONE_WAITING.lateDeck(2))
      expect.soft(at(WRITING).deck).toBe(PEOPLE_NONE_WAITING.writingDeck)
      expect.soft(at(DESK).deck).toBe(PEOPLE_NONE_WAITING.writingDeck)
      expect.soft(at(UNSORTED).headline).toBe(PEOPLE_NONE_WAITING.unsortedHeadline)
      for (const over of [LATE, LATE_SUPPS, WRITING, DESK, UNSORTED]) {
        const b = at(over)
        const line = `${b.headline} ${b.deck}`
        expect.soft(line).toMatch(/nobody is waiting on you/i)
        expect.soft(line).not.toMatch(/nobody is waiting(?! on you)/i)
        if (outgoingAsks.length) expect.soft(text(lane1(b).body)).toContain('Ms. Rivera')
      }
    }
  })
})

/* ---------------- browser: the dashboard wiring ---------------- */

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111186'
const COUNSELOR_ID = '33333333-3333-4333-8333-333333333186'
const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0186'
const STAMP = '2026-12-11T00:00:00.000Z'

async function setup(page: Page, stub: { unread: number; hold?: boolean }) {
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'student-186@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: STAMP,
  }
  const profile = { id: USER_ID, name: 'Test Student', email: user.email, role_hint: 'student', onboarded: true, created_at: STAMP }
  const counselorProfile = {
    id: COUNSELOR_ID, name: 'Dana Rivera', email: 'counselor-186@quadtest.dev', role_hint: 'counselor', onboarded: true, created_at: STAMP,
  }
  const workspace = { id: WS, name: 'My applications', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: STAMP }
  const mine = { workspace_id: WS, user_id: USER_ID, role: 'owner', perms: {}, title: null, created_at: STAMP }
  const members = [
    { ...mine, profile },
    { workspace_id: WS, user_id: COUNSELOR_ID, role: 'advisor', perms: {}, title: 'Counselor', created_at: STAMP, profile: counselorProfile },
  ]
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(
    ([key, value, ws]) => {
      localStorage.setItem(key, value)
      localStorage.setItem('quad:ws', ws)
    },
    [STORAGE_KEY, JSON.stringify(session), WS] as const,
  )
  let release: () => void = () => {}
  const held = new Promise<void>((r) => (release = r))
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
    if (path === '/rest/v1/rpc/chat_unread_total') {
      if (stub.hold) await held
      return json(route, 200, stub.unread)
    }
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, [])
    if (path.startsWith('/rest/v1/')) {
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      const table = path.slice('/rest/v1/'.length)
      let rows: unknown[] = []
      if (table === 'profiles') {
        const id = url.searchParams.get('id')?.replace(/^eq\./, '')
        rows = [profile, counselorProfile].filter((p) => !id || p.id === id)
      } else if (table === 'workspace_members') {
        rows = url.searchParams.has('user_id') ? [{ ...mine, workspace }] : members
      }
      if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
        if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    return json(route, 404, {})
  })
  return { release }
}

const peopleLane = (page: Page) => page.locator('section.brief-item').filter({ hasText: 'Your people' })
const fromPeople = (page: Page) => page.locator('.brief-empty').filter({ hasText: FROM_YOUR_PEOPLE.rest })
const unreadNote = (page: Page, n: number) => page.locator('.brief-empty', { hasText: PEOPLE_UNREAD.body(n) })

for (const size of [{ width: 1360, height: 900 }, { width: 375, height: 812 }]) {
  test.describe(`student Today at ${size.width}px (browser, stubbed)`, () => {
    test.use({ viewport: size })

    test('2 unread: lane 1 counts them, is open and opens Messages; From your people points there', async ({ page }) => {
      await setup(page, { unread: 2 })
      await page.goto('/app')
      const lane = peopleLane(page)
      await expect(lane).toContainText(PEOPLE_UNREAD.body(2))
      await expect(lane).not.toHaveClass(/is-done/)
      await expect(lane).not.toContainText(PEOPLE_CLEAR.body)
      await expect(lane.getByRole('link', { name: PEOPLE_UNREAD.action })).toHaveAttribute('href', '/app/chat')
      await expect(page.locator('.brief-headline')).not.toHaveText(NOBODY_WAITING)
      await expect(unreadNote(page, 2)).toBeVisible()
      await expect(page.getByText(FROM_YOUR_PEOPLE.clear)).toHaveCount(0)
    })

    test('0 unread: the all-clear and Nothing unanswered stay as they were', async ({ page }) => {
      await setup(page, { unread: 0 })
      await page.goto('/app')
      const lane = peopleLane(page)
      await expect(lane).toContainText(PEOPLE_CLEAR.body)
      await expect(lane).toHaveClass(/is-done/)
      await expect(fromPeople(page)).toHaveText(`${FROM_YOUR_PEOPLE.clear} ${FROM_YOUR_PEOPLE.rest}`)
    })
  })
}

test('before the count lands: no all-clear and no Nothing unanswered (held RPC)', async ({ page }) => {
  const { release } = await setup(page, { unread: 1, hold: true })
  await page.addInitScript(([clear, body]) => {
    const w = window as unknown as { zzClaims: number }
    w.zzClaims = 0
    new MutationObserver(() => {
      const t = document.body?.textContent ?? ''
      if (t.includes(clear) || t.includes(body)) w.zzClaims++
    }).observe(document, { subtree: true, childList: true, characterData: true })
  }, [FROM_YOUR_PEOPLE.clear, PEOPLE_CLEAR.body] as const)
  await page.goto('/app')
  const lane = peopleLane(page)
  await expect(lane).toContainText(PEOPLE_UNREAD.pendingBody)
  await expect(lane).not.toHaveClass(/is-done/)
  await expect(fromPeople(page)).toHaveText(FROM_YOUR_PEOPLE.rest)
  release()
  await expect(lane).toContainText(PEOPLE_UNREAD.body(1))
  await expect(unreadNote(page, 1)).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { zzClaims: number }).zzClaims)).toBe(0)
})
