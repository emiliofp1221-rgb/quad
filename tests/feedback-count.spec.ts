/**
 * Item #136: essay feedback has one name and one count.
 *
 * - done 3: openFeedback counts a row only when it is a root thread, open, on
 *   the open version (or null-draft) and visible to me. Any kind, any tag.
 * - done 4: unreadFeedback keeps its own scope (replies and every version
 *   count), shared by the Essays list and the rail's Unread chip.
 * - openVersionId picks the version the essay page opens on, so the list counts
 *   the same version the rail shows.
 * - done 1, 2, 7: FEEDBACK_COPY / PEOPLE_COMMENTS hold the word; no string a
 *   student reads calls essay feedback "note(s)". Specs assert the constants.
 * - done 6: Today's people action opens the essay's Feedback rail when the
 *   feedback sits on one essay, and the Essays list when it spans two or more.
 *
 * Pure functions and source scans: no browser, no backend.
 */
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { openFeedback, unreadFeedback, openVersionId } from '../src/lib/feedback'
import { FEEDBACK_COPY } from '../src/lib/feedback-copy'
import { ALL_CLEAR, PEOPLE_COMMENTS } from '../src/lib/brief-copy'
import { composeBrief, type BriefInput } from '../src/lib/brief'
import { essayFeedbackPath, ESSAYS_PATH } from '../src/lib/essay-links'
import type { Comment, Essay, ListSchool } from '../src/lib/types'

const ME = 'me'
const ELI = 'eli'
const A = 'draft-a'
const B = 'draft-b'

const row = (id: string, over: Partial<Comment> = {}): Comment => ({
  id,
  workspace_id: 'w',
  entity_type: 'essay',
  entity_id: 'e1',
  parent_id: null,
  author_id: ELI,
  body: id,
  kind: 'comment',
  anchor: null,
  suggestion: null,
  status: 'open',
  visibility: 'shared',
  tag: null,
  draft_id: B,
  created_at: '2026-12-10T10:00:00Z',
  updated_at: '',
  ...over,
})

/** One essay, two drafts (B open), every kind of row the plan names. */
const SEED: Comment[] = [
  row('anchored', { anchor: { quote: 'x' } }),
  row('suggestion', { kind: 'suggestion', anchor: { quote: 'y' }, suggestion: { original: 'y', replacement: 'Y' } }),
  row('praise', { tag: 'praise' }),
  row('question', { tag: 'question', anchor: { quote: 'z' } }),
  row('legacy-null-draft', { draft_id: null }),
  row('mine-private', { author_id: ME, visibility: 'private' }),
  row('resolved-root', { status: 'resolved' }),
  row('reply-on-resolved', { parent_id: 'resolved-root', author_id: ME }),
  row('reply-on-open', { parent_id: 'anchored', author_id: ME }),
  row('other-draft', { draft_id: A }),
  row('others-private', { visibility: 'private' }),
  row('accepted-suggestion', { kind: 'suggestion', status: 'accepted' }),
]

test('done 3: openFeedback keeps open root threads on the open version that I can see, any kind', () => {
  const ids = openFeedback(SEED, { draftId: B, userId: ME }).map((c) => c.id)
  // Hard-coded, not derived from the helper.
  expect(ids).toEqual(['anchored', 'suggestion', 'praise', 'question', 'legacy-null-draft', 'mine-private'])
})

test('done 3: the other version counts only its own and the null-draft rows', () => {
  const ids = openFeedback(SEED, { draftId: A, userId: ME }).map((c) => c.id)
  expect(ids).toEqual(['legacy-null-draft', 'other-draft'])
})

test('done 3: no draft open (essay without versions) counts only null-draft rows', () => {
  expect(openFeedback(SEED, { draftId: null, userId: ME }).map((c) => c.id)).toEqual(['legacy-null-draft'])
})

test('done 3: someone else does not see my private row', () => {
  const ids = openFeedback(SEED, { draftId: B, userId: ELI }).map((c) => c.id)
  expect(ids).not.toContain('mine-private')
  expect(ids).toContain('others-private')
})

