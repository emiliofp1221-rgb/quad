import type { ActivityEntry, Course, Essay, ListSchool, RequirementType } from './types'


/* ============================================================================
   The University of California.

   UC is not a Common App school and almost nothing Quad assumes about a school
   is true of it. It is ONE application covering every campus, with:

     · no per-campus supplemental essays — four Personal Insight Questions,
       350 words each, read by every UC on the student's list;
     · no letters of recommendation;
     · no official transcript until after admission (self-reported before that);
     · no SAT/ACT consideration at all — test-blind, not test-optional;
     · one filing deadline for all nine campuses.

   This module is the single source of that truth. The pure half (everything
   above `createUCPiqEssay`) touches no supabase client on purpose, so specs can
   run it in node — the same split as `caseload-signals.ts` and
   `deadlines-shape.ts`.
   ============================================================================ */

/** How many of the eight a first-year applicant answers. */
export const UC_PIQ_CHOOSE = 4

/** Maximum words per answer. UC counts WORDS, so `word_limit` is the right
    column and `charLimitFor()` stays untouched. */
export const UC_PIQ_WORD_LIMIT = 350

export interface UCPiq {
  /** 1–8, matching UC's own numbering. Stored in `essays.uc_piq_number`. */
  n: number
  /** A few words naming what the question is about — the row title and the
      only thing short enough to scan eight of. Quad's, not UC's. */
  theme: string
  /** UC's exact wording. */
  prompt: string
}

/**
 * The eight Personal Insight Questions, 2025–26 cycle.
 *
 * Wording verified 2026-07-30 against
 * admission.universityofcalifornia.edu/how-to-apply/applying-as-a-freshman/personal-insight-questions.html
 * and pasted, not paraphrased: a reworded prompt is the same failure class as a
 * wrong word limit, except nothing in the app will ever contradict it. Re-check
 * at the start of each cycle, the way COMMON_APP_PROMPTS is dated.
 *
 * UC's own guidance, which the UI must respect: "All questions are equal. All
 * are given equal consideration in the application review process, which means
 * there is no advantage or disadvantage to choosing certain questions over
 * others." So Quad must never rank them, recommend one, or style one as the
 * better pick.
 */
export const UC_PIQ_PROMPTS: UCPiq[] = [
  {
    n: 1,
    theme: 'Leadership',
    prompt:
      'Describe an example of your leadership experience in which you have positively influenced others, helped resolve disputes or contributed to group efforts over time.',
  },
  {
    n: 2,
    theme: 'Creative side',
    prompt:
      'Every person has a creative side, and it can be expressed in many ways: problem solving, original and innovative thinking, and artistically, to name a few. Describe how you express your creative side.',
  },
  {
    n: 3,
    theme: 'Greatest talent or skill',
    prompt:
      'What would you say is your greatest talent or skill? How have you developed and demonstrated that talent over time?',
  },
  {
    n: 4,
    theme: 'Educational opportunity or barrier',
    prompt:
      'Describe how you have taken advantage of a significant educational opportunity or worked to overcome an educational barrier you have faced.',
  },
  {
    n: 5,
    theme: 'Significant challenge',
    prompt:
      'Describe the most significant challenge you have faced and the steps you have taken to overcome this challenge. How has this challenge affected your academic achievement?',
  },
  {
    n: 6,
    theme: 'Academic subject that inspires you',
    prompt:
      'Think about an academic subject that inspires you. Describe how you have furthered this interest inside and/or outside of the classroom.',
  },
  {
    n: 7,
    theme: 'Making your school or community better',
    prompt: 'What have you done to make your school or your community a better place?',
  },
  {
    n: 8,
    theme: 'What sets you apart',
    prompt:
      'Beyond what has already been shared in your application, what do you believe makes you a strong candidate for admissions to the University of California?',
  },
]

export function ucPiqByNumber(n: number | null | undefined): UCPiq | null {
  if (n == null) return null
  return UC_PIQ_PROMPTS.find((p) => p.n === n) ?? null
}

