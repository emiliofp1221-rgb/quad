import Stripe from 'stripe'
import { STRIPE_SECRET_KEY } from './env'

let _stripe: Stripe | null = null

// Lazily constructed so importing this module never throws when Stripe isn't
// configured yet (the whole api/ layer is dormant until go-live).
export function getStripe(): Stripe {
  if (!STRIPE_SECRET_KEY) {
    throw new Error('STRIPE_SECRET_KEY is not set — billing is not live')
  }
  if (!_stripe) _stripe = new Stripe(STRIPE_SECRET_KEY)
  return _stripe
}