test('done 3: a reply never counts, even when its root is resolved and the reply is open', () => {
  for (const userId of [ME, ELI, null]) {
    for (const draftId of [A, B, null]) {
      const ids = openFeedback(SEED, { draftId, userId }).map((c) => c.id)
      expect(ids.some((id) => id.startsWith('reply-'))).toBe(false)
    }
  }
})

test('done 4: unreadFeedback counts replies and every version, never my own or a private row of someone else', () => {
  const rows: Comment[] = [
    row('old', { created_at: '2026-12-01T00:00:00Z' }),
    row('new-root', { created_at: '2026-12-12T00:00:00Z' }),
    row('new-reply', { parent_id: 'old', created_at: '2026-12-12T00:00:00Z' }),
    row('new-other-draft', { draft_id: A, created_at: '2026-12-12T00:00:00Z' }),
    row('new-mine', { author_id: ME, created_at: '2026-12-12T00:00:00Z' }),
    row('new-private-other', { visibility: 'private', created_at: '2026-12-12T00:00:00Z' }),
    row('new-resolved', { status: 'resolved', created_at: '2026-12-12T00:00:00Z' }),
  ]
  const ids = unreadFeedback(rows, { userId: ME, lastViewed: '2026-12-05T00:00:00Z' }).map((c) => c.id)
  expect(ids).toEqual(['new-root', 'new-reply', 'new-other-draft', 'new-resolved'])
  // Never looked: everything by someone else that I can see is new.
  const all = unreadFeedback(rows, { userId: ME, lastViewed: null }).map((c) => c.id)
  expect(all).toEqual(['old', 'new-root', 'new-reply', 'new-other-draft', 'new-resolved'])
})

test('openVersionId: the active version if it is live, else the first live one by number, else null', () => {
  const d = (id: string, draft_number: number, frozen = false) => ({ id, draft_number, frozen })
  expect(openVersionId('b', [d('a', 1), d('b', 2)])).toBe('b')
  expect(openVersionId('b', [d('b', 2, true), d('c', 3), d('a', 1)])).toBe('a')
  expect(openVersionId(null, [d('c', 3), d('a', 1, true)])).toBe('c')
  expect(openVersionId('a', [])).toBe(null)
  expect(openVersionId(null, [d('a', 1, true)])).toBe(null)
})

/* ---------------- words ---------------- */

const NOTE = /\bnotes?\b/i

test('done 1, 2: FEEDBACK_COPY says feedback, never note(s)', () => {
  const strings = [
    FEEDBACK_COPY.word,
    FEEDBACK_COPY.action,
    FEEDBACK_COPY.listWaiting(1),
    FEEDBACK_COPY.listWaiting(6),
    FEEDBACK_COPY.listNew(1),
    FEEDBACK_COPY.listNew(3),
  ]
  for (const s of strings) {
    expect(s).toMatch(/feedback/i)
    expect(s).not.toMatch(NOTE)
  }
  // The list labels carry their number.
  expect(FEEDBACK_COPY.listWaiting(6)).toContain('6')
  expect(FEEDBACK_COPY.listNew(3)).toContain('3')
})

test('done 1: PEOPLE_COMMENTS takes its word and action from FEEDBACK_COPY', () => {
  expect(PEOPLE_COMMENTS.action).toBe(FEEDBACK_COPY.action)
  for (const n of [1, 2, 8]) {
    for (const s of [PEOPLE_COMMENTS.left('Ms. Rivera', n), PEOPLE_COMMENTS.waiting(n)]) {
      expect(s).toContain(n === 1 ? FEEDBACK_COPY.one : FEEDBACK_COPY.many)
      expect(s).not.toMatch(NOTE)
      expect(s).not.toMatch(/\bcomments?\b/i)
    }
  }
  expect(ALL_CLEAR.deck).not.toMatch(NOTE)
  expect(ALL_CLEAR.deck).toMatch(/feedback/i)
})

test('the n = 1 people line says "it", never "them"', () => {
  expect(PEOPLE_COMMENTS.notAgreeing(1)).not.toMatch(/\bthem\b/)
  expect(PEOPLE_COMMENTS.notAgreeing(2)).toMatch(/\bthem\b/)
})

