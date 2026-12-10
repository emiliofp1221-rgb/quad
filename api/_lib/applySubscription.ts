import type Stripe from 'stripe'
import { admin } from './supabaseAdmin'
import { PRICE } from './env'

// Normalise a Stripe Subscription into the price-agnostic payload the DB RPC
// expects, mapping items to base/seat via the configured price ids. Shared by
// the webhook (push) and the checkout-return sync (pull), so both record a
// subscription identically. Idempotent (apply_stripe_subscription upserts on
// stripe_subscription_id).
export async function applySubscription(sub: Stripe.Subscription): Promise<void> {
  const meta = sub.metadata ?? {}
  let baseItemId: string | null = null
  let seatItemId: string | null = null
  let seatQuantity = 0
  for (const item of sub.items.data) {
    const priceId = item.price.id
    if (priceId === PRICE.counselor_base) baseItemId = item.id
    else if (priceId === PRICE.counselor_seat) {
      seatItemId = item.id
      seatQuantity = item.quantity ?? 0
    }
  }

  const payload = {
    stripe_subscription_id: sub.id,
    stripe_customer_id: typeof sub.customer === 'string' ? sub.customer : sub.customer.id,
    owner_id: meta.user_id ?? null,
    workspace_id: meta.workspace_id ?? null,
    kind: meta.kind ?? (baseItemId ? 'counselor' : 'student_plus'),
    plan: meta.plan ?? null,
    status: sub.status,
    base_item_id: baseItemId,
    seat_item_id: seatItemId,
    seat_quantity: seatQuantity,
    current_period_end: (sub as any).current_period_end ?? null,
    cancel_at_period_end: sub.cancel_at_period_end,
  }

  const { error } = await admin.rpc('apply_stripe_subscription', { payload })
  if (error) throw error
}
