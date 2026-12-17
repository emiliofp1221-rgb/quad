/**
 * #87: grade → class year, by the local-date school-year rule.
 *
 * July or later: a senior graduates next calendar year. January to June: this
 * year. getMonth() is zero-based, so the cutover is getMonth() >= 6. Dates are
 * built with new Date(y, m, d) (local time), never ISO strings, so a UTC
 * offset can't flip the class near midnight.
 *
 * Pure-function test in the Playwright suite, like deadlines.spec.ts.
 */
import { test, expect } from '@playwright/test'
import { GRADES, classYearFor } from '../src/lib/school-year'

const CASES: Array<[string, Date, number, number]> = [
  // label, local date, senior (12th), 9th grade
  ['2026-12-17', new Date(2026, 11, 17), 2027, 2030],
  ['2027-01-15', new Date(2027, 0, 15), 2027, 2030],
  ['2027-06-30', new Date(2027, 5, 30), 2027, 2030],
  ['2027-06-30 23:59', new Date(2027, 5, 30, 23, 59), 2027, 2030],
  ['2027-07-01', new Date(2027, 6, 1), 2028, 2031],
  ['2027-07-01 00:00', new Date(2027, 6, 1, 0, 0), 2028, 2031],
]

for (const [label, date, senior, ninth] of CASES) {
  test(`on ${label} a senior is class of ${senior} and a 9th grader class of ${ninth}`, () => {
    expect(classYearFor(date, 12)).toBe(senior)
    expect(classYearFor(date, 9)).toBe(ninth)
  })
}

test('each grade below 12th graduates one year later than the one above it', () => {
  const d = new Date(2027, 0, 15)
  expect(GRADES.map((g) => classYearFor(d, g))).toEqual([2027, 2028, 2029, 2030])
})

test('GRADES lists exactly 12th, 11th, 10th, 9th, in that order', () => {
  expect([...GRADES]).toEqual([12, 11, 10, 9])
})
