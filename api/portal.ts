import type { VercelRequest, VercelResponse } from '@vercel/node'
import { requireUser, methodGuard } from './_lib/auth'
import { admin } from './_lib/supabaseAdmin'
import { getStripe } from './_lib/stripe'
import { BILLING_LIVE, APP_BASE_URL } from './_lib/env'

// Open the Stripe Customer Portal so a student or counselor can manage or
// cancel their subscription and payment method. Returns { url }.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!methodGuard(req, res, 'POST')) return
  const user = await requireUser(req)
  if (!user) return res.status(401).json({ error: 'unauthorized' })

  if (!BILLING_LIVE) return res.status(200).json({ live: false })

  const { data: cust } = await admin
    .from('stripe_customers').select('stripe_customer_id').eq('user_id', user.id).maybeSingle()
  if (!cust?.stripe_customer_id) return res.status(404).json({ error: 'no_customer' })

  try {
    const stripe = getStripe()
    const session = await stripe.billingPortal.sessions.create({
      customer: cust.stripe_customer_id,
      return_url: `${APP_BASE_URL}/app/settings`,
    })
    return res.status(200).json({ url: session.url })
  } catch (err: any) {
    console.error('portal error', err) // detail stays server-side (audit L-13)
    return res.status(500).json({ error: 'portal_failed' })
  }
}
