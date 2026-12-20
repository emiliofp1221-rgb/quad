/**
 * Work item #154, done 3: the one recipient filter for decision notices.
 * Pure logic, no browser. Plus a source-wiring check that every notifyUsers
 * call in DecisionsPage builds its recipients with decisionRecipients (done 5).
 */
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decisionRecipients, outcomeNoticeRecipients } from '../src/lib/decision-recipients'
import type { WorkspaceMember } from '../src/lib/types'

type M = Pick<WorkspaceMember, 'user_id' | 'role' | 'perms'>
const m = (user_id: string, role: M['role'], perms: M['perms'] = {}): M => ({ user_id, role, perms })

test('an explicit decisions none is excluded, whatever the role', () => {
  expect(
    decisionRecipients([
      m('parent', 'supporter', { decisions: 'none' }),
      m('counselor', 'advisor', { decisions: 'none' }),
      m('other', 'teacher', { decisions: 'none' }),
      m('observer', 'viewer', { decisions: 'none' }),
    ]),
  ).toEqual([])
})

test('the role default applies when perms is unset', () => {
  // Every role's default for decisions is at least 'view' (permissions.ts).
  expect(
    decisionRecipients([m('parent', 'supporter'), m('counselor', 'advisor'), m('other', 'teacher'), m('observer', 'viewer')]),
  ).toEqual(['parent', 'counselor', 'other', 'observer'])
  // perms with other modules set still falls back to the default for decisions.
  expect(decisionRecipients([m('parent', 'supporter', { finance: 'none' })])).toEqual(['parent'])
})

test('the owner is included; explicit view, comment and edit are included', () => {
  expect(
    decisionRecipients([
      m('student', 'owner'),
      m('a', 'viewer', { decisions: 'view' }),
      m('b', 'supporter', { decisions: 'comment' }),
      m('c', 'advisor', { decisions: 'edit' }),
      m('d', 'supporter', { decisions: 'none' }),
    ]),
  ).toEqual(['student', 'a', 'b', 'c'])
})

test('DecisionsPage: every notification and outcome/commit activity row goes through the Decisions gate', () => {
  const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../src/app/DecisionsPage.tsx'), 'utf8')
  const notifies = src.split('notifyUsers({').slice(1)
  expect(notifies.length).toBeGreaterThanOrEqual(2)
  for (const call of notifies)
    expect(call.slice(0, call.indexOf('})'))).toMatch(/userIds:\s*(decisionRecipients\(members\)|outcomeNoticeRecipients\(members,)/)
  expect(src).not.toMatch(/members\.map\(\(m\)\s*=>\s*m\.user_id\)/)
  const logs = src.split('logActivity({').slice(1)
  expect(logs.length).toBeGreaterThanOrEqual(3)
  for (const call of logs) expect(call.slice(0, call.indexOf('})'))).toMatch(/entityType:\s*'decision'/)
})

// #153: deferred, waitlisted and denied go only to advisors who can view Decisions.
const everyone = (): M[] => [
  m('student', 'owner'),
  m('counselor', 'advisor'),
  m('blocked', 'advisor', { decisions: 'none' }),
  m('parent', 'supporter'),
  m('teacher', 'teacher'),
  m('observer', 'viewer'),
]

test('#153 deferred, waitlisted, denied: only advisors with Decisions view', () => {
  for (const o of ['deferred', 'waitlisted', 'denied'] as const) {
    expect(outcomeNoticeRecipients(everyone(), o)).toEqual(['counselor'])
    // An advisor explicitly given view, comment or edit is in; none is out.
    expect(
      outcomeNoticeRecipients(
        [m('a', 'advisor', { decisions: 'edit' }), m('b', 'advisor', { decisions: 'comment' }), m('c', 'advisor', { decisions: 'none' })],
        o,
      ),
    ).toEqual(['a', 'b'])
    // A parent given edit on Decisions still never gets a pending or denial notice.
    expect(outcomeNoticeRecipients([m('p', 'supporter', { decisions: 'edit' }), m('v', 'viewer', { decisions: 'edit' })], o)).toEqual([])
  }
})

test('#153 accepted keeps #154 recipients: everyone who can view Decisions', () => {
  expect(outcomeNoticeRecipients(everyone(), 'accepted')).toEqual(decisionRecipients(everyone()))
  expect(outcomeNoticeRecipients(everyone(), 'accepted')).toEqual(['student', 'counselor', 'parent', 'teacher', 'observer'])
})
