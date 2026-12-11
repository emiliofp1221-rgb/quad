import type { CapSettings, UsageRow } from './usage';

export type { UsageRow };
export type State = 'working' | 'waiting' | 'queued' | 'off';
export type Stage = 'debate' | 'decided' | 'plan' | 'design' | 'build' | 'checks' | 'released' | 'rejected' | 'parked' | 'broken';

/** Rows as the notebook's API returns them (company/harness/sql/schema.sql). Times are ISO strings. */
export interface Settings extends CapSettings {
  paused: boolean; paused_reason: string | null;
  releases_paused: boolean; releases_paused_reason: string | null;
  max_concurrent: number;
}
export interface Employee { id: string; role: string; state: State; work_item: number | null; status_line: string; shift_started: string | null }
export interface WorkItem {
  id: number; kind: 'idea' | 'bug' | 'change'; title: string; stage: Stage; author: string; owner: string | null;
  size: 'small' | 'medium' | 'large' | null; pr: number | null; created_at: string; updated_at: string;
}
export interface Finding { where: string; why: string; fix: string; ruling?: 'upheld' | 'narrowed' | 'refuted'; ruling_note?: string }
export interface Review {
  id: number; work_item: number; check_name: string; reviewer: string; verdict: 'pass' | 'block';
  findings: Finding[]; commit_sha: string; created_at: string;
}
export interface Job {
  id: number; role: string; employee: string | null; work_item: number | null; kind: string;
  state: 'queued' | 'running' | 'done' | 'failed'; created_at: string; started_at: string | null;
}
export interface Decision { id: number; work_item: number | null; decided_by: string; what: string; why: string; created_at: string }
export interface EventRow { id: number; shift: number; at: string; kind: string; tool: string | null; target: string | null; text: string | null }
/** public.usage_report(): weighted tokens, UTC days. */
export interface UsageReport {
  by_employee: { employee: string; today: number; week: number; shifts: number }[];
  by_task: { work_item: number | null; title: string | null; tokens: number; shifts: number }[];
  by_day: { day: string; tokens: number; shifts: number }[];
}
export interface Snapshot {
  settings: Settings; employees: Employee[]; usage: UsageRow[]; items: WorkItem[];
  reviews: Review[]; jobs: Job[]; decisions: Decision[]; report: UsageReport;
}
export interface Routine { name: string; every: string }
/** A role's frontmatter facts. The build ships these (never the job description); everything past model is optional. */
export interface RoleInfo {
  title: string; team: string; model: string;
  headcount?: number; max_turns?: number; budget?: number; routines?: Routine[];
  owns_checks?: string[]; needs?: string[]; billing?: string;
}
export type RoleMap = Map<string, RoleInfo>;

/** Detail pages: read on demand, never with the overview's snapshot. */
export interface ItemDetail extends WorkItem {
  body: string; needs_design: boolean; touches_data: boolean;
  plan: string | null; tech_plan: string | null; design: string | null;
  branch: string | null; merged_sha: string | null; applied_sha: string | null;
}
export interface Message {
  id: number; work_item: number | null; author: string; kind: 'note' | 'argument' | 'summary' | 'alert'; body: string; created_at: string;
  /** The item's title, when a list of messages spans many items. */
  item?: { title: string } | null;
}
export interface ItemRecord { item: ItemDetail | null; messages: Message[]; reviews: Review[]; decisions: Decision[]; jobs: Job[] }
export interface Shift {
  id: number; employee: string; model: string; started_at: string; ended_at: string | null; turns: number;
  total_tokens: number; outcome: string | null; summary: string | null;
  /** The job the shift worked on (shifts.job → jobs). */
  work: { kind: string; work_item: number | null } | null;
}
export interface Notebook { body: string; updated_at: string }
export interface EmployeeRecord { shifts: Shift[]; notebook: Notebook | null }
