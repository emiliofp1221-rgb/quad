import { createClient } from '@supabase/supabase-js'
import { SUPABASE_URL, SERVICE_ROLE } from './env'

// Service-role client: bypasses RLS. Used only inside server functions, never
// shipped to the browser. Writes go through the SECURITY DEFINER billing RPCs
// where possible; direct table access is limited to the outbox/reconcile layer.
export const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
  auth: { persistSession: false, autoRefreshToken: false },
})
