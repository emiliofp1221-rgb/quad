import { supabase } from './supabase'
import { logActivity } from './activity'
import { listBalanceAdvice } from './list-balance'
import type { StudentScores } from './profile'
import type { AcademicProfile, CatalogSchool, ListSchool, RequirementType } from './types'

export const ROUND_LABELS: Record<string, string> = {
  ed: 'Early Decision',
  ed2: 'Early Decision II',
  ea: 'Early Action',
  rea: 'Restrictive EA',
  rd: 'Regular Decision',
  rolling: 'Rolling',
}

export const CATEGORY_LABELS: Record<string, string> = {
  reach: 'Reach',
  target: 'Target',
  safety: 'Safety',
}

/**
 * NOTHING IN QUAD DEFINED THESE WORDS. Zero occurrences of any definitional
 * text anywhere in `src/` — the Sort menu rendered four bare words while the
 * page nagged "none sorted yet", and the seven-term round select was the same
 * shape. A student whose family has done this before supplies the definitions
 * from home; a first-generation applicant is asked to make a judgement in a
 * vocabulary nobody has given them, and one of them quit at this screen.
 *
 * Written as OVERLAP, never as odds — the same discipline as `scoreFit()` and
 * the list's own footnote ("fit is informational — it describes overlap, it
 * never predicts"). "Safety" carries the clause counselors always add and
 * software usually drops: it only counts if you would actually go.
 *
 * #183: every range clause is conditional ("it shows", "if you have one") so
 * the words still work with no SAT/ACT or a test-blind school. Quad has no
 * admitted-student GPA, so no blurb names grades; target never rests on admit
 * rate and hands off to "a counselor" (solo students have none in Quad).
 * Limits live in tests/category-blurbs-no-score.spec.ts (≤167 chars).
 */
export const CATEGORY_BLURBS: Record<string, string> = {
  reach: 'It admits so few people that no one can count on getting in, or your SAT or ACT is below the mid-50% it shows. Still worth applying to.',
  target: 'Your SAT or ACT is inside the mid-50% it shows: overlap, not a promise. With no score or no range to compare, ask a counselor before you call it a target.',
  safety: 'It admits most applicants, your SAT or ACT (if you have one) is above any mid-50% it shows, AND you’d be glad to go and can afford it. Otherwise it is not a safety.',
}

/**
 * The seven application rounds, in plain terms. "Binding" is the fact that
 * matters most and the one a first-time applicant is least likely to know.
 */
export const ROUND_BLURBS: Record<string, string> = {
  ed: 'Binding. You may apply Early Decision to only one school, and if you are admitted you must attend and withdraw your other applications.',
  ed2: 'Binding, with a later deadline — usually January. Often used after a first-choice early round did not work out.',
  ea: 'Not binding. You apply early and hear early, and still decide in the spring.',
  rea: 'Not binding, but restricts which other schools you may apply to early. Read the school’s own rules before choosing it.',
  rd: 'The standard deadline. Not binding — you compare all your offers in the spring.',
  rolling: 'No single deadline. Applications are read as they arrive, so applying earlier usually means hearing sooner.',
}

/** Default requirement checklist created for every school added to the list. */
/**
 * The six-item checklist Quad used to stamp onto EVERY school automatically.
 * It is no longer automatic (Emilio, 2026-07-29) — a school starts with an empty
 * checklist and the student decides whether it wants one, because a wall of 6×N
 * unticked boxes appearing on its own reads as debt nobody agreed to.
 *
 * Kept and exported as an opt-in template: the school page offers it as one
 * click ("Use the standard checklist") so choosing it is still cheap. Do NOT
 * reintroduce a call to this from `addSchool()`.
 */
export const STANDARD_REQUIREMENTS: Array<{ title: string; type: RequirementType }> = [
  { title: 'Submit application', type: 'application' },
  { title: 'Application fee or waiver', type: 'fee' },
  { title: 'Official transcript sent', type: 'transcript' },
  { title: 'Recommendation letters', type: 'recommendation' },
  { title: 'Test scores (if submitting)', type: 'testing' },
  { title: 'Supplemental essays', type: 'essay' },
]

/**
 * Display names for `requirements.type`, in the order the school page offers
 * them. The stored value is always the key — these are UI only.
 *
 * The column has existed since the first migration and every requirement the
 * app created was hard-coded `'other'`, because nothing ever asked.
 */
export const REQUIREMENT_TYPE_LABELS: Record<RequirementType, string> = {
  application: 'Application',
  essay: 'Essay',
  recommendation: 'Recommendation',
  transcript: 'Transcript',
  testing: 'Test scores',
  portfolio: 'Portfolio',
  interview: 'Interview',
  fee: 'Fee or waiver',
  financial: 'Financial aid',
  other: 'Other',
}

/* Catalog search lives in ./catalog-search (no Supabase import, so specs can
   load it). Re-exported here for existing imports. */
