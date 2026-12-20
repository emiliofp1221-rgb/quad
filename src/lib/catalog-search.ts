import type { SupabaseClient } from '@supabase/supabase-js'
import type { CatalogSchool } from './types'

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

/* ---------- "UC <campus>" (#94) ----------

   California students name nine campuses "UC Davis", "UC Santa Cruz"…, but the
   catalog files them as "University of California Davis" or
   "University of California-Santa Cruz". "uc" is in none of those words, only
   inside others (B-uc-knell, Bar-uc-h, Kent-uc-ky), so a leading "UC" is read
   as the words it stands for, for fetching and ranking alike. */
const LEADING_UC = /^\s*uc\s+(?=\S)/i

/** `term` with a leading "UC " spelled out as "University of California ",
    and its spaces tidied to one between words; any other term is unchanged. */
export function expandShortForms(term: string): string {
  return LEADING_UC.test(term)
    ? term.replace(LEADING_UC, 'University of California ').trim().replace(/\s+/g, ' ')
    : term
}

/** Lower case, with every run of punctuation or space as one space, so
    "University of California-Santa Cruz" reads like what a student types. */
const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}&']+/gu, ' ')
    .trim()

export function scoreCatalogMatch(name: string, term: string, tier: string | null): number {
  const expanded = expandShortForms(term)
  const raw = name.toLowerCase()
  const n = words(name)
  const t = words(expanded)
  const tokens = searchTokens(expanded)
  let score = 0

  // The name exactly as typed still beats one that differs only in punctuation.
  if (raw === expanded.trim().toLowerCase()) score += 1001
  else if (n === t) score += 1000
  else if (n.startsWith(t)) score += 400
  else if (n.includes(t)) score += 250

  // A word counts in full only where a word of the name starts with it; inside
  // a word ("uc" in Bucknell) it is barely a signal (#94).
  const padded = ` ${n}`
  const atStart = tokens.filter((tok) => padded.includes(` ${words(tok)}`))
  const inside = tokens.filter((tok) => !atStart.includes(tok) && raw.includes(tok))
  if (tokens.length > 0 && atStart.length === tokens.length) score += 150
  for (const tok of atStart) score += WEAK_TOKENS.has(tok) ? 8 : 45
  score += inside.length * 2

  // The curated rows are the ones a student means; a branch campus is a real
  // answer, just rarely the first one.
  if (tier === 'deep') score += 70

  // Among equals, the shorter name is the closer match — "Cornell University"
  // over "Cornell University Weill Cornell Medical College".
  score -= Math.min(30, n.length / 4)
  return score
}

/* ---------- short names (#62) ----------

   "UCLA" can never match "University of California Los Angeles" by substring,
   so the names students actually type for many schools found nothing, or the
   wrong school ("USC" found only Tusculum University). This is a hand-kept
   list: short name → the catalog rows it means, by unitid (names drift; unitid
   is unique in schools_catalog). Beside each unitid is the catalog name it must
   have; tests/school-aliases.spec.ts fails CI if either drifts from the seeded
   catalog. An alias that can mean more than one school lists every one of
   them, in the order shown. Only the whole query is matched: no partial or
   fuzzy matching. Adding one is a small change with a source note per line;
   see work item #62 before growing the list past about 30. Since #143 the
   evidence rule below, not the count, limits growth (#181); growth past about
   30 goes back to the CEO.

   Rule (#143): An alias joins only after a tester pass has seen it missed as
   the first thing typed; give that pass in its source note. A school's own
   abbreviation alone is no longer enough. Every other miss is left to the
   full-name hint under "No catalog match" (SCHOOL_NO_MATCH_HINT). */

export interface SchoolAlias {
  /** What the student types, matched whole, ignoring case and outer spaces. */
  alias: string
  /** Where the short name comes from: a tester pass, research, or the school's own abbreviation. */
  source: string
  schools: ReadonlyArray<{ unitid: string; name: string }>
}

