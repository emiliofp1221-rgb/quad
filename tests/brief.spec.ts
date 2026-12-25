/**
 * The brief engine's rules — the ones most likely to rot silently.
 *
 * These are pure-function tests (no browser, no backend), but they live in the
 * Playwright suite because that is the repo's only TS-aware runner and the
 * documented verification path.
 *
 * What is guarded here is not "does it render" but the four promises the
 * design makes:
 *   1. a flourish never fires while someone is waiting or something is late
 *   2. wording is stable within a day and changes across days
 *   3. a pick is never a debt — yesterday's desk is invisible today
 *   4. the shuffle never hands back an implausible piece
 */
import { test, expect } from '@playwright/test'
import {
  composeBrief, composeCounselorBrief, onDeckToday, shufflePick, suggestedBatch,
  listBalance, listDeskFact, needsSorting, shortName, seasonMarker, daysBetween, SEASON_MARKERS,
  type BriefInput, type CounselorBriefInput,
} from '../src/lib/brief'
import { deadlineSoon, queueItemPath, triageFor, type CaseloadRow, type ReviewQueueRow } from '../src/lib/caseload-signals'
import {
  flourishAllowed, pick, spell, plural, andList, todayKey, PEOPLE_CLEAR, PEOPLE_SOLO,
  ALL_CLEAR, FLOURISH, OPEN_DESK, OPEN_DESK_NO_LIST,
  COUNSELOR_DECK, COUNSELOR_QUIET, COUNSELOR_ROSTER, namesAndOthers,
  TURNS, WRITING_NEAR_WAVE, NEAR_WAVE_DAYS, cap, LIST_SHAPE, OPEN_WRITING_HEADLINE, waveDistance,
  COUNSELOR_HEADLINE, LIST_UNSORTED,
} from '../src/lib/brief-copy'
import { balanceConcern, listBalanceAdvice, LIST_BALANCE_ADVICE } from '../src/lib/list-balance'
import type { Essay, ListSchool } from '../src/lib/types'
import { UC_CAMPUSES, ucCampusFor } from '../src/lib/uc-facts'
import { Dateline } from '../src/app/dash/BriefParts'

/* ---------------- fixtures ---------------- */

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

const base = (over: Partial<BriefInput> = {}): BriefInput => ({
  firstName: 'Emma',
  schools: [school()],
  essays: [],
  dated: [],
  incomingComments: [],
  outgoingAsks: [],
  incomingAsks: 0,
  othersInWorkspace: 1,
  userId: 'u1',
  now: new Date('2026-10-13T18:00:00'),
  lastFlourishOn: null,
  gradYear: null,
  committed: false,
  unreadMessages: 0,
  ...over,
})

/* ---------------- 1. tone gates ---------------- */

test('flourish never fires while something is overdue', () => {
  expect(flourishAllowed({ overdue: 1, peopleWaiting: 0, today: '2026-10-13' })).toBe(false)
})

test('flourish never fires while a person is waiting', () => {
  expect(flourishAllowed({ overdue: 0, peopleWaiting: 1, today: '2026-10-13' })).toBe(false)
})

test('flourish never fires twice on the same day', () => {
  expect(flourishAllowed({
    overdue: 0, peopleWaiting: 0, today: '2026-10-13', lastFlourishOn: '2026-10-13',
  })).toBe(false)
  expect(flourishAllowed({
    overdue: 0, peopleWaiting: 0, today: '2026-10-13', lastFlourishOn: '2026-10-12',
  })).toBe(true)
})

test('a busy brief never carries a flourish', () => {
  const b = composeBrief(base({
    incomingComments: [{ essayId: 'e1', author: 'Ms. Rivera', body: 'x', at: '' }],
    dated: [{ id: 'd', rowId: 'd', date: '2026-10-01', title: 'Common App form', kind: 'requirement', link: '/app/schools/s1', done: false }],
  }))
  const jokes = ['go outside', 'Go be seventeen', 'clear conscience', 'on fire']
  for (const j of jokes) expect(b.headline.toLowerCase()).not.toContain(j.toLowerCase())
})

test('the all-clear state may carry a flourish, and names the student', () => {
  const b = composeBrief(base({
    schools: [school({ category: 'safety' }), school({ id: 's2', category: 'safety' })],
    // A dated item keeps this desk genuinely clear once lane 2 counts
    // "nothing ever dated" as open (#39, #49).
    dated: [{ id: 'd', rowId: 'd', date: '2026-11-01', title: 'Tufts ED', kind: 'round', link: '/app/schools/s1', done: false }],
  }))
  expect(b.headline).toContain('Emma')
})

/* ---------------- 2. stable within a day ---------------- */

test('wording is stable within a day and moves across days', () => {
  const pool = ['a', 'b', 'c', 'd', 'e', 'f'] as const
  const monday = pick(pool, 'u1:2026-10-13:x')
  expect(pick(pool, 'u1:2026-10-13:x')).toBe(monday)   // refresh must not reroll
  const seen = new Set<string>()
  for (let d = 1; d <= 28; d++) seen.add(pick(pool, `u1:2026-10-${String(d).padStart(2, '0')}:x`))
  expect(seen.size).toBeGreaterThan(1)                  // but it does vary over time
})

test('two students on the same day can differ', () => {
  const pool = ['a', 'b', 'c', 'd', 'e', 'f'] as const
  const users = new Set(['u1', 'u2', 'u3', 'u4'].map((u) => pick(pool, `${u}:2026-10-13:x`)))
  expect(users.size).toBeGreaterThan(1)
})

/* ---------------- 3. a pick is never a debt ---------------- */

test("yesterday's desk is invisible today", () => {
  const now = new Date('2026-10-13T18:00:00')
  const yesterday = new Date('2026-10-12T21:00:00').toISOString()
  const today = new Date('2026-10-13T09:00:00').toISOString()
  const list = [
    essay({ id: 'stale', on_deck_at: yesterday }),
    essay({ id: 'fresh', on_deck_at: today }),
  ]
  expect(onDeckToday(list, now).map((e) => e.id)).toEqual(['fresh'])
})

test('no brief copy ever mentions unfinished picks from a previous day', () => {
  const now = new Date('2026-10-13T18:00:00')
  const b = composeBrief(base({
    now,
    essays: [essay({ id: 'stale', on_deck_at: new Date('2026-10-12T21:00:00').toISOString() })],
  }))
  const all = [b.headline, b.deck, ...b.items.flatMap((i) =>
    i.body.map((s) => (typeof s === 'string' ? s : s.text)))].join(' ').toLowerCase()
  for (const bad of ['unfinished', "didn't finish", 'did not finish', 'left over', 'yesterday you']) {
    expect(all).not.toContain(bad)
  }
})

/* ---------------- 4. the pile and the shuffle ---------------- */

test('batch suggestion stays between one and three', () => {
  expect(suggestedBatch(0, 19)).toBe(0)
  expect(suggestedBatch(1, 19)).toBe(1)
  expect(suggestedBatch(40, 19)).toBe(3)
  expect(suggestedBatch(40, 1)).toBe(3)
  expect(suggestedBatch(5, null)).toBe(3)
})

test('shuffle never returns a long essay when short ones are available', () => {
  const schools = [school({ id: 's1' }), school({ id: 's2', round_date: '2027-01-01' })]
  const essays = [
    essay({ id: 'short1', word_limit: 150, list_school_id: 's1' }),
    essay({ id: 'short2', word_limit: 200, list_school_id: 's1' }),
    essay({ id: 'long', word_limit: 650, list_school_id: 's2' }),
  ]
  const picked = new Set<string>()
  for (let i = 0; i < 200; i++) {
    const e = shufflePick(essays, schools, new Date('2026-10-13T18:00:00'), () => i / 200)
    if (e) picked.add(e.id)
  }
  // the long one may appear, but the near-wave short ones must dominate
  const counts = { short: 0, long: 0 }
  for (let i = 0; i < 400; i++) {
    const e = shufflePick(essays, schools, new Date('2026-10-13T18:00:00'))
    if (!e) continue
    if (e.id === 'long') counts.long++
    else counts.short++
  }
  expect(counts.short).toBeGreaterThan(counts.long * 3)
})

test('shuffle never returns something already on the desk', () => {
  const now = new Date('2026-10-13T18:00:00')
  const essays = [essay({ id: 'a', on_deck_at: now.toISOString() }), essay({ id: 'b' })]
  for (let i = 0; i < 50; i++) {
    expect(shufflePick(essays, [school()], now)?.id).toBe('b')
  }
})

test('shuffle returns null rather than throwing when the pile is empty', () => {
  expect(shufflePick([], [school()], new Date())).toBeNull()
})

/* ---------------- 5. prose helpers ---------------- */

test('numbers are spelled for prose and kept as digits when large', () => {
  expect(spell(1)).toBe('one')
  expect(spell(19)).toBe('nineteen')
  expect(spell(27)).toBe('twenty-seven')
  expect(spell(40)).toBe('forty')
  expect(spell(650)).toBe('650')
  expect(plural(1, 'note')).toBe('one note')
  expect(plural(3, 'note')).toBe('three notes')
  expect(plural(2, 'safety', 'safeties')).toBe('two safeties')
})

test('lists read aloud', () => {
  expect(andList(['a'])).toBe('a')
  expect(andList(['a', 'b'])).toBe('a and b')
  expect(andList(['a', 'b', 'c'])).toBe('a, b and c')
})

test('school names shorten without becoming ambiguous', () => {
  expect(shortName('University of Vermont')).toBe('Vermont')
  expect(shortName('Boston College')).toBe('Boston')
  expect(shortName('Tufts University')).toBe('Tufts')
})

test('UC campuses shorten to the label the UC chips use, in both catalog spellings', () => {
  expect(shortName('University of California San Diego')).toBe('UC San Diego')
  expect(shortName('University of California-Santa Cruz')).toBe('UC Santa Cruz')
  expect(shortName('University of California Los Angeles')).toBe('UCLA')
  // Every campus, both spellings, gets exactly its ucCampusFor() short label.
  for (const c of UC_CAMPUSES) {
    const campus = c.name.slice('university of california '.length).replace(/\b\w/g, (m) => m.toUpperCase())
    for (const n of [`University of California ${campus}`, `University of California-${campus}`]) {
      expect(ucCampusFor({ name: n })?.short).toBe(c.short)
      expect(shortName(n)).toBe(c.short)
    }
  }
})

test('no non-UC name changes: no "UC" is added outside UC_CAMPUSES', () => {
  // Values are what shortName gave on d00d4f1, before the UC rule.
  expect(shortName('Dominican University of California')).toBe('Dominican University of California')
  expect(shortName('University of California-San Francisco')).toBe('California-San Francisco')
  expect(shortName('University of Vermont')).toBe('Vermont')
  expect(shortName('California State University-Long Beach')).toBe('California State University-Long Beach')
  for (const n of ['Dominican University of California', 'University of California-San Francisco']) {
    expect(shortName(n)).not.toMatch(/\bUC\b/)
  }
})

test("Today's list section names unsorted UC campuses by their UC label", () => {
  const sd = school({ id: 'sd', name: 'University of California San Diego', category: null })
  const irv = school({ id: 'irv', name: 'University of California-Irvine', category: null })
  const b = composeBrief(base({ schools: [school(), sd, irv] }))
  const text = bodyText(shapeItem(b))
  const [sdShort, irvShort] = [sd, irv].map((s) => ucCampusFor(s)!.short)
  expect(text.startsWith(`${sdShort} and ${irvShort} `)).toBe(true)
  expect(text).not.toMatch(/California (San Diego|Irvine)/)
})

test('list balance counts unsorted separately and flags thin safeties', () => {
  const list = [
    school({ id: '1', category: 'reach' }), school({ id: '2', category: 'reach' }),
    school({ id: '3', category: 'target' }), school({ id: '4', category: 'target' }),
    school({ id: '5', category: 'target' }), school({ id: '6', category: null }),
  ]
  const l = listBalance(list)
  expect(l).toMatchObject({ reach: 2, target: 3, safety: 0, unsorted: 1 })
  // Thin safeties are flagged by the shared rule Schools uses (#174), not by brief.ts.
  expect(l).not.toHaveProperty('lightOnSafeties')
  expect(balanceConcern(list)).toBe('noSafety')
})

/* ---------------- 6. the lanes ---------------- */

test('the brief never shows more than three items, one per lane', () => {
  const big = composeBrief(base({
    essays: Array.from({ length: 40 }, (_, i) => essay({ id: `e${i}` })),
    dated: Array.from({ length: 25 }, (_, i) => ({
      id: `d${i}`, rowId: `d${i}`, date: '2026-11-01', title: `Thing ${i}`, kind: 'round' as const,
      link: '/app/schools/s1', done: false,
    })),
    incomingComments: Array.from({ length: 9 }, (_, i) => ({
      essayId: 'e1', author: 'Ms. Rivera', body: 'x', at: '',
    })),
  }))
  expect(big.items).toHaveLength(3)
  expect(new Set(big.items.map((i) => i.lane)).size).toBe(3)
})

test('at most one spotlight action across the whole brief', () => {
  const b = composeBrief(base({
    essays: [essay()],
    incomingComments: [{ essayId: 'e1', author: 'Dad', body: 'x', at: '' }],
    dated: [{ id: 'd', rowId: 'd', date: '2026-10-01', title: 'Late thing', kind: 'task', link: '/app/planner', done: false }],
    schools: [school({ category: null })],
  }))
  const spots = b.items.filter((i) => i.action?.spotlight).length
  expect(spots).toBeLessThanOrEqual(1)
})

test('an empty workspace still produces a brief with three lanes', () => {
  const b = composeBrief(base({ schools: [], essays: [], dated: [] }))
  expect(b.items).toHaveLength(3)
  expect(b.headline.length).toBeGreaterThan(0)
  expect(b.deck.length).toBeGreaterThan(0)
})

