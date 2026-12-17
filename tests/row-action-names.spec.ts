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
