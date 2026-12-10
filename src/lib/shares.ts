import type { SupabaseClient } from '@supabase/supabase-js'
import { supabase } from './supabase'
import type { EssayShare, EssayShareMember } from './types'

export function shareLink(token: string): string {
  return `${window.location.origin}/essay/${token}`
}

export async function createEssayShare(opts: {
  essayId: string
  workspaceId: string
  createdBy: string
  access: EssayShare['access']
  label?: string
  expiresAt?: string | null
}): Promise<EssayShare> {
  const { data, error } = await supabase
    .from('essay_shares')
    .insert({
      essay_id: opts.essayId,
      workspace_id: opts.workspaceId,
      created_by: opts.createdBy,
      access: opts.access,
      label: opts.label || null,
      expires_at: opts.expiresAt ?? null,
    })
    .select()
    .single()
  if (error) throw error
  return data as EssayShare
}

export async function listEssayShares(essayId: string): Promise<{
  shares: EssayShare[]
  members: Array<EssayShareMember & { profile?: { name: string; email: string } }>
}> {
  const [sh, mem] = await Promise.all([
    supabase.from('essay_shares').select('*').eq('essay_id', essayId).order('created_at'),
    // Revoked guests keep their row (000059 soft-deletes rather than deleting,
    // so the record survives) but must not read as present.
    supabase
      .from('essay_share_members')
      .select('*, profile:profiles(name, email)')
      .eq('essay_id', essayId)
      .is('revoked_at', null)
      .order('joined_at'),
  ])
  return {
    shares: (sh.data as EssayShare[]) ?? [],
    members: (mem.data as Array<EssayShareMember & { profile?: { name: string; email: string } }>) ?? [],
  }
}

export async function revokeEssayShare(shareId: string): Promise<void> {
  const { error } = await supabase.from('essay_shares').update({ revoked: true }).eq('id', shareId)
  if (error) throw error
}

/* Removing one guest is a REVOCATION, not a delete. Deleting the membership row
   was not removal: `claim_essay_share` re-created it from the token the guest
   still holds — it only ever checked `revoked` and `expires_at` on the *link* —
   so the guest was back on their next page load and nothing in the product said
   so. Migration 000059 adds `revoked_at`; `has_essay_share` requires it to be
   null and `claim_essay_share` refuses a revoked person outright.

   Soft-delete also keeps the record that this person was here, which the
   never-delete rule asks for and which a student may need later. */
export async function kickShareGuest(shareId: string, userId: string): Promise<void> {
  const { data, error } = await supabase
    .from('essay_share_members')
    .update({ revoked_at: new Date().toISOString() })
    .eq('share_id', shareId)
    .eq('user_id', userId)
    .select('user_id')
  if (error) throw error
  // An RLS-refused UPDATE returns `error: null` with zero rows, so the row
  // count is the only honest signal that anything happened.
  if (!data || data.length === 0) throw new Error('Could not remove that person')
}

export interface ShareInfo {
  valid: boolean
  reason?: string
  essay_id?: string
  workspace_id?: string
  owner_id?: string
  essay_title?: string
  student_first?: string
  access?: EssayShare['access']
  already_joined?: boolean
}

export async function getShareInfo(client: SupabaseClient, token: string): Promise<ShareInfo> {
  const { data, error } = await client.rpc('get_essay_share_info', { share_token: token })
  if (error) throw error
  return data as ShareInfo
}

export async function claimShare(
  client: SupabaseClient,
  token: string,
): Promise<{ essay_id: string; workspace_id: string; access: EssayShare['access'] }> {
  const { data, error } = await client.rpc('claim_essay_share', { share_token: token })
  if (error) throw error
  return data as { essay_id: string; workspace_id: string; access: EssayShare['access'] }
}
