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
import type { CaseloadRow, ReviewQueueRow } from './caseload-signals'

export * from './caseload-signals'

export async function fetchCaseload(): Promise<CaseloadRow[]> {
  const { data, error } = await supabase.rpc('caseload_summary')
  if (error) throw error
  return (data as CaseloadRow[]) ?? []
}

export async function fetchReviewQueue(): Promise<ReviewQueueRow[]> {
  const { data, error } = await supabase.rpc('review_queue')
  if (error) throw error
  return (data as ReviewQueueRow[]) ?? []
}
