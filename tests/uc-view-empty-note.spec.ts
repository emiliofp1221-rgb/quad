/**
 * THE UC VIEW with no figure to show gives the real reason (work item #116).
 *
 * Before: whenever ucGpa(...).unweighted was null and the student had classes,
 * Profile said "None of the classes above are marked with an a–g subject area
 * yet … Open a class to set it", even when every grade-10/11 class had a
 * subject and only its grade was blank, or when no class was in grades 10–11.
 * The sentence now comes from ucGpaEmptyNote in src/app/uc-view-copy.ts.
 *
 * Pure logic plus a source scan: no browser, no backend.
 */
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { ucGpa } from '../src/lib/uc-facts'
import { UC_VIEW_COPY, UC_VIEW_EMPTY_COPY, ucGpaEmptyNote } from '../src/app/uc-view-copy'
import type { Course } from '../src/lib/types'

const course = (over: Partial<Course> = {}): Course => ({
  id: 'c1', workspace_id: 'w', name: 'Class', grade_level: 11, term: 'full_year',
  grade: '', level: 'regular', subject: 'a', position: 0,
  created_at: '', updated_at: '',
  ...over,
})

const note = (courses: Course[]) => {
  const g = ucGpa(courses)
  // Every case here is one where the page shows the empty note.
  expect(g.unweighted).toBeNull()
  return ucGpaEmptyNote(courses.length, g)
}

/** Anything that asks the student to set a subject area. */
const asksForSubject = (s: string) =>
  s.includes(UC_VIEW_EMPTY_COPY.noSubjects) || s.includes(UC_VIEW_EMPTY_COPY.setSubject.trim()) ||
  /no a–g|subject area/.test(s)

test('case 1: one Grade 11 class, subject a, grade blank → the no-grades sentence, no subject prompt', () => {
  const s = note([course({ id: '1' })])
  expect(asksForSubject(s)).toBe(false)
  expect(s).toContain(UC_VIEW_EMPTY_COPY.nothingYet)
  // The same words #113 uses under the figures, so the two places agree.
  expect(s).toContain(UC_VIEW_COPY.ungraded(1).trim())
  expect(s).toMatch(/grades 10–11/)
})

test('case 1, plural: three subject-set Grade 10/11 classes with blank grades', () => {
  const s = note([
    course({ id: '1' }),
    course({ id: '2', grade_level: 10, subject: 'b', grade: '  ' }),
    course({ id: '3', subject: 'd' }),
  ])
  expect(asksForSubject(s)).toBe(false)
  expect(s).toContain(UC_VIEW_COPY.ungraded(3).trim())
})

test('case 2: only Grade 9 classes with subjects set → UC counts only grades 10–11', () => {
  const s = note([
    course({ id: '1', grade_level: 9, grade: 'A' }),
    course({ id: '2', grade_level: 9, grade: 'B', subject: 'c' }),
  ])
  expect(s).toBe(UC_VIEW_EMPTY_COPY.outsideWindow)
  expect(asksForSubject(s)).toBe(false)
  expect(s).toMatch(/grades 10–11/)
})

test('case 2: a class with no grade level is outside the window too', () => {
  expect(note([course({ id: '1', grade_level: null, grade: 'A' })])).toBe(UC_VIEW_EMPTY_COPY.outsideWindow)
})

test('case 3: every grade-10/11 class lacks a subject → today\'s sentence, unchanged', () => {
  expect(note([
    course({ id: '1', subject: null, grade: 'A' }),
    course({ id: '2', grade_level: 10, subject: null, grade: '' }),
  ])).toBe(UC_VIEW_EMPTY_COPY.noSubjects)
  // Hard-coded on purpose: the plan says these two must not change.
  expect(UC_VIEW_EMPTY_COPY.noSubjects).toBe(
    'None of the classes above are marked with an a–g subject area yet, so there is nothing for UC to count. Open a class to set it.',
  )
  expect(ucGpaEmptyNote(0, ucGpa([]))).toBe(
    'Add classes above and set each one’s a–g subject area to see the GPA UC will calculate.',
  )
})

test('case 4: some lack a subject, the rest are ungraded → the subject reason comes first', () => {
  const s = note([
    course({ id: '1', subject: null, grade: 'A' }),
    course({ id: '2' }),
    course({ id: '3', grade_level: 10, subject: 'b' }),
  ])
  const subj = s.indexOf(UC_VIEW_COPY.unclassified(1).trim())
  const grades = s.indexOf(UC_VIEW_COPY.ungraded(2).trim())
  expect(subj).toBeGreaterThan(-1)
  expect(grades).toBeGreaterThan(subj)
  expect(s).toContain(UC_VIEW_EMPTY_COPY.setSubject.trim())
  // Not "none of the classes are marked": two of them are.
  expect(s).not.toContain(UC_VIEW_EMPTY_COPY.noSubjects)
})

test('invariant: the note names a missing subject whenever a grade-10/11 class lacks one, and only then', () => {
  const grades = ['', 'A++', 'pass']
  const subjects: (Course['subject'])[] = [null, 'a']
  const levels: (number | null)[] = [9, 10, 11, null]
  // Every pair of courses built from these shapes that leaves the GPA null.
  const shapes: Course[] = []
  let i = 0
  for (const grade of grades) for (const subject of subjects) for (const grade_level of levels) {
    shapes.push(course({ id: String(i++), grade, subject, grade_level }))
  }
  shapes.push(course({ id: 'nine-a', grade_level: 9, grade: 'A' }))
  let checked = 0
  for (const a of shapes) for (const b of shapes) {
    const list = [a, b]
    const g = ucGpa(list)
    if (g.unweighted != null) continue
    const s = ucGpaEmptyNote(list.length, g)
    expect(asksForSubject(s), JSON.stringify(g)).toBe(g.unclassified > 0)
    if (g.ungraded > 0) expect(s).toContain(UC_VIEW_COPY.ungraded(g.ungraded).trim())
    if (g.unreadable > 0) expect(s).toContain(UC_VIEW_COPY.unreadable(g.unreadable).trim())
    checked++
  }
  expect(checked).toBeGreaterThan(100)
})

test('case 7: ucGpaEmptyNote is used only for the null figure; ProfilePage keeps no copy of its own', () => {
  const src = readFileSync('src/app/ProfilePage.tsx', 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  expect(src).toMatch(/ucgpa\.unweighted == null \?[\s\S]{0,200}ucGpaEmptyNote\(courses\.length, ucgpa\)/)
  expect(src).toMatch(/ucGpaBasisNote\(ucgpa\)/)
  expect(src).not.toMatch(/None of the classes above are marked/)
  expect(src).not.toMatch(/Add classes above and set each one/)
})
