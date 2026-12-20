import type { SupabaseClient } from '@supabase/supabase-js'
import { supabase } from './supabase'
import { SAT_SECTION_LABELS, TEST_KIND_LABELS as KIND_NAMES } from './sat-copy'
import type {
  ActivityEntry,
  CourseLevel,
  CourseTerm,
  Essay,
  TestKind,
  TestScore,
} from './types'

/* ---------- labels ---------- */

/** Lives in ./sat-copy (no imports) so the node-run deadline rules can use it. */
export const TEST_KIND_LABELS: Record<TestKind, string> = KIND_NAMES

export const TERM_LABELS: Record<CourseTerm, string> = {
  full_year: 'Full year',
  s1: 'Semester 1',
  s2: 'Semester 2',
}

export const TERM_SHORT: Record<CourseTerm, string> = {
  full_year: 'Full year',
  s1: 'Sem 1',
  s2: 'Sem 2',
}

export const LEVEL_LABELS: Record<CourseLevel, string> = {
  regular: 'Regular',
  honors: 'Honors',
  ap: 'AP',
  dual_enrollment: 'Dual enrollment',
  ib: 'IB',
}

/** Maps to the .lvl-chip.* classes defined in app.css. */
export const LEVEL_CLASS: Record<CourseLevel, string> = {
  regular: 'lvl-regular',
  honors: 'lvl-honors',
  ap: 'lvl-ap',
  dual_enrollment: 'lvl-dual',
  ib: 'lvl-ib',
}

/* ---------- test scores ---------- */

export interface SatSuperscore {
  total: number
  ebrw: number
  math: number
  /** Sitting each best section came from — they may differ (that's the point). */
  ebrwDate: string | null
  mathDate: string | null
  /** How many taken SAT sittings fed the superscore. */
  sittings: number
}

/** SAT superscore: the best EBRW and best Math across every taken sitting. */
export function satSuperscore(scores: TestScore[]): SatSuperscore | null {
  const sats = scores.filter(
    (s) => s.kind === 'sat' && !s.planned && s.section1 != null && s.section2 != null,
  )
  if (sats.length === 0) return null
  let bestE = sats[0]
  let bestM = sats[0]
  for (const s of sats) {
    if ((s.section1 ?? 0) > (bestE.section1 ?? 0)) bestE = s
    if ((s.section2 ?? 0) > (bestM.section2 ?? 0)) bestM = s
  }
  return {
    total: (bestE.section1 as number) + (bestM.section2 as number),
    ebrw: bestE.section1 as number,
    math: bestM.section2 as number,
    ebrwDate: bestE.test_date,
    mathDate: bestM.test_date,
    sittings: sats.length,
  }
}

/**
 * The two numbers the school-fit indicator compares against a school's
 * middle-50% ranges.
 *
 * THE FIT ROW COULD NEVER FIRE FOR A REAL STUDENT. `scoreFit()` read
 * `academic_profiles.sat_ebrw/sat_math/act`, and the only writer of those three
 * columns in the entire repo was `scripts/seed-demo.mjs`. Real scores go to
 * `test_scores` — the table the Profile page actually writes, and the one the
 * SAT superscore is computed from — and nothing bridged them. So Compare's
 * "Fit" row stayed "—" beside a correct 1430 superscore on file. It survived
 * because every demo account has the columns seeded, so every internal
 * walkthrough showed a working fit.
 *
 * `test_scores` wins; the profile columns remain a fallback so a workspace that
 * only ever had them (demo data, an early account) still shows a fit.
 */
export interface StudentScores {
  /** SAT superscore — best EBRW + best Math across taken sittings. */
  sat: number | null
  /** Best taken ACT composite. */
  act: number | null
}

export function studentScores(
  profile: { sat_ebrw: number | null; sat_math: number | null; act: number | null } | null,
  scores: TestScore[],
): StudentScores {
  const sup = satSuperscore(scores)
  const profileSat =
    profile?.sat_ebrw != null && profile.sat_math != null
      ? profile.sat_ebrw + profile.sat_math
      : null
  return {
    sat: sup?.total ?? profileSat,
    act: bestScore(scores, 'act') ?? profile?.act ?? null,
  }
}

/** Best single-number result for a kind (ACT composite, PSAT total, AP score). */
export function bestScore(scores: TestScore[], kind: TestKind): number | null {
  const rows = scores.filter((s) => s.kind === kind && !s.planned && s.section1 != null)
  if (rows.length === 0) return null
  return Math.max(...rows.map((s) => s.section1 as number))
}

/** SAT total for a single sitting (EBRW + Math). */
export function satSittingTotal(s: TestScore): number | null {
  return s.section1 != null && s.section2 != null ? s.section1 + s.section2 : null
}

/** Human-readable score for a row's list line. */
export function formatScoreValue(s: TestScore): string {
  if (s.kind === 'sat') {
    const total = satSittingTotal(s)
    const parts = [
      s.section1 != null && `${SAT_SECTION_LABELS.readingWriting} ${s.section1}`,
      s.section2 != null && `${SAT_SECTION_LABELS.math} ${s.section2}`,
    ]
      .filter(Boolean)
      .join(' · ')
    return total != null ? `${total}${parts ? ` (${parts})` : ''}` : parts || '—'
  }
  return s.section1 != null ? String(s.section1) : '—'
}

/* ---------- activities: total time & years ---------- */

