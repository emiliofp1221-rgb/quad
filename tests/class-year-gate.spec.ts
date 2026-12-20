/** #170: who owes the class-year question. Pure logic, no browser or database. */
import { test, expect } from '@playwright/test'
import { classYearTarget, needsClassYear } from '../src/auth/class-year-gate'

type M = { role: 'owner' | 'advisor' | 'supporter' | 'teacher' | 'viewer'; workspace_id: string; workspace: { grad_year: number | null } | null }
const owned = (id: string, grad_year: number | null): M => ({ role: 'owner', workspace_id: id, workspace: { grad_year } })
const member = (role: M['role'], id: string, grad_year: number | null): M => ({ role, workspace_id: id, workspace: { grad_year } })

test('an invited student (not onboarded, owned workspace with no year) owes it', () => {
  expect(needsClassYear({ onboarded: false }, [owned('a', null)])).toBe(true)
})

test('an onboarded account is never asked, even with a null year', () => {
  expect(needsClassYear({ onboarded: true }, [owned('a', null)])).toBe(false)
})

test('a workspace that already has a year is never asked about', () => {
  expect(needsClassYear({ onboarded: false }, [owned('a', 2028)])).toBe(false)
})

test('counselors, parents, teachers and viewers own no workspace, so are never asked', () => {
  for (const role of ['advisor', 'supporter', 'teacher', 'viewer'] as const) {
    expect(needsClassYear({ onboarded: false }, [member(role, 'x', null)])).toBe(false)
  }
})

test('no profile yet, or no memberships: not asked', () => {
  expect(needsClassYear(null, [owned('a', null)])).toBe(false)
  expect(needsClassYear({ onboarded: false }, [])).toBe(false)
})

test('the target is the active workspace when it qualifies, else the first owned one with no year', () => {
  const ms = [member('advisor', 'adv', null), owned('a', 2027), owned('b', null), owned('c', null)]
  expect(classYearTarget(ms, 'c')).toBe('c')
  expect(classYearTarget(ms, 'a')).toBe('b')
  expect(classYearTarget(ms, 'adv')).toBe('b')
  expect(classYearTarget(ms, null)).toBe('b')
  expect(classYearTarget([owned('a', 2027)], 'a')).toBeNull()
})

test('only a loaded null year counts: a workspace row without the column is not a missing year', () => {
  const noColumn = { role: 'owner' as const, workspace_id: 'a', workspace: {} as { grad_year: number | null } }
  expect(needsClassYear({ onboarded: false }, [noColumn])).toBe(false)
  expect(needsClassYear({ onboarded: false }, [{ role: 'owner', workspace_id: 'a', workspace: null }])).toBe(false)
})
