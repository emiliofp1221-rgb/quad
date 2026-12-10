import { supabase } from './supabase'
import type { BillingSubscription, CounselorInvite, CounselorSeat } from './types'

/* Prices, flags and the arithmetic over them live in `billing-prices.ts` — the
 * pure half, with no supabase import, so the marketing `/pricing` page can quote
 * the real numbers without dragging the client into its chunk. Re-exported here
 * so every existing `from '../lib/billing'` import still resolves. */
export {
  PRICING,
  STUDENT_PLUS_FREE,
  COUNSELOR_FREE,
  COUNSELOR_FREE_THROUGH,
  billableSeats,
  counselorLaunchMonthly,
  counselorMonthly,
  money,
} from './billing-prices'

/** Build-time flag: is real billing on? False during beta (nobody is charged).
 *  The server has its own BILLING_LIVE; this one only governs client copy and
 *  whether an "upgrade" routes to Stripe Checkout vs. shows the beta message. */
export const BILLING_LIVE = import.meta.env.VITE_BILLING_LIVE === 'true'

export type PlanKey = 'plus_monthly' | 'plus_annual' | 'counselor'

async function authedPost(path: string, body: unknown): Promise<any> {
  const { data } = await supabase.auth.getSession()
  const res = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${data.session?.access_token ?? ''}`,
    },
    body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || `request failed (${res.status})`)
  return json
}

/** Start Stripe Checkout (live only). Returns false if billing isn't live.
 *  In beta we short-circuit BEFORE hitting the network, so a dormant deploy
 *  needs zero server env — the caller just shows the "free in beta" message. */
export async function startCheckout(plan: PlanKey, workspaceId?: string): Promise<boolean> {
  if (!BILLING_LIVE) return false
  const out = await authedPost('/api/checkout', { plan, workspace_id: workspaceId })
  if (out.live === false) return false
  if (out.url) window.location.href = out.url
  return true
}

/** Open the Stripe customer portal (live only). Returns false if not live. */
export async function openPortal(): Promise<boolean> {
  if (!BILLING_LIVE) return false
  const out = await authedPost('/api/portal', {})
  if (out.live === false) return false
  if (out.url) window.location.href = out.url
  return true
}

/** Drain the counselor's outbox against Stripe. No-op in beta. Best-effort. */
export async function reconcile(): Promise<void> {
  if (!BILLING_LIVE) return
  try {
    await authedPost('/api/billing/reconcile', {})
  } catch {
    // The outbox is durable; a failed drain retries on the next mutation / cron.
  }
}

/** Pull the caller's subscriptions from Stripe into our DB — the checkout-return
 *  fallback to webhooks, so a fresh subscription shows up immediately. No-op in
 *  beta. Best-effort. */
export async function syncSubscription(): Promise<void> {
  if (!BILLING_LIVE) return
  try {
    await authedPost('/api/billing/sync', {})
  } catch {
    // Non-fatal; the webhook is the durable path.
  }
}

/* ---------- counselor invites ---------- */

export function counselorInviteLink(token: string): string {
  return `${window.location.origin}/counselor-invite/${token}`
}

/** Accepts a bare token or a full /counselor-invite/<token> URL. */
export function parseCounselorInviteToken(input: string): string | null {
  const t = input.trim()
  if (!t) return null
  const m = t.match(/\/counselor-invite\/([a-f0-9]{16,64})/i)
  if (m) return m[1]
  if (/^[a-f0-9]{16,64}$/i.test(t)) return t
  return null
}

export async function createCounselorInvite(email?: string, label?: string): Promise<{ token: string }> {
  const { data, error } = await supabase.rpc('create_counselor_invite', {
    student_email: email ?? null,
    label: label ?? null,
  })
  if (error) throw error
  return data as { token: string }
}

export async function listCounselorInvites(): Promise<CounselorInvite[]> {
  const { data } = await supabase
    .from('counselor_invites')
    .select('*')
    .order('created_at', { ascending: false })
  return (data as CounselorInvite[]) ?? []
}

export async function revokeCounselorInvite(id: string): Promise<void> {
  const { error } = await supabase.rpc('revoke_counselor_invite', { inv_id: id })
  if (error) throw error
}

/** Student side: accept a counselor invite, resolving/creating their workspace. */
export async function acceptCounselorInvite(token: string, wsId?: string): Promise<string> {
  const { data, error } = await supabase.rpc('accept_counselor_invite', {
    invite_token: token,
    ws_id: wsId ?? null,
  })
  if (error) throw error
  // The counselor's seat sync drains when THEY next reconcile (the enqueued
  // action is keyed to the counselor, not this student).
  return data as string
}

/* ---------- counselor seats ---------- */

/** The counselor's current paid subscription, if any (for the subscribe-vs-manage
 *  decision). Null means they haven't started paying — they're within the free
 *  tier, or over it but haven't subscribed yet. */
export async function getCounselorSubscription(counselorId: string): Promise<BillingSubscription | null> {
  const { data } = await supabase
    .from('billing_subscriptions')
    .select('*')
    .eq('owner_id', counselorId)
    .eq('kind', 'counselor')
    .in('status', ['active', 'trialing', 'past_due'])
    .maybeSingle()
  return (data as BillingSubscription) ?? null
}

export async function listCounselorSeats(counselorId: string): Promise<CounselorSeat[]> {
  const { data } = await supabase
    .from('counselor_seats')
    .select('*, workspace:workspaces(id,name)')
    .eq('counselor_id', counselorId)
    .eq('status', 'active')
    .order('added_at', { ascending: true })
  return (data as CounselorSeat[]) ?? []
}

/** Counselor adds an existing advisee to their plan. */
export async function addStudentToPlan(wsId: string): Promise<void> {
  const { error } = await supabase.rpc('add_student_to_plan', { ws_id: wsId })
  if (error) throw error
  await reconcile()
}

/** Counselor removes a student from their plan. */
export async function removeStudentFromPlan(wsId: string): Promise<void> {
  const { error } = await supabase.rpc('remove_counselor_seat', { ws_id: wsId })
  if (error) throw error
  await reconcile()
}

