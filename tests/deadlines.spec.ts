/**
 * The dated-item rules — the two the calendar cannot be allowed to get wrong.
 *
 * Pure-function tests, in the Playwright suite for the same reason
 * `brief.spec.ts` is: it is the repo's only TS-aware runner. They import
 * `deadlines-shape`, not `deadlines`, because the latter pulls in the browser
 * supabase client, which throws at import time outside Vite.
 *
 * What is guarded:
 *   1. only an `events` row is deletable from the grid — every other kind is a
 *      projection of something that lives elsewhere, and a Delete would destroy
 *      a school's plan, a checklist, a to-do, a money record, or an essay
 *   2. only application rounds collapse; nothing else is folded into a pile
 */
import { test, expect } from '@playwright/test'
import {
  KIND_COLOR, KIND_LABEL, KIND_TAG, borrowedNoun, collapseDay, dropPastPlannedTests,
  isCalendarEvent, itemLabel, plannedTestItems,
  type DatedItem, type DeadlineKind, type PlannedTestRow,
} from '../src/lib/deadlines-shape'
import { TEST_DATE_LABEL, TEST_KIND_LABELS } from '../src/lib/sat-copy'

const ALL_KINDS: DeadlineKind[] = ['round', 'requirement', 'task', 'event', 'scholarship', 'essay', 'test']

const item = (over: Partial<DatedItem> = {}): DatedItem => ({
  id: 'i1', rowId: 'r1', date: '2026-11-01', title: 'Why Tufts?', kind: 'essay',
  link: '/app/essays/e1', done: false,
  ...over,
})

/* ---------------- 1. what the calendar may delete ---------------- */

test('only the calendar’s own events are deletable from it', () => {
  for (const kind of ALL_KINDS) {
    expect(isCalendarEvent(item({ kind }))).toBe(kind === 'event')
  }
})

test('an essay due date is a projection, never a calendar row', () => {
  // The Delete control on a grid row is gated on this. An essay reached that
  // way would be deleted outright — every version of it, by FK cascade.
  expect(isCalendarEvent(item({ kind: 'essay' }))).toBe(false)
  expect(item({ kind: 'essay' }).link).toContain('/app/essays/')
})

/* ---------------- 2. every kind can be named and drawn ---------------- */

test('every kind has a label, a tag and a colour', () => {
  for (const kind of ALL_KINDS) {
    expect(KIND_LABEL[kind]?.length).toBeGreaterThan(0)
    expect(KIND_TAG[kind]).toMatch(/^tag-/)
    expect(KIND_COLOR[kind]).toMatch(/^var\(--/)
  }
})

test('an event names its flavour, everything else names its kind', () => {
  expect(itemLabel(item({ kind: 'event', eventKind: 'visit' }))).toBe('Campus visit')
  expect(itemLabel(item({ kind: 'essay' }))).toBe('Essay')
})

/* ---------------- 3. the day-collapse rule ---------------- */

const round = (n: number, over: Partial<DatedItem> = {}): DatedItem =>
  item({ id: `r${n}`, rowId: `r${n}`, kind: 'round', title: `School ${n} deadline`, schoolName: `School ${n}`, link: '/app/schools/s1', ...over })

test('more than two application rounds on a day become one line', () => {
  const rows = collapseDay([round(1), round(2), round(3)])
  expect(rows).toHaveLength(1)
  expect(rows[0].collapsed).toBe(true)
  expect(rows[0].title).toBe('three applications close')
  // A summary, never a hiding place — the line still carries all three.
  expect(rows[0].items).toHaveLength(3)
})

test('two rounds stay two lines', () => {
  const rows = collapseDay([round(1), round(2)])
  expect(rows).toHaveLength(2)
  expect(rows.every((r) => !r.collapsed)).toBe(true)
})

test('an essay is never folded into a pile of school deadlines', () => {
  const essay = item({ id: 'e1', title: 'Why Tufts?' })
  const rows = collapseDay([round(1), round(2), round(3), essay])
  expect(rows).toHaveLength(2)
  const own = rows.find((r) => r.kind === 'essay')!
  expect(own.collapsed).toBe(false)
  expect(own.title).toBe('Why Tufts?')
  expect(own.link).toBe('/app/essays/e1')
})

test('a lone essay on a day is one plain line', () => {
  const rows = collapseDay([item({ schoolName: 'Tufts' })])
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ collapsed: false, kind: 'essay', short: 'Why Tufts?', sub: 'Tufts' })
})

test('a finished essay reads as done rather than disappearing', () => {
  const rows = collapseDay([item({ done: true })])
  expect(rows[0].done).toBe(true)
})

/* ---------------- 4. planned test dates (#182) ---------------- */

const TODAY = '2027-01-15'

const score = (over: Partial<PlannedTestRow> = {}): PlannedTestRow => ({
  id: 't1', kind: 'sat', subject: '', test_date: '2027-03-13', planned: true,
  ...over,
})

