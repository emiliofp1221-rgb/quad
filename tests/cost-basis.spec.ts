/**
 * The cost-unit rules — what stops Quad claiming a tuition bill is a year's
 * cost of living.
 *
 * Pure-function tests, in the Playwright suite for the same reason
 * `brief.spec.ts`, `deadlines.spec.ts` and `uc.spec.ts` are: it is the repo's
 * only TS-aware runner. They import `cost-basis`, which has no supabase
 * import, so nothing here touches the network or the DB.
 *
 * What is guarded:
 *   1. the two units are never given the same name
 *   2. an unknown basis degrades to neutral wording — it is never assumed to
 *      be a full cost of attendance
 *   3. a mixed list is detected, because that is when a column of numbers
 *      reads as a ranking it has not earned
 *   4. the backfill/seed rule maps the catalog's tiers exactly
 */
import { test, expect } from '@playwright/test'
import {
  COST_BASIS_LABEL, COST_BASIS_SHORT, COST_BASIS_UNKNOWN_LABEL, MIXED_BASIS_NOTE,
  asCostBasis, costBasesMixed, costBasisFromTier, costBasisNote, costFigureLabel,
  isPartialCost, type CostBasis,
} from '../src/lib/cost-basis'

const row = (cost: number | null, cost_basis: string | null) => ({ cost, cost_basis })

/* ---------------- 1. the two units are never the same word ---------------- */

test('a cost of attendance and a tuition figure never share a label', () => {
  expect(COST_BASIS_LABEL.coa).not.toBe(COST_BASIS_LABEL.tuition_fees)
  expect(COST_BASIS_SHORT.coa).not.toBe(COST_BASIS_SHORT.tuition_fees)
  // The old wording is what caused this: it named both.
  for (const v of [...Object.values(COST_BASIS_LABEL), ...Object.values(COST_BASIS_SHORT)]) {
    expect(v.toLowerCase()).not.toContain('sticker')
  }
})

test('the tuition-only label says it is only tuition', () => {
  expect(COST_BASIS_LABEL.tuition_fees.toLowerCase()).toContain('tuition')
  expect(COST_BASIS_LABEL.coa.toLowerCase()).toContain('attendance')
})

test('only the tuition-only figure is flagged partial, and it says what it omits', () => {
  expect(isPartialCost('tuition_fees')).toBe(true)
  expect(isPartialCost('coa')).toBe(false)

  const note = costBasisNote('tuition_fees')!
  expect(note).toBeTruthy()
  // Naming the omission is the whole point — a vague "figures vary" is what
  // the old page effectively said.
  for (const word of ['housing', 'food', 'books']) {
    expect(note.toLowerCase()).toContain(word)
  }
  // A complete figure has nothing to warn about, so it stays silent.
  expect(costBasisNote('coa')).toBeNull()
})

/* ---------------- 2. unknown is never an assumption ---------------- */

test('an unknown basis is neutral, never presented as a full cost', () => {
  for (const unknown of [null, undefined, '', 'coa ', 'COA', 'nonsense']) {
    expect(asCostBasis(unknown as string | null)).toBeNull()
    const label = costFigureLabel(asCostBasis(unknown as string | null))
    expect(label).toBe(COST_BASIS_UNKNOWN_LABEL)
    expect(label).not.toBe(COST_BASIS_LABEL.coa)
    expect(label.toLowerCase()).not.toContain('attendance')
  }
  // And it admits the gap rather than staying quiet.
  expect(costBasisNote(null)).toBeTruthy()
  // Unknown is not "partial" either — that would be a different claim.
  expect(isPartialCost(null)).toBe(false)
})

test('a valid basis narrows, an invalid one does not', () => {
  expect(asCostBasis('coa')).toBe('coa')
  expect(asCostBasis('tuition_fees')).toBe('tuition_fees')
})

/* ---------------- 3. residency qualifiers ride on top of the unit ------- */

test('the residency qualifier never replaces the unit', () => {
  for (const basis of ['coa', 'tuition_fees'] as CostBasis[]) {
    const out = costFigureLabel(basis, 'out')
    const inn = costFigureLabel(basis, 'in')
    expect(out).toContain(COST_BASIS_LABEL[basis])
    expect(inn).toContain(COST_BASIS_LABEL[basis])
    expect(out).toContain('out-of-state')
    expect(inn).toContain('in-state')
    expect(out).not.toBe(inn)
    // Unqualified is the bare unit.
    expect(costFigureLabel(basis, null)).toBe(COST_BASIS_LABEL[basis])
  }
})

/* ---------------- 4. a mixed list is detected ---------------- */

test('a list of one unit is comparable and raises no caveat', () => {
  expect(costBasesMixed([])).toBe(false)
  expect(costBasesMixed([row(90426, 'coa'), row(86405, 'coa')])).toBe(false)
  expect(costBasesMixed([row(14778, 'tuition_fees'), row(18634, 'tuition_fees')])).toBe(false)
  expect(costBasesMixed([row(90426, 'coa')])).toBe(false)
})

test('Michigan next to Ferris State is flagged — the case this exists for', () => {
  // 86,405 of everything against 14,778 of tuition reads as a $71,000 gap.
  expect(costBasesMixed([row(86405, 'coa'), row(14778, 'tuition_fees')])).toBe(true)
  expect(MIXED_BASIS_NOTE.toLowerCase()).toContain('tuition')
  expect(MIXED_BASIS_NOTE.toLowerCase()).toContain('attendance')
})

test('an unknown basis counts as a competing unit', () => {
  // A hand-typed school next to a catalog one cannot be assumed comparable.
  expect(costBasesMixed([row(50000, null), row(90426, 'coa')])).toBe(true)
  expect(costBasesMixed([row(50000, null), row(60000, null)])).toBe(false)
})

test('a school with no cost is not a competing unit', () => {
  // An absent figure is absent, not a second unit — it must not trigger the
  // caveat on an otherwise comparable list.
  expect(costBasesMixed([row(90426, 'coa'), row(null, null)])).toBe(false)
  expect(costBasesMixed([row(90426, 'coa'), row(null, 'tuition_fees')])).toBe(false)
  expect(costBasesMixed([row(null, null), row(null, 'coa')])).toBe(false)
})

/* ---------------- 5. the backfill / seed rule ---------------- */

test('the catalog tiers map to the units they actually hold', () => {
  // deep = school-published full COA; bulk = IPEDS tuition and fees only.
  // This is the rule migration 000058 backfills with and seed-catalog falls
  // back to; it must not drift from the SQL.
  expect(costBasisFromTier('deep')).toBe('coa')
  expect(costBasisFromTier('bulk')).toBe('tuition_fees')
  expect(costBasisFromTier(null)).toBeNull()
  expect(costBasisFromTier('unknown-tier')).toBeNull()
})
