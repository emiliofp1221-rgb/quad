/**
 * Grade → high-school class year, by the US school year (#87).
 *
 * A school year runs July to June. From July on, a senior graduates next
 * calendar year; from January to June, this year. Only local date parts are
 * read (getFullYear, getMonth), never UTC, so the class can't flip near
 * midnight for someone west or east of Greenwich.
 */

/** The grades a student can choose on onboarding, senior first. */
export const GRADES = [12, 11, 10, 9] as const

export type Grade = (typeof GRADES)[number]

/** The class year (year of high-school graduation) for `grade` on `date`. */
export function classYearFor(date: Date, grade: Grade): number {
  // getMonth() is zero-based: 6 is July.
  const senior = date.getMonth() >= 6 ? date.getFullYear() + 1 : date.getFullYear()
  return senior + (12 - grade)
}