/** The row/tab title for a PIQ essay: "UC PIQ 3 — Greatest talent or skill". */
export function ucPiqTitle(n: number): string {
  const q = ucPiqByNumber(n)
  return q ? `UC PIQ ${q.n} — ${q.theme}` : `UC PIQ ${n}`
}

export const isUCPiq = (e: Pick<Essay, 'uc_piq_number'>): boolean => e.uc_piq_number != null

/* ---------------------------------------------------------------------------
   PIQ coverage.

   UC asks for four answers that show different sides of you. This names the
   GROUND the chosen questions cover and says when two cover the same ground.

   TONE RULE, and it is the whole design: this describes the QUESTIONS, never the
   student. "Both 1 and 7 ask about your effect on other people" is a fact about
   two prompts. "You seem very focused on leadership" is a reading of a person,
   and Quad does not do that — the same discipline `tests/brief.spec.ts` enforces
   on the brief.

   It also must not RANK. UC: "All questions are equal. All are given equal
   consideration… there is no advantage or disadvantage to choosing certain
   questions over others." So this never recommends a specific question, and the
   UI must not style one as the better pick.
   --------------------------------------------------------------------------- */

/** The ground each question covers. Quad's grouping, not UC's — UC publishes no
    taxonomy, so this is a reading aid and is described as such in the UI. */
const PIQ_GROUND: Record<number, { key: string; label: string; phrase: string }> = {
  1: { key: 'people', label: 'Other people', phrase: 'your effect on other people' },
  7: { key: 'people', label: 'Other people', phrase: 'your effect on other people' },
  2: { key: 'making', label: 'Making things', phrase: 'how you make and solve things' },
  3: { key: 'craft', label: 'A skill of yours', phrase: 'a skill you have built over time' },
  8: { key: 'craft', label: 'A skill of yours', phrase: 'what you would add that is not elsewhere in the application' },
  4: { key: 'circumstance', label: 'Circumstance', phrase: 'circumstances you have worked through' },
  5: { key: 'circumstance', label: 'Circumstance', phrase: 'circumstances you have worked through' },
  6: { key: 'learning', label: 'Learning', phrase: 'what you study for its own sake' },
}

export interface PiqCoverage {
  /** Distinct ground the chosen questions cover, in question order. */
  covered: Array<{ key: string; label: string }>
  /** Ground covered by more than one chosen question. */
  overlaps: Array<{ label: string; phrase: string; numbers: number[] }>
}

export function piqCoverage(chosen: number[]): PiqCoverage {
  const seen = new Map<string, { label: string; phrase: string; numbers: number[] }>()
  for (const n of [...chosen].sort((a, b) => a - b)) {
    const g = PIQ_GROUND[n]
    if (!g) continue
    const hit = seen.get(g.key)
    if (hit) hit.numbers.push(n)
    else seen.set(g.key, { label: g.label, phrase: g.phrase, numbers: [n] })
  }
  return {
    covered: [...seen.entries()].map(([key, v]) => ({ key, label: v.label })),
    overlaps: [...seen.values()].filter((v) => v.numbers.length > 1),
  }
}

/* ---------------------------------------------------------------------------
   Dates. UC is one application with ONE filing deadline for every campus — the
   ED/EA/RD vocabulary on the school page does not apply to it at all.

   Verified 2026-07-30 against
   admission.universityofcalifornia.edu/how-to-apply/applying-as-a-first-year/dates-and-deadlines.html:
   the application opens August 1, and the filing period runs October 1 to
   December 1 for the following fall. Re-check each cycle.
   --------------------------------------------------------------------------- */

export const UC_OPENS_MONTH_DAY = '08-01'
export const UC_FILING_OPENS_MONTH_DAY = '10-01'
export const UC_DEADLINE_MONTH_DAY = '12-01'

/**
 * The UC filing deadline for a student graduating in `gradYear`.
 *
 * A student graduating in 2027 enters college in fall 2027, so they file by
 * 1 December 2026 — the year BEFORE. Falls back to the next 1 December when the
 * workspace has no grad year, which is right for a senior applying now and
 * merely early for anyone else; it is offered as a suggestion, never written
 * without a click.
 */
