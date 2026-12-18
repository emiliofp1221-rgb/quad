/**
 * UC count phrases (work item #106).
 *
 * The Essays UC banner and the school page's UC deadline button built
 * `all ${spell(n)} …`, which read "all two UCs" and "all one UC". English says
 * "the UC", "both UCs", "all three UCs". Both screens now take the phrase from
 * UC_COUNT_COPY in src/lib/brief-copy.ts.
 *
 * Pure logic: no browser, no backend. The phrases are the plan's done
 * statements, so this spec is where the wording is pinned.
 */
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { allOf, spell, UC_COUNT_COPY } from '../src/lib/brief-copy'

test('allOf: the / both / all <spelled n>', () => {
  expect(allOf(1, 'UC')).toBe('the UC')
  expect(allOf(2, 'UC')).toBe('both UCs')
  expect(allOf(3, 'UC')).toBe('all three UCs')
  expect(allOf(9, 'UC campus', 'UC campuses')).toBe('all nine UC campuses')
  expect(allOf(2, 'UC campus', 'UC campuses')).toBe('both UC campuses')
})

test('Essays banner phrase for 0, 1, 2 and 3 UCs on the list', () => {
  expect(UC_COUNT_COPY.onYourList(0)).toBe('every UC you add')
  expect(UC_COUNT_COPY.onYourList(1)).toBe('the UC on your list')
  expect(UC_COUNT_COPY.onYourList(2)).toBe('both UCs on your list')
  expect(UC_COUNT_COPY.onYourList(3)).toBe('all three UCs on your list')
})

test('School page UC deadline button for a gap of 1, 2 and 3', () => {
  expect(UC_COUNT_COPY.campusGap(1)).toBe('this campus')
  expect(UC_COUNT_COPY.campusGap(2)).toBe('both UC campuses')
  expect(UC_COUNT_COPY.campusGap(3)).toBe('all three UC campuses')
})

test('no count phrase reads "all one" or "all two" for any n from 0 to 12', () => {
  for (let n = 0; n <= 12; n++) {
    for (const s of [UC_COUNT_COPY.onYourList(n), UC_COUNT_COPY.campusGap(n), allOf(n, 'UC')]) {
      expect(s, `n=${n}`).not.toMatch(/\ball (one|two)\b/)
    }
  }
  // sanity: spell itself is unchanged
  expect(spell(2)).toBe('two')
})

test('both screens take the phrase from UC_COUNT_COPY, not a local `all ${spell(…)}`', () => {
  const essays = readFileSync('src/app/essays/EssaysPage.tsx', 'utf8')
  const school = readFileSync('src/app/schools/SchoolDetailPage.tsx', 'utf8')
  expect(essays).toContain('UC_COUNT_COPY.onYourList(')
  expect(school).toContain('UC_COUNT_COPY.campusGap(')
  for (const src of [essays, school]) expect(src).not.toMatch(/all \$\{spell\(/)
})
