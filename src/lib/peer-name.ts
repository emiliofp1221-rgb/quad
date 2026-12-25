/* Names of other people that arrive over a live channel (#222). They come from
   somebody else's browser, so they can be missing or not text at all. No
   Supabase import, so specs can load it. */

export const FALLBACK_PEER_NAME = 'Someone'

/** The name as sent, or the fallback when it is missing, blank or not text. */
export function peerName(name: unknown): string {
  return typeof name === 'string' && name.trim() ? name : FALLBACK_PEER_NAME
}
