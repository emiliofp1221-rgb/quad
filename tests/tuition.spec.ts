/**
 * Which of a public university's two prices Quad prints, and what it calls it.
 *
 * Pure-function tests, in the Playwright suite for the same reason
 * `deadlines.spec.ts` and `brief.spec.ts` are: it is the repo's only TS-aware
 * runner. They import `lib/tuition`, which pulls in no supabase client.
 *
 * What is guarded:
 *   1. an unset home state is NEVER read as out-of-state — the figure is still
 *      labelled and its partner still shown, so nothing is asserted about a
 *      student Quad has not been told about
 *   2. a per-school override beats the derivation, in both directions
 *   3. a school with one published rate is offered no choice and gets no
 *      residency label — private colleges, the service academies, and the
 *      public universities that genuinely charge everybody the same
 *   4. the leading figure and its label always agree — and since 000058 the
 *      label names the UNIT too, because the catalog holds a full cost of
 *      attendance on its deep rows and tuition-and-fees-only on its bulk ones
 */
import { test, expect } from '@playwright/test'
import {
  hasTwoRates, isResidencyOverride, residencyFor, stateName, stickerCost, US_STATES,
  type TuitionSchool,
} from '../src/lib/tuition'

/** Michigan's real catalog figures — the row that made this worth fixing.
    A `deep` catalog row, so both figures are a full cost of attendance. */
const michigan = (over: Partial<TuitionSchool> = {}): TuitionSchool => ({
  state: 'MI', cost: 86405, cost_in_state: 39699, residency: null,
  cost_basis: 'coa', ...over,
})

/** A private college: one price, so `cost_in_state` is null by construction. */
const harvard = (over: Partial<TuitionSchool> = {}): TuitionSchool => ({
  state: 'MA', cost: 90426, cost_in_state: null, residency: null,
  cost_basis: 'coa', ...over,
})

/** Ferris State: a `bulk` catalog row, so its figure is tuition and fees only
    — the same $14,778 that read as an $71,000 saving against Michigan. */
const ferris = (over: Partial<TuitionSchool> = {}): TuitionSchool => ({
  state: 'MI', cost: 14778, cost_in_state: null, residency: null,
  cost_basis: 'tuition_fees', ...over,
})

/* ---------------- 1. an unset home state asserts nothing ---------------- */

test('no home state means no verdict — but still a labelled figure and both rates', () => {
  const s = michigan()
  expect(residencyFor(s, null)).toBeNull()

  // It still has to print something, and it leads with out-of-state. That is
  // only acceptable because the label carries the whole claim: an unlabelled
  // $86,405 is what this feature exists to stop.
  const sc = stickerCost(s, null)!
  expect(sc.amount).toBe(86405)
  expect(sc.label).toBe('Cost of attendance (out-of-state)')
  expect(sc.other).toEqual({
    amount: 39699, residency: 'in_state', label: 'Cost of attendance (in-state)',
  })
})

test('an unknown home state is not silently treated as out-of-state', () => {
  // The distinction the UI depends on: residencyFor() is null (so the page says
  // "not set yet" and offers the fix), even though stickerCost() must still
  // choose a number to lead with.
  expect(residencyFor(michigan(), null)).toBeNull()
  expect(residencyFor(michigan(), 'MI')).toBe('in_state')
  expect(residencyFor(michigan(), 'OH')).toBe('out_of_state')
})

/* ---------------- 2. the override wins, both ways ---------------- */

test('a per-school override beats the home state in both directions', () => {
  // Reciprocity (WUE, MSEP, NEBHE): in-state rate at an out-of-state school.
  expect(residencyFor(michigan({ residency: 'in_state' }), 'OH')).toBe('in_state')
  // And the reverse — moved away, or never established residency at home.
  expect(residencyFor(michigan({ residency: 'out_of_state' }), 'MI')).toBe('out_of_state')
})

test('an override is only flagged as one when it disagrees with the home state', () => {
  expect(isResidencyOverride(michigan({ residency: 'in_state' }), 'OH')).toBe(true)
  expect(isResidencyOverride(michigan({ residency: 'in_state' }), 'MI')).toBe(false)
  // Nothing to override against when Quad has not been told where they live.
  expect(isResidencyOverride(michigan({ residency: 'in_state' }), null)).toBe(false)
  // A one-rate school can never be in override.
  expect(isResidencyOverride(harvard({ residency: 'in_state' }), 'MA')).toBe(false)
})

test('the derivation is case-insensitive on both sides', () => {
  expect(residencyFor(michigan({ state: 'mi' }), 'MI')).toBe('in_state')
  expect(residencyFor(michigan(), 'mi')).toBe('in_state')
})

/* ---------------- 3. one rate means no choice ---------------- */

