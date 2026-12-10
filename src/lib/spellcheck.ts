import type { SupabaseClient } from '@supabase/supabase-js'
import { supabase } from './supabase'
import { normalizeWord } from './spellcheck-rules'

/* ============================================================================
   The spell checker — the half that talks to the database and to the Hunspell
   dictionary.

   Everything else lives in `spellcheck-rules.ts`, which imports NO supabase
   client so `tests/spellcheck.spec.ts` can run the rules in node; `supabase.ts`
   reads `import.meta.env` and throws outside Vite, so a spec importing this
   file gets a crash instead of a test run. Same split as `uc-facts.ts`,
   `caseload-signals.ts` and `deadlines-shape.ts`.

   Re-exported below, so importing from either module resolves.
   ============================================================================ */

export * from './spellcheck-rules'

/** A word somebody added by hand, in `workspace_dictionary`. */
export interface DictionaryWord {
  id: string
  workspace_id: string
  word: string
  added_by: string | null
  created_at: string
}

/* --------------------------------------------------------------- the lookup */

export interface Lookup {
  /** The `has` predicate `findAll()` wants. */
  has: (word: string) => boolean
  /** Ranked alternatives for one word. Empty until the dictionary has loaded. */
  suggest: (word: string) => string[]
}

/**
 * Combine the Hunspell dictionary with the words Quad knows about this
 * workspace. Loading is lazy and failure is soft: until the dictionary lands —
 * and forever, if the fetch fails — `has` answers true for everything, so the
 * essay is simply unmarked rather than covered in false flags.
 *
 * `onReady` fires once the real dictionary is in, so the caller can re-run the
 * check against text it has already scanned.
 */
export function createLookup(quadWords: ReadonlySet<string>, onReady?: () => void): Lookup {
  let checker: import('nspell').NSpellInstance | null = null

  void (async () => {
    try {
      const { loadChecker } = await import('./spellcheck-engine')
      checker = await loadChecker()
      onReady?.()
    } catch {
      /* Soft failure by design: a checker that cannot load must not turn every
         word in the essay red. It stays silent instead. */
    }
  })()

  return {
    has: (word) => quadWords.has(normalizeWord(word)) || (checker ? checker.correct(word) : true),
    suggest: (word) => {
      if (!checker) return []
      /* Hunspell's suggester is the expensive call in the whole feature, which
         is why it runs for ONE clicked word rather than for every finding. */
      return checker
        .suggest(word)
        .filter((s) => s.toLowerCase() !== word.toLowerCase())
        .slice(0, 5)
    },
  }
}

/* ------------------------------------------------- the workspace's own words */

/** Everything the checker needs from the workspace, in one round trip. */
export interface Vocabulary {
  schools: Array<{ id: string; name: string; city: string | null; state: string | null }>
  activities: Array<{ title: string; organization: string }>
  courses: Array<{ name: string }>
  /** Hand-taught words from `workspace_dictionary`. */
  words: string[]
}

const EMPTY_VOCAB: Vocabulary = { schools: [], activities: [], courses: [], words: [] }

/**
 * Members only. A share-link guest is not a workspace member, so RLS refuses
 * every table below — the caller gates on `isWorkspaceMember` rather than
 * firing four requests that are certain to come back empty. Guests still get
 * the Hunspell dictionary and the essay's own prompt.
 *
 * Errors are swallowed on purpose: a checker that cannot read the school list
 * should flag a few extra proper nouns, not break the editor.
 */
export async function fetchVocabulary(
  wsId: string,
  client: SupabaseClient = supabase,
): Promise<Vocabulary> {
  const [s, a, c, w] = await Promise.all([
    client.from('list_schools').select('id, name, city, state').eq('workspace_id', wsId),
    client.from('activities_entries').select('title, organization').eq('workspace_id', wsId),
    client.from('courses').select('name').eq('workspace_id', wsId),
    client.from('workspace_dictionary').select('word').eq('workspace_id', wsId),
  ])
  return {
    schools: s.data ?? EMPTY_VOCAB.schools,
    activities: a.data ?? EMPTY_VOCAB.activities,
    courses: c.data ?? EMPTY_VOCAB.courses,
    words: (w.data ?? []).map((r) => r.word as string),
  }
}

export async function fetchWorkspaceWords(
  wsId: string,
  client: SupabaseClient = supabase,
): Promise<string[]> {
  const { data, error } = await client
    .from('workspace_dictionary')
    .select('word')
    .eq('workspace_id', wsId)
  if (error) return []
  return (data ?? []).map((r) => r.word as string)
}

/**
 * Teach the workspace a word. Members only — a share-link guest is never a
 * workspace member and the RLS policy refuses them, so the caller gates the
 * button on `isWorkspaceMember` rather than relying on the error.
 *
 * Returns false when the write was refused. Note an RLS-refused INSERT does NOT
 * come back as an error in every case, so this checks the returned row too.
 */
export async function addWorkspaceWord(
  wsId: string,
  word: string,
  userId: string,
  client: SupabaseClient = supabase,
): Promise<boolean> {
  const clean = normalizeWord(word)
  if (!clean) return false
  const { data, error } = await client
    .from('workspace_dictionary')
    .insert({ workspace_id: wsId, word: clean, added_by: userId })
    .select('id')
  // A duplicate is a success from the caller's point of view: the word is known.
  if (error) return error.code === '23505'
  return (data?.length ?? 0) > 0
}

export async function removeWorkspaceWord(
  wsId: string,
  word: string,
  client: SupabaseClient = supabase,
): Promise<boolean> {
  const { data, error } = await client
    .from('workspace_dictionary')
    .delete()
    .eq('workspace_id', wsId)
    .eq('word', normalizeWord(word))
    .select('id')
  if (error) return false
  return (data?.length ?? 0) > 0
}