export function ucFilingDeadline(gradYear: number | null | undefined, now = new Date()): string {
  if (gradYear) return `${gradYear - 1}-${UC_DEADLINE_MONTH_DAY}`
  const y = now.getFullYear()
  const passed = now.getMonth() > 10 || (now.getMonth() === 10 && now.getDate() > 30)
  return `${passed ? y + 1 : y}-${UC_DEADLINE_MONTH_DAY}`
}

/* ---------------------------------------------------------------------------
   The a-g subject requirements.

   Verified 2026-07-30 against
   admission.universityofcalifornia.edu/admission-requirements/freshman-requirements/subject-requirement-a-g.html
   --------------------------------------------------------------------------- */

export type AgLetter = 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g'

export interface AgArea {
  letter: AgLetter
  name: string
  /** Years required. */
  years: number
  /** Years UC says are recommended beyond the requirement, if any. */
  recommended?: number
}

export const AG_AREAS: AgArea[] = [
  { letter: 'a', name: 'History', years: 2 },
  { letter: 'b', name: 'English', years: 4 },
  { letter: 'c', name: 'Mathematics', years: 3, recommended: 4 },
  { letter: 'd', name: 'Science', years: 2, recommended: 3 },
  { letter: 'e', name: 'Language other than English', years: 2 },
  { letter: 'f', name: 'Visual and performing arts', years: 1 },
  { letter: 'g', name: 'College-preparatory elective', years: 1 },
]

export const AG_LABELS: Record<AgLetter, string> = Object.fromEntries(
  AG_AREAS.map((a) => [a.letter, a.name]),
) as Record<AgLetter, string>

/** A full-year course is one year; a single semester is half. */
const yearsFor = (term: Course['term']): number => (term === 'full_year' ? 1 : 0.5)
/** …and two semesters of grades, or one. */
const semestersFor = (term: Course['term']): number => (term === 'full_year' ? 2 : 1)

export interface AgAreaProgress extends AgArea {
  done: number
  met: boolean
}

/**
 * How many years of each a-g area the transcript covers.
 *
 * Counts EVERY grade level, unlike the GPA — the subject requirement spans the
 * whole high-school career, and a 9th-grade language course counts toward it
 * even though its grade never enters the UC GPA.
 */
export function agCoverage(courses: Course[]): AgAreaProgress[] {
  const byArea = new Map<string, number>()
  for (const c of courses) {
    if (!c.subject) continue
    byArea.set(c.subject, (byArea.get(c.subject) ?? 0) + yearsFor(c.term))
  }
  return AG_AREAS.map((a) => {
    const done = byArea.get(a.letter) ?? 0
    return { ...a, done, met: done >= a.years }
  })
}

/* ---------------------------------------------------------------------------
   The UC GPA.

   Verified 2026-07-30 against
   admission.universityofcalifornia.edu/admission-requirements/freshman-requirements/gpa-requirement.html:

     · a-g courses completed between the summer after 9th grade and the summer
       after 11th — in practice, 10th and 11th grade coursework;
     · A=4, B=3, C=2, D=1. "Pluses and minuses don't count";
     · one extra point per SEMESTER of an honours-level course, with at most 4
       from 10th grade and at most 8 across 10th and 11th;
     · a D or F in an honours course earns no extra point.

   TWO THINGS THIS DELIBERATELY DOES NOT DO.

   1. It does not count an unclassified course. A course with no `subject` is
      not known to be a-g, and guessing would silently move a real student's
      number. Unclassified courses are reported separately so the UI can say how
      much of the transcript the figure is actually based on — a GPA computed
      from four of a student's twenty courses must never be shown as if it were
      the whole picture.
   2. It computes the CALIFORNIA RESIDENT rule, where school-designated honours
      courses earn the point. For nonresidents only AP and IB do. Quad does not
      know residency, so the UI states the assumption rather than guessing.

   UC publishes an unweighted and a capped weighted figure. It does not publish a
   "fully weighted" one, so neither does this.
   --------------------------------------------------------------------------- */

