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
 * Tables that have a `workspace_id` column but are deliberately left out of the
 * export, each with the reason. The guard spec fails if a migration adds a
 * workspace_id table that is in neither list.
 */
export const EXPORT_EXCLUDED: Record<string, string> = {
  essay_docs:
    'Opaque Yjs CRDT bytes. The readable draft text is exported from essays.content and essay_drafts.content_rich.',
  essay_reads:
    'Per-user "last viewed" markers that drive unread badges; no content of their own.',
  chat_reads:
    'Per-user "last read" markers that drive unread badges; the messages themselves are in chat_messages.',
  billing_subscriptions:
    'Billing record (Stripe ids, plan status), not planning content. Left out of #12 on purpose; follow-up filed.',
  workspace_entitlements:
    'Billing state (whether the workspace has Plus), not planning content. Left out of #12 on purpose; follow-up filed.',
  counselor_seats:
    "Billing ledger of a counselor's paid seats, not planning content. Left out of #12 on purpose; follow-up filed.",
  billing_actions:
    'Internal billing audit log with no client read policy, so RLS returns nothing to any account.',
}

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
