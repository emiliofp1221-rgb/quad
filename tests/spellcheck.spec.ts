/**
 * The spell checker's pure rules.
 *
 * Backend-free, like `brief.spec.ts`, `deadlines.spec.ts` and `uc.spec.ts`, and
 * in the Playwright suite for the same reason: it is the repo's only TS-aware
 * runner. No `{ page }` fixture, so no browser is ever launched for these.
 *
 * They import `spellcheck-rules`, NOT `spellcheck` — the latter pulls in the
 * browser supabase client, which throws at import time outside Vite.
 *
 * A spell checker is judged entirely on its FALSE POSITIVES: one wrongly-
 * flagged word teaches the writer to ignore every flag. Most of what follows is
 * therefore a test that something is *not* reported.
 */
import { test, expect } from '@playwright/test'
import {
  buildQuadWords,
  doubledFindings,
  editDistance,
  findAll,
  findingsLabel,
  known,
  normalizePhrase,
  normalizeWord,
  schoolFindings,
  tokenize,
  type SchoolCheck,
} from '../src/lib/spellcheck-rules'

/* ---------------- fixtures ---------------- */

/* A deliberately tiny dictionary. The point of injecting `has` is that these
   rules can be exercised without building a 551 KB Hunspell table. */
const WORDS = new Set([
  'i', 'a', 'the', 'of', 'and', 'to', 'in', 'my', 'is', 'was', 'had', 'that',
  "don't", "i've", 'think', 'want', 'attend', 'because', 'program', 'campus',
  'first', 'generation', 'student', "student's", 'visited', 'why', 'chose',
  'college', 'university', 'boston', 'new', 'york', 'city', 'apply', 'essay',
  'robotics', 'club', 'calculus', 'spanish', 'literature', 'ceramics',
  'run', 'year', 'see', 'for', 'more', 'write', 'today', 'am', 'what', 'story',
])

const has = (w: string) => WORDS.has(w) || WORDS.has(w.toLowerCase())

const check = (text: string, extra: Partial<Parameters<typeof findAll>[1]> = {}) =>
  findAll(text, { has, ...extra })

const words = (text: string) => check(text).map((f) => f.word)

function schools(target: string, others: string[]): SchoolCheck {
  return {
    target: { id: 'target', name: target },
    others: others.map((name, i) => ({ id: `o${i}`, name })),
  }
}

/* ---------------- the tokenizer ---------------- */

test('a curly apostrophe is straightened before lookup', () => {
  // U+2019 is what TipTap and Quad's own copy emit. Miss this and EVERY
  // contraction in the essay is reported — the classic spell-checker bug.
  expect(normalizeWord('don’t')).toBe("don't")
  expect(check('I don’t think')).toEqual([])
  expect(check("I don't think")).toEqual([])
})

test('a possessive falls back to the base word', () => {
  // "student's" is real English and is in the dictionary as written.
  expect(check("my student's essay")).toEqual([])
  // "Bowdoin's" is not, but Bowdoin is a word Quad knows.
  const quad = (w: string) => has(w) || w.toLowerCase() === 'bowdoin'
  expect(known("Bowdoin’s", quad)).toBe(true)
  expect(findAll("I want to attend Bowdoin’s program", { has: quad })).toEqual([])
})

test('a hyphenate is checked as its halves', () => {
  expect(check('a first-generation student')).toEqual([])
  expect(words('a first-generatoin student')).toEqual(['generatoin'])
})

test('acronyms are never flagged', () => {
  expect(check('I run FBLA and DECA and NHS and JROTC')).toEqual([])
})

test('anything carrying a digit is skipped', () => {
  expect(check('AP2 and my 10th year and B3')).toEqual([])
})

test('URLs and emails are skipped whole', () => {
  expect(check('see https://bowdoin.edu/apply/xyzzy for more')).toEqual([])
  expect(check('write to admissions@bowdoin.edu today')).toEqual([])
})

test('words shorter than three letters are left alone', () => {
  // Fragments and initials are not spelling errors worth a squiggle.
  expect(check('I am in AP')).toEqual([])
})

test('a real misspelling is reported once, with its exact span', () => {
  const text = 'I want to attend becuase of the program'
  const found = check(text)
  expect(found).toHaveLength(1)
  expect(found[0].kind).toBe('spelling')
  expect(found[0].word).toBe('becuase')
  expect(text.slice(found[0].start, found[0].end)).toBe('becuase')
})

test('an ignored word stops being reported', () => {
  expect(words('I attend Xanthe')).toEqual(['Xanthe'])
  expect(check('I attend Xanthe', { ignored: new Set(['xanthe']) })).toEqual([])
})

/* ---------------- doubled words ---------------- */

test('a doubled word is caught', () => {
  const found = check('of the the program')
  expect(found).toHaveLength(1)
  expect(found[0].kind).toBe('doubled')
  expect(found[0].word).toBe('the the')
})

test('grammatical doubles are not errors', () => {
  // "she had had to", "the fact that that happened", "what it is is".
  expect(check('I had had to apply')).toEqual([])
  expect(check('the essay that that student chose')).toEqual([])
  expect(check('what my essay is is a story')).toEqual([])
})

test('a repeat across punctuation or a line break is not a double', () => {
  expect(check('New York, New York')).toEqual([])
  expect(check('the\nthe program')).toEqual([])
  expect(doubledFindings('a b', tokenize('a b'))).toEqual([])
})

test('three in a row is reported once, not twice', () => {
  expect(check('of the the the program')).toHaveLength(1)
})

