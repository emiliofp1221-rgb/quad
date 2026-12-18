/**
 * #129: which students Today's "Unread messages" lists, and in what order.
 * Pure logic, no browser or database.
 */
import { test, expect } from '@playwright/test'
import { unreadStudents } from '../src/lib/caseload-signals'
import { CHAT_COPY } from '../src/lib/chat-copy'

const rows = [
  { workspace_id: 'w-cal', student_name: 'Cal' },
  { workspace_id: 'w-ana', student_name: 'Ana' },
  { workspace_id: 'w-ben', student_name: 'Ben' },
  { workspace_id: 'w-dee', student_name: null },
]

test('only advised students with a count above 0, most first, then A–Z', () => {
  const counts = new Map([
    ['w-cal', 1], ['w-ana', 0], ['w-ben', 1], ['w-dee', 3],
    ['w-gone', 9], // a count for a workspace not on the caseload is dropped
  ])
  expect(unreadStudents(rows, counts).map((r) => [r.workspace_id, r.unread])).toEqual([
    ['w-dee', 3], ['w-ben', 1], ['w-cal', 1],
  ])
})

test('no counts: no rows (the section is not rendered)', () => {
  expect(unreadStudents(rows, new Map())).toEqual([])
})

test('the words say who wrote, and the roster name carries the count', () => {
  expect(CHAT_COPY.unreadRow(1)).not.toBe(CHAT_COPY.unreadRow(2))
  expect(CHAT_COPY.unreadRow(12)).toContain('12')
  expect(CHAT_COPY.messageUnread('Ben Ito', 2)).toContain('Ben Ito')
  expect(CHAT_COPY.messageUnread('Ben Ito', 2)).toContain('2')
  expect(CHAT_COPY.messageUnread('Ben Ito', 2).startsWith(CHAT_COPY.message('Ben Ito'))).toBe(true)
  expect(CHAT_COPY.messageUnread('  ', 1)).toContain(CHAT_COPY.fallbackName)
})