test('conditions never read cheerful while something is overdue', () => {
  const b = composeBrief(base({
    dated: [
      { id: 'd1', rowId: 'd1', date: '2026-10-01', title: 'A', kind: 'task', link: '/', done: false },
      { id: 'd2', rowId: 'd2', date: '2026-10-02', title: 'B', kind: 'task', link: '/', done: false },
    ],
  }))
  expect(['clear skies', 'nothing on the radar', 'quiet and bright', 'fair all day'])
    .not.toContain(b.conditions)
})

test('todayKey uses local time, not UTC', () => {
  // 9pm local on the 13th must not report the 14th
  expect(todayKey(new Date(2026, 9, 13, 21, 0, 0))).toBe('2026-10-13')
})

/* ---------------- 5. the copy has to be TRUE ----------------
   Every test above this line asserted shape — three lanes, non-empty strings,
   one spotlight. None of them asserted that a sentence was accurate, which is
   how "The notes are answered, nothing is late, and the list is sorted" shipped
   on a thirty-second-old account, three lines above "There are no schools on
   the list yet". Shape tests cannot catch a lie. These do. */

test('a brand-new workspace is never told its list is sorted', () => {
  const b = composeBrief(base({ schools: [], essays: [], dated: [] }))
  const claim = `${b.headline} ${b.deck}`.toLowerCase()
  expect(claim).not.toContain('list is sorted')
  expect(claim).not.toContain('notes are answered')
  // ...and it cannot earn a flourish for having done nothing.
  for (const j of ['go outside', 'go be seventeen', 'clear conscience', 'on fire']) {
    expect(claim).not.toContain(j)
  }
})

test('a brand-new workspace does not report a full desk', () => {
  const b = composeBrief(base({ schools: [], essays: [], dated: [] }))
  expect(['busy but fair', 'a full desk, no storms', 'plenty on, nothing urgent'])
    .not.toContain(b.conditions)
})

/* ---------------- 5c. the all-clear only over an empty desk (#49) ----------------
   The headline's last branch said "everything is done" (and could add a
   flourish) whenever no earlier branch matched, even above an open lane 1. */

type Brief = ReturnType<typeof composeBrief>
const saysAllClear = (b: Brief) =>
  b.headline.startsWith(ALL_CLEAR.headline('Emma')) ||
  b.deck === ALL_CLEAR.deck ||
  FLOURISH.allClear.some((f) => b.headline.includes(f))

const upcoming = { id: 'd', rowId: 'd', date: '2026-11-01', title: 'Tufts ED', kind: 'round' as const, link: '/app/schools/s1', done: false }

/* Settled desks that each still leave one item open. The last one is the
   reported case: sorted schools, nothing dated. Before #39 its lane 2 is
   (wrongly) done, so the invariant only bites on it once #39 is merged. */
const openDesks: Array<[string, Partial<BriefInput>]> = [
  ['alone in the workspace', { othersInWorkspace: 0, dated: [upcoming] }],
  ['incoming asks', { incomingAsks: 2, dated: [upcoming] }],
  ['a read asked for and not back', { outgoingAsks: [{ essayId: 'e1', of: 'Ms. Rivera', days: 6 }], dated: [upcoming] }],
  ['alone, with asks', { othersInWorkspace: 0, incomingAsks: 1, dated: [upcoming] }],
  ['sorted schools, nothing dated', { schools: [school({ round_date: null })], dated: [] }],
  ['sorted schools, nothing dated, alone', { schools: [school({ round_date: null })], dated: [], othersInWorkspace: 0 }],
]

test('no all-clear headline, deck or flourish while any item is open', () => {
  for (const [name, over] of openDesks) {
    for (const lastFlourishOn of [null, '2026-10-12']) {
      const b = composeBrief(base({ ...over, lastFlourishOn }))
      const open = b.items.filter((i) => i.done !== true)
      if (open.length === 0) continue // only the undated cases, before #39
      expect(saysAllClear(b), `${name}: "${b.headline}" / "${b.deck}"`).toBe(false)
    }
  }
})

test('the open cases this plan names really are open on this branch', () => {
  // Guards the test above against passing because nothing was open.
  for (const [name, over] of openDesks.slice(0, 4)) {
    const b = composeBrief(base(over))
    expect(b.items.some((i) => i.done !== true), name).toBe(true)
  }
})

test('a student alone with a settled desk gets the solo headline, no flourish', () => {
  const b = composeBrief(base({ othersInWorkspace: 0, dated: [upcoming], lastFlourishOn: null }))
  expect(b.headline).toBe(OPEN_DESK.solo.headline)
  expect(b.deck).toBe(OPEN_DESK.solo.deck)
})

test('a student with incoming asks and a settled desk gets the asks headline', () => {
  for (const others of [0, 1]) {
    const b = composeBrief(base({ incomingAsks: 2, othersInWorkspace: others, dated: [upcoming] }))
    expect(b.headline).toBe(OPEN_DESK.asks.headline)
    expect(b.deck).toBe(OPEN_DESK.asks.deck)
  }
})

test('a stale ask with a settled desk gets the nudge headline', () => {
  const b = composeBrief(base({ outgoingAsks: [{ essayId: 'e1', of: 'Ms. Rivera', days: 6 }], dated: [upcoming] }))
  expect(b.headline).toBe(OPEN_DESK.nudge.headline)
  expect(b.deck).toBe(OPEN_DESK.nudge.deck)
})

test('sorted schools with nothing dated: once lane 2 is open, the headline is about a first date', () => {
  for (const others of [0, 1]) {
    const b = composeBrief(base({ schools: [school({ round_date: null })], dated: [], othersInWorkspace: others }))
    const work = b.items.find((i) => i.lane === 'work')!
    if (work.done === true) continue // lane 2 is still done before #39 lands
    expect(b.headline).toBe(OPEN_DESK.undated.headline)
    expect(b.deck).toBe(OPEN_DESK.undated.deck)
    expect(FLOURISH.allClear.some((f) => b.headline.includes(f))).toBe(false)
  }
})

test('a genuinely clear desk keeps the all-clear and may carry a flourish', () => {
  const b = composeBrief(base({ othersInWorkspace: 1, dated: [upcoming], lastFlourishOn: null }))
  expect(b.items.every((i) => i.done === true)).toBe(true)
  expect(b.headline.startsWith(ALL_CLEAR.headline('Emma'))).toBe(true)
  expect(b.deck).toBe(ALL_CLEAR.deck)
  expect(FLOURISH.allClear.some((f) => b.headline.includes(f))).toBe(true)
  // ...and not twice on the same day.
  const again = composeBrief(base({ othersInWorkspace: 1, dated: [upcoming], lastFlourishOn: todayKey(new Date('2026-10-13T18:00:00')) }))
  expect(again.headline).toBe(ALL_CLEAR.headline('Emma'))
})

/* ---------------- 5b. a student alone is not "done" with people (#30) ----------------
   A workspace where the student is the only member fell through to the
   all-clear: lane 1 marked DONE and linked to an empty Messages. */

const peopleItem = (b: ReturnType<typeof composeBrief>) => b.items.find((i) => i.lane === 'people')!
const bodyText = (i: { body: Array<string | { text: string }> }) =>
  i.body.map((s) => (typeof s === 'string' ? s : s.text)).join('')

test('a student alone in the workspace is prompted to invite, not told lane 1 is done', () => {
  const p = peopleItem(composeBrief(base({ othersInWorkspace: 0 })))
  expect(p.done).not.toBe(true)
  expect(bodyText(p)).toBe(PEOPLE_SOLO.body)
  expect(p.action?.label).toBe(PEOPLE_SOLO.action)
  expect(p.action?.to).toBe('/app/people')
})

test('a workspace with someone else in it keeps the all-clear on lane 1', () => {
  for (const others of [1, 3]) {
    const p = peopleItem(composeBrief(base({ othersInWorkspace: others })))
    expect(p.done).toBe(true)
    expect(bodyText(p)).toBe(PEOPLE_CLEAR.body)
    expect(p.action?.label).toBe(PEOPLE_CLEAR.action)
    expect(p.action?.to).toBe('/app/chat')
  }
})

test('feedback, incoming asks and a stale ask still outrank the invite prompt', () => {
  const cases: Array<Partial<BriefInput>> = [
    { incomingComments: [{ essayId: 'e1', author: 'Ms. Rivera', body: 'x', at: '2026-10-12' }] },
    { incomingAsks: 2 },
    { outgoingAsks: [{ essayId: 'e1', of: 'Ms. Rivera', days: 6 }] },
  ]
  for (const c of cases) {
    const solo = peopleItem(composeBrief(base({ ...c, othersInWorkspace: 0 })))
    const shared = peopleItem(composeBrief(base({ ...c, othersInWorkspace: 1 })))
    expect(solo).toEqual(shared)
    expect(solo.done).not.toBe(true)
    expect(solo.action?.to).not.toBe(PEOPLE_SOLO.to)
  }
})

test('the season slot names the year rather than the database', () => {
  const b = composeBrief(base({ schools: [school({ round_date: null })] }))
  expect(b.season).not.toBe('No dated rounds yet')
  expect(b.season.length).toBeGreaterThan(0)
})

/* ---------------- 6. a personal statement is real writing ----------------
   Every count of live writing keyed on `kind === 'supplement'`, so a 286-word
   personal statement with a review request pending produced "Nothing is dated
   and nothing is late" and an essays row reading "nothing open". */

test('an open personal statement is not reported as nothing', () => {
  const b = composeBrief(base({
    essays: [essay({ id: 'ps', kind: 'personal', title: 'The bike shop', status: 'drafting', content: 'a '.repeat(286), word_limit: 650, list_school_id: null })],
  }))
  const work = b.items.find((i) => i.lane === 'work')!
  const text = work.body.map((s) => (typeof s === 'string' ? s : s.text)).join('')
  expect(work.done).not.toBe(true)
  expect(text).toContain('The bike shop')
  expect(`${b.headline} ${b.deck}`.toLowerCase()).not.toContain('nothing is dated')
})

test('a pile of only supplements still speaks about supplements', () => {
  const b = composeBrief(base({
    essays: [essay({ id: 'a' }), essay({ id: 'b' })],
  }))
  const work = b.items.find((i) => i.lane === 'work')!
  const text = work.body.map((s) => (typeof s === 'string' ? s : s.text)).join('')
  expect(text).toContain('supplement')
})

/* UC Personal Insight Questions are `kind: 'supplement'` with no
   `list_school_id` (migration 000054). That is deliberate: `isOpenSupplement()`
   keys on `kind`, and a PIQ IS UC's supplemental writing, so they must stay in
   the pile, the desk shuffle and the counts. This asserts the copy is TRUE for
   them, not merely non-empty — the count has to match the number of PIQs, and
   nothing may joke or characterise. */
test('UC PIQs count as supplements in the brief, and the count is right', () => {
  const piqs = [1, 3, 6, 7].map((n) =>
    essay({ id: `piq${n}`, uc_piq_number: n, list_school_id: null, word_limit: 350, title: `UC PIQ ${n}` }),
  )
  const b = composeBrief(base({ essays: piqs }))
  const work = b.items.find((i) => i.lane === 'work')!
  const text = work.body.map((s) => (typeof s === 'string' ? s : s.text)).join('')
  expect(work.done).not.toBe(true)
  expect(text).toContain('supplement')
  // Four open, and the brief must say four — not three, not "some".
  expect(text).toMatch(/\bfour\b|\b4\b/i)
})

test('a UC PIQ is eligible for the shuffle', () => {
  // A PIQ has no list_school_id, so it takes shufflePick's base weight rather
  // than a wave multiplier. It must still be reachable — "Pick one for me"
  // returning null on a UC-only workspace would be a dead button.
  const piq = essay({ id: 'piq1', uc_piq_number: 1, list_school_id: null, word_limit: 350 })
  expect(shufflePick([piq], [], new Date(), () => 0)).not.toBeNull()
})

test('activity drafts are not counted as application writing', () => {
  const b = composeBrief(base({
    essays: [essay({ id: 'act', kind: 'activity', activity_entry_id: 'e1', status: 'drafting' })],
    // The base school has a round_date, so (as fetchDatedItems would) it is dated.
    dated: datedFrom([school()]),
  }))
  const work = b.items.find((i) => i.lane === 'work')!
  expect(work.eyebrow).toBe('Next up')
  expect(work.done).toBe(true)
})

/* ---------------- 7. the counselor's edition has tone gates too ----------------
   `grep -c composeCounselorBrief tests/brief.spec.ts` returned 0 against eight
   assertions for the student brief, and the counselor path fired "Take the win,
   Marcus" and "QUIET AND BRIGHT" eight lines above a four-day-overdue item. */

const row = (over: Partial<CaseloadRow> = {}): CaseloadRow => ({
  workspace_id: 'w1', workspace_name: 'Jordan', grad_year: 2027, student_id: 'u9',
  student_name: 'Jordan Reyes', student_email: null, my_role: 'advisor',
  schools_total: 6, schools_submitted: 0, reqs_total: 0, reqs_done: 0, reqs_overdue: 0,
  essays_total: 4, essays_not_started: 1, essays_drafting: 2, essays_in_review: 1,
  essays_final: 0, drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0,
  tasks_assigned_to_me: 0, next_deadline: null, next_deadline_title: null,
  last_activity_at: '2026-10-13T09:00:00Z', net_price_total: null,
  ...over,
})

const cbase = (over: Partial<CounselorBriefInput> = {}): CounselorBriefInput => ({
  counselorFirstName: 'Marcus',
  rows: [row()],
  queueLength: 0,
  firstInQueue: null,
  userId: 'c1',
  now: new Date('2026-10-13T18:00:00'),
  lastFlourishOn: null,
  ...over,
})