export const UC_GPA_GRADES: number[] = [10, 11]
export const UC_HONORS_CAP_GRADE_10 = 4
export const UC_HONORS_CAP_TOTAL = 8
export const UC_MIN_GPA_RESIDENT = 3.0
export const UC_MIN_GPA_NONRESIDENT = 3.4

const HONORS_LEVELS: Course['level'][] = ['honors', 'ap', 'ib', 'dual_enrollment']

/**
 * Grade points for a transcript grade, or null if it cannot be read.
 *
 * Handles the letter UC actually uses (pluses and minuses dropped) and the
 * common 10-point numeric scale, because `courses.grade` is free text and the
 * dialog has always accepted "95". A grade it cannot read returns null and the
 * course is skipped rather than scored zero.
 */
export function gradePoints(grade: string): number | null {
  const g = grade.trim().toUpperCase()
  if (!g) return null
  const letter = g[0]
  if ('ABCDF'.includes(letter) && /^[ABCDF][+-]?$/.test(g)) {
    return letter === 'F' ? 0 : 4 - 'ABCD'.indexOf(letter)
  }
  const n = Number(g.replace('%', ''))
  if (Number.isFinite(n) && n >= 0 && n <= 100) {
    if (n >= 90) return 4
    if (n >= 80) return 3
    if (n >= 70) return 2
    if (n >= 60) return 1
    return 0
  }
  return null
}

export interface UCGpa {
  /** A=4…D=1, a-g courses in grades 10–11, pluses and minuses ignored. */
  unweighted: number | null
  /** The same, plus capped honours points. */
  cappedWeighted: number | null
  /** Semesters of grades the figures are built from. */
  semesters: number
  /** Honours points actually granted, after the 4-from-10th and 8-total caps. */
  honorsPoints: number
  /** Honours semesters that earned nothing because of the caps. */
  honorsDropped: number
  /** Courses in grades 10–11 with no a-g subject set — excluded, not zeroed. */
  unclassified: number
  /** Classified courses with a blank grade (a class in progress): skipped, not an error. */
  ungraded: number
  /** Courses skipped because a grade was typed but could not be read. */
  unreadable: number
}

export function ucGpa(courses: Course[]): UCGpa {
  const inWindow = courses.filter((c) => c.grade_level != null && UC_GPA_GRADES.includes(c.grade_level))
  const unclassified = inWindow.filter((c) => !c.subject).length

  let points = 0
  let semesters = 0
  let ungraded = 0
  let unreadable = 0
  // Honours semesters that qualify, split by grade so the 10th-grade cap applies.
  let honors10 = 0
  let honors11 = 0

  for (const c of inWindow) {
    if (!c.subject) continue
    // A blank grade is the normal state for a class in progress (#113).
    if (!c.grade.trim()) {
      ungraded++
      continue
    }
    const gp = gradePoints(c.grade)
    if (gp == null) {
      unreadable++
      continue
    }
    const sems = semestersFor(c.term)
    points += gp * sems
    semesters += sems
    // "A D or F grade in an honors course does not earn the extra point."
    if (HONORS_LEVELS.includes(c.level) && gp >= 2) {
      if (c.grade_level === 10) honors10 += sems
      else honors11 += sems
    }
  }

  const from10 = Math.min(honors10, UC_HONORS_CAP_GRADE_10)
  const honorsPoints = Math.min(from10 + honors11, UC_HONORS_CAP_TOTAL)
  const honorsDropped = honors10 + honors11 - honorsPoints

  if (semesters === 0) {
    return {
      unweighted: null, cappedWeighted: null, semesters: 0,
      honorsPoints: 0, honorsDropped: 0, unclassified, ungraded, unreadable,
    }
  }
  const round2 = (n: number) => Math.round(n * 100) / 100
  return {
    unweighted: round2(points / semesters),
    cappedWeighted: round2((points + honorsPoints) / semesters),
    semesters,
    honorsPoints,
    honorsDropped,
    unclassified,
    ungraded,
    unreadable,
  }
}

