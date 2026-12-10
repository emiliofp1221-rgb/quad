import type { WorkspaceEntitlement } from './types'

/* The single place feature gating will live.
 *
 * Right now gating is PLUMBING ONLY: we track whether a workspace is on Quad
 * Plus (the entitlement row), but nothing in the app is actually locked. When a
 * feature becomes Plus-only, gate it HERE — read `isPlus(entitlement)` at the
 * call site and branch on `requiresPlus(feature)` — rather than scattering plan
 * checks across the codebase. That keeps the beta (everything open) and the
 * eventual paid tiers a one-file change apart. */

export function isPlus(entitlement: WorkspaceEntitlement | null | undefined): boolean {
  return entitlement?.plan === 'plus'
}

/** Features that MAY become Plus-only. Add to this union as they're defined. */
export type PlusFeature = 'unlimited_collaborators' | 'extra_roles'

/** Whether a feature is gated behind Plus. Everything is open during beta. */
export function requiresPlus(_feature: PlusFeature): boolean {
  return false
}
