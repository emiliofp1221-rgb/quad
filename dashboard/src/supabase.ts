import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
if (!url || !anonKey) {
  throw new Error('The dashboard is missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY. Set both in the Vercel project (or dashboard/.env.local), then rebuild.');
}

/**
 * The quad-company notebook, with its public anon key. Row-level security gives that key nothing; the owner's session
 * gives read access and the four owner functions. The implicit flow lets a sign-in link work on any device.
 */
export const supabase = createClient(url, anonKey, {
  auth: { flowType: 'implicit', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});
