import type { VercelRequest, VercelResponse } from '@vercel/node'
import type Stripe from 'stripe'
import { getStripe } from './_lib/stripe'
import { STRIPE_WEBHOOK_SECRET } from './_lib/env'
import { applySubscription } from './_lib/applySubscription'

// Stripe needs the raw request body to verify the signature.
export const config = { api: { bodyParser: false } }

function readRaw(req: VercelRequest): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(Buffer.from(c)))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' })

  // Fail closed on a half-configured deploy. Stripe's SDK has no empty-secret
  // guard: with `secret === ''` it still computes HMAC-SHA256 over the payload
  // with a key the whole world knows, so ANY caller can mint a valid
  // `Stripe-Signature` and reach apply_stripe_subscription — which runs as
  // service_role and bypasses RLS. BILLING_SETUP.md's go-live order (deploy
  // first, copy the signing secret second) opens exactly that window.
  if (!STRIPE_WEBHOOK_SECRET) {
    console.error('webhook rejected: STRIPE_WEBHOOK_SECRET is not configured')
    return res.status(500).json({ error: 'not_configured' })
  }

  const stripe = getStripe()
  const sig = req.headers['stripe-signature'] as string | undefined
  let event: Stripe.Event
  try {
    const raw = await readRaw(req)
    event = stripe.webhooks.constructEvent(raw, sig ?? '', STRIPE_WEBHOOK_SECRET)
  } catch (err: any) {
    console.error('webhook signature verification failed', err?.message)
    return res.status(400).json({ error: 'invalid_signature' })
  }

  try {
    switch (event.type) {
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        await applySubscription(event.data.object as Stripe.Subscription)
        break
      }
      case 'invoice.paid':
      case 'invoice.payment_failed': {
        const inv = event.data.object as Stripe.Invoice
        const subId = (inv as any).subscription as string | undefined
        if (subId) {
          const sub = await stripe.subscriptions.retrieve(subId)
          await applySubscription(sub)
        }
        break
      }
      default:
        // Ignore everything else.
        break
    }
  } catch (err: any) {
    // A handler failure on a state-changing event must NOT be acked as success:
    // a 200 tells Stripe to stop retrying, so a failed subscription.deleted would
    // leave a stale entitlement live (audit L-16). Return 5xx so Stripe retries
    // with backoff. (The inbound webhook is the durable path; billing_actions /
    // reconcile is the OUTBOUND Quad->Stripe queue, not a retry for this.)
    console.error('webhook handler error', event.type, err)
    return res.status(500).json({ error: 'handler_failed' })
  }

  return res.status(200).json({ received: true })
}