export const SCHOOL_ALIASES: ReadonlyArray<SchoolAlias> = [
  { alias: 'UCLA', source: 'user tester student pass 2026-12-16 (#62); the school’s own abbreviation', schools: [{ unitid: '110662', name: 'University of California Los Angeles' }] },
  { alias: 'USC', source: 'user tester student pass 2026-12-16 (#62); both schools’ own abbreviation', schools: [
    { unitid: '123961', name: 'University of Southern California' },
    { unitid: '218663', name: 'University of South Carolina' },
  ] },
  { alias: 'SJSU', source: 'user tester student pass 2026-12-16 (#62); the school’s own abbreviation', schools: [{ unitid: '122755', name: 'San Jose State University' }] },
  { alias: 'Cal Poly', source: 'user tester student passes 2026-12-16 and 2026-12-20 (#2320) (#181); ambiguous, so all three Cal Polys, SLO first', schools: [
    { unitid: '110422', name: 'California Polytechnic State University-San Luis Obispo' },
    { unitid: '110529', name: 'California State Polytechnic University-Pomona' },
    { unitid: '115755', name: 'California State Polytechnic University-Humboldt' },
  ] },
  { alias: 'Cal Poly SLO', source: 'user tester student pass 2026-12-16 (#62); the school’s own short name', schools: [{ unitid: '110422', name: 'California Polytechnic State University-San Luis Obispo' }] },
  { alias: 'UCSD', source: 'the school’s own abbreviation', schools: [{ unitid: '110680', name: 'University of California San Diego' }] },
  { alias: 'UCSB', source: 'the school’s own abbreviation', schools: [{ unitid: '110705', name: 'University of California Santa Barbara' }] },
  { alias: 'UCI', source: 'the school’s own abbreviation', schools: [{ unitid: '110653', name: 'University of California Irvine' }] },
  { alias: 'UCSC', source: 'the school’s own abbreviation', schools: [{ unitid: '110714', name: 'University of California-Santa Cruz' }] },
  { alias: 'UCR', source: 'the school’s own abbreviation', schools: [{ unitid: '110671', name: 'University of California-Riverside' }] },
  { alias: 'SDSU', source: 'the school’s own abbreviation', schools: [{ unitid: '122409', name: 'San Diego State University' }] },
  { alias: 'SFSU', source: 'the school’s own abbreviation', schools: [{ unitid: '122597', name: 'San Francisco State University' }] },
  { alias: 'Caltech', source: 'the school’s own short name', schools: [{ unitid: '110404', name: 'California Institute of Technology' }] },
  { alias: 'MIT', source: 'the school’s own abbreviation', schools: [{ unitid: '166683', name: 'Massachusetts Institute of Technology' }] },
  { alias: 'NYU', source: 'the school’s own abbreviation', schools: [{ unitid: '193900', name: 'New York University' }] },
  { alias: 'CMU', source: 'the school’s own abbreviation', schools: [{ unitid: '211440', name: 'Carnegie Mellon University' }] },
  { alias: 'UNC', source: 'the school’s own abbreviation', schools: [{ unitid: '199120', name: 'University of North Carolina at Chapel Hill' }] },
  { alias: 'UVA', source: 'the school’s own abbreviation', schools: [{ unitid: '234076', name: 'University of Virginia' }] },
  { alias: 'UNLV', source: 'the school’s own abbreviation', schools: [{ unitid: '182281', name: 'University of Nevada Las Vegas' }] },
  { alias: 'ASU', source: 'the school’s own abbreviation', schools: [{ unitid: '104151', name: 'Arizona State University' }] },
  { alias: 'UCF', source: 'the school’s own abbreviation', schools: [{ unitid: '132903', name: 'University of Central Florida' }] },
  { alias: 'FIU', source: 'the school’s own abbreviation', schools: [{ unitid: '133951', name: 'Florida International University' }] },
  { alias: 'FSU', source: 'the school’s own abbreviation', schools: [{ unitid: '134097', name: 'Florida State University' }] },
  { alias: 'LSU', source: 'the school’s own abbreviation', schools: [{ unitid: '159391', name: 'Louisiana State University' }] },
  { alias: 'BYU', source: 'the school’s own abbreviation', schools: [{ unitid: '230038', name: 'Brigham Young University' }] },
  { alias: 'VCU', source: 'the school’s own abbreviation', schools: [{ unitid: '234030', name: 'Virginia Commonwealth University' }] },
  { alias: 'CSULB', source: 'user tester student passes 2026-12-18 and 2026-12-19 (#62, #143)', schools: [{ unitid: '110583', name: 'California State University-Long Beach' }] },
]

const aliasKey = (term: string) => term.trim().replace(/\s+/g, ' ').toLowerCase()
const ALIAS_INDEX = new Map(SCHOOL_ALIASES.map((a) => [aliasKey(a.alias), a]))

/** The catalog unitids `term` is a short name for, in the order to show them; empty when it isn't one. */
export function aliasUnitids(term: string): string[] {
  return ALIAS_INDEX.get(aliasKey(term))?.schools.map((s) => s.unitid) ?? []
}

/** Far above any score scoreCatalogMatch() can give, so alias rows always come first. */
const ALIAS_SCORE = 100_000

