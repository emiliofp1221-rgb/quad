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
   tier. Two requests per search, never one per word. */

/** How many rows each request may return before ranking. */
export const CANDIDATE_LIMIT = 120

/** How many ranked rows the dialog shows. */
export const RESULT_LIMIT = 14

/** An ilike pattern for "name starts with the typed term". `%`, `_`, `*`
    (PostgREST's alias for `%`) and `\` are wildcard or escape syntax; each one
    becomes `_`, which matches any single character, so the literal name still
    matches and the term can't widen the search. */
export function prefixPattern(term: string): string {
  return `${term.trim().replace(/[%_*\\]/g, '_')}%`
}

/** The rows worth ranking for `term`: names that start with it, plus names
    that contain any of its words, without duplicates. */
export async function fetchCatalogCandidates(
  client: SupabaseClient,
  term: string,
): Promise<CatalogSchool[]> {
  const trimmed = term.trim()
  const tokens = searchTokens(trimmed)
  let wide = client.from('schools_catalog').select('*')
  wide =
    tokens.length > 0
      ? wide.or(tokens.map((tok) => `name.ilike.%${tok}%`).join(','))
      : wide.ilike('name', `%${prefixPattern(trimmed)}`)
  const [prefix, any] = await Promise.all([
    client
      .from('schools_catalog')
      .select('*')
      .ilike('name', prefixPattern(trimmed))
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
  for (const r of [...((prefix.data as CatalogSchool[]) ?? []), ...((any.data as CatalogSchool[]) ?? [])]) {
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
