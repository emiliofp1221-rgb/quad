import { supabase } from './supabase'
import type { Invite, Role } from './types'

export async function createInvite(opts: {
  workspaceId: string
  createdBy: string
  role: Exclude<Role, 'owner'>
  label?: string
  maxUses?: number
}): Promise<Invite> {
  const { data, error } = await supabase
    .from('invites')
    .insert({
      workspace_id: opts.workspaceId,
      created_by: opts.createdBy,
      role: opts.role,
      label: opts.label ?? null,
      max_uses: opts.maxUses ?? 1,
    })
    .select()
    .single()
  if (error) throw error
  return data as Invite
}

export function inviteLink(token: string): string {
  return `${window.location.origin}/join/${token}`
}

/** Accepts either a bare token or a full /join/<token> URL. */
export function parseInviteToken(input: string): string | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  const m = trimmed.match(/\/join\/([a-f0-9]{16,64})/i)
  if (m) return m[1]
  if (/^[a-f0-9]{16,64}$/i.test(trimmed)) return trimmed
  return null
}

// ---------- join codes (short-lived, 15-minute alternative to the link) ----------

export interface InviteInfo {
  valid: boolean
  reason?: string
  workspace_name?: string
  inviter_name?: string
  role?: Exclude<Role, 'owner'>
}

/** Uppercase + strip separators; returns a 6-char code or null if it isn't one. */
export function normalizeInviteCode(input: string): string | null {
  const cleaned = input.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
  return /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(cleaned) ? cleaned : null
}

/** Owner-only: mint a 15-minute join code for the workspace. */
export async function createInviteCode(
  workspaceId: string,
  role: Exclude<Role, 'owner'>,
): Promise<{ code: string; expires_at: string }> {
  const { data, error } = await supabase.rpc('create_invite_code', {
    p_workspace: workspaceId,
    p_role: role,
  })
  if (error) throw error
  return data as { code: string; expires_at: string }
}

export async function getInviteCodeInfo(code: string): Promise<InviteInfo> {
  const { data, error } = await supabase.rpc('get_invite_code_info', { p_code: code })
  if (error) return { valid: false, reason: 'not_found' }
  return data as InviteInfo
}

export async function acceptInviteCode(code: string): Promise<string> {
  const { data, error } = await supabase.rpc('accept_invite_code', { p_code: code })
  if (error) throw error
  return data as string
}
