/**
 * The UC track's pure rules.
 *
 * Backend-free, like `brief.spec.ts` and `deadlines.spec.ts`, and in the
 * Playwright suite for the same reason: it is the repo's only TS-aware runner.
 *
 * What is guarded here is arithmetic a student will repeat to their counselor.
 * Being confidently wrong about a UC GPA is worse than not showing one, so the
 * rules with a published source are asserted against that source's exact
 * wording, and the deliberate refusals (an unclassified course is excluded, not
 * zeroed) are asserted too — those are the ones a future "cleanup" would break.
 */
import { test, expect } from '@playwright/test'
import {
  AG_AREAS, UC_ACTIVITY_CATEGORIES, UC_ACTIVITY_SLOTS, UC_CAMPUSES, UC_PIQ_CHOOSE,
  UC_PIQ_PROMPTS, UC_PIQ_WORD_LIMIT, agCoverage, gradePoints, isUCSchool, piqCoverage,
  ucCampusFor, ucFees, ucFilingDeadline, ucGpa, ucPiqTitle,
} from '../src/lib/uc-facts'
import type { Course } from '../src/lib/types'

const course = (over: Partial<Course> = {}): Course => ({
  id: 'c1', workspace_id: 'w', name: 'Class', grade_level: 10, term: 'full_year',
  grade: 'A', level: 'regular', subject: 'c', position: 0,
  created_at: '', updated_at: '',
  ...over,
})

/* ---------------- campus matching ---------------- */

test('every UC campus is recognised in both catalog spellings', () => {
  // Deep-tier rows have no hyphen, bulk-tier rows do. Both must match.
  for (const c of UC_CAMPUSES) {
    const spaced = c.name.replace(/^university of california /, 'University of California ')
    const hyphenated = spaced.replace('University of California ', 'University of California-')
    expect(isUCSchool({ name: spaced }), spaced).toBe(true)
    expect(isUCSchool({ name: hyphenated }), hyphenated).toBe(true)
  }
})

test('Dominican University of California is NOT a UC', () => {
  // Catalog line 476, unitid 113698 — a private school with real SAT data and a
  // correct fit chip. A substring matcher sweeps it in and deletes that chip.
  expect(isUCSchool({ name: 'Dominican University of California' })).toBe(false)
})

test('UC San Francisco is not a first-year destination', () => {
  expect(isUCSchool({ name: 'University of California San Francisco' })).toBe(false)
})

test('shorthand a student might type is recognised', () => {
  for (const n of ['UCLA', 'ucla', 'UC Berkeley', 'UCSD', 'uc santa cruz']) {
    expect(isUCSchool({ name: n }), n).toBe(true)
  }
  expect(ucCampusFor({ name: 'UCLA' })?.short).toBe('UCLA')
})

test('a non-UC school is not swept in', () => {
  for (const n of ['California State University Long Beach', 'University of Southern California',
                   'California Institute of Technology', 'Tufts University']) {
    expect(isUCSchool({ name: n }), n).toBe(false)
  }
})

/* ---------------- the prompts ---------------- */

