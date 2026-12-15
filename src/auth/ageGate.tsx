import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { useWorkspace } from '../lib/workspace-context'
import { Spinner } from '../components/ui'

/** Where an unconfirmed account goes, carrying where it was headed (#13). */
export function confirmAgePath(next: string): string {
  return `/confirm-age?next=${encodeURIComponent(next)}`
}

/**
 * For a signed-in account: a spinner while its 13+ status loads, a redirect to
 * /confirm-age when it isn't confirmed, or null when it may go on. Signed-out
 * visitors get null (sign-in is someone else's gate).
 */
export function useAgeGate(): ReactNode | null {
  const { session, ageStatus } = useWorkspace()
  const location = useLocation()
  if (!session) return null
  if (ageStatus === 'confirmed') return null
  if (ageStatus === 'loading') {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}>
        <Spinner />
      </div>
    )
  }
  return <Navigate to={confirmAgePath(location.pathname + location.search)} replace />
}

/** Route guard, inside RequireAuth: nothing renders until the account is confirmed. */
export function RequireAgeConfirmed({ children }: { children: ReactNode }) {
  const gate = useAgeGate()
  return <>{gate ?? children}</>
}
