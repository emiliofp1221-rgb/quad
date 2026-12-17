import { EXPORT_SECTION_NAMES } from './export-copy'

/**
 * Which tables "Export your data" (Settings) reads. Kept apart from
 * `account.ts` so the guard spec (tests/data-export.spec.ts) can import it
 * without a Supabase client.
 *
 * Every workspace-scoped table, in the order they read most sensibly in the
 * exported file. All of them key off `workspace_id`, so the gather is generic —
 * RLS decides what actually comes back, which is exactly the guarantee we want:
 * an export can never contain more than the account could already see.
 */
export const EXPORT_TABLES = [
  'workspace_members',
  'list_schools',
  'school_suggestions',
  'requirements',
  'events',
  'tasks',
  'essays',
  'essay_drafts',
  'essay_versions',
  'essay_reviews',
  'essay_shares',
  'essay_share_members',
  'essay_review_requests',
  'comments',
  'notes',
  'note_clusters',
  'conversations',
  'conversation_participants',
  'chat_messages',
  'academic_profiles',
  'courses',
  'test_scores',
  'activities_entries',
  'recommenders',
  'brag_sheet_templates',
  'brag_sheets',
  'scholarships',
  'list_school_finance',
  'decision_aid',
  'decisions',
  'documents',
  'workspace_dictionary',
  'invites',
  'activity',
  'notifications',
] as const

/**
 * Tables deliberately left out of the export, each with the reason. All but
 * counselor_invites have a `workspace_id` column. The guard spec fails if a
 * migration adds a workspace_id table that is in no list.
 */
export const EXPORT_EXCLUDED: Record<string, string> = {
  essay_docs:
    'Opaque Yjs CRDT bytes. The readable draft text is exported from essays.content and essay_drafts.content_rich.',
  workspace_entitlements:
    "Billing state that every member can read and that names the payer, who may be someone else: third-party ids / by request (#21).",
  counselor_seats:
    "A counselor's seat ledger, naming the counselor and every student seat: third-party ids / by request (#21).",
  billing_actions:
    'Internal billing audit log naming counselors and subscriptions, with no client read policy: third-party ids / by request (#21).',
  counselor_invites:
    "A counselor's invites to new students, with their emails (no workspace_id; listed so the decision is on record): third-party ids / by request (#21).",
}

/**
 * Tables exported with an explicit filter on the requester's own id (#21),
 * never by workspace. RLS is not the filter here: essay_reads' select policy
 * returns every viewer's marker on an essay you can view, so a workspace query
 * would put a counselor's or collaborator's activity into your file.
 *
 * `section` is the plain name the rows appear under in the file's `account`
 * object; `group` nests it one level down (Billing). Names come from
 * export-copy.ts, never the table name.
 */
export const OWN_ROWS_EXPORTS: ReadonlyArray<{
  table: string
  column: 'user_id' | 'owner_id'
  section: string
  group?: string
}> = [
  { table: 'essay_reads', column: 'user_id', section: EXPORT_SECTION_NAMES.essayReads },
  { table: 'chat_reads', column: 'user_id', section: EXPORT_SECTION_NAMES.chatReads },
  // owner_id, not workspace_id: a counselor plan has workspace_id null.
  {
    table: 'billing_subscriptions',
    column: 'owner_id',
    section: EXPORT_SECTION_NAMES.billingSubscriptions,
    group: EXPORT_SECTION_NAMES.billing,
  },
  {
    table: 'stripe_customers',
    column: 'user_id',
    section: EXPORT_SECTION_NAMES.billingCustomer,
    group: EXPORT_SECTION_NAMES.billing,
  },
]

/**
 * Account-level tables keyed by `user_id`, exported next to the profile. Each
 * reads only the caller's own rows.
 */
export const ACCOUNT_TABLES = [
  'notification_prefs',
  'signup_attestations',
  // Also in EXPORT_TABLES, but that only covers workspaces you belong to. A
  // share link can admit you to an essay in someone else's workspace, and
  // those rows are yours too.
  'essay_share_members',
] as const
