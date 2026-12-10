// Server-side billing config, read from Vercel/`.env.local` at function runtime.
// VITE_ vars are build-time only for the client bundle, but Vercel still exposes
// any project env var (VITE_ or not) to functions via process.env — so we fall
// back to the VITE_ names where a plain one isn't set.

export const BILLING_LIVE = process.env.BILLING_LIVE === 'true'

// Counselors are free at least through the 2026–27 application season. Defaults
// to free; set COUNSELOR_FREE=false only once the free window closes. This gates
// counselors independently of BILLING_LIVE (mirrors STUDENT_PLUS_FREE on the
// client), so students could go paid while counselors stay free.
export const COUNSELOR_FREE = process.env.COUNSELOR_FREE !== 'false'

export const APP_BASE_URL =
  process.env.APP_BASE_URL || 'http://localhost:5199'

export const SUPABASE_URL =
  process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || ''

export const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY || ''

export const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || ''
export const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || ''

// Plan key -> Stripe price id. The client only ever sends a plan *key*; price
// ids never reach the browser bundle.
// The launch model bills a $10/mo base (`counselor_base`) PLUS $3/mo per student
// (`counselor_seat`, every student). Nothing is charged today: counselors are
// free (COUNSELOR_FREE) and the whole system is dormant in beta (BILLING_LIVE).
// Student self-pay prices stay wired but dormant (Plus is free for students).
export const PRICE = {
  plus_monthly: process.env.STRIPE_PRICE_PLUS_MONTHLY || '',
  plus_annual: process.env.STRIPE_PRICE_PLUS_ANNUAL || '',
  counselor_base: process.env.STRIPE_PRICE_COUNSELOR_BASE || '',
  counselor_seat: process.env.STRIPE_PRICE_COUNSELOR_SEAT || '',
} as const

// Every student is billable at $3 (the $10 base covers the plan itself) — no
// per-seat free allowance in the launch model.
export const billableSeats = (active: number) => Math.max(0, active)

export type PlanKey = 'plus_monthly' | 'plus_annual' | 'counselor'