test('the counselor brief never says nobody is behind while someone is', () => {
  // reqs_overdue is 0 and overdue_total is 2 — exactly the divergence that
  // produced "Nobody is behind" above "2 PAST DUE · Jordan Reyes · 4d late".
  const b = composeCounselorBrief(cbase({
    rows: [row({ reqs_overdue: 0, overdue_total: 2, overdue_oldest: '2026-10-09', overdue_title: 'Michigan deadline' })],
  }))
  const all = `${b.headline} ${b.deck} ${b.items.map((i) => i.body.join('')).join(' ')}`.toLowerCase()
  expect(all).not.toContain('nobody is behind')
  expect(all).not.toContain('nothing overdue')
  expect(b.items.find((i) => i.lane === 'people')!.done).not.toBe(true)
})

test('the counselor brief never jokes over an overdue student', () => {
  const b = composeCounselorBrief(cbase({
    rows: [row({ reqs_overdue: 0, overdue_total: 2, overdue_oldest: '2026-10-09' })],
  }))
  expect(`${b.headline} ${b.deck}`).not.toContain('Take the win')
  expect(['clear skies', 'nothing on the radar', 'quiet and bright', 'fair all day'])
    .not.toContain(b.conditions)
})

test('the counselor brief never claims an action the counselor did not take', () => {
  const b = composeCounselorBrief(cbase({ queueLength: 3 }))
  const all = `${b.headline} ${b.deck}`.toLowerCase()
  expect(all).not.toContain('heard from you')
})

test('the counselor brief counts STUDENTS who asked, not essays', () => {
  // Three students, four pending requests between them: "four students" was the
  // old output, because the requests asked of me are a count of essays.
  const b = composeCounselorBrief(cbase({
    rows: [
      row({ workspace_id: 'a', student_name: 'A A', my_pending_requests: 2 }),
      row({ workspace_id: 'b', student_name: 'B B', my_pending_requests: 1 }),
      row({ workspace_id: 'c', student_name: 'C C', my_pending_requests: 1 }),
    ],
    queueLength: 4,
  }))
  const work = b.items.find((i) => i.lane === 'work')!.body.join('').toLowerCase()
  expect(work).toContain('three students')
  expect(work).not.toContain('four students')
})

test('a clear roster with a clear queue may still take the win', () => {
  const b = composeCounselorBrief(cbase({
    rows: [row({ essays_final: 4, essays_not_started: 0, essays_drafting: 0, essays_in_review: 0 })],
    queueLength: 0,
  }))
  expect(b.deck).toContain('Take the win')
})

/* #27: the late item's button names what it opens. A to-do with no school opens
   the Planner's to-do list, not a school checklist. */
test('a late to-do with no school offers the to-dos, a late checklist item keeps the checklist', async () => {
  const { LATE_ACTION } = await import('../src/lib/brief-copy')
  const { PLANNER_LINKS } = await import('../src/lib/deadlines-shape')
  const late = (over: Partial<BriefInput['dated'][number]>) => composeBrief(base({
    schools: [school({ category: null })],
    dated: [{ id: 'd', rowId: 'd', date: '2026-10-01', title: 'Late thing', kind: 'task', link: PLANNER_LINKS.todos, done: false, ...over }],
  })).items.find((i) => i.eyebrow === 'One late thing')!

  const todo = late({ schoolId: null, schoolName: null })
  expect(todo.action?.label).toBe(LATE_ACTION.todos)
  expect(todo.action?.to).toBe(PLANNER_LINKS.todos)

  const req = late({ kind: 'requirement', schoolId: 's1', schoolName: 'Tufts University', link: '/app/schools/s1' })
  expect(req.action?.label).toBe(LATE_ACTION.checklist)
  expect(req.action?.to).toBe('/app/schools/s1')
})

/* ---------------- 5c. "Next up" is not done for a student who has never dated anything (#39) ----------------
   Lane 2 fell through to its last branch — DONE, "Nothing is dated" — both for a
   brand-new student and for one whose dated items were all finished. The first
   is a false DONE; the second was a false sentence. */

const workItem = (b: ReturnType<typeof composeBrief>) => b.items.find((i) => i.lane === 'work')!
const shapeItem = (b: ReturnType<typeof composeBrief>) => b.items.find((i) => i.lane === 'shape')!
const linksOf = (i: { action?: { to?: string }; alt?: { to?: string }; body: Array<string | { to: string }> }) => [
  i.action?.to, i.alt?.to, ...i.body.map((s) => (typeof s === 'string' ? undefined : s.to)),
].filter(Boolean)

/** A list school's dated item, built the way fetchDatedItems builds it
    (src/lib/deadlines.ts, the round_date loop). */
const roundItem = (s: ListSchool): BriefInput['dated'][number] => ({
  id: `round-${s.id}`, rowId: s.id, date: s.round_date!, title: `${s.name} — Early decision deadline`,
  kind: 'round', schoolId: s.id, schoolName: s.name,
  done: s.app_status === 'submitted' || s.app_status === 'decided', link: `/app/schools/${s.id}`,
})
const datedFrom = (schools: ListSchool[]) => schools.filter((s) => s.round_date).map(roundItem)

test('never dated, no schools: Next up is not done, talks about dates, and opens the list', async () => {
  const { NEXT_UNDATED } = await import('../src/lib/brief-copy')
  const b = composeBrief(base({ schools: [], essays: [], dated: [] }))
  const w = workItem(b)
  expect(w.eyebrow).toBe('Next up')
  expect(w.done).toBeFalsy()
  expect(bodyText(w)).toBe(NEXT_UNDATED.bodyNoSchools)
  expect(w.action?.label).toBe(NEXT_UNDATED.listAction)
  expect(w.action?.to).toBe(NEXT_UNDATED.listTo)
  // Lane 3 already asks for the first school; lane 2 must not ask again.
  const s = shapeItem(b)
  expect(w.action?.label).not.toBe(s.action?.label)
  expect(bodyText(w)).not.toBe(bodyText(s))
})

test('never dated, with schools: Next up opens the first undated school in list order', async () => {
  const { NEXT_UNDATED } = await import('../src/lib/brief-copy')
  const schools = [
    school({ id: 'late', position: 3, round_date: null }),
    school({ id: 'first', position: 1, round_date: null }),
    school({ id: 'mid', position: 2, round_date: null }),
  ]
  const w = workItem(composeBrief(base({ schools, dated: datedFrom(schools) })))
  expect(w.eyebrow).toBe('Next up')
  expect(w.done).toBeFalsy()
  expect(bodyText(w)).toBe(NEXT_UNDATED.bodySchools)
  expect(w.action?.label).toBe(NEXT_UNDATED.setAction)
  expect(w.action?.to).toBe('/app/schools/first')
})

test('never dated is judged before the done filter: all dated items done stays done, with true copy', async () => {
  const { NEXT_UNDATED, NEXT_ALL_DONE } = await import('../src/lib/brief-copy')
  const schools = [
    school({ id: 'a', position: 0, round_date: '2026-11-01', app_status: 'submitted' }),
    school({ id: 'b', position: 1, round_date: '2026-10-01', app_status: 'decided' }),
  ]
  const dated = [
    ...datedFrom(schools),
    { id: 't', rowId: 't', date: '2026-12-01', title: 'Thank-you note', kind: 'task' as const, link: '/app/planner', done: true },
  ]
  const w = workItem(composeBrief(base({ schools, dated })))
  expect(w.eyebrow).toBe('Next up')
  expect(w.done).toBe(true)
  expect(bodyText(w)).toBe(NEXT_ALL_DONE.body)
  expect(bodyText(w)).not.toBe(NEXT_UNDATED.bodySchools)
  expect(bodyText(w)).not.toBe(NEXT_UNDATED.bodyNoSchools)
})

test('no lane-2 branch changed by #39 links to the planner', () => {
  const cases = [
    base({ schools: [], essays: [], dated: [] }),
    base({ schools: [school({ round_date: null })], dated: [] }),
    base({ dated: [{ id: 'd', rowId: 'd', date: '2026-12-01', title: 'X', kind: 'task', link: '/app/planner', done: true }] }),
  ]
  for (const c of cases) expect(linksOf(workItem(composeBrief(c)))).not.toContain('/app/planner')
})

test('setting a round_date moves lane 2 to Next up with that date; a past date makes it late', async () => {
  const { NEXT_UNDATED } = await import('../src/lib/brief-copy')
  const before = [school({ id: 's1', name: 'Tufts University', position: 0, round_date: null })]
  const w0 = workItem(composeBrief(base({ schools: before, dated: datedFrom(before) })))
  expect(w0.action?.to).toBe('/app/schools/s1')
  expect(w0.done).toBeFalsy()

  const future = [{ ...before[0], round_date: '2026-11-01' }]
  const w1 = workItem(composeBrief(base({ schools: future, dated: datedFrom(future) })))
  expect(w1.eyebrow).toBe('Next up')
  expect(bodyText(w1)).toContain(roundItem(future[0]).title)
  expect(bodyText(w1)).not.toBe(NEXT_UNDATED.bodySchools)

  const past = [{ ...before[0], round_date: '2026-10-01' }]
  const w2 = workItem(composeBrief(base({ schools: past, dated: datedFrom(past) })))
  expect(w2.eyebrow).toBe('One late thing')
  expect(bodyText(w2)).toContain(roundItem(past[0]).title)
})

/* ---------------- 8. #29: the headline stays short whatever the text ----------------
   A 110-character late title went whole into the h1 and pushed the only action
   below the first screen on a phone. The copy rules keep the headline short; the
   CSS line cap is only a safety net (tests/today-headline-fit.spec.ts measures it). */

const lateTitle = (n: number) => 'Ask Ms. Okafor for the recommendation letter and send her the brag sheet and the deadlines list'.padEnd(n, 'x').slice(0, n)
const lateItem = (title: string, id = 'd'): BriefInput['dated'][number] =>
  ({ id, rowId: id, date: '2026-10-01', title, kind: 'task', link: '/app/planner', done: false, schoolId: null, schoolName: null })

test('one late task with a title longer than the limit keeps the title out of the headline', async () => {
  const { HEADLINE_TITLE_MAX } = await import('../src/lib/brief')
  for (const len of [HEADLINE_TITLE_MAX + 1, 110]) {
    const title = lateTitle(len)
    const b = composeBrief(base({ dated: [lateItem(title)] }))
    expect(b.headline).not.toContain(title)
    // The full title is still on the screen, once, in the late item.
    const work = b.items.find((i) => i.lane === 'work')!
    expect(work.body.join('')).toContain(title)
    expect(b.deck).not.toContain(title)
  }
})

test('one late task with a title at the limit is still named in the headline', async () => {
  const { HEADLINE_TITLE_MAX } = await import('../src/lib/brief')
  const title = lateTitle(HEADLINE_TITLE_MAX)
  const b = composeBrief(base({ dated: [lateItem(title)] }))
  expect(b.headline).toContain(title)
})

test('two or more late tasks never read as the only thing, long title or short', () => {
  for (const title of [lateTitle(12), lateTitle(110)]) {
    for (const n of [2, 3]) {
      const dated = Array.from({ length: n }, (_, k) => lateItem(`${title}${k}`, `d${k}`))
      const b = composeBrief(base({ dated }))
      expect(b.headline.match(/\bonly\b/i)?.[0]).toBeUndefined()
      expect(b.headline.match(/\b(one|a single)\b/i)?.[0]).toBeUndefined()
      expect(b.headline.toLowerCase()).toContain(spell(n))
      for (const d of dated) expect(b.headline).not.toContain(d.title)
    }
  }
})

test('a long commenter name is shortened to the first name in the headline', async () => {
  const { HEADLINE_NAME_MAX, firstNameOf } = await import('../src/lib/brief')
  const long = 'Benjamin Alexander Whitfield-Montgomery'
  expect(long.length).toBeGreaterThan(HEADLINE_NAME_MAX)
  const b = composeBrief(base({
    essays: [essay({ id: 'e1' })],
    incomingComments: [{ essayId: 'e1', author: long, body: 'Good start', at: '2026-10-13T10:00:00Z' }],
  }))
  expect(b.headline).not.toContain(long)
  expect(b.headline.startsWith(firstNameOf(long))).toBe(true)

  const short = 'Ms. Rivera'
  const s = composeBrief(base({
    essays: [essay({ id: 'e1' })],
    incomingComments: [{ essayId: 'e1', author: short, body: 'Good start', at: '2026-10-13T10:00:00Z' }],
  }))
  expect(s.headline.startsWith(short)).toBe(true)
})

test('the counselor headline drops a long deadline title and a long name', async () => {
  const { HEADLINE_TITLE_MAX, HEADLINE_NAME_MAX, firstNameOf } = await import('../src/lib/brief')
  const name = 'Benjamin Alexander Whitfield-Montgomery Jr.'
  expect(name.length).toBeGreaterThan(HEADLINE_NAME_MAX)
  const urgent = { reqs_overdue: 2, overdue_total: 2, overdue_oldest: '2026-10-09', next_deadline: '2026-10-11' }
  const longTitle = lateTitle(HEADLINE_TITLE_MAX + 1)
  const b = composeCounselorBrief(cbase({
    rows: [row({ student_name: name, next_deadline_title: longTitle, ...urgent })],
  }))
  expect(b.headline).toBe(`Start with ${firstNameOf(name)}.`)

  // A short name and a title at the limit keep today's full line.
  const shortTitle = lateTitle(HEADLINE_TITLE_MAX)
  const s = composeCounselorBrief(cbase({
    rows: [row({ student_name: 'Jordan Reyes', next_deadline_title: shortTitle, ...urgent })],
  }))
  expect(s.headline).toContain('Jordan Reyes')
  // #109: the title keeps its own casing (it is the user's words or a school name).
  expect(s.headline).toContain(` — ${shortTitle} is `)
})

