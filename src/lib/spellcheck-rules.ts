import type { ActivityEntry, Course, ListSchool } from './types'
import { UC_CAMPUSES } from './uc-facts'

/* ============================================================================
   The spell checker's rules — the half that knows nothing about the database.

   Everything here is arithmetic over a string. The dictionary itself is
   INJECTED as a `has(word)` predicate rather than imported, which is the load-
   bearing decision in this file: it means `tests/spellcheck.spec.ts` can run
   every rule in node against a five-word fake dictionary instead of building a
   551 KB Hunspell table, and it keeps `./supabase` (which reads
   `import.meta.env` and throws outside Vite) off this module's import graph.
   Same split as `uc-facts.ts` / `caseload-signals.ts` / `deadlines-shape.ts`;
   `spellcheck.ts` re-exports everything below, so import from either.

   NO MODEL CALLS, EVER — here or in the data half. The essay never leaves the
   browser. Every finding below is produced by table lookup and edit distance.

   Three passes, in the order they run:

     1. `schoolFindings`  — the essay names a school that is not its own.
     2. `spellingFindings` — a word no dictionary and nothing Quad knows.
     3. `doubledFindings`  — "the the".

   Offsets are into the DERIVED PLAIN TEXT (`plainTextFromDoc`, the convention
   shared by essays.content, comment anchors and word counts), never into HTML
   or ProseMirror positions. The workbench maps them with `textOffsetToPos`.
   ============================================================================ */

export type FindingKind = 'spelling' | 'school' | 'doubled'

export interface Finding {
  /** Offset into the derived plain text. */
  start: number
  end: number
  /** The exact text spanned — what the popover shows and what gets replaced. */
  word: string
  kind: FindingKind
  /** School findings only: the sentence shown in the popover. Names the school,
      never the student — the tone rule the brief's specs enforce. */
  note?: string
  /** School findings only. 1 = confusable with this essay's school (the
      Northwestern/Northeastern case). 2 = some other school on the list, which
      is often deliberate, so it is reported as a note and never as an error. */
  tier?: 1 | 2
}

/* ---------------------------------------------------------------- tokenizing */

export interface Token {
  text: string
  start: number
  end: number
}

/* Letters, digits and both apostrophes. Hyphens are deliberately EXCLUDED, so
   "first-generation" falls out as two tokens and each half is checked on its
   own — no dictionary carries every hyphenate a student invents. Digits are
   included so "AP2" arrives as one token and can be skipped whole, rather than
   arriving as "AP" plus a stray "2". */
