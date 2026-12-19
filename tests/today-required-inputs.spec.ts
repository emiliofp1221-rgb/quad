/**
 * Today brief: required inputs (work item #130, slice 1, PR A).
 *
 * docs/quad/today-sentences.md lists every sentence composeBrief,
 * composeCounselorBrief and seasonMarker can return, with the facts each one
 * asserts. The inputs it flags as gaps are required now: a caller that leaves
 * one out is a compile error, not a silent fallback (#97 was gradYear left out).
 *
 * tsconfig covers src/ only, so the type itself is checked here by reading
 * brief.ts. The askedOfMe removal is checked by behaviour: the flourish gate
 * now counts the rows' own pending requests.
 *
 * Pure logic: no browser, no backend.
 */
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { composeCounselorBrief, type CounselorBriefInput } from '../src/lib/brief'
import type { CaseloadRow } from '../src/lib/caseload-signals'

const src = readFileSync('src/lib/brief.ts', 'utf8')

/** The body of `export interface <name> { … }`, top-level fields only. */
function fields(name: string): Map<string, string> {
  const start = src.indexOf(`export interface ${name} {`)
  expect(start, `${name} not found in brief.ts`).toBeGreaterThan(-1)
  const end = src.indexOf('\n}\n', start)
  const body = src.slice(start, end)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
  const out = new Map<string, string>()
  for (const m of body.matchAll(/^ {2}(\w+)(\??):\s*(.+)$/gm)) out.set(m[1], `${m[2]}:${m[3]}`)
  return out
}

/** The flagged rows of the table: each must be declared, and without `?`. */
const REQUIRED = {
  BriefInput: ['gradYear', 'now', 'lastFlourishOn'],
  CounselorBriefInput: ['now', 'lastFlourishOn', 'firstInQueue'],
} as const

for (const [iface, keys] of Object.entries(REQUIRED)) {
  test(`${iface}: every flagged input is required`, () => {
    const f = fields(iface)
    for (const k of keys) {
      expect(f.has(k), `${iface}.${k} is declared`).toBe(true)
      expect(f.get(k)!.startsWith('?'), `${iface}.${k} must not be optional`).toBe(false)
    }
  })
}

test('BriefInput carries no field that no sentence reads; CounselorBriefInput no second copy of the asks', () => {
  const s = fields('BriefInput')
  expect(s.has('requirements')).toBe(false)
  expect(s.has('tasks')).toBe(false)
  expect(fields('CounselorBriefInput').has('askedOfMe')).toBe(false)
})

test('no fallback is left for a flagged input', () => {
  expect(src).not.toMatch(/input\.now\s*\?\?/)
  expect(src).not.toMatch(/input\.gradYear\s*\?\?/)
  expect(src).not.toMatch(/input\.lastFlourishOn\s*\?\?/)
  // seasonMarker's class year is a required parameter (null = not saved).
  expect(src).toMatch(/export function seasonMarker\(now: Date, gradYear: number \| null\)/)
})

/* ---------- askedOfMe is the rows' own count ---------- */

const row = (over: Partial<CaseloadRow> = {}): CaseloadRow => ({
  workspace_id: 'w1', workspace_name: 'Jordan', grad_year: 2027, student_id: 'u9',
  student_name: 'Jordan Reyes', student_email: null, my_role: 'advisor',
  schools_total: 6, schools_submitted: 0, reqs_total: 0, reqs_done: 0, reqs_overdue: 0,
  essays_total: 4, essays_not_started: 1, essays_drafting: 2, essays_in_review: 1,
  essays_final: 0, drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0,
  tasks_assigned_to_me: 0, next_deadline: null, next_deadline_title: null,
  last_activity_at: '2026-10-13T09:00:00Z', net_price_total: null,
  ...over,
})

const input = (rows: CaseloadRow[]): CounselorBriefInput => ({
  counselorFirstName: 'Marcus',
  rows,
  queueLength: 0,
  firstInQueue: null,
  userId: 'c1',
  now: new Date('2026-10-13T18:00:00'),
  lastFlourishOn: null,
})

test('the counselor flourish gate counts the pending requests on the rows, not a number passed beside them', () => {
  const calm = composeCounselorBrief(input([row()]))
  const asked = composeCounselorBrief(input([row({ my_pending_requests: 2 })]))
  // Same path, same deck, except the flourish may only close the calm one.
  expect(calm.headline).toBe(asked.headline)
  expect(calm.deck.length).toBeGreaterThan(asked.deck.length)
  expect(calm.deck.startsWith(asked.deck)).toBe(true)
})