const testEvent = (over: Partial<DatedItem> = {}): DatedItem =>
  item({ id: 'event-e1', rowId: 'e1', kind: 'event', eventKind: 'test', title: 'SAT', date: '2027-03-13', link: '/app/planner?view=month', ...over })

test('a planned test dated after today becomes one read-only row linking to Profile', () => {
  const out = plannedTestItems([score()], [], TODAY)
  expect(out).toHaveLength(1)
  expect(out[0]).toMatchObject({
    id: 'test-t1', rowId: 't1', date: '2027-03-13', kind: 'test',
    title: TEST_KIND_LABELS.sat, link: '/app/profile',
  })
  // Never styled as done, never a calendar row (so no Edit or Remove control).
  expect(out[0].done).toBeUndefined()
  expect(isCalendarEvent(out[0])).toBe(false)
  expect(collapseDay(out)[0].done).toBe(false)
})

test('a planned test dated today is shown', () => {
  expect(plannedTestItems([score({ test_date: TODAY })], [], TODAY)).toHaveLength(1)
})

test('a planned test dated before today is absent (never late, never overdue)', () => {
  expect(plannedTestItems([score({ test_date: '2027-01-14' })], [], TODAY)).toEqual([])
})

test('a score that is not planned, or has no date, is absent', () => {
  expect(plannedTestItems([score({ planned: false })], [], TODAY)).toEqual([])
  expect(plannedTestItems([score({ test_date: null })], [], TODAY)).toEqual([])
})

test('the AP title adds the subject when there is one', () => {
  const [bio] = plannedTestItems([score({ kind: 'ap', subject: ' Biology ' })], [], TODAY)
  expect(bio.title).toBe(`${TEST_KIND_LABELS.ap} Biology`)
  const [bare] = plannedTestItems([score({ kind: 'ap', subject: '  ' })], [], TODAY)
  expect(bare.title).toBe(TEST_KIND_LABELS.ap)
  // The subject only belongs to AP.
  const [sat] = plannedTestItems([score({ subject: 'Spring' })], [], TODAY)
  expect(sat.title).toBe(TEST_KIND_LABELS.sat)
})

test('the tag reuses Profile\u2019s constant and the ivy of a test-date event', () => {
  expect(KIND_LABEL.test).toBe(TEST_DATE_LABEL.planned)
  expect(KIND_TAG.test).toBe(KIND_TAG.event)
  expect(KIND_COLOR.test).toBe(KIND_COLOR.event)
})

test('a same-day test event naming the same test wins over the planned row', () => {
  expect(plannedTestItems([score()], [testEvent()], TODAY)).toEqual([])
  expect(plannedTestItems([score()], [testEvent({ title: 'sat at Lincoln High' })], TODAY)).toEqual([])
  const ap = score({ kind: 'ap', subject: 'Biology' })
  expect(plannedTestItems([ap], [testEvent({ title: 'AP Biology exam' })], TODAY)).toEqual([])
})

test('the planned row stays when the event does not match', () => {
  const one = (ev: DatedItem, row = score()) => plannedTestItems([row], [ev], TODAY)
  expect(one(testEvent({ date: '2027-03-14' })), 'different date').toHaveLength(1)
  expect(one(testEvent({ title: 'ACT' })), 'different kind').toHaveLength(1)
  expect(one(testEvent({ title: 'PSAT' })), 'PSAT is not SAT').toHaveLength(1)
  expect(one(testEvent({ eventKind: 'other' })), 'not a test event').toHaveLength(1)
  expect(
    one(testEvent({ title: 'AP Chemistry' }), score({ kind: 'ap', subject: 'Biology' })),
    'different AP subject',
  ).toHaveLength(1)
})

test('two planned tests on one day keep a row each', () => {
  const rows = plannedTestItems(
    [score({ id: 'a', kind: 'ap', subject: 'Biology', test_date: '2027-05-04' }),
      score({ id: 'b', kind: 'ap', subject: 'Chemistry', test_date: '2027-05-04' })],
    [], TODAY,
  )
  expect(rows).toHaveLength(2)
  const day = collapseDay(rows)
  expect(day).toHaveLength(2)
  expect(day.every((d) => !d.collapsed)).toBe(true)
})

test('a page left open past midnight drops yesterday\u2019s test, and only that', () => {
  const [t] = plannedTestItems([score({ test_date: TODAY })], [], TODAY)
  const pastTask = item({ id: 'task-x', kind: 'task', date: '2027-01-10' })
  const tomorrow = '2027-01-16'
  expect(dropPastPlannedTests([t, pastTask], tomorrow)).toEqual([pastTask])
  expect(dropPastPlannedTests([t, pastTask], TODAY)).toEqual([t, pastTask])
})

test('the day sheet names borrowed test dates without the planned suffix', () => {
  const [t] = plannedTestItems([score()], [], TODAY)
  const noun = borrowedNoun(t)
  expect(noun).not.toContain('(')
  expect(noun.toLowerCase()).toContain('test date')
  // Every other kind keeps the old rule.
  expect(borrowedNoun(item({ kind: 'essay' }))).toBe(`${KIND_LABEL.essay.toLowerCase()}s`)
})