/* ---------------------------------------------------------------------------
   Activities & Awards.

   UC takes TWENTY entries against the Common App's ten, sorted into six named
   categories. Category names verified 2026-07-30 against
   admission.universityofcalifornia.edu/how-to-apply/applying-as-a-first-year/filling-out-the-application.html

   NO DESCRIPTION CHARACTER LIMIT IS ASSERTED HERE, deliberately. UC does state
   one on the application itself, but it is not published on any page that could
   be verified, and `ACTIVITY_CHAR_LIMITS`' own comment in `profile.ts` has the
   rule this follows: a limit the product states and cannot stand behind is worse
   than no limit at all. The verifiable, useful fact is the slot count — a
   student with fourteen activities lists all fourteen for UC and must cut to ten
   for the Common App.
   --------------------------------------------------------------------------- */

export const UC_ACTIVITY_SLOTS = 20
export const COMMON_APP_ACTIVITY_SLOTS = 10

export type UCActivityCategory =
  | 'award' | 'educational_prep' | 'extracurricular'
  | 'other_coursework' | 'volunteering' | 'work'

/** UC's own wording for the six categories. */
export const UC_ACTIVITY_CATEGORIES: Array<{ key: UCActivityCategory; label: string }> = [
  { key: 'award', label: 'Award or honor' },
  { key: 'educational_prep', label: 'Educational preparation programs' },
  { key: 'extracurricular', label: 'Extracurricular activity' },
  { key: 'other_coursework', label: 'Other coursework' },
  { key: 'volunteering', label: 'Volunteering/Community service' },
  { key: 'work', label: 'Work Experience' },
]

export const UC_ACTIVITY_LABELS: Record<UCActivityCategory, string> = Object.fromEntries(
  UC_ACTIVITY_CATEGORIES.map((c) => [c.key, c.label]),
) as Record<UCActivityCategory, string>

/** The obvious default for an entry Quad already knows the shape of. An honor is
    an award; everything else starts unclassified rather than guessed wrong. */
export const ucCategoryGuess = (e: Pick<ActivityEntry, 'kind'>): UCActivityCategory | null =>
  e.kind === 'honor' ? 'award' : null

/* ---------------------------------------------------------------------------
   Fees. UC is one application charged PER CAMPUS, which is the part that
   surprises people: nine campuses is nine fees, not one.

   Verified 2026-07-30: $80 per campus for US applicants, $95 for international
   and non-immigrant applicants, and the fee waiver covers up to four campuses —
   beyond that the per-campus fee is charged again. Fees change yearly; the UI
   presents these as an estimate and shows the arithmetic.
   --------------------------------------------------------------------------- */

export const UC_FEE_PER_CAMPUS = 80
export const UC_FEE_PER_CAMPUS_INTERNATIONAL = 95
export const UC_FEE_WAIVER_CAMPUSES = 4

export interface UCFees {
  campuses: number
  /** Campuses the waiver covers, when one applies. */
  waived: number
  charged: number
  perCampus: number
  total: number
}

export function ucFees(opts: {
  campuses: number
  hasWaiver?: boolean
  international?: boolean
}): UCFees {
  const perCampus = opts.international ? UC_FEE_PER_CAMPUS_INTERNATIONAL : UC_FEE_PER_CAMPUS
  // The waiver is for US citizens, permanent residents and AB540-eligible
  // applicants, so it never combines with the international fee.
  const waived = opts.hasWaiver && !opts.international
    ? Math.min(opts.campuses, UC_FEE_WAIVER_CAMPUSES)
    : 0
  const charged = Math.max(0, opts.campuses - waived)
  return { campuses: opts.campuses, waived, charged, perCampus, total: charged * perCampus }
}

/* ---------------------------------------------------------------------------
   Campus detection.

   The catalog is INCONSISTENT about UC names: the six "deep"-tier rows have no
   hyphen (`University of California Berkeley`), the three "bulk"-tier rows do
   (`University of California-Riverside`). And `list_schools` snapshots `name`
   but not `unitid`, while `catalog_id` is null for a school the student typed
   by hand — so matching has to be on the normalized name.

   Two traps this must not fall into:
     · `Dominican University of California` (catalog unitid 113698) is a private
       school with real SAT data and a correct fit chip. A substring match on
       "University of California" sweeps it in and breaks a working feature.
       Hence the anchor at the START of the normalized name.
     · UC San Francisco is graduate-only and not a first-year destination.
       Hence requiring a known campus rather than any trailing words.
   --------------------------------------------------------------------------- */

