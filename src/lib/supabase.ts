import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string

if (!url || !anonKey) {
  throw new Error('Missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY')
}

export const supabase = createClient(url, anonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    // Google OAuth uses the PKCE code flow: the code_verifier is bound to THIS
    // browser's storage, so a session can only be minted by the browser that
    // started the flow — closing the implicit-flow session-fixation hole where a
    // crafted #access_token= link could log a victim into an attacker's account.
    flowType: 'pkce',
    // Password-only email auth here; the guest surface (supabase-guest.ts) owns
    // its own redirect parsing. URL detection stays off — /auth/callback
    // exchanges the ?code= explicitly, so this client can never adopt a token
    // (or code) meant for the guest client.
    detectSessionInUrl: false,
  },
  realtime: {
    // Co-editing broadcasts (300 ms batched Yjs + 150 ms awareness) need more
    // headroom than the old refetch-only usage.
    params: { eventsPerSecond: 20 },
  },
})
