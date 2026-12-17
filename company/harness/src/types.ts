export type ModelAlias = 'fable' | 'opus' | 'sonnet' | 'haiku';
export type Stage = 'debate' | 'decided' | 'plan' | 'design' | 'build' | 'checks' | 'released' | 'rejected' | 'parked' | 'broken';

export interface WorkItem {
  id: number; kind: 'idea' | 'bug' | 'change'; title: string; body: string; stage: Stage;
  author: string; owner: string | null; size: 'small' | 'medium' | 'large' | null;
  needs_design: boolean; touches_data: boolean;
  plan: string | null; tech_plan: string | null; design: string | null;
  branch: string | null; pr: number | null; created_at: Date; updated_at: Date;
  /** The PR head whose migrations are applied to production but not yet merged (a failed merge). */
  applied_sha?: string | null;
  /** The commit the release merged to main: what revert undoes. */
  merged_sha?: string | null;
  /** Does the pitch change something people see? Decides whether the designer debates it. Default true. */
  changes_screens?: boolean;
  /** What the approval required of the plan. */
  conditions?: string[];
  /** An engine item: the mechanic builds it, and it may change only the engine's non-core files (checks.ts). */
  engine?: boolean;
  /** Work items that must be released before this one is. */
  depends_on?: number[];
  /** The builder who owes this item's three-line look-back, and since when. */
  lookback_owed?: string | null;
  lookback_since?: Date | null;
  /** The pull request's description: the original summary, then one section per fix round. */
  change_summary?: string | null;
}

export interface Finding { where: string; why: string; fix: string; ruling?: 'upheld' | 'narrowed' | 'refuted'; ruling_note?: string }

export interface Review {
  id: number; work_item: number; check_name: string; reviewer: string;
  verdict: 'pass' | 'block'; findings: Finding[]; commit_sha: string; created_at: Date;
}

export interface Job {
  id: number; role: string; employee: string | null; work_item: number | null; kind: string; note: string;
  priority: number; state: 'queued' | 'running' | 'done' | 'failed'; attempts: number;
  not_before: Date; created_at: Date; started_at: Date | null;
}

export interface Settings {
  paused: boolean; usage_cap: number; max_concurrent: number;
  daily_token_budget: number; fable_daily_tokens: number;
  auth_mode: 'subscription' | 'credits'; auth_retry_at: Date | null;
  boost_cap: number | null; boost_until: Date | null;
  /** The learned share of the five-hour window one shift uses (seeded at 0.05): the dispatcher's headroom per running shift. */
  shift_util_estimate: number;
}

export interface ChangedFile { path: string; additions: number; deletions: number }
