/**
 * Today's "Also this week" block (#60).
 *
 * It used to keep every undone dated item from today on, so a deadline 350
 * days out showed as "this week". The rule now matches the counselor brief's
 * "this week" (due <= 7, brief.ts): today through 7 days from today.
 *
 * Pure-function tests over weekAhead(); no browser, no backend.
 */
import { test, expect } from '@playwright/test'
import { daysBetween, weekAhead } from '../src/lib/brief'
import type { DatedItem } from '../src/lib/deadlines-shape'

const NOW = new Date(2026, 11, 16, 9, 0, 0) // local 2026-12-16, 09:00

/** The local ISO date `days` from NOW. */
function iso(days: number): string {
  const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + days, 12)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

let n = 0
const item = (days: number, over: Partial<DatedItem> = {}): DatedItem => {
  n += 1
  return {
    id: `round:${n}`, rowId: `r${n}`, date: iso(days), title: `Item ${n}`,
    kind: 'round', schoolName: `School ${n}`, done: false, link: '/app/planner', ...over,
  }
}

test('the fixture dates are the day offsets they claim to be', () => {
  for (const d of [-1, 0, 3, 7, 8, 30, 350]) expect(daysBetween(NOW, iso(d))).toBe(d)
})

test('a deadline 350 days out alone leaves the week empty', () => {
  expect(weekAhead([item(350)], NOW)).toEqual([])
})

test('today and 1 to 7 days from today count as this week', () => {
  const dated = [0, 1, 7].map((d) => item(d))
  expect(weekAhead(dated, NOW).map((w) => w.date)).toEqual([iso(0), iso(1), iso(7)])
})

test('with items at 3 and 30 days, only the 3-day item shows', () => {
  const near = item(3)
  const week = weekAhead([item(30), near], NOW)
  expect(week.map((w) => w.date)).toEqual([iso(3)])
  expect(week[0].title).toBe(near.title)
})

test('no item more than 7 days away is ever in the week', () => {
  const dated = Array.from({ length: 60 }, (_, i) => item(i - 5))
  for (let cut = 0; cut <= dated.length; cut += 1) {
    for (const w of weekAhead(dated.slice(cut), NOW)) {
      expect(daysBetween(NOW, w.date)).toBeGreaterThanOrEqual(0)
      expect(daysBetween(NOW, w.date)).toBeLessThanOrEqual(7)
    }
  }
})

test('done and past items stay out', () => {
  expect(weekAhead([item(-1), item(2, { done: true })], NOW)).toEqual([])
})

test('same-date rounds still cluster, and the week still caps at four dates', () => {
  const cluster = [item(2), item(2), item(2)]
  const week = weekAhead([...cluster, item(1), item(3), item(4), item(5)], NOW)
  expect(week.map((w) => w.date)).toEqual([iso(1), iso(2), iso(3), iso(4)])
  expect(week[1].big).toBe(true)
  expect(week[1].title).not.toBe(cluster[0].title)
  expect(week[0].big).toBe(false)
})
