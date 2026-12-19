/**
 * Item #85: the accessible names of icon buttons in repeated rows. Pure logic,
 * no browser. Asserts the shape of the names (verb first, row name after,
 * noun fallback when the name is blank), never the exact words, which the
 * copywriter owns.
 */
import { test, expect } from '@playwright/test'
import {
  COMMENT_ROW_NAMES,
  DOCUMENT_ROW_NAMES,
  ENTRY_ROW_NAMES,
  RECOMMENDER_ROW_NAMES,
  SCORE_ROW_NAMES,
  rowActionName,
} from '../src/app/row-actions-copy'

const BLANKS = ['', '   ', null, undefined] as const

/** No trailing or doubled space, no "undefined"/"null" leaking through. */
function wellFormed(name: string) {
  expect(name).toBe(name.trim())
  expect(name).not.toMatch(/\s{2,}/)
  expect(name).not.toMatch(/undefined|null/)
}

test('a row name follows the verb, so the tooltip word stays first (label-in-name)', () => {
  const cases: Array<[string, string, string]> = [
    [ENTRY_ROW_NAMES.moveUp('Robotics', 'activity'), 'Move up', 'Robotics'],
    [ENTRY_ROW_NAMES.moveDown('Robotics', 'activity'), 'Move down', 'Robotics'],
    [ENTRY_ROW_NAMES.edit('National Merit', 'honor'), 'Edit', 'National Merit'],
    [ENTRY_ROW_NAMES.remove('Robotics', 'activity'), 'Delete', 'Robotics'],
    [SCORE_ROW_NAMES.edit('AP', 'Biology', '5'), 'Edit', 'Biology'],
    [SCORE_ROW_NAMES.remove('SAT', null, '1450'), 'Delete', 'SAT'],
    [RECOMMENDER_ROW_NAMES.edit('Ms. Rivera'), 'Edit', 'Ms. Rivera'],
    [RECOMMENDER_ROW_NAMES.remove('Ms. Rivera'), 'Delete', 'Ms. Rivera'],
    [DOCUMENT_ROW_NAMES.open('Transcript.pdf'), 'Open', 'Transcript.pdf'],
    [DOCUMENT_ROW_NAMES.remove('Transcript.pdf'), 'Delete', 'Transcript.pdf'],
    [COMMENT_ROW_NAMES.reply('Eli Editor'), 'Reply', 'Eli Editor'],
    [COMMENT_ROW_NAMES.resolve('Eli Editor'), 'Resolve', 'Eli Editor'],
    [COMMENT_ROW_NAMES.reopen('Eli Editor'), 'Reopen', 'Eli Editor'],
    [COMMENT_ROW_NAMES.remove('Eli Editor'), 'Delete', 'Eli Editor'],
  ]
  for (const [name, verb, row] of cases) {
    expect(name.startsWith(`${verb} `), name).toBe(true)
    expect(name).toContain(row)
    wellFormed(name)
  }
})

test('different rows get different names', () => {
  expect(ENTRY_ROW_NAMES.remove('Robotics', 'activity')).not.toBe(ENTRY_ROW_NAMES.remove('Debate', 'activity'))
  // Two sittings of one test differ by score, so they still get two names.
  expect(SCORE_ROW_NAMES.remove('SAT', null, '1450')).not.toBe(SCORE_ROW_NAMES.remove('SAT', null, '1520'))
  expect(SCORE_ROW_NAMES.edit('AP', 'Biology', '5')).not.toBe(SCORE_ROW_NAMES.edit('AP', 'Chemistry', '5'))
  expect(RECOMMENDER_ROW_NAMES.remove('A')).not.toBe(RECOMMENDER_ROW_NAMES.remove('B'))
  expect(DOCUMENT_ROW_NAMES.open('a.pdf')).not.toBe(DOCUMENT_ROW_NAMES.open('b.pdf'))
  expect(COMMENT_ROW_NAMES.remove('Sana')).not.toBe(COMMENT_ROW_NAMES.remove('Eli'))
})

test('a blank row name falls back to the noun, never a trailing space or "undefined"', () => {
  for (const blank of BLANKS) {
    expect(rowActionName('Delete', blank, 'thing')).toBe(`Delete thing`)
    for (const kind of ['activity', 'honor'] as const) {
      const n = ENTRY_ROW_NAMES.remove(blank, kind)
      expect(n.endsWith(ENTRY_ROW_NAMES.fallback[kind])).toBe(true)
      wellFormed(n)
    }
    for (const n of [RECOMMENDER_ROW_NAMES.edit(blank), RECOMMENDER_ROW_NAMES.remove(blank)]) {
      expect(n.endsWith(RECOMMENDER_ROW_NAMES.fallback)).toBe(true)
      wellFormed(n)
    }
    for (const n of [DOCUMENT_ROW_NAMES.open(blank), DOCUMENT_ROW_NAMES.remove(blank)]) {
      expect(n.endsWith(DOCUMENT_ROW_NAMES.fallback)).toBe(true)
      wellFormed(n)
    }
    for (const f of [COMMENT_ROW_NAMES.reply, COMMENT_ROW_NAMES.resolve, COMMENT_ROW_NAMES.reopen, COMMENT_ROW_NAMES.remove]) {
      const n = f(blank)
      expect(n.endsWith(COMMENT_ROW_NAMES.fallback)).toBe(true)
      wellFormed(n)
    }
    const s = SCORE_ROW_NAMES.remove(blank, blank, blank)
    expect(s.endsWith(SCORE_ROW_NAMES.fallback)).toBe(true)
    wellFormed(s)
  }
  // A score with no value shows "—"; the name leaves the dash out.
  const dash = SCORE_ROW_NAMES.remove('ACT', null, '—')
  expect(dash).not.toContain('—')
  wellFormed(dash)
})

