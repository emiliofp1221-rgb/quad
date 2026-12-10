import type { SupabaseClient } from '@supabase/supabase-js'
import { supabase } from './supabase'
import { UC_PIQ_WORD_LIMIT, ucPiqByNumber, ucPiqTitle } from './uc-facts'
import type { Essay } from './types'

/* ============================================================================
   The University of California — the half that talks to the database.

   Everything else lives in `uc-facts.ts`, which imports NO supabase client so
   `tests/uc.spec.ts` can run UC's rules in node. `supabase.ts` reads
   `import.meta.env` and throws outside Vite, so a spec importing this file gets
   a crash instead of a test run. Same split as `caseload-signals.ts` and
   `deadlines-shape.ts`.

   Re-exported below, so importing from either module resolves.
   ============================================================================ */

export * from './uc-facts'

/* ---------------------------------------------------------------------------
   Creating a PIQ answer.

   Copies `ensureActivityEssays()` (`profile.ts`): load first, insert, then
   RELOAD rather than trust the insert's return value. supabase-js *resolves* on
   a 23505, so a double-click or a second tab must not produce a rejected promise
   the caller reads as failure — the partial unique index
   `essays_uc_piq_idx (workspace_id, uc_piq_number)` is what makes that safe.

   Title, prompt and the 350-word limit are DERIVED from UC_PIQ_PROMPTS, which is
   why `EssayInfoDialog` is gated off for PIQs: an edit there would be a lie the
   app then repeats on every UC school page.
   --------------------------------------------------------------------------- */
export async function createUCPiqEssay(opts: {
  wsId: string
  n: number
  client?: SupabaseClient
}): Promise<Essay | null> {
  const client = opts.client ?? supabase
  const q = ucPiqByNumber(opts.n)
  if (!q) return null

  const load = async (): Promise<Essay | null> => {
    const { data } = await client
      .from('essays')
      .select('*')
      .eq('workspace_id', opts.wsId)
      .eq('uc_piq_number', q.n)
      .maybeSingle()
    return (data as Essay) ?? null
  }

  const existing = await load()
  if (existing) return existing

  await client.from('essays').insert({
    workspace_id: opts.wsId,
    kind: 'supplement' as const,
    // A PIQ belongs to no single campus — the shape check enforces this.
    list_school_id: null,
    uc_piq_number: q.n,
    title: ucPiqTitle(q.n),
    prompt: q.prompt,
    word_limit: UC_PIQ_WORD_LIMIT,
    content: '',
    status: 'not_started' as const,
  })
  return await load()
}

/** Every PIQ answer in the workspace, ordered by question number. */
export async function loadUCPiqEssays(opts: {
  wsId: string
  client?: SupabaseClient
}): Promise<Essay[]> {
  const client = opts.client ?? supabase
  const { data } = await client
    .from('essays')
    .select('*')
    .eq('workspace_id', opts.wsId)
    .not('uc_piq_number', 'is', null)
    .order('uc_piq_number')
  return (data as Essay[]) ?? []
}
