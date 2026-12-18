/**
 * A blank grade is "no grade yet", not "could not be read" (work item #113).
 *
 * ucGpa counted every classified grade-10/11 course whose grade did not parse
 * as `unreadable`, so a class in progress (grade left blank) made THE UC VIEW
 * say "3 grades could not be read". Blank grades now count as `ungraded`, and
 * the sentence under the figures comes from ucGpaBasisNote in
 * src/app/uc-view-copy.ts, which ProfilePage renders.
 *
 * Pure logic: no browser, no backend.
 */
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { ucGpa } from '../src/lib/uc-facts'
import { UC_VIEW_COPY, ucGpaBasisNote } from '../src/app/uc-view-copy'
import type { Course } from '../src/lib/types'

const course = (over: Partial<Course> = {}): Course => ({
  id: 'c1', workspace_id: 'w', name: 'Class', grade_level: 10, term: 'full_year',
  grade: 'A', level: 'regular', subject: 'c', position: 0,
  created_at: '', updated_at: '',
  ...over,
})

/** The issue's repro: three Grade 11 classes in progress, two Grade 10 graded. */
const repro = (): Course[] => [
  course({ id: '1', name: 'AP US History', grade_level: 11, level: 'ap', grade: '', subject: 'a' }),
  course({ id: '2', name: 'Honors English 11', grade_level: 11, level: 'honors', grade: '', subject: 'b' }),
  course({ id: '3', name: 'Chemistry', grade_level: 11, grade: '', subject: 'd' }),
  course({ id: '4', name: 'Biology', grade_level: 10, grade: 'A', subject: 'd' }),
  course({ id: '5', name: 'World History', grade_level: 10, term: 's1', grade: 'B+', subject: 'a' }),
]

test('three blank grades and one B+: unreadable 0, ungraded 3, the B+ alone sets the GPA', () => {
  const alone = ucGpa([course({ id: 'b', grade: 'B+' })])
  const g = ucGpa([
    course({ id: '1', grade: '' }),
    course({ id: '2', grade: '   ' }),
    course({ id: '3', grade_level: 11, grade: '' }),
    course({ id: 'b', grade: 'B+' }),
  ])
  expect(g.unreadable).toBe(0)
  expect(g.ungraded).toBe(3)
  // Seeded, not only "same as the helper": B+ is 3 points over two semesters.
  expect(g.unweighted).toBe(3)
  expect(g.semesters).toBe(2)
  expect(g.unweighted).toBe(alone.unweighted)
  expect(g.cappedWeighted).toBe(alone.cappedWeighted)
  expect(g.semesters).toBe(alone.semesters)
})

test('one blank and one garbled grade: unreadable 1, ungraded 1', () => {
  const g = ucGpa([
    course({ id: '1', grade: '' }),
    course({ id: '2', grade: 'A++' }),
    course({ id: '3', grade: 'A' }),
  ])
  expect(g.unreadable).toBe(1)
  expect(g.ungraded).toBe(1)
  expect(g.unweighted).toBe(4)
  expect(g.semesters).toBe(2)
})

test('"pass" is still unreadable, not ungraded', () => {
  const g = ucGpa([course({ id: '1', grade: 'pass' }), course({ id: '2', grade: 'A' })])
  expect(g.unreadable).toBe(1)
  expect(g.ungraded).toBe(0)
})

test('a blank honours class earns no honours points', () => {
  const g = ucGpa([
    course({ id: '1', grade_level: 11, level: 'ap', grade: '' }),
    course({ id: '2', grade_level: 11, grade: 'A' }),
  ])
  expect(g.honorsPoints).toBe(0)
  expect(g.honorsDropped).toBe(0)
})

test('a course is counted in at most one of unclassified, ungraded and unreadable', () => {
  const grades = ['', '  ', 'A++', 'pass', 'B', '95']
  const subjects: (string | null)[] = [null, 'a']
  const courses: Course[] = []
  let i = 0
  for (const grade of grades) for (const subject of subjects) {
    courses.push(course({ id: String(i++), grade, subject: subject as Course['subject'] }))
  }
  const g = ucGpa(courses)
  // Every unclassified course stays unclassified only, whatever its grade.
  expect(g.unclassified).toBe(6)
  expect(g.ungraded).toBe(2)
  expect(g.unreadable).toBe(2)
  // The two parsed, classified courses: 2 semesters each.
  expect(g.semesters).toBe(4)
  expect(g.unclassified + g.ungraded + g.unreadable + g.semesters / 2).toBe(courses.length)
})