const WORD_RE = /[\p{L}\p{N}'’]+/gu

/* A URL or an email swallows its whole span before tokenizing. Neither is prose
   and both are full of things that look like misspellings. */
const SKIP_SPAN_RE = /(?:https?:\/\/|www\.)\S+|[\w.+-]+@[\w-]+\.[\w.]+/gu

/** 2–6 capitals: FBLA, NHS, DECA, JROTC, UC, AP, IB. Never flagged — a student
    writes a dozen of these and no general dictionary carries them. */
export const ACRONYM_RE = /^[\p{Lu}]{2,6}$/u

/** Shortest word worth checking. Below this it is almost always a fragment. */
export const MIN_WORD = 3

/** Curly apostrophe → straight. TipTap and Quad's own copy both emit U+2019,
    and Hunspell's dictionary stores the straight form, so skipping this flags
    every contraction in the essay — "don't", "I've", "wouldn't". The single
    most consequential line in the tokenizer. */
export function straightenQuotes(word: string): string {
  return word.replace(/’/g, "'")
}

/** Trim apostrophes that are punctuation rather than spelling: `students'`,
    `'tis`. An internal one ("don't") is left alone. */
function trimApostrophes(word: string): string {
  return word.replace(/^'+/, '').replace(/'+$/, '')
}

/** Drop a possessive so "Bowdoin's" is checked as "Bowdoin". Only used as a
    FALLBACK — "student's" is real English and Hunspell accepts it as written. */
export function stripPossessive(word: string): string {
  return word.replace(/'s$/i, '')
}

/** Lowercased, straightened, apostrophe-trimmed. The lookup key everywhere. */
export function normalizeWord(word: string): string {
  return trimApostrophes(straightenQuotes(word)).toLowerCase()
}

export function tokenize(text: string): Token[] {
  const skip: Array<[number, number]> = []
  for (const m of text.matchAll(SKIP_SPAN_RE)) {
    skip.push([m.index, m.index + m[0].length])
  }
  const inSkipped = (start: number) => skip.some(([a, b]) => start >= a && start < b)

  const out: Token[] = []
  for (const m of text.matchAll(WORD_RE)) {
    if (inSkipped(m.index)) continue
    out.push({ text: m[0], start: m.index, end: m.index + m[0].length })
  }
  return out
}

/** Whether a token is prose worth checking at all. */
export function checkable(token: Token): boolean {
  const raw = straightenQuotes(token.text)
  if (/\p{N}/u.test(raw)) return false // AP2, 10th, B3 — never a spelling
  if (ACRONYM_RE.test(trimApostrophes(raw))) return false
  return normalizeWord(token.text).length >= MIN_WORD
}

/* ------------------------------------------------------- normalizing phrases */

/* Lowercase, every run of non-alphanumerics to one space, trimmed. Matches the
   shape of `uc-facts.ts`'s own normalizer so "St. Louis" and "St Louis", or
   "UC-Berkeley" and "UC Berkeley", collapse to the same string. */
export function normalizePhrase(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** Normalized text plus, per normalized character, its offset in the original.
    Lets a phrase matched in normalized space report a span in the real text. */
function normalizeWithMap(text: string): { norm: string; map: number[] } {
  let norm = ''
  const map: number[] = []
  let pendingSpace = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (/[\p{L}\p{N}]/u.test(ch)) {
      if (pendingSpace && norm.length > 0) {
        norm += ' '
        map.push(i)
        pendingSpace = false
      }
      norm += ch.toLowerCase()
      map.push(i)
    } else {
      pendingSpace = true
    }
  }
  return { norm, map }
}

/* --------------------------------------------------------- Quad's own words */

/* Words every applicant writes that a general English dictionary does not
   carry. Deliberately short: each entry is a real programme or platform, not a
   guess. Acronyms are already exempt via ACRONYM_RE, so only the mixed-case and
   lowercase-able ones need listing. */
const APPLICATION_WORDS = [
  'questbridge', 'naviance', 'scoir', 'fafsa', 'css', 'coalition', 'commonapp',
  'posse', 'avid', 'deca', 'fbla', 'hosa', 'jrotc', 'skillsusa', 'mathcounts',
  'regeneron', 'isef', 'nmsqt', 'psat', 'lgbtq', 'stem', 'steam', 'capstone',
  'practicum', 'externship', 'shadowing', 'matriculate', 'waitlisted',
  'deferral', 'legacies', 'coursework', 'extracurricular', 'extracurriculars',
  'valedictorian', 'salutatorian', 'summa', 'magna', 'laude', 'baccalaureate',
]

const STOPWORDS = new Set([
  'university', 'universities', 'college', 'colleges', 'school', 'schools',
  'institute', 'institution', 'academy', 'state', 'the', 'of', 'at', 'in',
  'and', 'for', 'a', 'an', 'saint', 'st', 'new', 'north', 'south', 'east',
  'west', 'central', 'main', 'campus', 'system',
])

function addWords(into: Set<string>, source: string | null | undefined): void {
  if (!source) return
  for (const token of tokenize(source)) {
    const w = normalizeWord(token.text)
    if (w.length >= 2) into.add(w)
  }
}

/**
 * The dictionary Quad builds for itself out of what the workspace already
 * holds. This is why the checker is right on day one with nothing typed: the
 * moment a school lands on the list, its name stops being a typo in every essay
 * at once — including ones written months earlier.
 */
export function buildQuadWords(src: {
  schools?: ReadonlyArray<Pick<ListSchool, 'name' | 'city' | 'state'>> | null
  activities?: ReadonlyArray<Pick<ActivityEntry, 'title' | 'organization'>> | null
  courses?: ReadonlyArray<Pick<Course, 'name'>> | null
  people?: ReadonlyArray<{ name?: string | null }> | null
  workspaceName?: string | null
  /** The essay's own prompt — its proper nouns are the school's, not typos. */
  prompt?: string | null
  /** `workspace_dictionary` rows: words somebody added by hand. */
  extra?: ReadonlyArray<string> | null
}): Set<string> {
  const words = new Set<string>(APPLICATION_WORDS)

  for (const c of UC_CAMPUSES) {
    addWords(words, c.name)
    addWords(words, c.short)
    for (const a of c.aliases) addWords(words, a)
  }
  for (const s of src.schools ?? []) {
    addWords(words, s.name)
    addWords(words, s.city)
    addWords(words, s.state)
  }
  for (const a of src.activities ?? []) {
    addWords(words, a.title)
    addWords(words, a.organization)
  }
  for (const c of src.courses ?? []) addWords(words, c.name)
  for (const p of src.people ?? []) addWords(words, p.name)
  addWords(words, src.workspaceName)
  addWords(words, src.prompt)
  for (const w of src.extra ?? []) addWords(words, w)

  return words
}

/* ------------------------------------------------------------ school naming */

export interface SchoolCheck {
  /** The school this essay belongs to (`essays.list_school_id` resolved). */
  target: { id: string; name: string }
  /** Every OTHER school on the student's own list. Never the whole catalog —
      scoping to the student's list is what keeps false positives near zero. */
  others: ReadonlyArray<{ id: string; name: string }>
}

/** Non-stopword tokens of a school name, length 5+: the parts that identify it. */
function distinctiveTokens(name: string): string[] {
  return normalizePhrase(name)
    .split(' ')
    .filter((t) => t.length >= 5 && !STOPWORDS.has(t))
}

/** Damerau-Levenshtein, bailing out once the distance exceeds `max`. */
export function editDistance(a: string, b: string, max = 4): number {
  if (a === b) return 0
  if (Math.abs(a.length - b.length) > max) return max + 1
  const prev2: number[] = []
  let prev: number[] = []
  let curr: number[] = []
  for (let j = 0; j <= b.length; j++) prev[j] = j
  for (let i = 1; i <= a.length; i++) {
    curr = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let v = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost)
      // transposition
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, prev2[j - 2] + 1)
      }
      curr[j] = v
      if (v < best) best = v
    }
    if (best > max) return max + 1
    prev2.length = 0
    prev2.push(...prev)
    prev = curr
  }
  return prev[b.length]
}