export { rankCatalog, scoreCatalogMatch, searchTokens } from './catalog-search'
/* The short-name list (#62) lives beside the search for the same reason, so the
   catalog spec can load it; this is its exported home for app code. */
export { SCHOOL_ALIASES, aliasUnitids, type SchoolAlias } from './catalog-search'

export async function addSchool(opts: {
  workspaceId: string
  userId: string
  catalog?: CatalogSchool
  customName?: string
  position: number
}): Promise<ListSchool> {
  const c = opts.catalog
  const name = c?.name ?? opts.customName?.trim() ?? 'New school'
  const { data, error } = await supabase
    .from('list_schools')
    .insert({
      workspace_id: opts.workspaceId,
      catalog_id: c?.id ?? null,
      name,
      city: c?.city ?? null,
      state: c?.state ?? null,
      position: opts.position,
      acceptance_rate: c?.acceptance_rate_overall ?? null,
      acceptance_rate_ed: c?.acceptance_rate_ed ?? null,
      acceptance_rate_rd: c?.acceptance_rate_rd ?? null,
      sat_low: c?.sat_low ?? null,
      sat_high: c?.sat_high ?? null,
      act_low: c?.act_low ?? null,
      act_high: c?.act_high ?? null,
      undergrad_population: c?.undergrad_population ?? null,
      // Both, not whichever survives a ?? chain. For a public university the
      // in-state figure is the one an in-state applicant needs, and it was
      // already sitting in the catalog row being thrown away.
      cost: c?.cost_out_of_state ?? c?.cost_in_state ?? null,
      cost_in_state:
        c?.cost_in_state != null && c.cost_in_state !== c.cost_out_of_state
          ? c.cost_in_state
          : null,
      // The unit travels with the number. The catalog mixes a full cost of
      // attendance (deep rows) with tuition and fees only (bulk rows), and
      // once the figure is copied here the tier is gone — so without this a
      // read site cannot tell $86,405 of everything from $14,778 of tuition.
      // Null for a hand-typed school: unknown, never assumed (000058).
      cost_basis: c?.cost_basis ?? null,
      added_by: opts.userId,
    })
    .select()
    .single()
  if (error) throw error
  const school = data as ListSchool

  // No requirements are created here. A school arrives with an empty checklist;
  // `STANDARD_REQUIREMENTS` is offered as one click on the school page instead.

  logActivity({
    workspaceId: opts.workspaceId,
    actorId: opts.userId,
    verb: 'school_added',
    entityType: 'school',
    entityId: school.id,
    summary: `added ${name} to the school list`,
  })

  return school
}

/* ---------- fit & selectivity ---------- */

/** SUPERSEDED by studentScores() in lib/profile.ts, which reads the table the
    Profile page actually writes. Kept because nothing in Quad is deleted; do
    not wire new callers to it. */
export function satTotal(ap: AcademicProfile | null): number | null {
  if (!ap) return null
  if (ap.sat_ebrw != null && ap.sat_math != null) return ap.sat_ebrw + ap.sat_math
  return null
}

export type FitLabel = 'above' | 'within' | 'below'

export interface Fit {
  label: FitLabel
  /** Full statement — "SAT 1480 · in mid-50%". For detail pages and compare. */
  text: string
  /** Relationship only — "in range". For lists, where repeating the student's
      own score once per row is noise, not information. */
  short: string
}

/**
 * Informational only (framed that way in the UI): compares the student's
 * scores to the school's reported middle-50% ranges. Never a prediction.
 */
export function scoreFit(
  school: Pick<ListSchool, 'sat_low' | 'sat_high' | 'act_low' | 'act_high'>,
  scores: StudentScores | null,
): Fit | null {
  const sat = scores?.sat ?? null
  if (sat != null && school.sat_low != null && school.sat_high != null) {
    if (sat > school.sat_high) return { label: 'above', text: `SAT ${sat} · above mid-50%`, short: 'above range' }
    if (sat < school.sat_low) return { label: 'below', text: `SAT ${sat} · below mid-50%`, short: 'under range' }
    return { label: 'within', text: `SAT ${sat} · in mid-50%`, short: 'in range' }
  }
  const act = scores?.act ?? null
  if (act != null && school.act_low != null && school.act_high != null) {
    if (act > school.act_high) return { label: 'above', text: `ACT ${act} · above mid-50%`, short: 'above range' }
    if (act < school.act_low) return { label: 'below', text: `ACT ${act} · below mid-50%`, short: 'under range' }
    return { label: 'within', text: `ACT ${act} · in mid-50%`, short: 'in range' }
  }
  return null
}

export function selectivity(rate: number | null): string | null {
  if (rate == null) return null
  if (rate < 15) return 'Most selective'
  if (rate < 35) return 'Very selective'
  if (rate < 60) return 'Selective'
  return 'Broadly admitting'
}

/** Balance advice for the list — a gentle flag, never an alarm. The rule lives in
    list-balance.ts so Today's "The list" card uses the same one (#174). */
export function listBalance(schools: ListSchool[]): string | null {
  return listBalanceAdvice(schools)
}
