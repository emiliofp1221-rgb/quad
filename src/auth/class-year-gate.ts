/** Who still owes the class-year question (#170). Type imports only, so specs can load it. */
import type { Profile, Workspace, WorkspaceMember } from '../lib/types'

type OwnedMembership = Pick<WorkspaceMember, 'role' | 'workspace_id'> & {
  workspace: Pick<Workspace, 'grad_year'> | null
}

export const CLASS_YEAR_PATH = '/onboarding/class-year'

/**
 * The workspace whose class year is still missing: the active one if it qualifies,
 * otherwise the first one. Only a workspace the account OWNS counts, so a parent,
 * counselor or teacher (who own none) is never asked.
 */
export function classYearTarget(
  memberships: readonly OwnedMembership[],
  activeWsId: string | null,
): string | null {
  const missing = memberships.filter((m) => m.role === 'owner' && m.workspace?.grad_year === null)
  return (missing.find((m) => m.workspace_id === activeWsId) ?? missing[0])?.workspace_id ?? null
}

/**
 * Setup is unfinished while the account isn't onboarded and owns a workspace whose
 * grad_year is null (exactly null: rows always carry the column). Accepting a
 * counselor invite into a workspace with no year leaves exactly that state, so a
 * reload, Back or a later sign-in all land on the question.
 */
export function needsClassYear(
  profile: Pick<Profile, 'onboarded'> | null,
  memberships: readonly OwnedMembership[],
): boolean {
  return profile?.onboarded === false && classYearTarget(memberships, null) !== null
}