/**
 * The pass no general-purpose checker can run: a "Why Northwestern?" essay
 * that says "Northeastern". Both words are spelled correctly — the error is
 * only visible to something that knows which school the essay is for.
 */
export function schoolFindings(text: string, check: SchoolCheck): Finding[] {
  const { norm, map } = normalizeWithMap(text)
  if (!norm) return []
  const padded = ` ${norm} `

  const targetName = normalizePhrase(check.target.name)
  const targetTokens = distinctiveTokens(check.target.name)
  /* Sorted copy — `targetTokens` is read on every iteration below and an
     in-place sort there would mutate what the next one sees. */
  const targetKey = [...targetTokens].sort((a, b) => b.length - a.length)[0] ?? targetName

  /* A distinctive token is usable as a school's short form only if it belongs to
     exactly ONE school on the list. A student with both Boston College and
     Boston University gets no "Boston" short form from either — which is right,
     because in their essay the word is genuinely ambiguous. */
  const owners = new Map<string, Set<string>>()
  const register = (id: string, name: string) => {
    for (const t of distinctiveTokens(name)) {
      const set = owners.get(t) ?? new Set<string>()
      set.add(id)
      owners.set(t, set)
    }
  }
  register(check.target.id, check.target.name)
  for (const o of check.others) register(o.id, o.name)

  const out: Finding[] = []

  for (const other of check.others) {
    const otherName = normalizePhrase(other.name)
    if (!otherName || otherName === targetName) continue

    const otherTokens = distinctiveTokens(other.name)
    const unique = otherTokens.filter((t) => (owners.get(t)?.size ?? 0) === 1)
    const shortForm = [...unique].sort((a, b) => b.length - a.length)[0] ?? null

    /* Tier 1 — confusable with this essay's school. Either the identifying
       words are a few keystrokes apart (Northwestern/Northeastern), or the two
       names share an identifying word (Washington University in St. Louis vs
       University of Washington), which is the other way these get mixed up. */
    const shares = targetTokens.some((t) => otherTokens.includes(t))
    const tier: 1 | 2 = shares || editDistance(shortForm ?? otherName, targetKey, 3) <= 3 ? 1 : 2

    const phrases = shortForm ? [otherName, shortForm] : [otherName]
    const seen = new Set<number>()

    for (const phrase of phrases) {
      if (!phrase) continue
      let from = 0
      for (;;) {
        const idx = padded.indexOf(` ${phrase} `, from)
        if (idx === -1) break
        from = idx + 1
        const normStart = idx // padded index i maps to norm index i-1; +1 for the leading space
        if (seen.has(normStart)) continue
        seen.add(normStart)
        const startNorm = normStart
        const endNorm = startNorm + phrase.length - 1
        if (startNorm >= map.length || endNorm >= map.length) continue
        const start = map[startNorm]
        const end = map[endNorm] + 1
        out.push({
          start,
          end,
          word: text.slice(start, end),
          kind: 'school',
          tier,
          note:
            tier === 1
              ? `This is your ${check.target.name} essay.`
              : `Another school on the list.`,
        })
      }
    }
  }

  /* Keep the longest match per position: a full name beats its own short form. */
  return dedupeSpans(out)
}

/* ------------------------------------------------------------ doubled words */

/* Doubles that are correct English and must never be flagged: "she had had to",
   "the fact that that happened", "what it is is". */
