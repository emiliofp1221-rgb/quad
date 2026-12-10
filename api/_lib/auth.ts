import type { VercelRequest, VercelResponse } from '@vercel/node'
import { admin } from './supabaseAdmin'

// Verify the caller's Supabase JWT. We NEVER trust a client-sent user_id;
// identity always comes from the token. Returns the authenticated user or null.
export async function requireUser(req: VercelRequest) {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : ''
  if (!token) return null
  const { data, error } = await admin.auth.getUser(token)
  if (error || !data?.user) return null
  return data.user
}

export function methodGuard(req: VercelRequest, res: VercelResponse, method: string) {
  if (req.method !== method) {
    res.status(405).json({ error: 'method_not_allowed' })
    return false
  }
  return true
}