/** Source with comments stripped, so a code comment may still say "notes". */
const code = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
    .replace(/^\s*\/\/.*$/gm, '')

test('done 1, 2: no string a student or visitor reads calls essay feedback "note(s)"', () => {
  const essays = code('src/app/essays/EssaysPage.tsx')
  expect(essays).not.toMatch(/'(new )?notes?'/)
  expect(essays).not.toMatch(/notes? waiting/i)
  expect(essays).toMatch(/FEEDBACK_COPY\.listWaiting\(/)
  expect(essays).toMatch(/FEEDBACK_COPY\.listNew\(/)

  const mkt = code('src/marketing/StudentsMarketing.tsx')
  for (const banned of [/notes? waiting/i, /Read the notes/i, /left a note/i, /left six notes/i, /isn’t a note|is not a note/i, /leaving a note/i]) {
    expect(mkt).not.toMatch(banned)
  }

  const brief = readFileSync(new URL('../src/lib/brief.ts', import.meta.url), 'utf8')
  expect(brief).not.toMatch(/the notes are answered/i)
})

test('done 3, 4: the list, the rail and Today count through the shared helpers', () => {
  const essays = code('src/app/essays/EssaysPage.tsx')
  expect(essays).toMatch(/openFeedback\(/)
  expect(essays).toMatch(/unreadFeedback\(/)
  // The list query carries what the scope needs.
  expect(essays).toMatch(/select\('[^']*parent_id[^']*'\)/)
  expect(essays).toMatch(/select\('[^']*draft_id[^']*'\)/)
  expect(essays).not.toMatch(/c\.status === 'open'\)\.length/)

  const rail = code('src/app/essays/workbench/EssayWorkbench.tsx')
  expect(rail).toMatch(/openFeedback\(/)
  expect(rail).toMatch(/unreadFeedback\(/)
  expect(rail).not.toMatch(/openAnchored\.length \+ openSuggestions\.length/)

  const today = code('src/app/dash/StudentDashboard.tsx')
  expect(today).toMatch(/isOpenFeedback\(|openFeedback\(/)
})

/* ---------------- Today's people action ---------------- */

const school = (): ListSchool =>
  ({ id: 's1', workspace_id: 'w', name: 'Tufts', category: 'target', position: 0 }) as unknown as ListSchool

const essay = (id: string): Essay => ({
  id, workspace_id: 'w', title: 'Why Tufts?', prompt: '', word_limit: 150,
  kind: 'supplement', list_school_id: 's1', status: 'drafting', content: '',
  last_edited_by: null, last_edited_at: null, active_draft_id: null,
  on_deck_at: null, due_date: null, activity_entry_id: null, activity_section: null,
  uc_piq_number: null, created_at: '', updated_at: '',
})

const brief = (incoming: BriefInput['incomingComments']) =>
  composeBrief({
    firstName: 'Emma',
    schools: [school()],
    essays: [essay('e1'), essay('e2')],
    dated: [],
    incomingComments: incoming,
    outgoingAsks: [],
    incomingAsks: 0,
    othersInWorkspace: 1,
    userId: 'u1',
    now: new Date('2026-10-13T18:00:00'),
    lastFlourishOn: null,
    gradYear: null,
    committed: false,
    unreadMessages: 0,
  })

const fb = (essayId: string, author = 'Ms. Rivera') => ({ essayId, author, body: 'x', at: '' })

test('done 6: feedback on one essay opens that essay at its Feedback rail', () => {
  const people = brief([fb('e1'), fb('e1'), fb('e1', 'Dad')]).items.find((i) => i.lane === 'people')!
  expect(people.action?.label).toBe(FEEDBACK_COPY.action)
  expect(people.action?.to).toBe(essayFeedbackPath('e1'))
})

test('done 6: feedback across two essays opens the Essays list, where each row has its own count', () => {
  for (const incoming of [[fb('e1'), fb('e2')], [fb('e2', 'Dad'), fb('e1'), fb('e1')]]) {
    const people = brief(incoming).items.find((i) => i.lane === 'people')!
    expect(people.action?.label).toBe(FEEDBACK_COPY.action)
    expect(people.action?.to).toBe(ESSAYS_PATH)
  }
})