const LEGITIMATE_DOUBLES = new Set(['had', 'that', 'is'])

/**
 * Two identical words in a row. Native spell check never catches these, and a
 * heavily-revised paragraph is exactly where they appear.
 */
export function doubledFindings(text: string, tokens: Token[]): Finding[] {
  const out: Finding[] = []
  for (let i = 0; i + 1 < tokens.length; i++) {
    const a = tokens[i]
    const b = tokens[i + 1]
    const wa = normalizeWord(a.text)
    if (wa.length < 2 || wa !== normalizeWord(b.text)) continue
    if (LEGITIMATE_DOUBLES.has(wa)) continue
    /* Only spaces and tabs may sit between them. A comma, a line break or a
       hyphen means these are two separate things that happen to repeat —
       "New York, New York", or a list item ending in the next one's first word. */
    if (!/^[ \t]+$/.test(text.slice(a.end, b.start))) continue
    out.push({ start: a.start, end: b.end, word: text.slice(a.start, b.end), kind: 'doubled' })
    i++ // don't report "the the the" twice for the middle word
  }
  return out
}

/* ---------------------------------------------------------------- the checker */

export interface CheckOptions {
  /** Dictionary lookup: Hunspell OR Quad's own words. Receives the word as
      written; the implementation owns case handling. Injected so the rules stay
      testable in node without a 551 KB dictionary. */
  has: (word: string) => boolean
  /** Lowercased words dismissed for this sitting. */
  ignored?: ReadonlySet<string>
  /** Only when the essay belongs to a school. UC PIQs never do — one set of
      four serves all nine campuses — so they are excluded for free. */
  schools?: SchoolCheck | null
}

/** Does anything in the checker's vocabulary know this word? */
export function known(word: string, has: (w: string) => boolean): boolean {
  const straight = trimApostrophes(straightenQuotes(word))
  if (has(straight)) return true
  const lower = straight.toLowerCase()
  if (lower !== straight && has(lower)) return true
  // "Bowdoin's" — the base word is known even though the possessive is not.
  const base = stripPossessive(straight)
  if (base !== straight && (has(base) || has(base.toLowerCase()))) return true
  return false
}

/* No `text` parameter: a Token already carries its own text and offsets, so
   the source string is genuinely not needed here (unlike doubledFindings,
   which has to inspect the gap BETWEEN two tokens). */
export function spellingFindings(
  tokens: Token[],
  opts: Pick<CheckOptions, 'has' | 'ignored'>,
): Finding[] {
  const ignored = opts.ignored ?? new Set<string>()
  const out: Finding[] = []
  for (const t of tokens) {
    if (!checkable(t)) continue
    const key = normalizeWord(t.text)
    if (ignored.has(key)) continue
    if (known(t.text, opts.has)) continue
    out.push({ start: t.start, end: t.end, word: t.text, kind: 'spelling' })
  }
  return out
}

/** Drop any span fully contained in an earlier, longer one. */
function dedupeSpans(findings: Finding[]): Finding[] {
  const sorted = [...findings].sort((a, b) => a.start - b.start || b.end - a.end)
  const out: Finding[] = []
  for (const f of sorted) {
    if (out.some((k) => f.start >= k.start && f.end <= k.end)) continue
    out.push(f)
  }
  return out
}

/**
 * Every pass, in one call. School findings win over spelling ones on the same
 * span — a correctly-spelled school name is not a typo, it is the wrong school.
 */
export function findAll(text: string, opts: CheckOptions): Finding[] {
  if (!text.trim()) return []
  const tokens = tokenize(text)

  const schools = opts.schools ? schoolFindings(text, opts.schools) : []
  const inSchool = (t: Token) => schools.some((s) => t.start >= s.start && t.end <= s.end)

  const spelling = spellingFindings(
    tokens.filter((t) => !inSchool(t)),
    opts,
  )
  const doubled = doubledFindings(text, tokens)

  const all = dedupeSpans([...schools, ...spelling, ...doubled]).sort((a, b) => a.start - b.start)

  /* `spellingFindings` already skips ignored words token-by-token; this second
     pass is what makes "skip for now" work on a SCHOOL or DOUBLED finding too,
     whose key is the whole span ("boston college", "the the") rather than one
     word. Without it, dismissing either kind did nothing. */
  const ignored = opts.ignored
  return ignored && ignored.size > 0
    ? all.filter((f) => !ignored.has(normalizeWord(f.word)))
    : all
}

/** "3 to look at" — the footer line. Empty string at zero: blank stays silent. */
export function findingsLabel(n: number): string {
  return n === 0 ? '' : `${n} to look at`
}
