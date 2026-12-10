import type { VercelRequest, VercelResponse } from '@vercel/node'
import { requireUser, methodGuard } from './_lib/auth'
import { admin } from './_lib/supabaseAdmin'
import { getStripe } from './_lib/stripe'
import { BILLING_LIVE, COUNSELOR_FREE, APP_BASE_URL, PRICE, billableSeats, type PlanKey } from './_lib/env'

// Create a Stripe Checkout session for a student self-pay Plus subscription or
// a counselor base+seats subscription. Returns { url } to redirect to.
//
// Dormant behaviour: when BILLING_LIVE is false this endpoint refuses — in beta
// the client grants entitlements free via the RPC path and never calls here.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!methodGuard(req, res, 'POST')) return
  const user = await requireUser(req)
  if (!user) return res.status(401).json({ error: 'unauthorized' })

  if (!BILLING_LIVE) {
    // Beta: nothing is charged. Signal the client to use the free-grant path.
    return res.status(200).json({ live: false })
  }

  const { plan, workspace_id } = (req.body ?? {}) as { plan?: PlanKey; workspace_id?: string }
  if (!plan) return res.status(400).json({ error: 'missing_plan' })

  const stripe = getStripe()

  // Authorize BEFORE any side effect. This ownership check used to sit after
  // getOrCreateCustomer(), so a caller who fails it — including a share-link
  // guest, who is a perfectly ordinary `authenticated` user — still created a
  // real Stripe customer and a `stripe_customers` row on the way to the 403.
  let entitlement: { source?: string } | null = null
  if (plan === 'plus_monthly' || plan === 'plus_annual') {
    if (!workspace_id) return res.status(400).json({ error: 'missing_workspace' })
    // Caller must own the workspace they're upgrading.
    const { data: ws } = await admin
      .from('workspaces').select('id').eq('id', workspace_id).eq('owner_id', user.id).maybeSingle()
    if (!ws) return res.status(403).json({ error: 'not_your_workspace' })
    // Never double-charge a workspace a counselor already covers.
    const { data: ent } = await admin
      .from('workspace_entitlements').select('source').eq('workspace_id', workspace_id).maybeSingle()
    if (ent?.source === 'counselor') return res.status(409).json({ error: 'covered_by_counselor' })
    entitlement = ent
  }

  // Get-or-create the Stripe customer for this payer.
  const customerId = await getOrCreateCustomer(user.id, user.email ?? undefined)

  try {
    if (plan === 'plus_monthly' || plan === 'plus_annual') {
      void entitlement
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: customerId,
        line_items: [{ price: PRICE[plan], quantity: 1 }],
        subscription_data: {
          metadata: { user_id: user.id, workspace_id, kind: 'student_plus', plan },
        },
        success_url: `${APP_BASE_URL}/app/settings?billing=success`,
        cancel_url: `${APP_BASE_URL}/app/settings?billing=cancel`,
      })
      return res.status(200).json({ url: session.url })
    }

    if (plan === 'counselor') {
      // Counselors are free through the 2026–27 season — nothing to charge.
      if (COUNSELOR_FREE) return res.status(409).json({ error: 'counselor_free' })
      // Launch model: a $10/mo base + $3/mo per student (every student).
      const { count } = await admin
        .from('counselor_seats')
        .select('*', { count: 'exact', head: true })
        .eq('counselor_id', user.id).eq('status', 'active')
      const seats = billableSeats(count ?? 0)
      if (seats <= 0) return res.status(409).json({ error: 'no_students' })
      const line_items = [
        { price: PRICE.counselor_base, quantity: 1 },
        { price: PRICE.counselor_seat, quantity: seats },
      ]

      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: customerId,
        line_items,
        subscription_data: {
          metadata: { user_id: user.id, kind: 'counselor', plan: 'counselor' },
        },
        success_url: `${APP_BASE_URL}/app/settings?billing=success`,
        cancel_url: `${APP_BASE_URL}/app/settings?billing=cancel`,
      })
      return res.status(200).json({ url: session.url })
    }

    return res.status(400).json({ error: 'unknown_plan' })
  } catch (err: any) {
    // Log the detail server-side; never reflect Stripe/Postgres internals to the
    // client (audit L-13 — leaks price/customer ids and config).
    console.error('checkout error', err)
    return res.status(500).json({ error: 'checkout_failed' })
  }
}

async function getOrCreateCustomer(userId: string, email?: string): Promise<string> {
  const { data: existing } = await admin
    .from('stripe_customers').select('stripe_customer_id').eq('user_id', userId).maybeSingle()
  if (existing?.stripe_customer_id) return existing.stripe_customer_id

  const stripe = getStripe()
  const customer = await stripe.customers.create({
    email,
    metadata: { user_id: userId },
  })
  // Check the error: a swallowed failure here leaves a live Stripe customer
  // with no local row, so the next call creates a second one for the same user.
  const { error } = await admin
    .from('stripe_customers').insert({ user_id: userId, stripe_customer_id: customer.id })
  if (error) throw new Error('customer_link_failed')
  return customer.id
}
