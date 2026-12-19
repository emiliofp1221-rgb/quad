/**
 * The columns of the `decisions` table, and nothing else (#155).
 *
 * DecisionsPage overlays the finance-gated decision_aid figures (coa,
 * aid_grants, aid_work_study, aid_loans) onto each Decision it holds. Sending
 * that whole object to `decisions` fails with 400 PGRST204, because the table
 * has no aid columns. Every write to `decisions` goes through this one list.
 */
import type { Decision } from '../lib/types'

export const DECISIONS_COLUMNS = [
  'list_school_id',
  'workspace_id',
  'outcome',
  'decided_on',
  'deposit_deadline',
  'committed',
  'notes',
] as const

export type DecisionsRow = Pick<Decision, (typeof DECISIONS_COLUMNS)[number]>

/** The row to upsert into `decisions` for this decision: its own columns only. */
export function decisionsRow(d: Partial<Decision> & Pick<Decision, 'list_school_id' | 'workspace_id'>): DecisionsRow {
  return {
    list_school_id: d.list_school_id,
    workspace_id: d.workspace_id,
    outcome: d.outcome ?? null,
    decided_on: d.decided_on ?? null,
    deposit_deadline: d.deposit_deadline ?? null,
    committed: d.committed ?? false,
    notes: d.notes ?? '',
  }
}
