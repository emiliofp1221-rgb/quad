import { supabase } from './supabase'

/**
 * Thin wrappers over the chat RPCs and read-marker upsert. Conversations are
 * created only through these — see supabase/migrations/…_chat.sql for why.
 */

/** Get-or-create the workspace's single team chat; returns its id. */
export async function openGroupConversation(workspaceId: string): Promise<string> {
  const { data, error } = await supabase.rpc('open_group_conversation', { ws: workspaceId })
  if (error) throw error
  return data as string
}

/** Get-or-create the direct thread with `otherUserId`; returns its id. */
export async function openDirectConversation(
  workspaceId: string,
  otherUserId: string,
): Promise<string> {
  const { data, error } = await supabase.rpc('open_direct_conversation', {
    ws: workspaceId,
    other: otherUserId,
  })
  if (error) throw error
  return data as string
}

/** Total unread across every conversation the caller can reach in a workspace. */
export async function chatUnreadTotal(workspaceId: string): Promise<number> {
  const { data, error } = await supabase.rpc('chat_unread_total', { ws: workspaceId })
  if (error) return 0
  return (data as number) ?? 0
}

/** Mark a conversation read up to now for the current user (upsert). */
export async function markConversationRead(
  conversationId: string,
  workspaceId: string,
  userId: string,
) {
  await supabase
    .from('chat_reads')
    .upsert(
      {
        conversation_id: conversationId,
        workspace_id: workspaceId,
        user_id: userId,
        last_read_at: new Date().toISOString(),
      },
      { onConflict: 'conversation_id,user_id' },
    )
    .then(({ error }) => {
      if (error) console.warn('chat read marker failed', error.message)
    })
}

/** The two-user key the server stores for a direct thread, sorted. */
export function dmKey(a: string, b: string): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}