/* #45: when every student on the caseload is behind (calm = 0), the deck said
   "the other zero students are moving without you" and claimed students who
   don't exist. The clause and its "and" go; the queue sentence ends the deck. */
const urgent = (id: string, name: string) => row({
  workspace_id: id, student_id: `u-${id}`, student_name: name,
  reqs_overdue: 1, overdue_total: 1, overdue_oldest: '2026-10-09', overdue_title: 'Michigan deadline',
})

const badDeck = (deck: string) => {
  expect(deck).not.toMatch(/\bzero\b/i)
  expect(deck).not.toMatch(/\bother\b[^.]*\bstudents?\b[^.]*moving/i)
  expect(deck).not.toMatch(/, and\s*(\.|$)|\band\s*\./i)
}

test('a one-student caseload where that student is behind names no other students', async () => {
  const b = composeCounselorBrief(cbase({ rows: [urgent('a', 'A A')], queueLength: 0 }))
  badDeck(b.deck)
  expect(b.deck.endsWith(`${COUNSELOR_DECK.queueClear}.`)).toBe(true)
})

test('a fully-behind caseload with a queue keeps the nudge and queue sentences, no other students', async () => {
  const b = composeCounselorBrief(cbase({
    rows: [urgent('a', 'A A'), urgent('b', 'B B'), urgent('c', 'C C')],
    queueLength: 2,
  }))
  badDeck(b.deck)
  expect(b.deck.startsWith(COUNSELOR_DECK.othersBehind(2))).toBe(true)
  expect(b.deck.endsWith(`${COUNSELOR_DECK.queueSits(2)}.`)).toBe(true)
})

test('calm students are still counted exactly when some are not behind', async () => {
  const calmRow = (id: string) => row({ workspace_id: id, student_id: `u-${id}`, student_name: `${id} Z` })
  for (const calm of [1, 3]) {
    for (const queueLength of [0, 2]) {
      const rows = [urgent('a', 'A A'), ...Array.from({ length: calm }, (_, i) => calmRow(`c${i}`))]
      const b = composeCounselorBrief(cbase({ rows, queueLength }))
      const queue = queueLength ? COUNSELOR_DECK.queueSits(queueLength) : COUNSELOR_DECK.queueClear
      expect(b.deck.endsWith(`${queue}, and ${COUNSELOR_DECK.othersMoving(calm)}.`)).toBe(true)
      expect(b.deck).not.toMatch(/\bzero\b/i)
    }
  }
})

/* ---------------- #75: "Read in order" opens the first essay waiting ----------------
   The queue item's action used to point at /app/students, the roster, where no
   essay is on screen. It now points at the first row of the same review queue
   that "Waiting on you" lists, through the one shared path builder
   queueItemPath() that QueueItem also uses. */

const qrow = (over: Partial<ReviewQueueRow> = {}): ReviewQueueRow => ({
  essay_id: 'e1', workspace_id: 'w1', workspace_name: 'Jordan', student_name: 'Jordan Reyes',
  title: 'Why Tufts?', prompt: '', kind: 'supplement', word_limit: 150, word_count: 120,
  school_name: 'Tufts University', draft_id: 'd1', draft_number: 2, draft_status: 'awaiting_feedback',
  requested: true, requested_at: '2026-10-12T09:00:00Z', requested_note: null, open_comments: 0,
  last_edited_at: null, due_date: null,
  ...over,
})

const queueAction = (b: ReturnType<typeof composeCounselorBrief>) =>
  b.items.find((i) => i.lane === 'work')!.action!

test('queueItemPath builds the essay review URL, with ?v= only when there is a draft', () => {
  expect(queueItemPath(qrow())).toBe('/app/students/w1/essay/e1?v=d1')
  expect(queueItemPath(qrow({ draft_id: null }))).toBe('/app/students/w1/essay/e1')
})

test('"Read in order" as the spotlight opens the first essay in the queue', () => {
  const queue = [qrow({ essay_id: 'first', workspace_id: 'wa', draft_id: 'dx' }), qrow({ essay_id: 'second' })]
  // A calm roster: the queue is the lead, so its action is the spotlight button.
  const b = composeCounselorBrief(cbase({ queueLength: queue.length, firstInQueue: queue[0] }))
  const a = queueAction(b)
  expect(a.spotlight).toBe(true)
  expect(a.to).toBe(queueItemPath(queue[0]))
  expect(a.to).not.toBe('/app/students')
})

test('"Read in order" as a plain link opens the first essay too', () => {
  const first = qrow({ draft_id: null })
  const b = composeCounselorBrief(cbase({
    rows: [row({ reqs_overdue: 0, overdue_total: 2, overdue_oldest: '2026-10-09' })],
    queueLength: 1, firstInQueue: first,
  }))
  const a = queueAction(b)
  // The behind student took the spotlight; the queue is the plain golink.
  expect(a.spotlight).toBe(false)
  expect(a.to).toBe(queueItemPath(first))
  expect(a.to).toBe('/app/students/w1/essay/e1')
})

test('an empty queue still sends the counselor to the roster', () => {
  const b = composeCounselorBrief(cbase({ queueLength: 0, firstInQueue: null }))
  const item = b.items.find((i) => i.lane === 'work')!
  expect(item.done).toBe(true)
  expect(item.action!.to).toBe('/app/students')
})

test('only the queue action changes when the first essay is known', () => {
  const rows = [
    row({ workspace_id: 'a', student_name: 'A A', overdue_total: 1, overdue_oldest: '2026-10-09' }),
    row({ workspace_id: 'b', student_name: 'B B', last_activity_at: '2026-09-01T09:00:00Z' }),
  ]
  const without = composeCounselorBrief(cbase({ rows, queueLength: 2 }))
  const withFirst = composeCounselorBrief(cbase({ rows, queueLength: 2, firstInQueue: qrow() }))
  expect(withFirst.headline).toBe(without.headline)
  expect(withFirst.deck).toBe(without.deck)
  for (const lane of ['people', 'shape'] as const) {
    expect(withFirst.items.find((i) => i.lane === lane)).toEqual(without.items.find((i) => i.lane === lane))
  }
  expect(queueAction(withFirst).label).toBe(queueAction(without).label)
  expect(queueAction(withFirst).to).toBe(queueItemPath(qrow()))
})

/* #76: a student who has never been active (last_activity_at null, the roster's
   "Last seen: never") was counted neither as quiet nor as behind, so Today said
   "Everyone has touched their application" and counted them "moving without
   you". The fixture is the report's: Ben accepted the invite and did nothing. */
const ben = () => row({
  workspace_id: 'ben', student_id: 'u-ben', student_name: 'Ben Okafor',
  schools_total: 0, essays_total: 0, essays_not_started: 0, essays_drafting: 0, essays_in_review: 0,
  last_activity_at: null,
})
const active = (id: string, name: string) => row({ workspace_id: id, student_id: `u-${id}`, student_name: name })
const never = (id: string, name: string) => row({ ...ben(), workspace_id: id, student_id: `u-${id}`, student_name: name })
const quietItem = (b: ReturnType<typeof composeCounselorBrief>) => b.items.find((i) => i.eyebrow === 'The quiet')!

test('#76 the quiet item names a never-active student instead of claiming everyone is active', () => {
  const b = composeCounselorBrief(cbase({ rows: [active('a', 'Ana Ruiz'), ben(), active('c', 'Cal Ng')] }))
  const q = quietItem(b)
  expect(q.done).not.toBe(true)
  expect(q.body.join('')).toBe(COUNSELOR_QUIET.notStarted('Ben', 1))
  expect(q.action).toEqual({ label: 'See the roster', to: '/app/students' })
})

test('#76 never-active names follow the quiet pattern: two names, then "and N others"', () => {
  const two = composeCounselorBrief(cbase({ rows: [active('a', 'Ana Ruiz'), ben(), never('d', 'Dee Park')] }))
  expect(quietItem(two).body.join('')).toBe(COUNSELOR_QUIET.notStarted(andList(['Ben', 'Dee']), 2))
  const four = composeCounselorBrief(cbase({
    rows: [ben(), never('d', 'Dee Park'), never('e', 'Eli Moss'), never('f', 'Fay Lin')],
  }))
  expect(quietItem(four).body.join('')).toBe(COUNSELOR_QUIET.notStarted(namesAndOthers(['Ben', 'Dee'], 4), 4))
})

test('#76 invariant: "everyone has touched" never appears while a row has no activity', () => {
  const variants = [
    [ben()],
    [ben(), active('a', 'Ana Ruiz')],
    [urgent('u', 'Uma Lee'), ben(), active('c', 'Cal Ng')],
    [never('x', 'Xi Wu'), urgent('u', 'Uma Lee')],
    [row({ ...urgent('u', 'Uma Lee'), last_activity_at: null })],
  ]
  for (const rows of variants) {
    for (const queueLength of [0, 3]) {
      const b = composeCounselorBrief(cbase({ rows, queueLength }))
      const all = [b.headline, b.deck, ...b.items.map((i) => i.body.join(''))].join(' ')
      expect(all).not.toContain(COUNSELOR_QUIET.allTouched)
      expect(quietItem(b).done).not.toBe(true)
    }
  }
})

test('#76 the deck leaves never-active students out of "moving without you"', () => {
  // The report: one student behind, Ben never active, one active.
  const b = composeCounselorBrief(cbase({ rows: [urgent('u', 'Uma Lee'), ben(), active('c', 'Cal Ng')] }))
  expect(b.deck.endsWith(`${COUNSELOR_DECK.queueClear}, and ${COUNSELOR_DECK.othersMoving(1)}.`)).toBe(true)
  // Only Ben besides the lead: no "other N students" clause at all (#45 rule).
  const solo = composeCounselorBrief(cbase({ rows: [urgent('u', 'Uma Lee'), ben()], queueLength: 2 }))
  badDeck(solo.deck)
  expect(solo.deck.endsWith(`${COUNSELOR_DECK.queueSits(2)}.`)).toBe(true)
})

test('#76 a caseload where everyone was active within 14 days keeps the done item and the deck', () => {
  const b = composeCounselorBrief(cbase({ rows: [active('a', 'Ana Ruiz'), active('c', 'Cal Ng')] }))
  const q = quietItem(b)
  expect(q.done).toBe(true)
  expect(q.body).toEqual([COUNSELOR_QUIET.allTouched])
  const d = composeCounselorBrief(cbase({ rows: [urgent('u', 'Uma Lee'), active('a', 'Ana Ruiz'), active('c', 'Cal Ng')] }))
  expect(d.deck.endsWith(`${COUNSELOR_DECK.queueClear}, and ${COUNSELOR_DECK.othersMoving(2)}.`)).toBe(true)
})

/* ---------------- season line follows the class year (#97) ---------------- */

const DEC17 = new Date('2026-12-17T18:00:00')
const [COMMON_APP, EARLY, REGULAR] = SEASON_MARKERS.map((m) => m.label)
const season = (now: Date, gradYear: number | null) =>
  composeBrief(base({ schools: [school({ round_date: null })], now, gradYear })).season

test('a junior is not counted down to the seniors’ deadlines (#97)', () => {
  const s = season(DEC17, 2028)
  expect(s).not.toContain(REGULAR)
  expect(s).not.toContain(EARLY)
  expect(s.startsWith(COMMON_APP)).toBe(true)
})

test('a senior and a student with no class year see the coming cycle, unchanged (#97)', () => {
  expect(season(DEC17, 2027)).toBe(`${REGULAR} in ${plural(15, 'day')}`)
  for (const now of [DEC17, new Date('2027-02-01T09:00:00'), new Date('2026-07-04T09:00:00')]) {
    expect(season(now, null)).toBe(seasonMarker(now, null))
  }
})