/* Item #89: one author usually writes most comments on an essay, so the name
 * also carries a short excerpt of the comment's visible text. */
test.describe('#89 comment names carry a body excerpt', () => {
  const VERBS = [
    [COMMENT_ROW_NAMES.reply, 'Reply'],
    [COMMENT_ROW_NAMES.resolve, 'Resolve'],
    [COMMENT_ROW_NAMES.reopen, 'Reopen'],
    [COMMENT_ROW_NAMES.remove, 'Delete'],
  ] as const
  const LONG = 'This opening paragraph spends far too long on the summer before it reaches the point'

  test('a blank body gives exactly the author-only name: no colon, quotes or trailing space', () => {
    for (const blank of BLANKS) {
      for (const [f] of VERBS) {
        for (const author of ['Sana Student', null]) {
          expect(f(author, blank)).toBe(f(author))
          wellFormed(f(author, blank))
        }
      }
      expect(COMMENT_ROW_NAMES.excerpt(blank)).toBe('')
    }
    expect(COMMENT_ROW_NAMES.excerpt(' \n\t ')).toBe('')
  })

  test('the verb stays first and the author and excerpt follow', () => {
    for (const [f, verb] of VERBS) {
      const n = f('Sana Student', 'Strong hook')
      expect(n.startsWith(`${verb} `), n).toBe(true)
      expect(n.startsWith(f('Sana Student')), n).toBe(true)
      expect(n).toContain('Strong hook')
      expect(n.indexOf('Sana Student')).toBeLessThan(n.indexOf('Strong hook'))
      wellFormed(n)
    }
  })

  test('a short body is used whole, with whitespace collapsed and no ellipsis', () => {
    expect(COMMENT_ROW_NAMES.excerpt('  Strong\n hook   here ')).toBe('Strong hook here')
    const exact = 'x'.repeat(COMMENT_ROW_NAMES.excerptMax)
    expect(COMMENT_ROW_NAMES.excerpt(exact)).toBe(exact)
    expect(COMMENT_ROW_NAMES.remove('Sana', 'Strong hook')).not.toContain('…')
  })

  test('a long body is cut on a word, within the limit, and ends with the ellipsis', () => {
    const e = COMMENT_ROW_NAMES.excerpt(LONG)
    expect(e.endsWith('…')).toBe(true)
    const kept = e.slice(0, -1)
    expect(Array.from(kept).length).toBeLessThanOrEqual(COMMENT_ROW_NAMES.excerptMax)
    expect(kept).toBe(kept.trim())
    // Ends on a whole word of the body.
    expect(LONG.startsWith(kept)).toBe(true)
    expect(LONG[kept.length]).toBe(' ')
    const n = COMMENT_ROW_NAMES.remove('Sana Student', LONG)
    expect(n).toContain(e)
    expect(n).not.toContain(LONG)
    wellFormed(n)
  })

  test('a long body with no space is hard-cut without splitting an emoji', () => {
    const solid = 'a'.repeat(60)
    const e = COMMENT_ROW_NAMES.excerpt(solid)
    expect(e).toBe('a'.repeat(COMMENT_ROW_NAMES.excerptMax) + '…')
    // An emoji (two UTF-16 units) straddling the cut is kept or dropped whole.
    const emoji = 'b'.repeat(COMMENT_ROW_NAMES.excerptMax - 1) + '😀😀' + 'c'.repeat(10)
    const k = COMMENT_ROW_NAMES.excerpt(emoji).slice(0, -1)
    expect(Array.from(k).length).toBe(COMMENT_ROW_NAMES.excerptMax)
    expect(k.endsWith('😀')).toBe(true)
    expect(/[\uD800-\uDBFF]$/.test(k)).toBe(false)
    wellFormed(COMMENT_ROW_NAMES.remove('Sana', emoji))
  })

  test('a missing author still uses the noun fallback, with the excerpt after it', () => {
    for (const blank of BLANKS) {
      const n = COMMENT_ROW_NAMES.remove(blank, 'Strong hook')
      expect(n.startsWith(`Delete ${COMMENT_ROW_NAMES.fallback}`)).toBe(true)
      expect(n).toContain('Strong hook')
      wellFormed(n)
    }
  })

  test('one author, different bodies: different names', () => {
    const names = ['first note', 'second note', 'third note'].map((b) => COMMENT_ROW_NAMES.remove('Sana', b))
    expect(new Set(names).size).toBe(3)
  })
})