export function rankCatalog<T extends { name: string; data_tier?: string | null; unitid?: string | null }>(
  rows: T[],
  term: string,
  limit = 14,
): T[] {
  const aliasIds = aliasUnitids(term)
  return [...rows]
    .map((r) => {
      const a = r.unitid ? aliasIds.indexOf(r.unitid) : -1
      return { r, s: a >= 0 ? ALIAS_SCORE - a : scoreCatalogMatch(r.name, term, r.data_tier ?? null) }
    })
    .sort((a, b) => b.s - a.s || a.r.name.localeCompare(b.r.name))
    .slice(0, limit)
    .map((x) => x.r)
}


/* ---------- fetching the candidates (#58) ----------

   The wide ANY-token request alone could still lose the school that was typed
   exactly. It sorts deep tier first and keeps CANDIDATE_LIMIT rows, so when the
   words are common ("san", "state", "university" match 1,300+ rows, 266 of
   them deep) every bulk-tier row is cut before rankCatalog() sees it: "San Jose
   State University" came back as Ball State, Iowa State, Ohio State…

   So a second request runs alongside it: every row whose name starts with the
   whole typed term (an exact name is one of those), in name order. A name that
   equals the term sorts before every longer name that starts with it, and no
   catalog name is the start of more than 21 others, so the exact row is always
   inside the limit. rankCatalog() scores a prefix match above any row that only
   contains the words, so these rows reach the top of the list whatever their
   tier. Two requests per search, never one per word; a third, by unitid, only
   when the whole term is a short name in SCHOOL_ALIASES (#62). */

/** How many rows each request may return before ranking. */
export const CANDIDATE_LIMIT = 120

/** How many ranked rows the dialog shows. */
export const RESULT_LIMIT = 14

/** An ilike pattern for "name starts with the typed term". `%`, `_`, `*`
    (PostgREST's alias for `%`) and `\` are wildcard or escape syntax; each one
    becomes `_`, which matches any single character, so the literal name still
    matches and the term can't widen the search. Each space becomes `_` too, one
    for one (some catalog names hold two spaces in a row), so
    "University of California Santa Cruz" also finds the catalog's
    "University of California-Santa Cruz" (#94). */
export function prefixPattern(term: string): string {
  return `${term.trim().replace(/[%_*\\\s]/g, '_')}%`
}

/** The rows worth ranking for `term`: names that start with it, plus names
    that contain any of its words, without duplicates. */
export async function fetchCatalogCandidates(
  client: SupabaseClient,
  term: string,
): Promise<CatalogSchool[]> {
  const trimmed = term.trim()
  // Words and prefix use "UC …" spelled out (#94); the short-name list below
  // is still matched on what was typed.
  const spelled = expandShortForms(trimmed)
  const tokens = searchTokens(spelled)
  let wide = client.from('schools_catalog').select('*')
  wide =
    tokens.length > 0
      ? wide.or(tokens.map((tok) => `name.ilike.%${tok}%`).join(','))
      : wide.ilike('name', `%${prefixPattern(spelled)}`)
  // A short name's rows are fetched by unitid in a request of their own, so no
  // row limit on the name requests can drop them (#62). Not sent otherwise.
  const ids = aliasUnitids(trimmed)
  const aliased = ids.length
    ? client.from('schools_catalog').select('*').in('unitid', ids)
    : Promise.resolve({ data: [] as CatalogSchool[] })
  const [alias, prefix, any] = await Promise.all([
    aliased,
    client
      .from('schools_catalog')
      .select('*')
      .ilike('name', prefixPattern(spelled))
      .order('name')
      .limit(CANDIDATE_LIMIT),
    wide
      // 'deep' before 'bulk': descending, because the column holds words.
      // This only decides which rows get ranked when a word is very common.
      .order('data_tier', { ascending: false })
      .order('name')
      .limit(CANDIDATE_LIMIT),
  ])
  const seen = new Set<string>()
  const rows: CatalogSchool[] = []
  for (const r of [
    ...((alias.data as CatalogSchool[]) ?? []),
    ...((prefix.data as CatalogSchool[]) ?? []),
    ...((any.data as CatalogSchool[]) ?? []),
  ]) {
    if (seen.has(r.id)) continue
    seen.add(r.id)
    rows.push(r)
  }
  return rows
}

/** What the Add a school / Suggest a school dialog shows for `term`. */
export async function searchCatalog(client: SupabaseClient, term: string): Promise<CatalogSchool[]> {
  return rankCatalog(await fetchCatalogCandidates(client, term), term, RESULT_LIMIT)
}
