/**
 * #120: the Notes board's stacking rules, as pure logic (no browser, no DB).
 * - nextNoteZ: a new note's z is above every note on the board (done 2, 4).
 * - boardDrawOrder: back to front by z, and on equal z the most recently
 *   updated note is painted last, so it is on top (done 5).
 */
import { test, expect } from '@playwright/test'
import { boardDrawOrder, nextNoteZ } from '../src/app/notes/notes-order'

const n = (id: string, z: number, updated_at: string) => ({ id, z, updated_at })

test('nextNoteZ is highest z + 1, and 1 on an empty board', () => {
  expect(nextNoteZ([])).toBe(1)
  expect(nextNoteZ([n('a', 0, '2026-01-01T00:00:00Z')])).toBe(1)
  expect(nextNoteZ([n('a', 0, '2026-01-01T00:00:00Z'), n('b', 7, '2026-01-01T00:00:00Z'), n('c', 3, '2026-01-01T00:00:00Z')])).toBe(8)
})

test('invariant: no board where the new z is <= an existing z', () => {
  const zs = [-5, -1, 0, 0, 1, 2, 9, 40, 41]
  // Every board of 3 notes drawn from these values, repeats and order included.
  for (const a of zs) for (const b of zs) for (const c of zs) {
    const board = [a, b, c].map((z, i) => n(String(i), z, '2026-01-01T00:00:00Z'))
    const z = nextNoteZ(board)
    for (const o of board) expect(z, `board ${[a, b, c]}`).toBeGreaterThan(o.z)
  }
})

test('boardDrawOrder: lower z first; on equal z, least recently updated first', () => {
  const order = boardDrawOrder([
    n('newest-z0', 0, '2026-12-18T09:00:00Z'), // fetchNotes gives newest first
    n('high', 5, '2026-01-01T00:00:00Z'),
    n('oldest-z0', 0, '2026-12-01T09:00:00Z'),
    n('mid-z0', 0, '2026-12-10T09:00:00Z'),
  ])
  expect(order.map((x) => x.id)).toEqual(['oldest-z0', 'mid-z0', 'newest-z0', 'high'])
})

test('boardDrawOrder keeps the input order on a full tie and does not mutate its input', () => {
  const input = [n('a', 1, '2026-12-01T00:00:00Z'), n('b', 1, '2026-12-01T00:00:00Z')]
  const copy = input.map((x) => ({ ...x }))
  expect(boardDrawOrder(input).map((x) => x.id)).toEqual(['a', 'b'])
  expect(input).toEqual(copy)
})
