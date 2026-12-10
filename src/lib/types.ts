/* Row types mirroring supabase/migrations — keep in sync by hand. */

import type { CostBasis } from './cost-basis'

export type Role = 'owner' | 'supporter' | 'advisor' | 'teacher' | 'viewer'
export type Module =
  | 'schools'
  | 'planning'
  | 'essays'
  | 'profile'
  | 'finance'
  | 'decisions'
  | 'docs'
  | 'notes'
export type PermLevel = 'none' | 'view' | 'comment' | 'edit'

export interface Profile {
  id: string
  name: string
  email: string
  role_hint: 'student' | 'parent' | 'counselor' | 'mentor' | 'other' | null
  onboarded: boolean
  created_at: string
}

export interface Workspace {
  id: string
  name: string
  owner_id: string
  grad_year: number | null
  /** Two-letter state of residence (migration 000057), set by the owner in
      Settings. Decides which of a public university's two rates applies. Null
      is "not said" and must never be read as out-of-state — see lib/tuition.ts. */
  home_state: string | null
  created_at: string
}

export interface WorkspaceMember {
  workspace_id: string
  user_id: string
  role: Role
  perms: Partial<Record<Module, PermLevel>>
  title: string | null
  created_at: string
  profile?: Profile
}

export interface Invite {
  id: string
  workspace_id: string
  token: string
  role: Exclude<Role, 'owner'>
  label: string | null
  created_by: string
  expires_at: string
  code: string | null
  code_expires_at: string | null
  max_uses: number
  use_count: number
  revoked: boolean
  created_at: string
}

export interface CatalogSchool {
  id: string
  name: string
  city: string | null
  state: string | null
  unitid: string | null
  acceptance_rate_overall: number | null
  acceptance_rate_ed: number | null
  acceptance_rate_rd: number | null
  acceptance_rate_out_of_state: number | null
  sat_low: number | null
  sat_high: number | null
  act_low: number | null
  act_high: number | null
  undergrad_population: number | null
  out_of_state_enrollment_pct: number | null
  cost_in_state: number | null
  cost_out_of_state: number | null
  /** What the two cost columns MEASURE — a full cost of attendance on the
      `deep` rows, tuition and fees only on the `bulk` ones. Not a synonym for
      `data_tier`; see `src/lib/cost-basis.ts`. */
  cost_basis: CostBasis | null
  data_tier: 'deep' | 'bulk'
}

export type Category = 'reach' | 'target' | 'safety'
/** Which of a public university's two published rates applies (migration
    000057). The rules live in `lib/tuition.ts`. */
export type Residency = 'in_state' | 'out_of_state'
export type Round = 'ed' | 'ed2' | 'ea' | 'rea' | 'rd' | 'rolling'
export type AppStatus = 'considering' | 'applying' | 'submitted' | 'decided'

export interface ListSchool {
  id: string
  workspace_id: string
  catalog_id: string | null
  name: string
  city: string | null
  state: string | null
  category: Category | null
  position: number
  round: Round | null
  round_date: string | null
  app_status: AppStatus
  app_platform: string | null
  notes: string
  acceptance_rate: number | null
  acceptance_rate_ed: number | null
  acceptance_rate_rd: number | null
  sat_low: number | null
  sat_high: number | null
  act_low: number | null
  act_high: number | null
  undergrad_population: number | null
  /** The out-of-state yearly figure where the two differ — the higher one.
      Paired with `cost_in_state` (migration 000051); null on rows added before
      that, which is why every read site treats it as optional.

      NOT necessarily a cost of attendance: this comment claimed it was until
      2026-07-31, and it is tuition and fees only for anything copied from a
      `bulk` catalog row (1,573 of 1,971). `cost_basis` says which. */
  cost: number | null
  cost_in_state: number | null
  /** Per-school override of the rate derived from `workspaces.home_state`
      (migration 000057). Null means derive it; `lib/tuition.ts` owns the rule. */
  residency: Residency | null
  /** What `cost`/`cost_in_state` measure, copied from the catalog at add time
      (migration 000058). Null for a hand-typed school — unknown, not assumed.
      Orthogonal to `residency`: that picks WHICH rate applies, this says what
      either rate actually counts. */
  cost_basis: CostBasis | null
  app_fee: number | null
  fee_waived: boolean
  net_price: number | null
  /** When the school was set aside, or null while it is showing. A VIEW state
      of the Schools page ONLY (migration 000056): a hidden school is still on
      the list and keeps its deadlines, requirements, aid and essays. Never
      filter on it in the calendar, caseload or finance layers. Optional
      client-side so the UI survives shipping ahead of the migration. */
  hidden_at?: string | null
  added_by: string | null
  created_at: string
  updated_at: string
}

