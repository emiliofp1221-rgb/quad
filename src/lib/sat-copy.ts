/**
 * What people read for the two SAT sections: the digital SAT score report's
 * names (since 2024). The data stays in section1 / section2 and the
 * superscore's `ebrw` / `math`; only the words change.
 *
 * No imports, so specs can load it in node (supabase.ts reads
 * `import.meta.env` and throws outside Vite).
 */
export const SAT_SECTION_LABELS = {
  readingWriting: 'Reading and Writing',
  math: 'Math',
} as const

/**
 * The score range of each box in the test score dialog (whole numbers only).
 * SAT: each section; ACT: composite; AP: the exam score; PSAT/NMSQT: total.
 * save() checks them and the inputs' min/max come from here.
 */
export const TEST_SCORE_RANGES = {
  sat: { min: 200, max: 800 },
  act: { min: 1, max: 36 },
  ap: { min: 1, max: 5 },
  psat: { min: 320, max: 1520 },
} as const

/** Field errors for the test score dialog. Each one shows under its box (aria-describedby). */
export const TEST_SCORE_ERRORS = {
  /** SAT box (either section) under 200. */
  satSection: 'Enter a score from 200 to 800.',
  /** SAT box (either section) over 800: most likely a total typed into one box. */
  satTotal: `Each section goes up to 800. If that’s your total, enter ${SAT_SECTION_LABELS.readingWriting} and ${SAT_SECTION_LABELS.math} separately.`,
  /** ACT "Composite" box outside 1–36. */
  act: 'Enter a composite score from 1 to 36.',
  /** AP "Score (1–5)" box outside 1–5. */
  ap: 'Enter a score from 1 to 5.',
  /** PSAT "Total" box outside 320–1520. */
  psat: 'Enter a total score from 320 to 1520.',
  /** Any kind, any box: not a whole number (12.5). */
  wholeNumber: 'Enter a whole number, with no decimals.',
} as const

/**
 * The error for one score box, or null when it may be saved. An empty box is
 * allowed. `badInput` is the browser's flag for text a number box can't read
 * (its value is then ''). Whole number first, then the range.
 */
export function testScoreError(
  kind: keyof typeof TEST_SCORE_RANGES,
  raw: string,
  badInput = false,
): string | null {
  if (badInput) return TEST_SCORE_ERRORS.wholeNumber
  if (raw.trim() === '') return null
  const n = Number(raw)
  if (!Number.isInteger(n)) return TEST_SCORE_ERRORS.wholeNumber
  const { min, max } = TEST_SCORE_RANGES[kind]
  if (n >= min && n <= max) return null
  if (kind === 'sat') return n > max ? TEST_SCORE_ERRORS.satTotal : TEST_SCORE_ERRORS.satSection
  return TEST_SCORE_ERRORS[kind]
}

/** The name of each test kind, as Profile, Planner and Calendar print it. */
export const TEST_KIND_LABELS = {
  sat: 'SAT',
  act: 'ACT',
  ap: 'AP',
  psat: 'PSAT',
} as const

/**
 * The test date's label: Profile's score dialog field (planned or taken), and
 * the tag a planned test's row carries on Planner and Calendar (#182).
 */
export const TEST_DATE_LABEL = {
  planned: 'Test date (planned)',
  taken: 'Test date',
} as const
