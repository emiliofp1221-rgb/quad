/* Words for "when was the student last here", shared by Today's roster (Last
   seen) and /app/students (Last active) so the same fact reads the same on
   both (#101). No Supabase import, so specs can load it. */

export const LAST_SEEN_COPY = {
  /** No action by the student that the viewer can see: no activity row, essay
      edit, read request or chat message. */
  never: 'never',
  today: 'today',
  yesterday: 'yesterday',
  daysAgo: (d: number) => `${d}d ago`,
} as const

export function lastSeenText(days: number | null): string {
  if (days === null) return LAST_SEEN_COPY.never
  if (days === 0) return LAST_SEEN_COPY.today
  if (days === 1) return LAST_SEEN_COPY.yesterday
  return LAST_SEEN_COPY.daysAgo(days)
}
