/**
 * WHICH OF A PUBLIC UNIVERSITY'S TWO PRICES APPLIES TO THIS STUDENT.
 *
 * A public university publishes two costs of attendance and Quad stores both:
 * `cost` is the out-of-state figure and `cost_in_state` the in-state one, copied
 * off the catalog row when the school is added. A private college publishes one
 * price, so `cost_in_state` is null there — and so it is for a public school
 * that genuinely charges everybody the same (Northern Illinois, Chicago State,
 * Mississippi University for Women, the service academies at $0). **The presence
 * of `cost_in_state` is the only thing that says a school has two rates**, and
 * `addSchool()` writes it only when the two differ. Do not add a second
 * predicate for "is this public" — Quad's catalog has no ownership column, and a
 * name-based guess would be wrong for exactly the schools that matter.
 *
 * Pure on purpose: no supabase import, so `tests/tuition.spec.ts` runs these
 * rules in node. Same split as `caseload-signals.ts`, `deadlines-shape.ts` and
 * `uc-facts.ts` — `supabase.ts` reads `import.meta.env` and throws outside Vite.
 *
 * THE RULE THAT MATTERS: a null `home_state` is "not said", never "out of
 * state". Where Quad has not been told, it shows both figures and names neither
 * as the applicable one. Defaulting to out-of-state would be the safer-looking
 * choice and the wrong one — it prints the bigger number as though it were a
 * fact about this student, which is the same mistake as a 0% readiness meter.
 */

import type { Residency } from './types'
import { asCostBasis, costFigureLabel, type CostBasis } from './cost-basis'

export type { Residency }

/** The two-letter codes `schools_catalog.state` uses, for the Settings picker.
    DC is here because it has public institutions with a district rate; the
    territories are not, because the catalog has no rows in them. */
export const US_STATES: Array<{ code: string; name: string }> = [
  { code: 'AL', name: 'Alabama' }, { code: 'AK', name: 'Alaska' },
  { code: 'AZ', name: 'Arizona' }, { code: 'AR', name: 'Arkansas' },
  { code: 'CA', name: 'California' }, { code: 'CO', name: 'Colorado' },
  { code: 'CT', name: 'Connecticut' }, { code: 'DE', name: 'Delaware' },
  { code: 'DC', name: 'District of Columbia' }, { code: 'FL', name: 'Florida' },
  { code: 'GA', name: 'Georgia' }, { code: 'HI', name: 'Hawaii' },
  { code: 'ID', name: 'Idaho' }, { code: 'IL', name: 'Illinois' },
  { code: 'IN', name: 'Indiana' }, { code: 'IA', name: 'Iowa' },
  { code: 'KS', name: 'Kansas' }, { code: 'KY', name: 'Kentucky' },
  { code: 'LA', name: 'Louisiana' }, { code: 'ME', name: 'Maine' },
  { code: 'MD', name: 'Maryland' }, { code: 'MA', name: 'Massachusetts' },
  { code: 'MI', name: 'Michigan' }, { code: 'MN', name: 'Minnesota' },
  { code: 'MS', name: 'Mississippi' }, { code: 'MO', name: 'Missouri' },
  { code: 'MT', name: 'Montana' }, { code: 'NE', name: 'Nebraska' },
  { code: 'NV', name: 'Nevada' }, { code: 'NH', name: 'New Hampshire' },
  { code: 'NJ', name: 'New Jersey' }, { code: 'NM', name: 'New Mexico' },
  { code: 'NY', name: 'New York' }, { code: 'NC', name: 'North Carolina' },
  { code: 'ND', name: 'North Dakota' }, { code: 'OH', name: 'Ohio' },
  { code: 'OK', name: 'Oklahoma' }, { code: 'OR', name: 'Oregon' },
  { code: 'PA', name: 'Pennsylvania' }, { code: 'RI', name: 'Rhode Island' },
  { code: 'SC', name: 'South Carolina' }, { code: 'SD', name: 'South Dakota' },
  { code: 'TN', name: 'Tennessee' }, { code: 'TX', name: 'Texas' },
  { code: 'UT', name: 'Utah' }, { code: 'VT', name: 'Vermont' },
  { code: 'VA', name: 'Virginia' }, { code: 'WA', name: 'Washington' },
  { code: 'WV', name: 'West Virginia' }, { code: 'WI', name: 'Wisconsin' },
  { code: 'WY', name: 'Wyoming' },
]

export const RESIDENCY_LABELS: Record<Residency, string> = {
  in_state: 'In-state',
  out_of_state: 'Out-of-state',
}

