/* #149: the parent Today subtitle's verb agrees with its noun.
   "1 thing needs you" / "2 things need you", via PARENT_TODAY in brief-copy.ts.
   Logic spec: no browser, no database. */
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { PARENT_TODAY } from '../src/lib/brief-copy'

/** True when "N thing(s) need(s) you" agrees: singular noun with "needs",
    plural noun with "need". Count and noun must also match. */
function agrees(text: string, n: number): boolean {
  const m = /^(\d+) (thing|things) (needs|need) you$/.exec(text)
  if (!m) return false
  const [, count, noun, verb] = m
  if (Number(count) !== n) return false
  if (n === 1) return noun === 'thing' && verb === 'needs'
  return noun === 'things' && verb === 'need'
}

/** 64c7c0e's inline template, kept as a negative control for agrees(). */
const oldTemplate = (n: number) => `${n} thing${n === 1 ? '' : 's'} needs you`

test.describe('parent Today subtitle (#149)', () => {
  test('the old template fails the agreement check for 2 and 5', () => {
    expect(agrees(oldTemplate(1), 1)).toBe(true)
    expect(agrees(oldTemplate(2), 2)).toBe(false)
    expect(agrees(oldTemplate(5), 5)).toBe(false)
  })

  for (const n of [1, 2, 5]) {
    test(`PARENT_TODAY.tasks(${n}) agrees in number`, () => {
      expect(agrees(PARENT_TODAY.tasks(n), n)).toBe(true)
    })
  }

  test('the zero-task line still names the person', () => {
    expect(PARENT_TODAY.none('Ada')).toContain('Ada')
    expect(PARENT_TODAY.none('Ada')).not.toBe(PARENT_TODAY.none('Ben'))
  })

  test('ParentDashboard uses the constant, with no inline "needs you"', () => {
    const src = readFileSync('src/app/dash/ParentDashboard.tsx', 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1')
    expect(src).not.toMatch(/needs? you/)
    // #162: the line is picked by parentTodayLine (brief-copy.ts), which
    // returns the PARENT_TODAY constants (parent-today-unread.spec).
    expect(src).toMatch(/parentTodayLine\(/)
  })
})
