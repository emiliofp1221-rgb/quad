import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string

/**
 * Separate auth client for the share-link guest surface (/essay/:token).
 *
 * Its session lives under its own storage key, so a student who opens their
 * own share link in the same browser keeps their real session intact.
 * URL-token detection is off on BOTH clients — the guest page parses the
 * magic-link redirect hash explicitly and hands it to THIS client via
 * setSession(), so a guest sign-in can never clobber the member session.
 */
export const guestSupabase = createClient(url, anonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    storageKey: 'quad:guest-auth',
    // PKCE code flow (see supabase.ts): binds the session to this browser, so a
    // crafted /essay/:token#access_token= link can't fixate the guest client.
    // The guest page exchanges the ?code= explicitly (detection stays off). The
    // The emailed code (verifyOtp) is unaffected and remains the cross-device
    // path; a magic *link* becomes same-device-only under PKCE.
    flowType: 'pkce',
    detectSessionInUrl: false,
  },
  realtime: {
    params: { eventsPerSecond: 20 },
  },
})
