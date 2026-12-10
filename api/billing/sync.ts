import type { VercelRequest, VercelResponse } from '@vercel/node'
import { requireUser, methodGuard } from '../_lib/auth'
import { admin } from '../_lib/supabaseAdmin'
import { getStripe } from '../_lib/stripe'
import { BILLING_LIVE } from '../_lib/env'
import { applySubscription } from '../_lib/applySubscription'

// Pull the caller's own subscriptions from Stripe and record them. This is the
// fallback to webhooks (and what makes the return from Checkout reflect
// immediately): the client calls it on landing back on the billing page. Only
// ever syncs the CALLER's customer, so it can't touch anyone else's billing.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!methodGuard(req, res, 'POST')) return
  const user = await requireUser(req)
  if (!user) return res.status(401).json({ error: 'unauthorized' })
  if (!BILLING_LIVE) return res.status(200).json({ live: false })

  const { data: cust } = await admin
    .from('stripe_customers').select('stripe_customer_id').eq('user_id', user.id).maybeSingle()
  if (!cust?.stripe_customer_id) return res.status(200).json({ synced: 0 })

  try {
    const stripe = getStripe()
    const subs = await stripe.subscriptions.list({
      customer: cust.stripe_customer_id,
      status: 'all',
      limit: 20,
    })
    for (const sub of subs.data) await applySubscription(sub)
    return res.status(200).json({ synced: subs.data.length })
  } catch (err: any) {
    console.error('sync error', err) // detail stays server-side (audit L-13)
    return res.status(500).json({ error: 'sync_failed' })
  }
}
