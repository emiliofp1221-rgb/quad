import { supabase } from './supabase'
import type { NotificationKind } from './types'

/**
 * Notification mutes.
 *
 * The preference is stored per user in `notification_prefs.muted_kinds` and
 * ENFORCED IN THE DATABASE by the `notifications_respect_mutes` trigger
 * (migration 000046) — a muted notification is never inserted in the first
 * place. Nothing in the client filters the bell; if a row exists, it wasn't
 * muted when it was written.
 *
 * `load()` returns `null` when the table isn't in the database yet, so the
 * settings UI can say so instead of showing switches that do nothing.
 */

/** One row per mutable category. Order is the order shown in Settings. */
export const NOTIFICATION_KINDS: Array<{
  kind: NotificationKind
  label: string
  hint: string
}> = [
  {
    kind: 'comment',
    label: 'Comments and replies',
    hint: 'Someone comments on an essay, a school, or replies in a thread you are in.',
  },
  {
    kind: 'suggestion',
    label: 'Suggested edits and schools',
    hint: 'Someone suggests a change to an essay, or adds a school to consider.',
  },
  {
    kind: 'review_request',
    label: 'Feedback requests',
    hint: 'A writer asks you to read a version of an essay.',
  },
  {
    kind: 'review',
    label: 'Finished reviews',
    hint: 'A reviewer signs off on an essay.',
  },
  {
    kind: 'assigned',
    label: 'Tasks assigned to you',
    hint: 'Someone puts a task on your plate, or changes one that already is.',
  },
  {
    kind: 'decision',
    label: 'Decisions',
    hint: 'An admission decision is logged, or a commitment changes.',
  },
  {
    kind: 'chat',
    label: 'Chat messages',
    hint: 'A new message in the team chat or a direct message.',
  },
  {
    kind: 'joined',
    label: 'People joining',
    hint: 'Someone accepts an invite and joins a workspace you are in.',
  },
]

/** PostgREST's two ways of saying "that table does not exist". */
function isMissingTable(code: string | undefined | null): boolean {
  return code === '42P01' || code === 'PGRST205'
}

export interface NotificationPrefsState {
  muted: NotificationKind[]
}

/** `null` = the table isn't there yet (migration 000046 unapplied). */
export async function loadNotificationPrefs(
  userId: string,
): Promise<NotificationPrefsState | null> {
  const { data, error } = await supabase
    .from('notification_prefs')
    .select('muted_kinds')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) {
    if (isMissingTable(error.code)) return null
    throw new Error(error.message)
  }
  const raw = (data?.muted_kinds as string[] | null) ?? []
  const known = new Set<string>(NOTIFICATION_KINDS.map((k) => k.kind))
  return { muted: raw.filter((k): k is NotificationKind => known.has(k)) }
}

/** Upsert the whole list — the row is one per user, so there is nothing to merge. */
export async function saveMutedKinds(
  userId: string,
  muted: NotificationKind[],
): Promise<void> {
  const { error } = await supabase
    .from('notification_prefs')
    .upsert({ user_id: userId, muted_kinds: muted }, { onConflict: 'user_id' })
  if (error) throw new Error(error.message)
}
