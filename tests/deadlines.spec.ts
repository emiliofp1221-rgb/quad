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
  KIND_COLOR, KIND_LABEL, KIND_TAG, collapseDay, isCalendarEvent, itemLabel,
  type DatedItem, type DeadlineKind,
} from '../src/lib/deadlines-shape'

const ALL_KINDS: DeadlineKind[] = ['round', 'requirement', 'task', 'event', 'scholarship', 'essay']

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