test('an all-blank transcript reports nothing, and counts the blanks as ungraded', () => {
  const g = ucGpa([course({ id: '1', grade: '' }), course({ id: '2', grade: '' })])
  expect(g.unweighted).toBeNull()
  expect(g.ungraded).toBe(2)
  expect(g.unreadable).toBe(0)
})

/* ---------------- the sentence under the figures ---------------- */

test('the repro never says "could not be read", and says the ungraded sentence once, plural', () => {
  const note = ucGpaBasisNote(ucGpa(repro()))
  expect(note).not.toContain(UC_VIEW_COPY.unreadable(3).trim())
  expect(note).not.toMatch(/could not be read/)
  const sentence = UC_VIEW_COPY.ungraded(3)
  expect(note.split(sentence).length - 1).toBe(1)
  expect(note).toContain('3')
})

test('ungraded sentence agrees for 1 and for 3', () => {
  expect(UC_VIEW_COPY.ungraded(1)).not.toBe(UC_VIEW_COPY.ungraded(3).replace('3', '1'))
  expect(UC_VIEW_COPY.ungraded(1)).toMatch(/\b1 class\b/)
  expect(UC_VIEW_COPY.ungraded(3)).toMatch(/\b3 classes\b/)
  const one = ucGpaBasisNote(ucGpa([course({ id: '1', grade: '' }), course({ id: '2', grade: 'A' })]))
  expect(one).toContain(UC_VIEW_COPY.ungraded(1))
})

test('a garbled grade still says it could not be read', () => {
  const note = ucGpaBasisNote(ucGpa([course({ id: '1', grade: 'A++' }), course({ id: '2', grade: 'A' })]))
  expect(note).toContain(UC_VIEW_COPY.unreadable(1))
  expect(note).toMatch(/1 grade could not be read/)
  expect(note).not.toContain(UC_VIEW_COPY.ungraded(1))
})

test('with no blank and no garbled grades the sentence is built from UC_VIEW_COPY', () => {
  expect(ucGpaBasisNote(ucGpa([course({ id: '1', grade: 'A' })])))
    .toBe('From two semesters of grades.')
  expect(ucGpaBasisNote(ucGpa([
    course({ id: '1', grade: 'A' }),
    course({ id: '2', grade: 'B', subject: null }),
  ]))).toBe(UC_VIEW_COPY.basis(2) + UC_VIEW_COPY.unclassified(1))
  expect(ucGpaBasisNote(ucGpa([
    course({ id: '1', term: 's1', grade: 'A' }),
    course({ id: '2', grade: 'C', subject: null }),
    course({ id: '3', grade: 'D', subject: null }),
  ]))).toBe(UC_VIEW_COPY.basis(1) + UC_VIEW_COPY.unclassified(2))
  const capped = Array.from({ length: 3 }, (_, i) =>
    course({ id: `h${i}`, grade_level: 10, level: 'ap', grade: 'A' }),
  )
  expect(ucGpaBasisNote(ucGpa(capped)))
    .toBe("From six semesters of grades. 2 honors semesters fell outside UC's cap.")
})

test('the unclassified sentence agrees in number with its count (work item #123)', () => {
  // One class takes a singular verb: "1 class … has … is left out".
  const one = UC_VIEW_COPY.unclassified(1)
  expect(one).toMatch(/^ 1 class \b.*\bhas\b.*\bis left out\.$/)
  expect(one).not.toMatch(/\b(have|are|classes)\b/)
  // Two or more take the plural: "N classes … have … are left out".
  for (const n of [2, 3, 12]) {
    const many = UC_VIEW_COPY.unclassified(n)
    expect(many).toMatch(new RegExp(`^ ${n} classes\\b.*\\bhave\\b.*\\bare left out\\.$`))
    expect(many).not.toMatch(/\b(has|is)\b/)
  }
  // It names the a–g subject area the way the rest of THE UC VIEW does.
  expect(one).toContain('a–g subject area')
  expect(UC_VIEW_COPY.unclassified(2)).toContain('a–g subject area')
})

test('ProfilePage renders the note from ucGpaBasisNote, not its own copy', () => {
  const src = readFileSync('src/app/ProfilePage.tsx', 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  expect(src).toMatch(/ucGpaBasisNote\(ucgpa\)/)
  expect(src).not.toMatch(/could not be read/)
})