export interface SchoolSuggestion {
  id: string
  workspace_id: string
  catalog_id: string | null
  name: string
  note: string
  suggested_by: string
  status: 'pending' | 'accepted' | 'dismissed'
  created_at: string
}

export type RequirementType =
  | 'application'
  | 'essay'
  | 'recommendation'
  | 'transcript'
  | 'testing'
  | 'portfolio'
  | 'interview'
  | 'fee'
  | 'financial'
  | 'other'

export interface Requirement {
  id: string
  workspace_id: string
  list_school_id: string
  title: string
  type: RequirementType
  status: 'todo' | 'in_progress' | 'done' | 'na'
  due_date: string | null
  assigned_to: string | null
  essay_id: string | null
  position: number
  created_at: string
  updated_at: string
}

export interface WsEvent {
  id: string
  workspace_id: string
  title: string
  date: string
  kind: 'deadline' | 'test' | 'visit' | 'aid' | 'other'
  list_school_id: string | null
  notes: string
  created_by: string | null
  created_at: string
}

export interface Task {
  id: string
  workspace_id: string
  title: string
  notes: string
  assigned_to: string | null
  due_date: string | null
  status: 'todo' | 'doing' | 'done'
  list_school_id: string | null
  position: number
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface Essay {
  id: string
  workspace_id: string
  title: string
  prompt: string
  word_limit: number | null
  kind: 'personal' | 'supplement' | 'scholarship' | 'other' | 'activity'
  list_school_id: string | null
  status: 'not_started' | 'drafting' | 'in_review' | 'final'
  content: string
  last_edited_by: string | null
  last_edited_at: string | null
  /** The essay's active version — the one whose text/status mirror onto this
      row (cards, school-fit, the review queue). Every essay has one; null only
      transiently between insert and the create-initial-draft trigger. */
  active_draft_id: string | null
  /** The student put this on tonight's desk (migration 000035). Stale once
      older than today — unfinished picks quietly rejoin the pile and are NEVER
      reported back as a missed commitment. */
  on_deck_at: string | null
  /** Optional, student-set target date. NULL is the norm; blank must never
      nag, and this is never derived from a school's round_date. */
  due_date: string | null
  /** When set, this is the drafting space for an activity/honor entry — one
      essay per section, surfaced in the writing tab under the entry's name. */
  activity_entry_id: string | null
  activity_section: 'position' | 'description' | null
  /** Which UC Personal Insight Question (1–8) this answers; null for everything
      else (migration 000054). A PIQ has NO `list_school_id`: one set of four
      serves every UC campus on the list, projected onto each campus page rather
      than duplicated. `essays_uc_piq_shape_check` enforces that. */
  uc_piq_number: number | null
  created_at: string
  updated_at: string
}

export interface EssayVersion {
  id: string
  essay_id: string
  workspace_id: string
  content: string
  word_count: number
  saved_by: string | null
  label: string | null
  draft_id: string | null
  created_at: string
}

export interface EssayDraft {
  id: string
  essay_id: string
  workspace_id: string
  draft_number: number
  name: string | null
  status: 'drafting' | 'awaiting_feedback' | 'feedback_in' | 'final'
  content: string
  content_rich: Record<string, unknown> | null
  frozen: boolean
  frozen_at: string | null
  created_at: string
}

export interface EssayReview {
  essay_id: string
  user_id: string
  workspace_id: string
  created_at: string
}

/** An explicit "please read this" — the other half of the self-serve
    EssayReview stamp. Added in migration 000013. */
export interface EssayReviewRequest {
  id: string
  essay_id: string
  workspace_id: string
  draft_id: string | null
  requested_of: string
  /** Null once the requester deletes their account; the ask still stands. */
  requested_by: string | null
  note: string
  status: 'pending' | 'done' | 'declined' | 'cancelled'
  created_at: string
  resolved_at: string | null
}

export type CommentEntity =
  | 'essay'
  | 'school'
  | 'task'
  | 'requirement'
  | 'event'
  | 'document'
  | 'scholarship'
  | 'decision'

export interface Comment {
  id: string
  workspace_id: string
  entity_type: CommentEntity
  entity_id: string
  parent_id: string | null
  /** Null once the author deletes their account — the feedback survives, unattributed. */
  author_id: string | null
  body: string
  kind: 'comment' | 'suggestion'
  /** v2 anchors add Yjs relative positions (ys/ye); quote stays the fallback. */
  anchor: { quote: string; prefix?: string; suffix?: string; ys?: string; ye?: string; v?: number } | null
  suggestion: { original: string; replacement: string } | null
  status: 'open' | 'resolved' | 'accepted' | 'rejected'
  visibility: 'shared' | 'private'
  tag: 'praise' | 'question' | null
  draft_id: string | null
  created_at: string
  updated_at: string
}

export interface EssayRead {
  essay_id: string
  user_id: string
  workspace_id: string
  last_viewed_at: string
}

export interface AcademicProfile {
  workspace_id: string
  gpa_uw: number | null
  gpa_w: number | null
  class_rank: string | null
  sat_ebrw: number | null
  sat_math: number | null
  act: number | null
  ap_courses: Array<{ name: string; score: number | null }>
  coursework: string
  notes: string
  updated_at: string
}

export interface ActivityEntry {
  id: string
  workspace_id: string
  kind: 'activity' | 'honor'
  title: string
  organization: string
  description: string
  grades: string
  hours_per_week: number | null
  weeks_per_year: number | null
  /** UC Activities & Awards category, or null when not classified
      (migration 000055). UC sorts every entry into one of six. */
  uc_category:
    | 'award' | 'educational_prep' | 'extracurricular'
    | 'other_coursework' | 'volunteering' | 'work'
    | null
  position: number
  created_at: string
  updated_at: string
}

export type TestKind = 'sat' | 'act' | 'ap' | 'psat'

export interface TestScore {
  id: string
  workspace_id: string
  kind: TestKind
  /** AP subject or a free label; empty for the single-total tests. */
  subject: string
  /** SAT EBRW · ACT composite · PSAT total · AP score (1-5). */
  section1: number | null
  /** SAT Math; null for every other kind. */
  section2: number | null
  test_date: string | null
  /** A planned/upcoming test whose scores are a goal rather than a result. */
  planned: boolean
  position: number
  created_at: string
  updated_at: string
}

export type CourseTerm = 'full_year' | 's1' | 's2'
export type CourseLevel = 'regular' | 'honors' | 'ap' | 'dual_enrollment' | 'ib'

export interface Course {
  id: string
  workspace_id: string
  name: string
  grade_level: number | null
  term: CourseTerm
  grade: string
  level: CourseLevel
  /** UC a-g subject area, or null when not classified (migration 000055).
      Null is EXCLUDED from the UC GPA, never counted as a zero. */
  subject: 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | null
  position: number
  created_at: string
  updated_at: string
}

export interface Recommender {
  id: string
  workspace_id: string
  name: string
  relationship: string
  email: string | null
  status: 'planned' | 'asked' | 'agreed' | 'submitted'
  school_ids: string[]
  notes: string
  created_at: string
  updated_at: string
}

export interface Scholarship {
  id: string
  workspace_id: string
  name: string
  amount: number | null
  deadline: string | null
  status: 'found' | 'applying' | 'submitted' | 'won' | 'lost'
  url: string | null
  notes: string
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface Decision {
  list_school_id: string
  workspace_id: string
  outcome: 'accepted' | 'waitlisted' | 'denied' | 'deferred' | null
  decided_on: string | null
  aid_grants: number | null
  aid_loans: number | null
  aid_work_study: number | null
  coa: number | null
  deposit_deadline: string | null
  committed: boolean
  notes: string
  updated_at: string
}

export interface DocumentRow {
  id: string
  workspace_id: string
  name: string
  kind: 'transcript' | 'resume' | 'activities' | 'test_report' | 'financial' | 'other'
  storage_path: string | null
  url: string | null
  notes: string
  uploaded_by: string | null
  created_at: string
}

/* Brag sheets — a self-reflection questionnaire a student fills out for a
   recommender. Built-in templates live in src/lib/bragsheets.ts; custom
   (counselor-authored) formats are `brag_sheet_templates` rows. */
export type BragFieldType = 'short' | 'long' | 'list'

export interface BragField {
  id: string
  label: string
  help?: string
  type: BragFieldType
}

export interface BragTemplate {
  id: string
  workspace_id: string
  name: string
  target: string
  description: string
  fields: BragField[]
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface BragSheet {
  id: string
  workspace_id: string
  /** Built-in template key, or null when filled from a custom template. */
  template_key: string | null
  template_id: string | null
  title: string
  target: string
  recommender: string
  /** Snapshot of the template's fields, so the sheet renders stably even if the
      source template later changes or is deleted. */
  fields: BragField[]
  answers: Record<string, string>
  status: 'draft' | 'submitted'
  document_id: string | null
  created_by: string | null
  submitted_at: string | null
  created_at: string
  updated_at: string
}

export interface ActivityRow {
  id: string
  workspace_id: string
  actor_id: string | null
  verb: string
  entity_type: string | null
  entity_id: string | null
  summary: string
  meta: Record<string, unknown>
  created_at: string
}

export interface Notification {
  id: string
  user_id: string
  workspace_id: string | null
  actor_id: string | null
  kind: string
  title: string
  body: string | null
  link: string | null
  read: boolean
  created_at: string
}

/** The notification categories a recipient can mute. Every producer's `kind`
 *  that a person can reasonably not want; the catalog with labels lives in
 *  src/lib/notification-prefs.ts. Adding a producer kind means adding it there
 *  or it is silently unmutable. */
export type NotificationKind =
  | 'comment'
  | 'suggestion'
  | 'review_request'
  | 'review'
  | 'assigned'
  | 'decision'
  | 'chat'
  | 'joined'

export interface NotificationPrefs {
  user_id: string
  muted_kinds: NotificationKind[]
  updated_at: string
}

/* ---------- chat: team group chat + 1-on-1 direct messages ---------- */

export interface Conversation {
  id: string
  workspace_id: string
  kind: 'group' | 'direct'
  /** 'uidA:uidB' sorted, for direct only; null for the group chat. */
  dm_key: string | null
  created_by: string | null
  created_at: string
}

export interface ConversationParticipant {
  conversation_id: string
  workspace_id: string
  user_id: string
  created_at: string
}

export interface ChatMessage {
  id: string
  conversation_id: string
  workspace_id: string
  /** Null once the sender deletes their account — the message survives, unattributed. */
  author_id: string | null
  body: string
  created_at: string
}

export interface ChatRead {
  conversation_id: string
  workspace_id: string
  user_id: string
  last_read_at: string
}

/* Collaborative essay docs (Yjs). `state`/`update` are bytea hex strings
   ("\x…") over PostgREST; decode via src/lib/collab/ydoc.ts. */
export interface EssayDoc {
  essay_id: string
  workspace_id: string
  state: string
  upto_id: number
  updated_at: string
}

export interface EssayDocUpdate {
  id: number
  essay_id: string
  update: string
  author_id: string | null
  created_at: string
}

export interface EssayShare {
  id: string
  essay_id: string
  workspace_id: string
  token: string
  access: 'view' | 'comment' | 'edit'
  label: string | null
  created_by: string
  revoked: boolean
  expires_at: string | null
  created_at: string
}

export interface EssayShareMember {
  share_id: string
  user_id: string
  essay_id: string
  workspace_id: string
  joined_at: string
}

/* ---------- billing / entitlements (migration 000018) ---------- */

/** A row means the workspace is on Quad Plus; no row = free. */
export interface WorkspaceEntitlement {
  workspace_id: string
  plan: 'free' | 'plus'
  /** Who's paying: the student themselves or a counselor's seat. */
  source: 'student_self' | 'counselor' | null
  payer_id: string | null
  subscription_id: string | null
  /** Granted free during beta (no payment behind it). */
  granted_in_beta: boolean
  since: string
  updated_at: string
}

export interface CounselorInvite {
  id: string
  token: string
  counselor_id: string
  student_email: string | null
  label: string | null
  status: 'pending' | 'accepted' | 'revoked'
  expires_at: string
  max_uses: number
  use_count: number
  accepted_workspace_id: string | null
  created_at: string
}

export interface CounselorSeat {
  id: string
  counselor_id: string
  workspace_id: string
  subscription_id: string | null
  status: 'active' | 'removed'
  added_at: string
  removed_at: string | null
  /** Joined for display. */
  workspace?: Pick<Workspace, 'id' | 'name'>
}

export interface BillingSubscription {
  id: string
  stripe_subscription_id: string | null
  owner_id: string
  workspace_id: string | null
  kind: 'student_plus' | 'counselor'
  plan: string | null
  status: string
  seat_quantity: number
  current_period_end: string | null
  cancel_at_period_end: boolean
  created_at: string
  updated_at: string
}