test('no class year ever sees a marker outside its own cycle, or one over a year away (#97)', () => {
  expect(season(new Date('2027-02-01T09:00:00'), 2027)).toBe('')
  expect(season(DEC17, 2029)).toBe('')
  expect(season(DEC17, 2030)).toBe('')
  const iso = (y: number, m: number, d: number) =>
    `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  for (let t = new Date('2025-06-01T12:00:00'); t < new Date('2029-06-01'); t = new Date(t.getTime() + 5 * 86_400_000)) {
    for (let g = 2025; g <= 2031; g++) {
      const s = season(t, g)
      if (!s) continue
      const m = SEASON_MARKERS.find((x) => s.startsWith(x.label))!
      expect(m, s).toBeTruthy()
      const own = m.month === 1 ? g : g - 1
      const days = daysBetween(t, iso(own, m.month, m.day))
      expect(days, `${s} on ${t.toDateString()} for ${g}`).toBeGreaterThanOrEqual(0)
      expect(days, `${s} on ${t.toDateString()} for ${g}`).toBeLessThanOrEqual(365)
    }
  }
})

test('an empty season line leaves no empty season span (#97)', () => {
  const brief = composeBrief(base({ schools: [school({ round_date: null })], now: DEC17, gradYear: 2030 }))
  expect(brief.season).toBe('')
  // Playwright compiles JSX into its own element objects, so walk the tree
  // rather than render it. Only a truthy season may produce the span.
  type El = { props?: { className?: string; children?: unknown } }
  const spans = (node: unknown): number => Array.isArray(node)
    ? node.reduce((n: number, c) => n + spans(c), 0)
    : node && typeof node === 'object'
      ? ((node as El).props?.className === 'season' ? 1 : 0) + spans((node as El).props?.children)
      : 0
  expect(spans(Dateline({ brief }))).toBe(0)
  expect(spans(Dateline({ brief: { ...brief, season: 'x' } }))).toBe(1)
})

test('dated rounds still drive the wave line, whatever the class year (#97)', () => {
  const dated = base({ schools: [school({ round_date: '2027-01-01', round: 'rd' })], now: DEC17 })
  const without = composeBrief(dated).season
  expect(composeBrief({ ...dated, gradYear: 2028 }).season).toBe(without)
  expect(composeBrief({ ...dated, gradYear: 2030 }).season).toBe(without)
  expect(without).not.toBe(seasonMarker(DEC17, null))
})

/* #109: three grammar faults on the counselor's Today. The headline lowercased
   the deadline title ("university of texas at austin deadline"), the deck said
   "the other one student", and The quiet joined names with two "and"s. */
const dueSoon = (id: string, name: string, title: string) => row({
  ...urgent(id, name), next_deadline: '2026-10-16', next_deadline_title: title,
})

test('#109 the headline keeps the deadline title as written; "the" only before school rounds', () => {
  for (const title of ['University of Texas at Austin deadline', 'NYU deadline', 'MIT deadline']) {
    const b = composeCounselorBrief(cbase({ rows: [dueSoon('t', 'Cara Nguyen', title)] }))
    expect(b.headline).toContain(` — the ${title} is `)
    expect(b.headline).not.toContain(title.toLowerCase())
    expect(b.headline).toContain(spell(3))
  }
  const task = composeCounselorBrief(cbase({ rows: [dueSoon('t', 'Cara Nguyen', 'Submit FAFSA')] }))
  expect(task.headline).toContain(' — Submit FAFSA is ')
  expect(task.headline).not.toMatch(/\bthe Submit FAFSA\b/)
  expect(task.headline).not.toContain('submit fafsa')
})

test('#109 the deck counts one calm student without "one"', () => {
  expect(COUNSELOR_DECK.othersMoving(1)).not.toMatch(/\bone\b/)
  expect(COUNSELOR_DECK.othersMoving(1)).toMatch(/\bstudent is\b/)
  expect(COUNSELOR_DECK.othersMoving(2)).toContain(`${plural(2, 'student')} are`)
  const b = composeCounselorBrief(cbase({ rows: [urgent('u', 'Uma Lee'), active('c', 'Cal Ng')] }))
  expect(b.deck.endsWith(`${COUNSELOR_DECK.queueClear}, and ${COUNSELOR_DECK.othersMoving(1)}.`)).toBe(true)
  expect(b.deck).not.toMatch(/\bother one\b/)
})

test('#109 The quiet joins one name list with a single "and", in both branches', () => {
  const names = ['Ana', 'Cara', 'Eli', 'Fay']
  const quietRow = (id: string, n: string) => row({ ...active(id, `${n} Z`), last_activity_at: '2026-09-01T09:00:00Z' })
  const neverRow = (id: string, n: string) => never(id, `${n} Z`)
  for (const make of [quietRow, neverRow]) {
    for (let n = 1; n <= 4; n++) {
      const rows = names.slice(0, n).map((nm, i) => make(`q${i}`, nm))
      const body = quietItem(composeCounselorBrief(cbase({ rows }))).body.join('')
      expect(body.match(/\band\b/g)?.length ?? 0).toBe(n === 1 ? 0 : 1)
      if (n === 1) expect(body.startsWith('Ana ')).toBe(true)
      if (n === 2) expect(body.startsWith(`${andList(['Ana', 'Cara'])} `)).toBe(true)
      if (n > 2) expect(body.startsWith(`Ana, Cara and ${plural(n - 2, 'other')} `)).toBe(true)
      expect(body).toMatch(n === 1 ? /\bhas(n't)? /: /\bhave(n't)? /)
    }
  }
})

/* #242: a student quiet for 14+ days is named by The quiet lane, so the deck
   can't also count them "moving without you". */
const daysAgo = (days: number) => new Date(cbase().now.getTime() - days * 86_400_000).toISOString()
const seenDaysAgo = (id: string, name: string, days: number) =>
  row({ ...active(id, name), last_activity_at: daysAgo(days) })

test('#242 one behind, one quiet: the deck ends on the queue sentence', () => {
  const b = composeCounselorBrief(cbase({ rows: [urgent('b', 'Ben Okafor'), seenDaysAgo('a', 'Ana Ruiz', 33)] }))
  expect(b.deck).toBe(`${COUNSELOR_DECK.nobodyElseBehind} ${COUNSELOR_DECK.queueClear}.`)
  badDeck(b.deck)
})

test('#242 a third, active student is the only one moving; the lane names only the quiet one', () => {
  const b = composeCounselorBrief(cbase({
    rows: [urgent('b', 'Ben Okafor'), seenDaysAgo('a', 'Ana Ruiz', 33), seenDaysAgo('c', 'Cal Ng', 2)],
  }))
  expect(b.deck.endsWith(`, and ${COUNSELOR_DECK.othersMoving(1)}.`)).toBe(true)
  const lane = quietItem(b).body.join('')
  expect(lane.startsWith('Ana has ')).toBe(true)
  expect(lane).not.toMatch(/Ben|Cal/)
})

test('#242 boundary: 13 days ago is moving, 14 days ago is quiet', () => {
  const at = (days: number) =>
    composeCounselorBrief(cbase({ rows: [urgent('b', 'Ben Okafor'), seenDaysAgo('a', 'Ana Ruiz', days)] }))
  expect(at(13).deck.endsWith(`, and ${COUNSELOR_DECK.othersMoving(1)}.`)).toBe(true)
  expect(quietItem(at(13)).done).toBe(true)
  expect(at(14).deck.endsWith(` ${COUNSELOR_DECK.queueClear}.`)).toBe(true)
  expect(quietItem(at(14)).body.join('').startsWith('Ana has ')).toBe(true)
})

test('#242 invariant: over mixed rosters, "moving" counts only active, not-behind, not-quiet students', () => {
  const many = (n: number, make: (i: number) => CaseloadRow) => Array.from({ length: n }, (_, i) => make(i))
  // Every mix of 0, 1 or 2 of each kind, always with one more student behind to lead.
  for (let mix = 0; mix < 3 ** 5; mix++) {
    const [behindQuiet, behindNever, quiet, neverSeen, moving] =
      [0, 1, 2, 3, 4].map((i) => Math.floor(mix / 3 ** i) % 3)
    const rows = [
      ...many(moving, (i) => seenDaysAgo(`m${i}`, `Moving${i} Z`, i ? 13 : 0)),
      ...many(quiet, (i) => seenDaysAgo(`q${i}`, `Quiet${i} Z`, i ? 60 : 14)),
      ...many(neverSeen, (i) => never(`n${i}`, `Never${i} Z`)),
      ...many(behindQuiet, (i) => row({ ...urgent(`bq${i}`, `BehindQuiet${i} Z`), last_activity_at: daysAgo(20) })),
      ...many(behindNever, (i) => row({ ...urgent(`bn${i}`, `BehindNever${i} Z`), last_activity_at: null })),
      urgent('lead', 'Lead Z'),
    ]
    for (const queueLength of [0, 2]) {
      const b = composeCounselorBrief(cbase({ rows, queueLength }))
      const where = JSON.stringify({ behindQuiet, behindNever, quiet, neverSeen, moving, queueLength })
      const others = behindQuiet + behindNever
      const nudge = others ? COUNSELOR_DECK.othersBehind(others) : COUNSELOR_DECK.nobodyElseBehind
      const queue = queueLength ? COUNSELOR_DECK.queueSits(queueLength) : COUNSELOR_DECK.queueClear
      const clause = moving ? `, and ${COUNSELOR_DECK.othersMoving(moving)}` : ''
      expect(b.deck, where).toBe(`${nudge} ${queue}${clause}.`)
      // The lane holds everyone quiet, behind or not, and nobody the deck calls moving.
      const inLane = quiet + behindQuiet
      const lane = quietItem(b).body.join('')
      expect(lane, where).not.toContain('Moving')
      if (inLane) expect(lane, where).toContain('gone quiet')
      if (inLane > 2) expect(lane, where).toContain(`and ${plural(inLane - 2, 'other')} `)
    }
  }
})

/* #112: the student's The list read "A and B and one other are still unsorted"
   with 3+ unsorted schools. It now uses the same namesAndOthers join as #109. */
test('#112 The list names unsorted schools with a single "and"', () => {
  const unsortedSchools = ['Tufts University', 'Boston College', 'Reed College', 'Bates College']
    .map((name, i) => school({ id: `u${i}`, name, category: null }))
  for (let n = 1; n <= 4; n++) {
    const picked = unsortedSchools.slice(0, n)
    const text = bodyText(shapeItem(composeBrief(base({ schools: [school({ id: 'sorted' }), ...picked] }))))
    const [names, tail] = text.split(/ (?=(?:is|are) still unsorted)/)
    const shown = picked.slice(0, 2).map((s) => shortName(s.name))
    expect(names).toBe(namesAndOthers(shown, n))
    expect(names.match(/\band\b/g)?.length ?? 0).toBe(n === 1 ? 0 : 1)
    if (n > 2) expect(names).toBe(`${shown[0]}, ${shown[1]} and ${plural(n - 2, 'other')}`)
    expect(tail).toBe(LIST_UNSORTED.body(n))
  }
})

/* ---------------- #135: Today calls essay comments "comments" ----------------
   "Notes" is a nav page and a section on the essay page, so Today's people lane
   and headline must not call the comments waiting on an essay "notes". The
   action opens the essay at its Feedback panel (#feedback). */

test('#135 the people lane and headline name comments with PEOPLE_COMMENTS, and link to #feedback', async () => {
  const { PEOPLE_COMMENTS } = await import('../src/lib/brief-copy')
  const { essayFeedbackPath } = await import('../src/lib/essay-links')
  for (const n of [1, 3]) {
    const b = composeBrief(base({
      essays: [essay({ id: 'e1' })],
      incomingComments: Array.from({ length: n }, () => ({ essayId: 'e1', author: 'Ms. Rivera', body: 'x', at: '' })),
    }))
    const people = b.items.find((i) => i.lane === 'people')!
    expect(people.body.join('').startsWith(PEOPLE_COMMENTS.left('Ms. Rivera', n))).toBe(true)
    expect(people.action?.label).toBe(PEOPLE_COMMENTS.action)
    expect(people.action?.to).toBe(essayFeedbackPath('e1'))
    expect(people.action?.to).toBe('/app/essays/e1#feedback')
    expect(b.headline.endsWith(PEOPLE_COMMENTS.waiting(n))).toBe(true)
    const text = `${b.headline} ${b.deck} ${b.items.map((i) => `${i.body.join('')} ${i.action?.label ?? ''}`).join(' ')}`
    expect(text).not.toMatch(/\bnotes?\b/i)
  }
})

test('#135 the all-clear deck does not call comments "notes"', () => {
  expect(ALL_CLEAR.deck).not.toMatch(/\bnotes?\b/i)
})

test('#135 PEOPLE_COMMENTS words: feedback (#136), never note(s)', async () => {
  const { PEOPLE_COMMENTS } = await import('../src/lib/brief-copy')
  for (const s of [PEOPLE_COMMENTS.left('A', 1), PEOPLE_COMMENTS.left('A', 2), PEOPLE_COMMENTS.action,
    PEOPLE_COMMENTS.waiting(1), PEOPLE_COMMENTS.waiting(4)]) {
    expect(s).toMatch(/\bfeedback\b/i)
    expect(s).not.toMatch(/\bnotes?\b/i)
  }
})

test('#135 new comment and suggestion notifications link to the Feedback panel', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../src/lib/essays.ts', import.meta.url), 'utf8')
  expect(src).toMatch(/link: essayFeedbackPath\(opts\.essay\.id\)/)
  expect(src).not.toMatch(/link: `\/app\/essays\/\$\{opts\.essay\.id\}`/)
})

/* ---------------- #145: "deadline soon" on the counselor's Today ----------------
   On main 04fd3f8 the deck said "nothing on the roster has slipped its date" and
   added "Take the win" while a student sat 13 days from Jan 1 with nothing
   started, and the roster lane counted no-list and quiet students "before those
   dates arrive". One predicate, deadlineSoon(), now drives triage, deck and lane. */

const DEC19 = new Date('2026-12-19T18:00:00')
const plusDays = (n: number) => {
  const t = new Date(DEC19)
  t.setDate(t.getDate() + n)
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}
/** Three schools, nothing started, active yesterday: Jamal in the pitch. */
const unstarted = (id: string, name: string, due: string | null) => row({
  workspace_id: id, student_id: `u-${id}`, student_name: name, schools_total: 3,
  essays_total: 0, essays_not_started: 0, essays_drafting: 0, essays_in_review: 0, essays_final: 0,
  next_deadline: due, next_deadline_title: due ? 'Northeastern University' : null,
  last_activity_at: '2026-12-18T09:00:00Z',
})
/** Every essay final, no requirements: nothing open. */
const finished = (id: string, name: string, due: string | null) => row({
  workspace_id: id, student_id: `u-${id}`, student_name: name,
  essays_total: 4, essays_not_started: 0, essays_drafting: 0, essays_in_review: 0, essays_final: 4,
  next_deadline: due, next_deadline_title: due ? 'Rice University' : null,
  last_activity_at: '2026-12-18T09:00:00Z',
})
const quietRow = (id: string, name: string) => ({ ...finished(id, name, null), last_activity_at: '2026-11-20T09:00:00Z' })
const noList = (id: string, name: string) => row({
  workspace_id: id, student_id: `u-${id}`, student_name: name, schools_total: 0,
  essays_total: 0, essays_not_started: 0, essays_drafting: 0, essays_in_review: 0, essays_final: 0,
  last_activity_at: '2026-12-18T09:00:00Z',
})
const dec19 = (rows: CaseloadRow[], over: Partial<CounselorBriefInput> = {}) =>
  composeCounselorBrief(cbase({ rows, now: DEC19, ...over }))
const rosterLane = (b: ReturnType<typeof composeCounselorBrief>) => {
  const i = b.items.find((x) => x.lane === 'people')!
  expect(i.eyebrow).toBe('The roster')
  return i.body.join('')
}

test('#145 deadlineSoon: 8 to 21 days out with open work, and only then', () => {
  // Hard-coded seeds, so the edges don't come from the helper under test.
  expect(plusDays(13)).toBe('2027-01-01')
  expect(deadlineSoon(unstarted('a', 'A A', plusDays(7)), DEC19)).toBe(false)
  expect(deadlineSoon(unstarted('a', 'A A', plusDays(8)), DEC19)).toBe(true)
  expect(deadlineSoon(unstarted('a', 'A A', plusDays(13)), DEC19)).toBe(true)
  expect(deadlineSoon(unstarted('a', 'A A', plusDays(21)), DEC19)).toBe(true)
  expect(deadlineSoon(unstarted('a', 'A A', plusDays(22)), DEC19)).toBe(false)
  expect(deadlineSoon(unstarted('a', 'A A', null), DEC19)).toBe(false)
  expect(deadlineSoon(finished('a', 'A A', plusDays(13)), DEC19)).toBe(false)
  // Open requirements count as open work, as in triageFor().
  expect(deadlineSoon({ ...finished('a', 'A A', plusDays(13)), reqs_total: 2, reqs_done: 1 }, DEC19)).toBe(true)
})

test("#145 triageFor's 'watch' deadline branch is exactly deadlineSoon", () => {
  for (let d = -2; d <= 30; d++) {
    for (const r of [unstarted('a', 'A A', plusDays(d)), finished('a', 'A A', plusDays(d))]) {
      const t = triageFor(r, DEC19)
      const watchedForDate = t.level === 'watch' && t.reasons.some((x) => /^deadline in \d+d$/.test(x))
      expect(watchedForDate, `d=${d} essays_final=${r.essays_final}`).toBe(deadlineSoon(r, DEC19))
    }
  }
})

test('#145 (a) one student 13d out with nothing started: no win, the deck and lane count one', () => {
  const b = dec19([unstarted('j', 'Jamal Carter', plusDays(13))])
  expect(b.items.find((i) => i.lane === 'people')!.eyebrow).toBe('The roster') // not urgent: no lead
  expect(b.deck).toBe(COUNSELOR_DECK.deadlineSoon(1))
  expect(b.deck).not.toContain('Take the win')
  expect(b.deck.toLowerCase()).not.toContain('slipped its date')
  expect(rosterLane(b)).toBe(`${COUNSELOR_ROSTER.clear} ${COUNSELOR_ROSTER.soon(1)}`)
})

test('#145 the pitch roster: two soon, one no-list, one quiet — counts only the dated two', () => {
  const b = dec19([
    unstarted('j', 'Jamal Carter', plusDays(13)),
    { ...unstarted('p', 'Priya Shah', plusDays(16)), essays_total: 2, essays_final: 1 },
    noList('s', 'Sam Lee'),
    quietRow('q', 'Quinn Park'),
  ])
  expect(b.deck).toBe(COUNSELOR_DECK.deadlineSoon(2))
  expect(rosterLane(b)).toBe(`${COUNSELOR_ROSTER.clear} ${COUNSELOR_ROSTER.soon(2)} ${COUNSELOR_ROSTER.noList(1)}`)
  // Even on a day the flourish is otherwise allowed, never "Take the win".
  expect(`${b.headline} ${b.deck}`).not.toContain('Take the win')
})

test('#145 (b) only a quiet and a no-list student: flourish rules as before, nothing dated in the lane', () => {
  const rows = [quietRow('q', 'Quinn Park'), noList('s', 'Sam Lee')]
  const b = dec19(rows)
  expect(b.deck).toContain('Take the win, Marcus.')
  expect(b.deck).not.toContain(COUNSELOR_DECK.deadlineSoon(1))
  expect(dec19(rows, { lastFlourishOn: todayKey(DEC19) }).deck).not.toContain('Take the win')
  const lane = rosterLane(b)
  expect(lane).toBe(`${COUNSELOR_ROSTER.clear} ${COUNSELOR_ROSTER.noList(1)}`)
  for (const n of [1, 2]) expect(lane).not.toContain(COUNSELOR_ROSTER.soon(n))
  expect(lane.toLowerCase()).not.toContain('those dates')
})

test('#145 (c) one student 13d out with no open work: the brief reads as on main', () => {
  const b = dec19([finished('r', 'Rosa Diaz', plusDays(13))])
  // Pinned to main's words on purpose: done 5(c) is "identical to main".
  expect(b.headline).toBe('One student, nothing past due on your desk.')
  expect(b.deck).toBe('The queue is empty and nothing on the roster has slipped its date. Take the win, Marcus.')
  expect(rosterLane(b)).toBe(COUNSELOR_ROSTER.allClear)
})

test('#145 invariant: the lane and deck count exactly the deadlineSoon students, on every roster', () => {
  const pool = [
    unstarted('a', 'A A', plusDays(9)), unstarted('b', 'B B', plusDays(21)), unstarted('c', 'C C', plusDays(22)),
    finished('d', 'D D', plusDays(12)), noList('e', 'E E'), quietRow('f', 'F F'), unstarted('g', 'G G', null),
  ]
  for (let mask = 1; mask < 1 << pool.length; mask++) {
    const rows = pool.filter((_, k) => mask & (1 << k))
    const b = dec19(rows)
    const soon = rows.filter((r) => deadlineSoon(r, DEC19)).length
    const lane = rosterLane(b)
    for (let n = 1; n <= pool.length; n++) {
      expect(lane.includes(COUNSELOR_ROSTER.soon(n)), `mask=${mask} n=${n}`).toBe(n === soon)
    }
    if (soon > 0) {
      expect(b.deck).toBe(COUNSELOR_DECK.deadlineSoon(soon))
    } else {
      for (let n = 1; n <= pool.length; n++) expect(b.deck).not.toContain(COUNSELOR_DECK.deadlineSoon(n))
    }
  }
})

test('#145 brief.ts has no inline 21-day test of its own', async () => {
  const { readFileSync } = await import('node:fs')
  const whole = readFileSync(new URL('../src/lib/brief.ts', import.meta.url), 'utf8')
  // The counselor edition only: the student brief's relDay() wording is not triage.
  const src = whole.slice(whole.indexOf('export function composeCounselorBrief'), whole.indexOf('function messageAlt'))
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
  expect(src.length).toBeGreaterThan(1000)
  expect(src.match(/[<>]=?\s*2[12]\b/g)).toBeNull()
  expect(src.match(/deadlineSoon\(/g)?.length ?? 0).toBeGreaterThanOrEqual(1)
})

/* ---------------- #151: the feedback deck agrees with the count ----------------
   On main ba08c29 the headline said "One piece of feedback waiting." and the deck
   under it said "Answer them tonight…". The deck is PEOPLE_COMMENTS.deck(n, others). */

test('#151 the feedback deck says "it" for one piece and "them" for several', async () => {
  const { PEOPLE_COMMENTS } = await import('../src/lib/brief-copy')
  const comments = (n: number) => Array.from({ length: n }, () => ({ essayId: 'e1', author: 'Daniel Ortiz', body: 'x', at: '' }))
  for (const n of [1, 2]) {
    // An unsorted school keeps a second lane live, so the deck takes its "others" branch.
    const b = composeBrief(base({
      schools: [school({ category: null })],
      essays: [essay({ id: 'e1' })],
      incomingComments: comments(n),
    }))
    const others = b.items.filter((i) => !i.done).length - 1
    expect(others).toBeGreaterThan(0)
    expect(b.headline.endsWith(PEOPLE_COMMENTS.waiting(n))).toBe(true)
    expect(b.deck).toBe(PEOPLE_COMMENTS.deck(n, others))
    if (n === 1) {
      expect(b.deck).not.toMatch(/\bthem\b/i)
      expect(b.deck).toMatch(/\bit\b/i)
    } else {
      expect(b.deck).toMatch(/\bthem\b/i)
      expect(b.deck).not.toMatch(/\bit\b/i)
    }
  }
})

test('#151 the deck keeps its count agreement and its quiet branch', async () => {
  const { PEOPLE_COMMENTS } = await import('../src/lib/brief-copy')
  for (const n of [1, 2]) {
    expect(PEOPLE_COMMENTS.deck(n, 1)).toMatch(/\bOne other thing is\b/)
    expect(PEOPLE_COMMENTS.deck(n, 2)).toMatch(/\bTwo other things are\b/)
    expect(PEOPLE_COMMENTS.deck(n, 0)).toBe(PEOPLE_COMMENTS.deck(n + 1, 0))
    expect(PEOPLE_COMMENTS.deck(n, 0)).not.toMatch(/\b(it|them)\b/i)
  }
  // Only one live item (the feedback itself): the quiet deck.
  const b = composeBrief(base({
    essays: [essay({ id: 'e1' })],
    incomingComments: [{ essayId: 'e1', author: 'Daniel Ortiz', body: 'x', at: '' }],
  }))
  const live = b.items.filter((i) => !i.done).length
  if (live === 1) expect(b.deck).toBe(PEOPLE_COMMENTS.deck(1, 0))
  else expect(b.deck).toBe(PEOPLE_COMMENTS.deck(1, live - 1))
})

test('#151 brief.ts takes the feedback deck from PEOPLE_COMMENTS.deck, not a literal', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../src/lib/brief.ts', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  expect(src).toMatch(/deck = PEOPLE_COMMENTS\.deck\(total, liveItems - 1\)/)
  expect(src).not.toMatch(/Answer (them|it) tonight/)
})

/* ---------------- #166 the lone open piece and a near deadline ---------------- */

const NOW_166 = new Date('2026-12-20T18:00:00')
const isoDaysOut = (d: number): string => {
  const t = new Date(NOW_166.getFullYear(), NOW_166.getMonth(), NOW_166.getDate() + d, 12)
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}
const labelOf = (iso: string): string =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })
const laneText = (b: ReturnType<typeof composeBrief>): string => {
  const work = b.items.find((i) => i.lane === 'work')
  expect(work, 'there is a work lane').toBeTruthy()
  return work!.body.map((s) => (typeof s === 'string' ? s : s.text)).join('')
}
// Enough user ids to land on every TURNS.noHurry variant (checked below).
const SEEDS_166 = Array.from({ length: 24 }, (_, i) => `u166-${i}`)
const LONE_166 = {
  personal: essay({ id: 'ps', title: 'Personal statement', kind: 'personal', list_school_id: null, word_limit: 650, status: 'drafting' as Essay['status'], content: Array(53).fill('word').join(' ') }),
  other: essay({ id: 'sc', title: 'Rotary scholarship', kind: 'scholarship', list_school_id: null, word_limit: 500, status: 'drafting' as Essay['status'], content: 'a few words here' }),
}
const brief166 = (piece: Essay, schools: ListSchool[], userId: string) =>
  composeBrief(base({ now: NOW_166, userId, essays: [piece], schools }))

test('#166 seeds: the user ids cover every TURNS.noHurry variant', () => {
  const today = todayKey(NOW_166)
  const hit = new Set(SEEDS_166.map((u) => pick(TURNS.noHurry, `${u}:${today}:writing`)))
  expect(hit.size).toBe(TURNS.noHurry.length)
})

test('#166 the BU case: one personal statement, RD 15 days out, names January 4 and never says no hurry', () => {
  const iso = isoDaysOut(15)
  expect(iso).toBe('2027-01-04')
  expect(daysBetween(NOW_166, iso)).toBe(15)
  for (const u of SEEDS_166) {
    const text = laneText(brief166(LONE_166.personal, [school({ name: 'Boston University', round: 'rd', round_date: iso })], u))
    for (const p of TURNS.noHurry) expect(text.toLowerCase()).not.toContain(p.toLowerCase())
    expect(text).toContain(WRITING_NEAR_WAVE.near(labelOf(iso)))
    expect(text).toContain('January 4')
  }
})

test('#166 invariant: no lone open piece is told "no hurry" while a wave is 0..NEAR_WAVE_DAYS out', () => {
  expect(NEAR_WAVE_DAYS).toBe(30)
  for (const piece of [LONE_166.personal, LONE_166.other]) {
    for (let d = 0; d <= NEAR_WAVE_DAYS; d++) {
      const iso = isoDaysOut(d)
      expect(daysBetween(NOW_166, iso)).toBe(d)
      // A later wave on the list must not hide the near one.
      const schools = [school({ id: 'far', round_date: isoDaysOut(90) }), school({ id: 'near', round_date: iso })]
      for (const u of SEEDS_166) {
        const text = laneText(brief166(piece, schools, u))
        for (const p of TURNS.noHurry) expect(text.toLowerCase(), `${piece.kind} d=${d} ${u}`).not.toContain(p.toLowerCase())
        if (d === 0) {
          expect(text).toContain(WRITING_NEAR_WAVE.dueToday)
          expect(text).not.toContain(labelOf(iso))
          expect(text).not.toMatch(/\bbefore\b/)
        } else {
          expect(text).toContain(WRITING_NEAR_WAVE.near(labelOf(iso)))
        }
      }
    }
  }
})

test('#166 a far wave (31+ days) or no future date keeps the no-hurry line', () => {
  const today = todayKey(NOW_166)
  const cases: Array<[string, ListSchool[]]> = [
    ['31 days', [school({ round_date: isoDaysOut(31) })]],
    ['90 days', [school({ round_date: isoDaysOut(90) })]],
    ['past date only', [school({ round_date: isoDaysOut(-3) })]],
    ['no date', [school({ round_date: null })]],
    ['no schools', []],
  ]
  for (const piece of [LONE_166.personal, LONE_166.other]) {
    for (const [name, schools] of cases) {
      for (const u of SEEDS_166) {
        const text = laneText(brief166(piece, schools, u))
        const want = cap(pick(TURNS.noHurry, `${u}:${today}:writing`))
        expect(text, `${piece.kind} ${name} ${u}`).toMatch(new RegExp(`${want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.$`))
        expect(text).not.toContain(WRITING_NEAR_WAVE.dueToday)
        expect(text).not.toContain('Your next deadline')
      }
    }
  }
  // Hard-coded seed check, so "want" isn't only the helper under test.
  expect(TURNS.noHurry).toContain('no hurry')
})

test('#166 the multi-piece branch is unchanged: still "Pick … for tonight", no near-wave line', () => {
  const two = [LONE_166.personal, { ...LONE_166.other, id: 'sc2' }]
  for (const d of [0, 15, 31]) {
    const text = laneText(composeBrief(base({ now: NOW_166, essays: two, schools: [school({ round_date: isoDaysOut(d) })] })))
    expect(text).toMatch(/Pick (one|\w+ or so) for tonight\.$/)
    expect(text).not.toContain(WRITING_NEAR_WAVE.dueToday)
    expect(text).not.toContain('Your next deadline')
  }
})

/* #165: a senior who has applied everywhere (or committed) was told four schools
   "still need sorting" and to "Sort the list". A school needs sorting only while
   it has no category AND is still 'considering' or 'applying', AND nothing in the
   workspace is committed. With nothing to sort and nothing categorised, Today must
   not claim the list is sorted either. */
test.describe('#165 sorting advice only while still choosing', () => {
  const SORT_TALK = /unsorted|sorting|Sort the list/
  const deckAndItems = (b: ReturnType<typeof composeBrief>) =>
    [b.headline, b.deck, ...b.items.flatMap((i) => [bodyText(i), i.action?.label ?? '', i.alt?.label ?? ''])].join(' | ')
  const maya = [
    school({ id: 'ne', name: 'Northeastern University', category: null, app_status: 'submitted', round: 'ea', round_date: '2026-11-01' }),
    school({ id: 'um', name: 'University of Michigan', category: null, app_status: 'submitted', round: 'ea', round_date: '2026-11-01', position: 1 }),
    school({ id: 'ucd', name: 'University of California, Davis', category: null, app_status: 'submitted', round: 'rd', round_date: '2026-11-30', position: 2 }),
    school({ id: 'bu', name: 'Boston University', category: null, app_status: 'applying', round: 'rd', round_date: '2027-01-04', position: 3 }),
  ]
  const allIn = [
    school({ id: 'a', name: 'Northeastern University', category: null, app_status: 'submitted' }),
    school({ id: 'b', name: 'University of Michigan', category: null, app_status: 'decided', position: 1 }),
    school({ id: 'c', name: 'Boston College', category: null, app_status: 'submitted', position: 2 }),
    school({ id: 'd', name: 'Reed College', category: null, app_status: 'decided', position: 3 }),
  ]

  test('done 1: four uncategorised schools, all submitted or decided: no sorting talk anywhere', () => {
    // Seed check: the fixture really is uncategorised and past applying.
    expect(allIn.every((s) => s.category === null && ['submitted', 'decided'].includes(s.app_status))).toBe(true)
    const text = deckAndItems(composeBrief(base({ schools: allIn, dated: [] })))
    expect(text).not.toMatch(SORT_TALK)
  })

  test('done 2: Maya committed: no shape-lane sort nudge, no "Sort the list", deck does not ask to sort', () => {
    const b = composeBrief(base({ schools: maya, dated: [], committed: true }))
    const shape = b.items.find((i) => i.lane === 'shape')
    if (shape) {
      expect(bodyText(shape)).not.toMatch(/unsorted/)
      expect(shape.action?.label).not.toBe('Sort the list')
    }
    expect(deckAndItems(b)).not.toMatch(SORT_TALK)
  })

  test('done 2: the same list without the commitment names only BU as unsorted', () => {
    const b = composeBrief(base({ schools: maya, dated: [] }))
    const text = bodyText(shapeItem(b))
    // Only BU (shortName: "Boston") is named, and the count is one, not four.
    expect(text).toBe(`${shortName('Boston University')} ${LIST_UNSORTED.body(1)}`)
    for (const other of ['Northeastern', 'Michigan', 'Davis', 'others']) expect(text).not.toContain(other)
    expect(shapeItem(b).action?.label).toBe('Sort the list')
    expect(b.deck).toBe(LIST_UNSORTED.deck(1))
    expect(listBalance(maya).toSort).toBe(1)
    expect(listBalance(maya, true).toSort).toBe(0)
  })

  test('done 3: nothing to sort and nothing categorised: never "sorted", deck is ALL_CLEAR.deckNoList', () => {
    for (const [label, over] of [
      ['all past applying', { schools: allIn }],
      ['committed', { schools: maya, committed: true }],
    ] as const) {
      const b = composeBrief(base({ ...over, dated: datedFrom(over.schools).map((d) => ({ ...d, done: true })), othersInWorkspace: 1 }))
      expect(b.items.some((i) => i.lane === 'shape'), label).toBe(false)
      expect(deckAndItems(b), label).not.toMatch(/\bsorted\b/)
      expect(b.deck, label).toBe(ALL_CLEAR.deckNoList)
      expect(ALL_CLEAR.deckNoList).not.toMatch(/sorted|list/)
    }
  })

  test('done 3: a list that really is sorted keeps ALL_CLEAR.deck and its done lane', () => {
    const sorted = [school({ id: 'x', app_status: 'submitted' }), school({ id: 'y', category: 'safety', app_status: 'submitted', position: 1 })]
    const b = composeBrief(base({ schools: sorted, dated: datedFrom(sorted), othersInWorkspace: 1 }))
    expect(b.deck).toBe(ALL_CLEAR.deck)
    expect(shapeItem(b).done).toBe(true)
  })

  test('done 3: a mix of categorised and uncategorised-past-applying schools does not claim "all sorted"', () => {
    const mix = [school({ id: 'x' }), school({ id: 'y', category: null, app_status: 'submitted', position: 1 })]
    const b = composeBrief(base({ schools: mix, dated: [], othersInWorkspace: 1 }))
    expect(deckAndItems(b)).not.toMatch(/\bsorted\b|unsorted|Sort the list/)
  })

  test('done 3: every open-desk headline and deck stays off "sorted" when the list is not categorised', () => {
    const upcoming = { ...roundItem(school({ id: 'bu', round_date: '2027-01-04' })), done: false }
    const states: Array<[string, Partial<BriefInput>, { headline: string; deck: string }]> = [
      ['asks', { incomingAsks: 2, dated: [upcoming] }, OPEN_DESK_NO_LIST.asks],
      ['undated', { dated: [] }, OPEN_DESK_NO_LIST.undated],
      ['nudge', { outgoingAsks: [{ essayId: 'e1', of: 'Ms. Rivera', days: 6 }], dated: [upcoming] }, OPEN_DESK_NO_LIST.nudge],
      ['solo', { othersInWorkspace: 0, dated: [upcoming] }, OPEN_DESK_NO_LIST.solo],
      // 'other' is the fallback no known input reaches (no existing spec does either);
      // its no-list line is covered by the constant scan below.
    ]
    for (const [label, over, want] of states) {
      const b = composeBrief(base({ schools: allIn, ...over }))
      expect({ h: b.headline, d: b.deck }, label).toEqual({ h: want.headline, d: want.deck })
      expect(deckAndItems(b), label).not.toMatch(/\bsorted\b/)
      // The same state with a categorised list keeps the OPEN_DESK line.
      const sorted = composeBrief(base({ schools: allIn.map((s) => ({ ...s, category: 'target' as const })), ...over }))
      expect(sorted.headline, label).toBe(OPEN_DESK[label as keyof typeof OPEN_DESK].headline)
    }
    for (const v of Object.values(OPEN_DESK_NO_LIST)) expect(`${v.headline} ${v.deck}`).not.toMatch(/sorted/)
  })

  test('done 4: desk fact reads "4 listed" with no unsorted / all sorted tail', () => {
    expect(listDeskFact(allIn, false)).toBe('4 listed')
    expect(listDeskFact(maya, true)).toBe('4 listed')
    expect(listDeskFact(maya, false)).toBe('4 listed · 1 unsorted')
    const choosing = [
      school({ id: 'p', category: null, app_status: 'considering' }),
      school({ id: 'q', category: null, app_status: 'considering', position: 1 }),
    ]
    expect(listDeskFact(choosing, false)).toBe('2 listed · 2 unsorted')
    expect(listDeskFact([school()], false)).toBe('1 listed · all sorted')
    expect(listDeskFact([], false)).toBeNull()
  })

  test('the shared predicate: category empty AND considering/applying AND no commitment', () => {
    expect(needsSorting(school({ category: null, app_status: 'considering' }), false)).toBe(true)
    expect(needsSorting(school({ category: null, app_status: 'applying' }), false)).toBe(true)
    expect(needsSorting(school({ category: null, app_status: 'submitted' }), false)).toBe(false)
    expect(needsSorting(school({ category: null, app_status: 'decided' }), false)).toBe(false)
    expect(needsSorting(school({ category: null, app_status: 'applying' }), true)).toBe(false)
    expect(needsSorting(school({ category: 'reach', app_status: 'applying' }), false)).toBe(false)
  })

  test('Today wiring: StudentDashboard reads committed from its decisions fetch and passes it through', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../src/app/dash/StudentDashboard.tsx', import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    expect(src).toMatch(/from\('decisions'\)\.select\('outcome, committed, list_school_id'\)/)
    expect(src).toMatch(/committed,?\s/)
    expect(src).toMatch(/listDeskFact\(schools, committed\)/)
    expect(src).not.toMatch(/unsorted/)
  })
})

/* ---------------- #174: Today's list card agrees with Schools' balance advice ---------------- */

test.describe('#174 Today and Schools agree on a sorted list', () => {
  const sorted = (cats: Array<'reach' | 'target' | 'safety'>) =>
    cats.map((category, i) => school({ id: `s${i}`, name: `School ${i}`, category }))
  const shapeLine = (schools: ListSchool[]) => {
    const item = shapeItem(composeBrief(base({ schools })))
    return { item, text: bodyText(item) }
  }

  test('2 reach + 2 target + 0 safety: Today names the missing safety, as Schools does', () => {
    const list = sorted(['reach', 'reach', 'target', 'target'])
    // Hard-coded seed facts, so the rule under test can't supply its own "want".
    expect(list).toHaveLength(4)
    expect(list.filter((s) => s.category === 'safety')).toHaveLength(0)
    expect(listBalanceAdvice(list)).toBe(LIST_BALANCE_ADVICE.noSafety)
    const { item, text } = shapeLine(list)
    expect(text).toContain(LIST_SHAPE.noSafety)
    expect(text).not.toContain(LIST_SHAPE.defend)
    expect(LIST_SHAPE.noSafety).toMatch(/\bsafety\b/)
    expect(item.action).toMatchObject({ to: '/app/schools' })
  })

  test('5 schools with 0 safeties: same rule, no praise', () => {
    const list = sorted(['reach', 'reach', 'target', 'target', 'target'])
    expect(listBalanceAdvice(list)).toBe(LIST_BALANCE_ADVICE.noSafety)
    expect(shapeLine(list).text).toContain(LIST_SHAPE.noSafety)
    expect(shapeLine(list).text).not.toContain(LIST_SHAPE.defend)
  })

  test('3 reach + 1 target + 1 safety: reach-heavy on both screens, no praise on Today', () => {
    const list = sorted(['reach', 'reach', 'reach', 'target', 'safety'])
    expect(list.filter((s) => s.category === 'reach')).toHaveLength(3)
    expect(listBalanceAdvice(list)).toBe(LIST_BALANCE_ADVICE.reachHeavy)
    const { item, text } = shapeLine(list)
    expect(text).toContain(LIST_SHAPE.reachHeavy)
    expect(text).not.toContain(LIST_SHAPE.defend)
    expect(item.action).toMatchObject({ to: '/app/schools' })
  })

  test('balanced sorted lists Schools leaves alone still get the praise line', () => {
    for (const cats of [
      ['reach', 'target', 'target', 'safety'],
      ['reach', 'reach', 'target', 'safety'],
      ['reach', 'reach', 'target', 'target', 'safety', 'target'],
      ['reach', 'reach', 'reach', 'target', 'target', 'safety'],
    ] as Array<Array<'reach' | 'target' | 'safety'>>) {
      const list = sorted(cats)
      expect(list.some((s) => s.category === 'safety')).toBe(true)
      expect(listBalanceAdvice(list), cats.join(',')).toBeNull()
      const { text } = shapeLine(list)
      expect(text, cats.join(',')).toContain(LIST_SHAPE.defend)
      expect(text).not.toContain(LIST_SHAPE.noSafety)
      expect(text).not.toContain(LIST_SHAPE.reachHeavy)
    }
  })

  test('invariant: no sorted list of 1-8 schools where Schools advises and Today praises', () => {
    const cats = ['reach', 'target', 'safety'] as const
    let checked = 0
    for (let n = 1; n <= 8; n++) {
      for (let r = 0; r <= n; r++) {
        for (let t = 0; t <= n - r; t++) {
          const sa = n - r - t
          const list = sorted([
            ...Array(r).fill(cats[0]), ...Array(t).fill(cats[1]), ...Array(sa).fill(cats[2]),
          ])
          const advice = listBalanceAdvice(list)
          const text = shapeLine(list).text
          const label = `${r}r ${t}t ${sa}s`
          if (advice) expect(text, label).not.toContain(LIST_SHAPE.defend)
          else expect(text, label).toContain(LIST_SHAPE.defend)
          checked++
        }
      }
    }
    expect(checked).toBeGreaterThan(100)
  })

  test('under 4 schools Today keeps its praise line, as before', () => {
    const list = sorted(['reach', 'target', 'target'])
    expect(balanceConcern(list)).toBeNull()
    expect(shapeLine(list).text).toContain(LIST_SHAPE.defend)
  })

  test('brief.ts decides the shape with the shared rule and keeps no threshold of its own', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../src/lib/brief.ts', import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    expect(src).toMatch(/from '\.\/list-balance'/)
    expect(src).toMatch(/balanceConcern\(/)
    expect(src).not.toMatch(/lightOnSafeties/)
    expect(src).not.toMatch(/schools\.length\s*>=\s*\d/)
  })
})

/* #175: the counselor h1 named a deadline 15 days out for a student who leads
   because of past-due work ("Start with Ana Lopez — the Tufts University
   deadline is due in fifteen days"). Rule: a deadline past or within 7 days
   names the deadline; otherwise past-due work names the past-due count;
   otherwise the existing line. */
const inDays = (n: number) => {
  const d = new Date('2026-10-13T12:00:00')
  d.setDate(d.getDate() + n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const lateLead = (late: number, due: number | null, title = 'Tufts University deadline') => row({
  workspace_id: 'ana', student_id: 'u-ana', student_name: 'Ana Lopez',
  reqs_overdue: late, overdue_total: late,
  overdue_oldest: late > 0 ? inDays(-3) : null, overdue_title: late > 0 ? 'Finish BU supplement' : null,
  next_deadline: due === null ? null : inDays(due), next_deadline_title: due === null ? null : title,
})
const calmRow = (i: number) => row({ workspace_id: `c${i}`, student_id: `u-c${i}`, student_name: `Calm Student${i}` })
const ortiz = (lead: CaseloadRow) => composeCounselorBrief(cbase({
  counselorFirstName: 'Ortiz', rows: [lead, calmRow(1), calmRow(2), calmRow(3), calmRow(4)],
}))

test('#175 fixture: the deadline offsets are what the spec says they are', () => {
  const now = new Date('2026-10-13T18:00:00')
  for (const n of [-1, 1, 2, 7, 8, 15, 20, 40]) expect(daysBetween(now, inDays(n))).toBe(n)
})

test('#175 a lead with one past-due thing and a deadline 15 days out leads with the past-due work', () => {
  const b = ortiz(lateLead(1, 15))
  expect(b.headline).toBe(COUNSELOR_HEADLINE.pastDue('Ana Lopez', 1))
  expect(b.headline).not.toContain('Tufts')
  expect(b.headline.toLowerCase()).not.toContain('deadline')
  expect(b.headline).not.toContain('fifteen')
  // It agrees with the roster's word.
  expect(b.headline).toContain('past due')
})

test('#175 three past-due things and a deadline 20 days out use the plural form', () => {
  const b = ortiz(lateLead(3, 20))
  expect(b.headline).toBe(COUNSELOR_HEADLINE.pastDue('Ana Lopez', 3))
  expect(COUNSELOR_HEADLINE.pastDue('Ana Lopez', 3)).toContain(`${spell(3)} things are past due`)
  expect(COUNSELOR_HEADLINE.pastDue('Ana Lopez', 1)).toContain(`${spell(1)} thing is past due`)
  expect(b.headline).not.toMatch(/thing past dues|thing iss|things is\b/)
  expect(b.headline.toLowerCase()).not.toContain('deadline')
})

test('#175 a deadline within the week or already past still wins over past-due work', () => {
  const two = ortiz(lateLead(1, 2))
  expect(two.headline).toBe(COUNSELOR_HEADLINE.startWith('Ana Lopez', COUNSELOR_HEADLINE.deadlineSubject('Tufts University deadline'), `due in ${plural(2, 'day')}`))
  const one = ortiz(lateLead(1, 1))
  expect(one.headline).toContain('due tomorrow')
  const seven = ortiz(lateLead(2, 7))
  expect(seven.headline).toContain('Tufts University deadline')
  const past = ortiz(lateLead(1, -1))
  expect(past.headline).toContain('already past')
  expect(past.headline).toContain('Tufts University deadline')
})

test('#175 with nothing past due, the headline keeps the behaviour from main', () => {
  // triageFor() makes a student urgent only through past-due work or a
  // deadline within 7 days, so with nothing past due and a deadline 15 days
  // out nobody leads, and the h1 is not a "Start with" line (as on main).
  const far = ortiz(lateLead(0, 15))
  expect(far.headline.startsWith('Start with')).toBe(false)
  expect(far.headline).not.toContain('Tufts')
  // A deadline in the week with nothing past due: main's deadline line.
  const near = ortiz(lateLead(0, 5))
  expect(near.headline).toBe(COUNSELOR_HEADLINE.startWith('Ana Lopez', COUNSELOR_HEADLINE.deadlineSubject('Tufts University deadline'), `due in ${plural(5, 'day')}`))
})

test('#175 invariant: past-due work with no deadline in the week never yields a deadline headline', () => {
  for (const late of [1, 2, 5]) {
    for (const due of [8, 15, 40, null]) {
      const b = ortiz(lateLead(late, due))
      const at = `late=${late} due=${due}`
      expect(b.headline, at).toBe(COUNSELOR_HEADLINE.pastDue('Ana Lopez', late))
      expect(b.headline.toLowerCase(), at).not.toContain('deadline')
      expect(b.headline, at).not.toContain('Tufts')
      expect(b.headline, at).not.toMatch(/\bdue in\b|already past|due tomorrow/)
    }
  }
})

/* ---------------- #176 the open-writing headline names the date and the distance once ---------------- */

test.describe('#176 open-writing headline with a deadline wave', () => {
  const SUPPS_176 = [
    essay({ id: 'q1', title: 'Why Tufts?', list_school_id: 's1', status: 'drafting' as Essay['status'] }),
    essay({ id: 'q2', title: 'Tufts community', list_school_id: 's1', status: 'not_started' }),
  ]
  const PS_176 = essay({ id: 'ps', title: 'Personal statement', kind: 'personal', list_school_id: null, word_limit: 650, status: 'drafting' as Essay['status'], content: Array(28).fill('word').join(' ') })
  const schoolsAt = (iso: string | null) => [
    school({ id: 's1', round: 'rd', round_date: iso, category: 'reach' }),
    school({ id: 's2', name: 'Boston University', round: 'rd', round_date: iso, category: 'target' }),
  ]
  const BRANCHES = {
    supplements: { essays: SUPPS_176, n: 2, line: OPEN_WRITING_HEADLINE.supplements },
    writing: { essays: [PS_176], n: 1, line: OPEN_WRITING_HEADLINE.writing },
  } as const
  const headlineAt = (branch: keyof typeof BRANCHES, iso: string | null) =>
    composeBrief(base({ now: NOW_166, userId: 'u176', essays: [...BRANCHES[branch].essays], schools: schoolsAt(iso) })).headline
  const RELDAY_FROM = /\b(today|tomorrow|ago|days?|weeks?) from\b/i

  test('#176 fixtures: the day counts are the ones the plan names', () => {
    expect(isoDaysOut(345)).toBe('2027-11-30') // Maya: RD November 30, from December 20
    for (const d of [0, 1, 5, 21, 22, 337, 345]) expect(daysBetween(NOW_166, isoDaysOut(d))).toBe(d)
  })

  for (const branch of Object.keys(BRANCHES) as (keyof typeof BRANCHES)[]) {
    for (const d of [0, 1, 5, 21, 22, 337, 345]) {
      test(`#176 ${branch} branch, wave ${d} days out: the headline is the copy constant`, () => {
        const iso = isoDaysOut(d)
        const label = labelOf(iso)
        const h = headlineAt(branch, iso)
        expect(h).toBe(BRANCHES[branch].line(BRANCHES[branch].n, { label, daysAway: d }))
        expect(h).toContain(waveDistance(label, d))
        // The date is named once.
        expect(h.split(label).length - 1).toBe(1)
        expect(h).not.toMatch(RELDAY_FROM)
      })
    }

    test(`#176 ${branch} branch with no wave keeps the plain line`, () => {
      const h = headlineAt(branch, null)
      expect(h).toBe(BRANCHES[branch].line(BRANCHES[branch].n))
      expect(h).not.toContain(',')
    })

    test(`#176 invariant (${branch}): for every wave 0..400 days out, no relative day is followed by " from "`, () => {
      for (let d = 0; d <= 400; d++) {
        const h = headlineAt(branch, isoDaysOut(d))
        expect(h, `day ${d}`).not.toMatch(RELDAY_FROM)
        expect(h, `day ${d}`).toBe(BRANCHES[branch].line(BRANCHES[branch].n, { label: labelOf(isoDaysOut(d)), daysAway: d }))
      }
    })
  }

  test('#176 waveDistance never says one or two weeks, and spells every number', () => {
    for (let d = 0; d <= 400; d++) {
      const s = waveDistance('November 30', d)
      expect(s.startsWith('November 30 is ')).toBe(true)
      expect(s.slice('November 30'.length)).not.toMatch(/\d/)
      expect(s).not.toMatch(/ is in (one|two) weeks?$/)
      expect(s).not.toMatch(RELDAY_FROM)
    }
  })

  test('#176 source: no relDay() call in brief.ts is followed by " from "', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../src/lib/brief.ts', import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    expect(src).not.toMatch(/relDay\([^)]*\)\}?\s*from\b/)
  })
})