/** Distinct grade levels (9–12) mentioned in a free-text grades string. */
export function gradeYears(grades: string): number[] {
  const nums = (grades.match(/\d+/g) ?? []).map(Number).filter((n) => n >= 9 && n <= 12)
  return [...new Set(nums)].sort((a, b) => a - b)
}

/** "Grade 11" / "Grades 9–12" / "Grades 9, 11, 12" — or the raw text if unparseable. */
export function formatGradeRange(grades: string): string {
  const ys = gradeYears(grades)
  if (ys.length === 0) return grades.trim()
  if (ys.length === 1) return `Grade ${ys[0]}`
  const contiguous = ys.every((y, i) => i === 0 || y === ys[i - 1] + 1)
  return contiguous ? `Grades ${ys[0]}–${ys[ys.length - 1]}` : `Grades ${ys.join(', ')}`
}

type TimeInput = { hours_per_week: number | null; weeks_per_year: number | null; grades: string }

/** Total hours = hours/week × weeks/year × number of grade-year(s) taken part. */
export function totalActivityHours(entry: TimeInput): number | null {
  if (entry.hours_per_week == null || entry.weeks_per_year == null) return null
  const years = Math.max(1, gradeYears(entry.grades).length)
  return Math.round(entry.hours_per_week * entry.weeks_per_year * years)
}

export function formatTotalTime(entry: TimeInput): string | null {
  const total = totalActivityHours(entry)
  if (total == null) return null
  return `≈ ${total.toLocaleString('en-US')} hrs total`
}

/* ---------- activity/honor drafting space (linked essays) ---------- */

export const ACTIVITY_SECTIONS: Array<'position' | 'description'> = ['position', 'description']

export function sectionLabel(
  entryKind: 'activity' | 'honor',
  section: 'position' | 'description',
): string {
  if (section === 'description') return 'Description'
  return entryKind === 'honor' ? 'Recognition' : 'Position / role'
}

function sectionPrompt(
  entryKind: 'activity' | 'honor',
  section: 'position' | 'description',
  name: string,
): string {
  const label = name.trim() || (entryKind === 'honor' ? 'this honor' : 'this activity')
  if (section === 'position') {
    return entryKind === 'honor'
      ? `Draft the recognition line for ${label} — what it is and how selective, in a punchy phrase.`
      : `Draft the role/position for ${label} — the punchy Common App title (50 characters).`
  }
  return `Draft the description for ${label} — Common App style, active-verb fragments (150 characters).`
}

/**
 * COMMON APP COUNTS CHARACTERS HERE, NOT WORDS.
 *
 * The activity/honor drafting surface reuses the essay editor, and the essay
 * editor's only limit field is `word_limit`. `ensureActivityEssays()` set none,
 * so the footer read "42 words · Saved" at roughly 300 characters against a
 * 150-character field — on a screen whose own prompt quotes the limit. A
 * limit the product knows, states, and then does not measure is worse than no
 * limit at all.
 *
 * These are the real Common App maxima and they are stable; the counter reads
 * them for `kind === 'activity'` and counts characters. No schema change:
 * `word_limit` genuinely means words, and forcing a character budget into it
 * would make every other read site wrong.
 */
export const ACTIVITY_CHAR_LIMITS: Record<'position' | 'description', number> = {
  position: 50,
  description: 150,
}

/** The character budget for an essay, or null if it is measured in words. */
export function charLimitFor(
  essay: Pick<Essay, 'kind' | 'activity_section'>,
): number | null {
  if (essay.kind !== 'activity' || !essay.activity_section) return null
  return ACTIVITY_CHAR_LIMITS[essay.activity_section] ?? null
}

/**
 * Make sure an activity/honor entry has its two linked drafting essays
 * (position + description). Idempotent and race-safe (a unique index backs the
 * (entry, section) pair). Returns every linked essay for the entry, ordered.
 * Best-effort: if the caller can't create essays, returns whatever exists.
 */
export async function ensureActivityEssays(opts: {
  wsId: string
  entry: Pick<ActivityEntry, 'id' | 'kind' | 'title' | 'description'>
  client?: SupabaseClient
}): Promise<Essay[]> {
  const client = opts.client ?? supabase
  const load = async (): Promise<Essay[]> => {
    const { data } = await client
      .from('essays')
      .select('*')
      .eq('activity_entry_id', opts.entry.id)
      .order('activity_section', { ascending: true })
    return (data as Essay[]) ?? []
  }

  const existing = await load()
  const have = new Set(existing.map((e) => e.activity_section))
  const missing = ACTIVITY_SECTIONS.filter((s) => !have.has(s))
  if (missing.length === 0) return existing

  const seed: Record<'position' | 'description', string> = {
    position: opts.entry.title ?? '',
    description: opts.entry.description ?? '',
  }
  const rows = missing.map((section) => {
    const content = seed[section] ?? ''
    return {
      workspace_id: opts.wsId,
      kind: 'activity' as const,
      activity_entry_id: opts.entry.id,
      activity_section: section,
      title: opts.entry.title || (opts.entry.kind === 'honor' ? 'Honor' : 'Activity'),
      prompt: sectionPrompt(opts.entry.kind, section, opts.entry.title),
      content,
      status: (content.trim() ? 'drafting' : 'not_started') as Essay['status'],
    }
  })
  // A unique-violation here means a concurrent creator won the race — reload the
  // truth either way rather than trusting the insert's return value.
  await client.from('essays').insert(rows)
  return await load()
}
