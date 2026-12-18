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
import { withStudentChat, type CaseloadRow, type ReviewQueueRow, type StudentChatRow } from './caseload-signals'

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
  if (chat.error || !chat.data) return rows
  return withStudentChat(rows, chat.data as StudentChatRow[])
}

export async function fetchReviewQueue(): Promise<ReviewQueueRow[]> {
  const { data, error } = await supabase.rpc('review_queue')
  if (error) throw error
  return (data as ReviewQueueRow[]) ?? []
}
