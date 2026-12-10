/**
 * What a cost figure actually MEASURES.
 *
 * `schools_catalog` holds two incompatible units in one pair of columns, and
 * until 2026-07-31 every read site labelled both "Sticker cost":
 *
 *   - the 398 `data_tier = 'deep'` rows hold a school-published FULL COST OF
 *     ATTENDANCE — tuition, fees, housing, food, books, the lot. Michigan
 *     39,699 in-state / 86,405 out-of-state.
 *   - the 1,573 `data_tier = 'bulk'` rows hold IPEDS TUITION AND FEES ONLY.
 *     Ferris State 14,778. Housing, food and books are simply absent.
 *
 * Side by side under one label that reads as a $71,000 difference between
 * Michigan and Ferris State. It is not one. Median deep in-state is $50,640
 * against a bulk median of $17,440 — a 3x gap that is almost entirely units.
 *
 * So the unit travels WITH the number, as `cost_basis`, and the UI names it.
 * Two rules hold this together:
 *
 *   1. **`cost_basis` is not `data_tier`.** The tier describes how much we know
 *      about a school; the basis describes what one column means. They happen
 *      to line up today, which is why the backfill can derive one from the
 *      other — but if the bulk rows are ever normalised up to a real COA
 *      (the alternative fix, deferred: it needs IPEDS bulk files) the tier
 *      stays `bulk` while the basis becomes `coa`. Never re-derive the basis
 *      from the tier at a read site.
 *   2. **A null basis is "unknown", never an assumption.** Custom schools a
 *      student typed in have no catalog row, and rows added before the
 *      migration were annotated from their catalog row where one existed.
 *      Unknown falls back to the old neutral wording rather than claiming a
 *      unit Quad cannot stand behind.
 *
 * Pure — no supabase import — so `tests/cost-basis.spec.ts` runs it in node.
 * Same split as `caseload-signals.ts`, `deadlines-shape.ts` and `uc-facts.ts`.
 */

/** What a stored cost figure measures. Mirrors the SQL check constraint. */
export type CostBasis = 'coa' | 'tuition_fees'

/** The name of the figure. Used as a column value, a `<dt>`, and a row tag. */
export const COST_BASIS_LABEL: Record<CostBasis, string> = {
  coa: 'Cost of attendance',
  tuition_fees: 'Tuition & fees',
}

/**
 * What the figure is called when Quad does not know what it measures — a
 * custom school, or a row whose catalog entry has gone. Deliberately vague:
 * the old "Sticker cost" implied a completeness this figure may not have.
 */
export const COST_BASIS_UNKNOWN_LABEL = 'Yearly cost'

/** Lowercase form, for a row subline sitting under a number. */
export const COST_BASIS_SHORT: Record<CostBasis, string> = {
  coa: 'cost of attendance',
  tuition_fees: 'tuition & fees only',
}

/**
 * The unit a catalog tier carried when `cost_basis` was introduced. This is
 * the BACKFILL rule and the seed rule — not a read-site rule (see note 1).
 */
export function costBasisFromTier(tier: string | null | undefined): CostBasis | null {
  if (tier === 'deep') return 'coa'
  if (tier === 'bulk') return 'tuition_fees'
  return null
}

/** Narrow an unvalidated string (a DB read) to a basis. */
export function asCostBasis(v: string | null | undefined): CostBasis | null {
  return v === 'coa' || v === 'tuition_fees' ? v : null
}

/** Heading for a figure, qualified by residency where both are shown. */
export function costFigureLabel(
  basis: CostBasis | null | undefined,
  scope: 'in' | 'out' | null = null,
): string {
  const base = basis ? COST_BASIS_LABEL[basis] : COST_BASIS_UNKNOWN_LABEL
  if (scope === 'in') return `${base} (in-state)`
  if (scope === 'out') return `${base} (out-of-state)`
  return base
}

/**
 * What the number leaves out, in a student's words — or null when there is
 * nothing to warn about. Only ever names an omission; it never editorialises
 * about the school being cheap or expensive.
 */
export function costBasisNote(basis: CostBasis | null | undefined): string | null {
  if (basis === 'tuition_fees') return 'Housing, food and books are not included.'
  if (basis === 'coa') return null
  return 'Quad does not know whether this figure includes housing and food.'
}

/** True when the figure omits living costs, so a comparison would mislead. */
export function isPartialCost(basis: CostBasis | null | undefined): boolean {
  return basis === 'tuition_fees'
}

/**
 * True when a list puts more than one unit side by side — the state in which
 * a column of numbers cannot honestly be read as a ranking. Rows with no cost
 * at all are ignored: an absent figure is not a competing unit.
 */
export function costBasesMixed(
  rows: readonly { cost: number | null; cost_basis?: string | null }[],
): boolean {
  const seen = new Set<string>()
  for (const r of rows) {
    if (r.cost == null) continue
    seen.add(asCostBasis(r.cost_basis) ?? 'unknown')
    if (seen.size > 1) return true
  }
  return false
}

/** The caveat shown under a table whose rows are not directly comparable. */
export const MIXED_BASIS_NOTE =
  'These figures do not all measure the same thing — some are a full cost of attendance, others tuition and fees only. Compare them with that in mind.'
