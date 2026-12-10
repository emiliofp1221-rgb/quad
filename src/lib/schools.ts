import { supabase } from './supabase'
import { logActivity } from './activity'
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
 */
export const CATEGORY_BLURBS: Record<string, string> = {
  reach: 'Your scores sit below its middle-50%, or it admits so few people that nobody is a likely admit. Worth applying to — just not worth counting on.',
  target: 'Your scores sit inside its middle-50%. That is overlap, not a promise; plenty of people in range are turned down.',
  safety: 'Your scores sit above its middle-50% and it admits most applicants — AND you would be glad to go, and can afford it. If the last part is not true, it is not a safety.',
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

/* ---------- catalog search ----------

   THE FLAGSHIP USED TO SORT LAST. The query was a single `ilike '%term%'`
   ordered `data_tier` ASCENDING over a column holding 'bulk' and 'deep' —
   'bulk' sorts first alphabetically, so every curated flagship was pushed
   behind every thin satellite record and then cut off by `.limit(14)`. Typing
   the exact string "University of Michigan" returned the flagship THIRD, under
   Dearborn and Flint. "Penn State University Park" returned "No catalog match"
   because twenty-odd branch campuses consumed the limit and the deep row is
   filed as "Pennsylvania State University". Cornell College outranked Cornell
   University.

   Two changes, and they have to go together. Ordering alone still can't find a
   school whose catalog name differs from what anyone would type, because one
   `%whole phrase%` is all-or-nothing — which is why ADDING words made results
   worse. So: fetch a generous candidate set matching ANY token, then rank the
   candidates here where exactness, token coverage and tier can all be weighed. */

/** Tokens safe to interpolate into a PostgREST `or=(…)` filter. Commas and
    parens are the filter's own syntax and `%`/`_` are ilike wildcards, so
    anything outside letters, digits and a few name characters is dropped. */
export function searchTokens(term: string): string[] {
  return term
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s&'-]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .slice(0, 6)
}

/** Words that carry no distinguishing signal in a US college name — matching
    them should not lift a row above one that matched something meaningful. */
const WEAK_TOKENS = new Set(['university', 'college', 'the', 'of', 'at', 'state', 'institute'])

export function scoreCatalogMatch(name: string, term: string, tier: string | null): number {
  const n = name.toLowerCase()
  const t = term.trim().toLowerCase()
  const tokens = searchTokens(term)
  let score = 0

  if (n === t) score += 1000
  else if (n.startsWith(t)) score += 400
  else if (n.includes(t)) score += 250

  const hit = tokens.filter((tok) => n.includes(tok))
  if (tokens.length > 0 && hit.length === tokens.length) score += 150
  for (const tok of hit) score += WEAK_TOKENS.has(tok) ? 8 : 45

  // The curated rows are the ones a student means; a branch campus is a real
  // answer, just rarely the first one.
  if (tier === 'deep') score += 70

  // Among equals, the shorter name is the closer match — "Cornell University"
  // over "Cornell University Weill Cornell Medical College".
  score -= Math.min(30, n.length / 4)
  return score
}

export function rankCatalog<T extends { name: string; data_tier?: string | null }>(
  rows: T[],
  term: string,
  limit = 14,
): T[] {
  return [...rows]
    .map((r) => ({ r, s: scoreCatalogMatch(r.name, term, r.data_tier ?? null) }))
    .sort((a, b) => b.s - a.s || a.r.name.localeCompare(b.r.name))
    .slice(0, limit)
    .map((x) => x.r)
}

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

/** Balance advice for the list — a gentle flag, never an alarm. */
export function listBalance(schools: ListSchool[]): string | null {
  const total = schools.length
  if (total < 4) return null
  const counts = { reach: 0, target: 0, safety: 0, none: 0 }
  for (const s of schools) counts[s.category ?? 'none']++
  if (counts.safety === 0) return 'No safeties yet — most balanced lists have at least one or two.'
  if (counts.reach > counts.target + counts.safety)
    return 'Your list leans heavily toward reaches — consider another target or safety.'
  if (counts.none >= Math.ceil(total / 2))
    return 'Several schools aren’t categorized yet — sorting them keeps the balance readable.'
  return null
}