/* ---------------- #189: the unsorted nudge allows a wait, as the Target line does ----------------
   schools.ts tells every student "with no score or no range to compare, ask a
   counselor". Lane 3 and the deck used to push a guess ("Placing it tells you…",
   "argue with your own list"). Both now come from LIST_UNSORTED. */
test.describe('#189 unsorted nudge', () => {
  const sorted = school({ id: 'sorted', name: 'Reed College', category: 'safety', round_date: null })
  const loose = ['University of California, Davis', 'Boston College', 'Bates College']
    .map((name, i) => school({ id: `u${i}`, name, category: null, round_date: null, sat_low: null, sat_high: null }))
  const listOf = (n: number) => [sorted, ...loose.slice(0, n)]
  const BANNED = /you have no score|you don't have a score|fine (as it is|unsorted|left)|no need to sort/i

  for (const n of [1, 2, 3]) {
    for (const others of [0, 1, 2]) {
      test(`done 1/4/5: ${n} unsorted, ${others} others: lane body and deck are the constants`, () => {
        const schools = listOf(n)
        expect(schools.filter((s) => needsSorting(s, false)).length).toBe(n)
        const b = composeBrief(base({ schools, othersInWorkspace: others }))
        const shape = shapeItem(b)
        const shown = loose.slice(0, Math.min(n, 2)).map((s) => shortName(s.name))
        expect(bodyText(shape)).toBe(`${namesAndOthers(shown, n)} ${LIST_UNSORTED.body(n)}`)
        expect(b.deck).toBe(LIST_UNSORTED.deck(n))
        // done 3: one action, Sort the list to /app/schools, and nothing else to click.
        expect(shape.action).toEqual({ label: 'Sort the list', to: '/app/schools' })
        expect(shape.alt).toBeUndefined()
        expect(shape.body.every((part) => typeof part === 'string')).toBe(true)
        // done 4 (#130): headline, deck, lane and desk row agree that sorting is outstanding.
        expect(listDeskFact(schools, false)).toBe(`${schools.length} listed · ${n} unsorted`)
        for (const line of [b.headline, b.deck, bodyText(shape)]) {
          expect(line).not.toMatch(/\ball sorted\b|list is sorted|nothing (left )?to sort/i)
          expect(line).not.toMatch(BANNED)
        }
      })
    }
  }

  test('done 1: body length after the prefix stays within the old copy, with agreement', () => {
    expect(LIST_UNSORTED.body(1).length).toBeLessThanOrEqual(94)
    for (const n of [2, 3, 12]) expect(LIST_UNSORTED.body(n).length).toBeLessThanOrEqual(97)
    expect(LIST_UNSORTED.body(1)).toMatch(/^is still unsorted\..* it\.$/)
    expect(LIST_UNSORTED.body(2)).toMatch(/^are still unsorted\..* them\.$/)
  })

  test('done 2: the wait clause is conditional and never calls the school fine unsorted', () => {
    for (const n of [1, 2, 5]) {
      const body = LIST_UNSORTED.body(n)
      expect(body).toMatch(/still unsorted/)
      expect(body).toMatch(/\b(with|if) no score\b/i)
      expect(body).not.toMatch(BANNED)
      expect(LIST_UNSORTED.deck(n)).not.toMatch(BANNED)
    }
  })

  test('done 4: deck still says sorting is outstanding, drops the argue line, no longer than the old deck', () => {
    for (const n of [1, 2, 3, 11, 20]) {
      const deck = LIST_UNSORTED.deck(n)
      expect(deck).toContain(cap(plural(n, 'school')))
      expect(deck).toMatch(n === 1 ? /\bstill needs sorting\b/ : /\bstill need sorting\b/)
      expect(deck).not.toMatch(/argue/)
      // The old deck was 64 characters plus the spelled count.
      expect(deck.length - plural(n, 'school').length).toBeLessThanOrEqual(64)
    }
  })

  test('done 6: no LIST_UNSORTED line without an unsorted school', () => {
    const lines = [LIST_UNSORTED.body(1), LIST_UNSORTED.body(2), LIST_UNSORTED.deck(1), LIST_UNSORTED.deck(2)]
    for (const schools of [[], [sorted], [sorted, school({ id: 't', category: 'target', round_date: null })]]) {
      const b = composeBrief(base({ schools }))
      const all = [b.headline, b.deck, ...b.items.map((i) => bodyText(i))].join('\n')
      for (const l of lines) expect(all).not.toContain(l)
    }
  })

  test('done 1/4 source: brief.ts writes no unsorted nudge inline', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../src/lib/brief.ts', import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    expect(src).not.toMatch(/still unsorted|Placing|argue with your own list|needs'?\s*:\s*'need'?\}? sorting/)
    expect(src).toMatch(/LIST_UNSORTED\.body\(/)
    expect(src).toMatch(/LIST_UNSORTED\.deck\(/)
  })
})