test('a school with one published rate is offered no choice and no rate label', () => {
  for (const s of [
    harvard(),
    // A public university that genuinely charges one rate — verified against
    // IPEDS via College Scorecard, 2026-07-31. `addSchool()` stores
    // `cost_in_state` only when it DIFFERS, so these land null too.
    { state: 'IL', cost: 13248, cost_in_state: null, residency: null, cost_basis: 'coa' } as TuitionSchool,
    // A service academy: $0, and no residency distinction to make.
    { state: 'NY', cost: 0, cost_in_state: null, residency: null, cost_basis: 'coa' } as TuitionSchool,
  ]) {
    expect(hasTwoRates(s)).toBe(false)
    expect(residencyFor(s, 'MA')).toBeNull()
    const sc = stickerCost(s, 'MA')!
    expect(sc.residency).toBeNull()
    expect(sc.other).toBeNull()
    // No RESIDENCY qualifier — but the unit is still named, because "how much
    // does a year cost" is unanswerable without it.
    expect(sc.label).toBe('Cost of attendance')
  }
})

test('two identical figures are one rate, not two', () => {
  // Defensive: `addSchool()` should never write this, but a hand-edited row or
  // a future backfill could. Equal figures offer no choice.
  const s: TuitionSchool = { state: 'MS', cost: 8605, cost_in_state: 8605, residency: null, cost_basis: 'coa' }
  expect(hasTwoRates(s)).toBe(false)
  expect(stickerCost(s, 'MS')!.label).toBe('Cost of attendance')
})

test('a school with no cost data at all renders nothing rather than zero', () => {
  // A $0 sticker cost is a claim about a school; absent data is not.
  expect(stickerCost({ state: 'MI', cost: null, cost_in_state: null, residency: null }, 'MI')).toBeNull()
})

/* ---------------- 4. the figure and its label agree ---------------- */

test('the leading figure is always the one its label names', () => {
  const cases: Array<[string | null, number, string]> = [
    ['MI', 39699, 'Cost of attendance (in-state)'],
    ['OH', 86405, 'Cost of attendance (out-of-state)'],
    [null, 86405, 'Cost of attendance (out-of-state)'],
  ]
  for (const [home, amount, label] of cases) {
    const sc = stickerCost(michigan(), home)!
    expect(sc.amount).toBe(amount)
    expect(sc.label).toBe(label)
    // And the partner figure is the other one, never a repeat of the leader.
    expect(sc.other!.amount).not.toBe(sc.amount)
  }
})

test('an in-state rate is never higher than the out-of-state one it replaces', () => {
  const sc = stickerCost(michigan(), 'MI')!
  expect(sc.amount).toBeLessThan(sc.other!.amount)
})

/* ---------------- the state list backs the stored column ---------------- */

test('every state code is the two uppercase letters the column check allows', () => {
  expect(US_STATES).toHaveLength(51) // 50 states + DC
  for (const s of US_STATES) expect(s.code).toMatch(/^[A-Z]{2}$/)
  expect(new Set(US_STATES.map((s) => s.code)).size).toBe(US_STATES.length)
})

test('stateName falls back to the code rather than rendering nothing', () => {
  expect(stateName('MI')).toBe('Michigan')
  expect(stateName('mi')).toBe('Michigan')
  expect(stateName('ZZ')).toBe('ZZ')
  expect(stateName(null)).toBeNull()
})

/* ---------------- 5. the label names the unit, not just the rate --------- */

test('a tuition-only figure is never called a cost of attendance', () => {
  const sc = stickerCost(ferris(), 'MI')!
  expect(sc.amount).toBe(14778)
  expect(sc.basis).toBe('tuition_fees')
  expect(sc.label).toBe('Tuition & fees')
  // The specific confusion this exists to stop: Ferris State and Michigan must
  // not wear the same word for figures that count different things.
  expect(sc.label).not.toBe(stickerCost(michigan(), 'MI')!.label)
})

test('a school Quad has no unit for is labelled neutrally, never assumed', () => {
  // A hand-typed school has no catalog row, so no basis. It must not inherit
  // "cost of attendance" by default — that would assert housing is included.
  const sc = stickerCost({ state: 'MI', cost: 20000, cost_in_state: null, residency: null }, 'MI')!
  expect(sc.basis).toBeNull()
  expect(sc.label).toBe('Yearly cost')
  expect(sc.label).not.toContain('attendance')
})

test('the unit survives the residency choice, in both directions', () => {
  // Whichever rate leads, both labels still name the unit — the two questions
  // are orthogonal and neither may erase the other.
  for (const home of ['MI', 'OH', null]) {
    const sc = stickerCost(michigan(), home)!
    expect(sc.basis).toBe('coa')
    expect(sc.label).toContain('Cost of attendance')
    expect(sc.other!.label).toContain('Cost of attendance')
    // ...and the two labels still disagree about the RATE.
    expect(sc.other!.label).not.toBe(sc.label)
  }
})
