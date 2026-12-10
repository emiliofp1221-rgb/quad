/* The PURE half of the billing layer — prices, flags and the arithmetic over
 * them. No supabase import, so anything that only needs to *quote* a price can
 * have it without pulling the client (which reads `import.meta.env` and throws
 * outside Vite).
 *
 * Same split as `caseload-signals.ts` / `uc-facts.ts` / `deadlines-shape.ts`.
 * `billing.ts` re-exports every symbol here, so existing imports still resolve
 * and there is exactly ONE definition of what Quad costs. The marketing
 * `/pricing` page imports from this file directly — a hardcoded "$10" on a
 * marketing page is how a price becomes a lie the first time it changes.
 */

/** Display prices — the single source for billing copy, in-app and on the
 *  marketing site. */
export const PRICING = {
  studentPlusMonthly: 9.99,
  studentPlusAnnual: 59,
  counselorBase: 10,
  counselorSeat: 3,
}

/** Quad Plus is free for all students for now (self-pay infra is kept, dormant,
 *  for when pricing returns). Flip to false to re-enable student self-pay. */
export const STUDENT_PLUS_FREE = true

/** Counselors are FREE at least through the 2026–27 application season. The paid
 *  model ($10/mo base + $3/mo per student, EVERY student — no free-seat
 *  allowance) is kept fully wired but dormant behind this flag, mirroring
 *  STUDENT_PLUS_FREE. Flip to false only once the free window closes. */
export const COUNSELOR_FREE = true

/** The season counselors are free through. One string, because it is quoted on
 *  two marketing pages and in the app's own billing copy — and a date that
 *  disagrees with itself across three screens is worse than no date. */
export const COUNSELOR_FREE_THROUGH = '2026–27'

/** Billable seats = every student on the plan. The launch model charges $3 for
 *  each student (the $10 base covers the plan itself), so there is no per-seat
 *  free allowance anymore — the earlier "first 10 free" tier is gone. */
export function billableSeats(activeSeats: number): number {
  return Math.max(0, activeSeats)
}

/** The launch price a counselor will pay: a $10/mo base fee + $3/mo per student
 *  (every student). This is what marketing/estimators quote as "at launch". */
export function counselorLaunchMonthly(activeSeats: number): number {
  return PRICING.counselorBase + PRICING.counselorSeat * billableSeats(activeSeats)
}

/** What a counselor is actually charged today: $0 while counselors are free
 *  (through the 2026–27 season), otherwise the launch price above. */
export function counselorMonthly(activeSeats: number): number {
  return COUNSELOR_FREE ? 0 : counselorLaunchMonthly(activeSeats)
}

/** "$10" / "$9.99" — trailing ".00" is noise on a price that is a round number,
 *  and a marketing figure set in the display face should not carry it. */
export function money(n: number): string {
  return `$${Number.isInteger(n) ? n : n.toFixed(2)}`
}
