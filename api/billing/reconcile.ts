import type { VercelRequest, VercelResponse } from '@vercel/node'
import { requireUser, methodGuard } from '../_lib/auth'
import { admin } from '../_lib/supabaseAdmin'
import { getStripe } from '../_lib/stripe'
import { BILLING_LIVE, PRICE, billableSeats } from '../_lib/env'

// Drain the billing_actions outbox for the calling counselor against Stripe.
// Called by the client right after a seat-mutating RPC. In beta (BILLING_LIVE
// false) every pending action is marked 'skipped' and nothing hits Stripe.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!methodGuard(req, res, 'POST')) return
  const user = await requireUser(req)
  if (!user) return res.status(401).json({ error: 'unauthorized' })

  const { data: actions } = await admin
    .from('billing_actions')
    .select('*')
    .eq('counselor_id', user.id)
    .eq('status', 'pending')
    .order('created_at', { ascending: true })

  if (!actions?.length) return res.status(200).json({ processed: 0, live: BILLING_LIVE })

  if (!BILLING_LIVE) {
    const ids = actions.map((a) => a.id)
    await admin.from('billing_actions')
      .update({ status: 'skipped', processed_at: new Date().toISOString() })
      .in('id', ids)
    return res.status(200).json({ skipped: ids.length, live: false })
  }

  let processed = 0
  for (const action of actions) {
    try {
      // action.id seeds Stripe idempotency keys, so a retried drain never
      // double-charges, double-refunds, or double-cancels.
      if (action.kind === 'sync_counselor_seats') await syncSeats(user.id, action.id)
      else if (action.kind === 'cancel_and_refund_self_pay') await cancelAndRefund(action.subscription_id, action.workspace_id, action.id)
      else if (action.kind === 'cancel_subscription') await cancelSubscription(action.subscription_id, action.workspace_id, action.id)
      await admin.from('billing_actions')
        .update({ status: 'done', processed_at: new Date().toISOString() })
        .eq('id', action.id)
      processed++
    } catch (err: any) {
      console.error('reconcile action failed', action.id, err)
      await admin.from('billing_actions')
        .update({ status: 'error', error: String(err?.message ?? err), processed_at: new Date().toISOString() })
        .eq('id', action.id)
    }
  }
  return res.status(200).json({ processed, live: true })
}

// Push the seat quantity on the counselor's live subscription to match the ledger.
async function syncSeats(counselorId: string, idem: string) {
  const stripe = getStripe()
  const { data: sub } = await admin
    .from('billing_subscriptions')
    .select('*')
    .eq('owner_id', counselorId).eq('kind', 'counselor')
    .in('status', ['active', 'trialing', 'past_due'])
    .maybeSingle()
  if (!sub?.stripe_subscription_id) return // counselor hasn't subscribed yet

  const { count } = await admin
    .from('counselor_seats')
    .select('*', { count: 'exact', head: true })
    .eq('counselor_id', counselorId).eq('status', 'active')
  // Bill every student ($3 each); the $10 base is its own line item on the sub.
  const quantity = billableSeats(count ?? 0)

  if (quantity <= 0) {
    // No students left — nothing to bill, end the sub (base included).
    await stripe.subscriptions.cancel(sub.stripe_subscription_id, undefined, { idempotencyKey: `${idem}:cancel` })
    return
  }

  if (sub.seat_item_id) {
    await stripe.subscriptionItems.update(
      sub.seat_item_id,
      { quantity, proration_behavior: 'create_prorations' },
      { idempotencyKey: `${idem}:seatqty:${quantity}` },
    )
  } else {
    const item = await stripe.subscriptionItems.create(
      {
        subscription: sub.stripe_subscription_id,
        price: PRICE.counselor_seat,
        quantity,
        proration_behavior: 'create_prorations',
      },
      { idempotencyKey: `${idem}:seatnew` },
    )
    await admin.from('billing_subscriptions')
      .update({ seat_item_id: item.id, seat_quantity: quantity })
      .eq('id', sub.id)
  }
}

// Cancel a displaced self-payer's subscription and refund the unused remainder.
// The subscription id is re-checked against the workspace the action names —
// these run with the service role, so a row that ever became attacker-writable
// would otherwise be a "cancel and refund any stranger's subscription" primitive.
// billing_actions is RLS-locked with no policies, so this is defence in depth.
async function cancelAndRefund(subscriptionId: string | null, workspaceId: string | null, idem: string) {
  if (!subscriptionId) return
  const stripe = getStripe()
  const { data: sub } = await admin
    .from('billing_subscriptions').select('*').eq('id', subscriptionId).maybeSingle()
  if (!sub?.stripe_subscription_id) return
  if (['canceled', 'incomplete_expired'].includes(sub.status)) return
  if (!workspaceId || sub.workspace_id !== workspaceId) {
    console.error('reconcile: subscription/workspace mismatch, refusing', subscriptionId)
    return
  }

  const stripeSub = await stripe.subscriptions.retrieve(sub.stripe_subscription_id)
  await stripe.subscriptions.cancel(sub.stripe_subscription_id, undefined, { idempotencyKey: `${idem}:cancel` })

  // Prorated refund for the unused time in the current period.
  const now = Math.floor(Date.now() / 1000)
  const start = (stripeSub as any).current_period_start as number
  const end = (stripeSub as any).current_period_end as number
  const invoices = await stripe.invoices.list({ subscription: sub.stripe_subscription_id, limit: 1 })
  const inv = invoices.data[0]
  const paid = inv?.amount_paid ?? 0
  const paymentIntent = (inv as any)?.payment_intent as string | undefined
  if (paymentIntent && paid > 0 && end > now && end > start) {
    const remaining = Math.round((paid * (end - now)) / (end - start))
    if (remaining > 0) {
      await stripe.refunds.create(
        { payment_intent: paymentIntent, amount: Math.min(remaining, paid) },
        { idempotencyKey: `${idem}:refund` },
      )
    }
  }
}

async function cancelSubscription(subscriptionId: string | null, workspaceId: string | null, idem: string) {
  if (!subscriptionId) return
  const stripe = getStripe()
  const { data: sub } = await admin
    .from('billing_subscriptions').select('stripe_subscription_id,status,workspace_id').eq('id', subscriptionId).maybeSingle()
  if (!sub?.stripe_subscription_id) return
  if (['canceled', 'incomplete_expired'].includes(sub.status)) return
  if (!workspaceId || sub.workspace_id !== workspaceId) {
    console.error('reconcile: subscription/workspace mismatch, refusing', subscriptionId)
    return
  }
  await stripe.subscriptions.cancel(sub.stripe_subscription_id, undefined, { idempotencyKey: `${idem}:cancel` })
}
