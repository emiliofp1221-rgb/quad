/**
 * The sentence under the figures in Profile > THE UC VIEW: what the UC GPA is
 * built from and what was left out. The copywriter owns these words.
 *
 * A blank grade is the normal state for a class in progress, so it gets its
 * own sentence (work item #113); "could not be read" is kept for a grade that
 * was typed but doesn't parse ("A++", "pass").
 */
import { spell } from '../lib/brief-copy'
import type { UCGpa } from '../lib/uc-facts'

export const UC_VIEW_COPY = {
  basis: (semesters: number) =>
    `From ${spell(semesters)} semester${semesters === 1 ? '' : 's'} of grades.`,
  unclassified: (n: number) =>
    n === 1
      ? ' 1 class in grades 10–11 has no a–g subject area set and is left out.'
      : ` ${n} classes in grades 10–11 have no a–g subject area set and are left out.`,
  ungraded: (n: number) =>
    n === 1
      ? ' 1 class in grades 10–11 has no grade yet and is left out.'
      : ` ${n} classes in grades 10–11 have no grade yet and are left out.`,
  unreadable: (n: number) => ` ${n} grade${n === 1 ? '' : 's'} could not be read.`,
  honorsDropped: (n: number) =>
    ` ${n} honors semester${n === 1 ? '' : 's'} fell outside UC's cap.`,
} as const

/**
 * What THE UC VIEW says when there is no figure to show (work item #116).
 * The reason depends on why nothing counted: no classes, no classes in grades
 * 10–11, no a–g area set, or no grades yet. A missing subject is always named
 * first, because it is the one the student must fix.
 */
export const UC_VIEW_EMPTY_COPY = {
  noClasses:
    'Add classes above and set each one’s a–g subject area to see the GPA UC will calculate.',
  noSubjects:
    'None of the classes above are marked with an a–g subject area yet, so there is nothing for UC to count. Open a class to set it.',
  outsideWindow:
    'UC counts only classes in grades 10–11, and none of the classes above are in those grades yet.',
  nothingYet: 'There is nothing for UC to count yet.',
  setSubject: ' Open a class to set its a–g subject area.',
} as const

/** The sentence shown in place of the figures when ucGpa(...).unweighted is null. */
export function ucGpaEmptyNote(courseCount: number, g: UCGpa): string {
  if (courseCount === 0) return UC_VIEW_EMPTY_COPY.noClasses
  if (g.unclassified === 0 && g.ungraded === 0 && g.unreadable === 0) {
    return UC_VIEW_EMPTY_COPY.outsideWindow
  }
  if (g.ungraded === 0 && g.unreadable === 0) return UC_VIEW_EMPTY_COPY.noSubjects
  return (
    UC_VIEW_EMPTY_COPY.nothingYet +
    (g.unclassified > 0 ? UC_VIEW_COPY.unclassified(g.unclassified) : '') +
    (g.ungraded > 0 ? UC_VIEW_COPY.ungraded(g.ungraded) : '') +
    (g.unreadable > 0 ? UC_VIEW_COPY.unreadable(g.unreadable) : '') +
    (g.unclassified > 0 ? UC_VIEW_EMPTY_COPY.setSubject : '')
  )
}

/** The whole note, in the order the page has always shown it. */
export function ucGpaBasisNote(g: UCGpa): string {
  return (
    UC_VIEW_COPY.basis(g.semesters) +
    (g.unclassified > 0 ? UC_VIEW_COPY.unclassified(g.unclassified) : '') +
    (g.ungraded > 0 ? UC_VIEW_COPY.ungraded(g.ungraded) : '') +
    (g.unreadable > 0 ? UC_VIEW_COPY.unreadable(g.unreadable) : '') +
    (g.honorsDropped > 0 ? UC_VIEW_COPY.honorsDropped(g.honorsDropped) : '')
  )
}