/* ---------------- the wrong school ---------------- */

test('a confusable school is tier 1 and names this essay’s school', () => {
  const found = schoolFindings(
    'I want to attend Northeastern because of the program',
    schools('Northwestern University', ['Northeastern University']),
  )
  expect(found).toHaveLength(1)
  expect(found[0].kind).toBe('school')
  expect(found[0].tier).toBe(1)
  expect(found[0].word).toBe('Northeastern')
  expect(found[0].note).toBe('This is your Northwestern University essay.')
})

test('two schools sharing an identifying word are confusable too', () => {
  // The other way these get mixed up: not a typo, a genuine name collision.
  const found = schoolFindings(
    'my visit to the University of Washington',
    schools('Washington University in St. Louis', ['University of Washington']),
  )
  expect(found).toHaveLength(1)
  expect(found[0].tier).toBe(1)
})

test('an unrelated school on the list is a quiet tier 2 note', () => {
  const found = schoolFindings(
    'visiting Reed College is why I chose this one',
    schools('Northwestern University', ['Reed College']),
  )
  expect(found).toHaveLength(1)
  expect(found[0].tier).toBe(2)
  expect(found[0].note).toBe('Another school on the list.')
})

test('an ambiguous short form is suppressed, but the full name still matches', () => {
  // With both Boston schools on the list, the bare word "Boston" identifies
  // neither — and a student writing about the city must not be flagged.
  const list = schools('Northwestern University', ['Boston College', 'Boston University'])
  expect(schoolFindings('I grew up near Boston and loved it', list)).toEqual([])
  const found = schoolFindings('I applied to Boston College early', list)
  expect(found).toHaveLength(1)
  expect(found[0].word).toBe('Boston College')
})

test('the essay’s own school is never flagged in its own essay', () => {
  const found = schoolFindings(
    'Northwestern is where I want to be',
    schools('Northwestern University', ['Reed College']),
  )
  expect(found).toEqual([])
})

test('punctuation and spacing in a name do not stop a match', () => {
  const found = schoolFindings(
    'a summer at Washington University in St Louis',
    schools('Reed College', ['Washington University in St. Louis']),
  )
  expect(found).toHaveLength(1)
  expect(found[0].word).toBe('Washington University in St Louis')
})

test('a school name beats a spelling flag on the same words', () => {
  // A correctly-spelled school name is not a typo — it is the wrong school.
  const found = findAll('I want to attend Reed College', {
    has,
    schools: schools('Northwestern University', ['Reed College']),
  })
  expect(found).toHaveLength(1)
  expect(found[0].kind).toBe('school')
})

/* ---------------- Quad's own words ---------------- */

test('the dictionary seeds itself from the workspace', () => {
  const quad = buildQuadWords({
    schools: [{ name: 'Bowdoin College', city: 'Brunswick', state: 'ME' }],
    activities: [{ title: 'Science Olympiad', organization: 'Westview Robotics' }],
    courses: [{ name: 'Multivariable Calculus' }],
    people: [{ name: 'Ms. Okonkwo' }],
    workspaceName: 'Adaeze’s applications',
    prompt: 'Why Bowdoin?',
    extra: ['zamboni'],
  })
  for (const w of ['bowdoin', 'brunswick', 'olympiad', 'westview', 'multivariable', 'okonkwo', 'zamboni']) {
    expect(quad.has(w), `expected Quad to know "${w}"`).toBe(true)
  }
})

test('every UC campus is a word Quad knows', () => {
  const quad = buildQuadWords({})
  for (const w of ['berkeley', 'ucla', 'merced', 'ucsd']) {
    expect(quad.has(w), `expected Quad to know "${w}"`).toBe(true)
  }
})

test('a school added to the list clears the flag it used to raise', () => {
  // The compounding property: one list edit fixes every essay at once.
  const before = (w: string) => has(w)
  expect(findAll('I want to attend Bowdoin', { has: before })).toHaveLength(1)

  const quad = buildQuadWords({ schools: [{ name: 'Bowdoin College', city: null, state: null }] })
  const after = (w: string) => has(w) || quad.has(w.toLowerCase())
  expect(findAll('I want to attend Bowdoin', { has: after })).toEqual([])
})

/* ---------------- helpers ---------------- */

test('normalizePhrase collapses punctuation and case', () => {
  expect(normalizePhrase('Washington University in St. Louis')).toBe('washington university in st louis')
  expect(normalizePhrase('UC-Berkeley')).toBe('uc berkeley')
})

test('editDistance counts a transposition as one edit', () => {
  expect(editDistance('teh', 'the')).toBe(1)
  // "western" → "eastern" is two substitutions, which is precisely why these
  // two names are the pair that gets mixed up.
  expect(editDistance('northwestern', 'northeastern')).toBe(2)
  expect(editDistance('reed', 'reed')).toBe(0)
  expect(editDistance('a', 'zzzzzzzz', 3)).toBeGreaterThan(3)
})

test('blank stays silent — zero findings render no label', () => {
  expect(findingsLabel(0)).toBe('')
  expect(findingsLabel(1)).toBe('1 to look at')
  expect(findingsLabel(3)).toBe('3 to look at')
})

test('an empty essay produces nothing', () => {
  expect(check('')).toEqual([])
  expect(check('   \n  ')).toEqual([])
})

test('findings come back in document order', () => {
  const found = check('becuase the the recieve')
  expect(found.map((f) => f.start)).toEqual([...found.map((f) => f.start)].sort((a, b) => a - b))
})