test('there are eight questions, four are answered, at 350 words', () => {
  expect(UC_PIQ_PROMPTS).toHaveLength(8)
  expect(UC_PIQ_PROMPTS.map((p) => p.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  expect(UC_PIQ_CHOOSE).toBe(4)
  expect(UC_PIQ_WORD_LIMIT).toBe(350)
  // Every prompt carries UC's real sentence, not a placeholder.
  for (const p of UC_PIQ_PROMPTS) expect(p.prompt.length).toBeGreaterThan(60)
  expect(ucPiqTitle(3)).toBe('UC PIQ 3 — Greatest talent or skill')
})

test('coverage names the ground, never the student', () => {
  const c = piqCoverage([1, 7, 3, 6])
  // 1 and 7 both ask about your effect on other people.
  expect(c.overlaps).toHaveLength(1)
  expect(c.overlaps[0].numbers).toEqual([1, 7])
  expect(c.covered.map((x) => x.key).sort()).toEqual(['craft', 'learning', 'people'])
  // The copy is about prompts. It must never contain a second-person judgement.
  const words = [...c.covered.map((x) => x.label), ...c.overlaps.map((o) => o.phrase)].join(' ')
  for (const banned of ['you seem', 'you are', 'too much', 'weak', 'strong candidate', 'better']) {
    expect(words.toLowerCase()).not.toContain(banned)
  }
})

test('four questions on different ground report no overlap', () => {
  expect(piqCoverage([1, 2, 4, 6].slice()).overlaps).toHaveLength(0)
})

/* ---------------- the filing deadline ---------------- */

test('the UC deadline is 1 December of the year BEFORE entry', () => {
  // A student graduating in 2027 enters in fall 2027 and files by 1 Dec 2026.
  expect(ucFilingDeadline(2027)).toBe('2026-12-01')
  expect(ucFilingDeadline(2028)).toBe('2027-12-01')
})

test('with no grad year it suggests the next 1 December', () => {
  expect(ucFilingDeadline(null, new Date('2026-07-30T12:00:00'))).toBe('2026-12-01')
  expect(ucFilingDeadline(null, new Date('2026-12-15T12:00:00'))).toBe('2027-12-01')
})

/* ---------------- the UC GPA ---------------- */

test('grade points drop pluses and minuses', () => {
  expect(gradePoints('A')).toBe(4)
  expect(gradePoints('A-')).toBe(4)
  expect(gradePoints('B+')).toBe(3)
  expect(gradePoints('C')).toBe(2)
  expect(gradePoints('D-')).toBe(1)
  expect(gradePoints('F')).toBe(0)
})

test('grade points read the numeric scale the dialog has always accepted', () => {
  expect(gradePoints('95')).toBe(4)
  expect(gradePoints('83')).toBe(3)
  expect(gradePoints('59')).toBe(0)
  expect(gradePoints('')).toBeNull()
  expect(gradePoints('P')).toBeNull()
  expect(gradePoints('n/a')).toBeNull()
})

test('only 10th and 11th grade a-g courses count', () => {
  const g = ucGpa([
    course({ id: '1', grade_level: 9, grade: 'F' }),   // outside the window
    course({ id: '2', grade_level: 12, grade: 'F' }),  // outside the window
    course({ id: '3', grade_level: 10, grade: 'A' }),
    course({ id: '4', grade_level: 11, grade: 'A' }),
  ])
  expect(g.unweighted).toBe(4)
  expect(g.semesters).toBe(4)
})

test('an unclassified course is EXCLUDED, never scored zero', () => {
  const g = ucGpa([
    course({ id: '1', grade: 'A' }),
    course({ id: '2', grade: 'F', subject: null }),
  ])
  expect(g.unweighted).toBe(4)          // not 2
  expect(g.unclassified).toBe(1)
  expect(g.semesters).toBe(2)
})

test('an unreadable grade is skipped and counted, not scored zero', () => {
  const g = ucGpa([course({ id: '1', grade: 'A' }), course({ id: '2', grade: 'Pass' })])
  expect(g.unweighted).toBe(4)
  expect(g.unreadable).toBe(1)
})

test('a semester course is one semester, a full year is two', () => {
  const g = ucGpa([
    course({ id: '1', term: 'full_year', grade: 'A' }),
    course({ id: '2', term: 's1', grade: 'C' }),
  ])
  // (4+4+2) / 3
  expect(g.semesters).toBe(3)
  expect(g.unweighted).toBeCloseTo(3.33, 2)
})

test('honours points are capped at 4 from 10th grade', () => {
  // Six full-year AP courses in 10th grade = 12 honours semesters, capped to 4.
  const courses = Array.from({ length: 6 }, (_, i) =>
    course({ id: `h${i}`, grade_level: 10, level: 'ap', grade: 'A' }),
  )
  const g = ucGpa(courses)
  expect(g.honorsPoints).toBe(4)
  expect(g.semesters).toBe(12)
  expect(g.unweighted).toBe(4)
  expect(g.cappedWeighted).toBeCloseTo(4 + 4 / 12, 2)
})

test('honours points are capped at 8 across both years', () => {
  const courses = [
    ...Array.from({ length: 5 }, (_, i) => course({ id: `a${i}`, grade_level: 10, level: 'ap', grade: 'A' })),
    ...Array.from({ length: 5 }, (_, i) => course({ id: `b${i}`, grade_level: 11, level: 'ap', grade: 'A' })),
  ]
  const g = ucGpa(courses)
  // 4 allowed from 10th + 10 from 11th = 14, capped to 8.
  expect(g.honorsPoints).toBe(8)
  expect(g.honorsDropped).toBe(12)
})

test('a D or F in an honours course earns no extra point', () => {
  const g = ucGpa([
    course({ id: '1', grade_level: 11, level: 'ap', grade: 'D' }),
    course({ id: '2', grade_level: 11, level: 'ap', grade: 'F' }),
    course({ id: '3', grade_level: 11, level: 'ap', grade: 'C' }),
  ])
  expect(g.honorsPoints).toBe(2)   // only the C course's two semesters
})

test('an empty transcript reports nothing rather than zero', () => {
  const g = ucGpa([])
  expect(g.unweighted).toBeNull()
  expect(g.cappedWeighted).toBeNull()
  // A 0.0 here would be a judgement about a student who simply hasn't typed
  // their courses in — the same rule as "not tracked" for requirements.
})

/* ---------------- a-g coverage ---------------- */

test('a-g requirements match what UC publishes', () => {
  expect(AG_AREAS.map((a) => [a.letter, a.years])).toEqual([
    ['a', 2], ['b', 4], ['c', 3], ['d', 2], ['e', 2], ['f', 1], ['g', 1],
  ])
})

test('a-g coverage counts every grade level, unlike the GPA', () => {
  const cov = agCoverage([
    course({ id: '1', subject: 'e', grade_level: 9, term: 'full_year' }),
    course({ id: '2', subject: 'e', grade_level: 10, term: 'full_year' }),
  ])
  const e = cov.find((a) => a.letter === 'e')!
  expect(e.done).toBe(2)
  expect(e.met).toBe(true)
})

test('a-g coverage counts a semester as half a year', () => {
  const cov = agCoverage([course({ id: '1', subject: 'f', term: 's1' })])
  const f = cov.find((a) => a.letter === 'f')!
  expect(f.done).toBe(0.5)
  expect(f.met).toBe(false)
})

/* ---------------- activities and fees ---------------- */

test('UC takes twenty entries in six named categories', () => {
  expect(UC_ACTIVITY_SLOTS).toBe(20)
  expect(UC_ACTIVITY_CATEGORIES).toHaveLength(6)
  expect(UC_ACTIVITY_CATEGORIES.map((c) => c.label)).toEqual([
    'Award or honor',
    'Educational preparation programs',
    'Extracurricular activity',
    'Other coursework',
    'Volunteering/Community service',
    'Work Experience',
  ])
})

test('the fee is charged per campus, not per application', () => {
  expect(ucFees({ campuses: 1 }).total).toBe(80)
  expect(ucFees({ campuses: 9 }).total).toBe(720)
})

test('the waiver covers four campuses and the rest are charged', () => {
  const f = ucFees({ campuses: 6, hasWaiver: true })
  expect(f.waived).toBe(4)
  expect(f.charged).toBe(2)
  expect(f.total).toBe(160)
})

test('a waiver never over-covers', () => {
  const f = ucFees({ campuses: 2, hasWaiver: true })
  expect(f.waived).toBe(2)
  expect(f.total).toBe(0)
})

test('the international fee is higher and takes no waiver', () => {
  const f = ucFees({ campuses: 3, international: true, hasWaiver: true })
  expect(f.perCampus).toBe(95)
  expect(f.waived).toBe(0)
  expect(f.total).toBe(285)
})
