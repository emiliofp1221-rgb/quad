/* The caseload layer — what a supporting adult sees ACROSS every student they
   support, rather than inside one workspace at a time.

   Everything here comes from the two aggregate RPCs in migration 000013. They
   are the first server-side rollups in the product: the established pattern
   (fetch whole tables, reduce in a useMemo) is fine for one workspace and
   untenable for the thirty a counselor carries.

   The derived signals — triageFor, overdueCount, sortCaseload and friends —
   live in ./caseload-signals, which imports nothing that touches the browser so
   the brief engine and its node-run specs can share them. This file is the data
   half; it re-exports the other half, so `from './caseload'` still works
   everywhere. */

import { supabase } from './supabase'
import { readAllPages, withPendingOutcomes, withStudentChat, type CaseloadRow, type CaseloadUpcomingRow, type DecisionOutcomeRow, type ReviewQueueRow, type StudentChatRow, type StudentUnreadRow } from './caseload-signals'
import { PENDING_OUTCOMES } from '../app/decisions-copy'

export * from './caseload-signals'

/* The roster, with each student's own last action raised to their latest chat
   message the caller can read (#101). student_last_chat_at() runs under the
   caller's row-level security, so a direct thread this adult isn't in never
   counts. If it fails (say the database predates it), the roster still loads
   on caseload_summary's own student time: a missing chat time must not cost
   the counselor the whole page. */
export async function fetchCaseload(): Promise<CaseloadRow[]> {
  const [summary, chat] = await Promise.all([
    supabase.rpc('caseload_summary'),
    supabase.rpc('student_last_chat_at'),
  ])
  if (summary.error) throw summary.error
  const rows = (summary.data as CaseloadRow[]) ?? []
  const chatted = chat.error || !chat.data ? rows : withStudentChat(rows, chat.data as StudentChatRow[])
  return withPendingOutcomes(chatted, await fetchPendingOutcomes(rows.map((r) => r.workspace_id)))
}

/* #163: every deferred or waitlisted school across the caseload, in ONE
   decisions query under the caller's RLS (can_view(workspace_id,
   'decisions')), so a hidden module returns no rows. Any failure returns no
   rows too: the roster loads as before and says nothing about outcomes. */
async function fetchPendingOutcomes(ids: string[]): Promise<DecisionOutcomeRow[]> {
  if (ids.length === 0) return []
  try {
    return await readAllPages<DecisionOutcomeRow>((from, to) =>
      supabase
        .from('decisions')
        .select('workspace_id, outcome, list_schools(name)')
        .in('workspace_id', ids)
        .in('outcome', [...PENDING_OUTCOMES])
        .order('list_school_id')
        .range(from, to))
  } catch {
    return []
  }
}

/* Each advised student's unread messages to the caller (#129), in ONE call
   for every workspace. student_unread_dm_counts() is security invoker: it
   counts only direct threads the caller is in, under their own RLS. */
export async function fetchStudentUnread(): Promise<Map<string, number>> {
  const { data, error } = await supabase.rpc('student_unread_dm_counts')
  if (error) throw error
  return new Map(((data as StudentUnreadRow[]) ?? []).map((r) => [r.workspace_id, r.unread]))
}

/* Every open deadline across the caseload (#137): one row per item due in
   the next p_days + 1 days, plus each student's first item after that.
   caseload_upcoming() is security invoker, so it returns only workspaces the
   caller belongs to and modules they may view. Read page by page: done 2 of
   #137 allows no missing item, and the API stops at 1,000 rows. */
export async function fetchCaseloadUpcoming(days = 14): Promise<CaseloadUpcomingRow[]> {
  return readAllPages<CaseloadUpcomingRow>((from, to) =>
    supabase.rpc('caseload_upcoming', { p_days: days }).range(from, to))
}

export async function fetchReviewQueue(): Promise<ReviewQueueRow[]> {
  const { data, error } = await supabase.rpc('review_queue')
  if (error) throw error
  return (data as ReviewQueueRow[]) ?? []
}
