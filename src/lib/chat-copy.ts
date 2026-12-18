/* Words for the per-student doors into Messages (item #91).
 *
 * A counselor advises many students, and Messages covers one student's
 * workspace at a time. Each "Message {Name}" link opens that student's
 * Messages through /app/students/:wsId/chat, and the Messages heading names
 * the student for anyone with two or more workspaces.
 *
 * Pure module with no Supabase import, so specs and src/lib/brief.ts can load
 * it. The copywriter owns the words. */

export const CHAT_COPY = {
  heading: 'Messages',
  /** Visually hidden joiner, so the heading is read "Messages for Ana Reyes". */
  forWho: ' for ',
  message: (name?: string | null) => `Message ${messageName(name)}`,
  fallbackName: 'this student',

  /* Counselor Today's "Unread messages" (#129). Only messages the student sent
     YOU in your direct thread count, so the words say who wrote and to whom:
     the Messages badge also counts the family group, and a bare "2 unread"
     beside a badge showing 5 would read as a contradiction. */
  unreadHeading: 'Unread messages',
  unreadStudents: (n: number) => (n === 1 ? '1 student' : `${n} students`),
  /** Read after the bold name: "Ben Ito sent you 2 new messages". */
  unreadRow: (n: number) => (n === 1 ? 'sent you 1 new message' : `sent you ${n} new messages`),
  /** The roster's Message link when the student has written (aria-label and tooltip). */
  messageUnread: (name: string | null | undefined, n: number) =>
    `Message ${messageName(name)}, ${n === 1 ? '1 new message' : `${n} new messages`} from them`,
  unreadFailed: 'We couldn’t check for new messages from your students. Open Messages to see them.',
}

/** The name as shown: spaces collapsed, falling back to a noun, never blank. */
export function messageName(name?: string | null): string {
  const n = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : ''
  return n || CHAT_COPY.fallbackName
}