export interface UCCampus {
  unitid: number
  /** The catalog's name, hyphens normalized away. */
  name: string
  /** What people call it. */
  short: string
  /** Lowercase whole-string aliases a student might type as a custom school. */
  aliases: string[]
}

/** The nine undergraduate campuses. Unitids verified against
    `supabase/data/schools_catalog_import.csv`. */
export const UC_CAMPUSES: UCCampus[] = [
  { unitid: 110635, name: 'university of california berkeley', short: 'UC Berkeley', aliases: ['ucb', 'uc berkeley', 'cal berkeley', 'berkeley'] },
  { unitid: 110662, name: 'university of california los angeles', short: 'UCLA', aliases: ['ucla', 'uc los angeles'] },
  { unitid: 110680, name: 'university of california san diego', short: 'UC San Diego', aliases: ['ucsd', 'uc san diego'] },
  { unitid: 110644, name: 'university of california davis', short: 'UC Davis', aliases: ['ucd', 'uc davis'] },
  { unitid: 110653, name: 'university of california irvine', short: 'UC Irvine', aliases: ['uci', 'uc irvine'] },
  { unitid: 110705, name: 'university of california santa barbara', short: 'UC Santa Barbara', aliases: ['ucsb', 'uc santa barbara'] },
  { unitid: 110671, name: 'university of california riverside', short: 'UC Riverside', aliases: ['ucr', 'uc riverside'] },
  { unitid: 110714, name: 'university of california santa cruz', short: 'UC Santa Cruz', aliases: ['ucsc', 'uc santa cruz'] },
  { unitid: 445188, name: 'university of california merced', short: 'UC Merced', aliases: ['ucm', 'uc merced'] },
]

const UC_PREFIX = 'university of california '

/** Lowercase, dashes to spaces, drop punctuation, collapse whitespace. Turns
    both catalog spellings into `university of california <campus>`. */
export function normalizeSchoolName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[‐-―-]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The UC campus a listed school is, or null. Pure — no query. */
export function ucCampusFor(school: Pick<ListSchool, 'name'>): UCCampus | null {
  const n = normalizeSchoolName(school.name)
  if (n.startsWith(UC_PREFIX)) {
    const campus = n.slice(UC_PREFIX.length).trim()
    return UC_CAMPUSES.find((c) => c.name.slice(UC_PREFIX.length) === campus) ?? null
  }
  return UC_CAMPUSES.find((c) => c.aliases.includes(n)) ?? null
}

export const isUCSchool = (school: Pick<ListSchool, 'name'>): boolean => ucCampusFor(school) != null

/** The UC campuses on a list, in list order. */
export const ucSchools = <T extends Pick<ListSchool, 'name'>>(schools: T[]): T[] =>
  schools.filter(isUCSchool)

/* ---------------------------------------------------------------------------
   The opt-in requirement template.

   Materially different from STANDARD_REQUIREMENTS (`schools.ts`): offering the
   generic six on a UC page does not merely miss the mark, it INVENTS three
   tasks — UC asks for no recommendation letters, no official transcript before
   admission, and no test scores at all.

   Like the standard list, this is offered as one click on the school page and
   is NEVER automatic. Do NOT call it from `addSchool()` — see the note above
   STANDARD_REQUIREMENTS for why that rule exists.
   --------------------------------------------------------------------------- */
export const UC_REQUIREMENTS: Array<{ title: string; type: RequirementType }> = [
  { title: 'Submit the UC application', type: 'application' },
  { title: 'Application fee or waiver (charged per campus)', type: 'fee' },
  { title: 'Self-report your courses and grades', type: 'transcript' },
  { title: 'Answer four Personal Insight Questions', type: 'essay' },
]