/** The shape every read site here needs — a subset of `ListSchool`, so the
    school page, the list and the Aid table can all pass their own row. */
export interface TuitionSchool {
  state: string | null
  cost: number | null
  cost_in_state: number | null
  residency: Residency | null
  /** What the two figures MEASURE — see `cost-basis.ts`. Optional so a caller
      with an older row shape still type-checks; absent reads as unknown, and
      unknown is labelled neutrally rather than assumed to be a full cost. */
  cost_basis?: string | null
}

/** True when this school publishes two different prices, so there is something
    to choose between. False for a private college, for a public school with one
    rate, and for a row added before migration 000051 that was never backfilled
    (a hand-typed school with no catalog link). */
export function hasTwoRates(s: TuitionSchool): boolean {
  return s.cost != null && s.cost_in_state != null && s.cost !== s.cost_in_state
}

/**
 * Which rate applies, or null for "Quad has not been told".
 *
 * An explicit per-school `residency` always wins — it is the student correcting
 * a derivation, and a derivation that overrules a correction is a bug. Only
 * then does the home state decide. Null home state yields null, deliberately:
 * see the file header.
 */
export function residencyFor(s: TuitionSchool, homeState: string | null): Residency | null {
  if (!hasTwoRates(s)) return null
  if (s.residency) return s.residency
  if (!homeState || !s.state) return null
  return s.state.toUpperCase() === homeState.toUpperCase() ? 'in_state' : 'out_of_state'
}

/** True when the stored override says something the home state would not — the
    one case worth labelling in the UI, so a figure that disagrees with "you
    live in Michigan" explains itself instead of looking like a bug. */
export function isResidencyOverride(s: TuitionSchool, homeState: string | null): boolean {
  if (!s.residency || !hasTwoRates(s) || !homeState || !s.state) return false
  const derived = s.state.toUpperCase() === homeState.toUpperCase() ? 'in_state' : 'out_of_state'
  return s.residency !== derived
}

export interface StickerCost {
  /** The figure to lead with. */
  amount: number
  /** Which rate `amount` is, or null when both are shown without a verdict. */
  residency: Residency | null
  /** The other published rate, present only when the two differ. */
  other: { amount: number; residency: Residency; label: string } | null
  /** Field label for the leading figure — says which rate it is AND what the
      figure measures ("Cost of attendance (in-state)" vs "Tuition & fees"). */
  label: string
  /** What both figures measure, or null when Quad has not been told. Read
      sites use it for the omission note; the labels already carry the word. */
  basis: CostBasis | null
}

/**
 * The one place that decides what number to print and what to call it. Three
 * shapes come out of it and every read site renders all three:
 *
 *   one rate            → "Sticker cost", no choice offered
 *   two rates, decided  → "Sticker cost (in-state)" + the other rate beneath
 *   two rates, undecided→ leads with out-of-state, labelled as such, both shown
 *
 * The undecided case leads with the HIGHER figure while saying which one it is.
 * That is not a guess about the student — the label carries the whole claim, and
 * an unlabelled number is what made this worth fixing.
 */
export function stickerCost(s: TuitionSchool, homeState: string | null): StickerCost | null {
  if (s.cost == null && s.cost_in_state == null) return null
  // The label names the UNIT, not "Sticker cost". The catalog holds a full cost
  // of attendance on its deep rows and tuition-and-fees-only on its bulk ones,
  // and calling both the same thing is what let $86,405 of everything sit
  // beside $14,778 of tuition as though the gap were real (000058).
  const basis = asCostBasis(s.cost_basis)
  if (!hasTwoRates(s)) {
    const amount = s.cost ?? s.cost_in_state
    return amount == null
      ? null
      : { amount, residency: null, other: null, label: costFigureLabel(basis), basis }
  }
  const out = s.cost as number
  const inS = s.cost_in_state as number
  const applies = residencyFor(s, homeState) ?? 'out_of_state'
  return applies === 'in_state'
    ? {
        amount: inS, residency: 'in_state', basis,
        other: { amount: out, residency: 'out_of_state', label: costFigureLabel(basis, 'out') },
        label: costFigureLabel(basis, 'in'),
      }
    : {
        amount: out, residency: 'out_of_state', basis,
        other: { amount: inS, residency: 'in_state', label: costFigureLabel(basis, 'in') },
        label: costFigureLabel(basis, 'out'),
      }
}

/** Name of a state code, for prose. Falls back to the code itself. */
export function stateName(code: string | null): string | null {
  if (!code) return null
  return US_STATES.find((s) => s.code === code.toUpperCase())?.name ?? code
}
