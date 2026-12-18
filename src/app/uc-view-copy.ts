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
    ` ${n} class${n === 1 ? '' : 'es'} in grades 10–11 have no a–g area set and are left out.`,
  ungraded: (n: number) =>
    n === 1
      ? ' 1 class in grades 10–11 has no grade yet and is left out.'
      : ` ${n} classes in grades 10–11 have no grade yet and are left out.`,
  unreadable: (n: number) => ` ${n} grade${n === 1 ? '' : 's'} could not be read.`,
  honorsDropped: (n: number) =>
    ` ${n} honors semester${n === 1 ? '' : 's'} fell outside UC's cap.`,
} as const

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
