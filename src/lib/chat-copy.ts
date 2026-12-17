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
}

/** The name as shown: spaces collapsed, falling back to a noun, never blank. */
export function messageName(name?: string | null): string {
  const n = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : ''
  return n || CHAT_COPY.fallbackName
}
