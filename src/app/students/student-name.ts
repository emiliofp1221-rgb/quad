/** How a student is named when we draw them: no Supabase import, so specs can load it (#111). */

/**
 * The name for a student with no profile name. Same word as the caseload RPC's
 * `coalesce(pr.name, 'Student')`, so the student file and the Today roster draw
 * the same avatar.
 */
export const STUDENT_NAME_FALLBACK = 'Student'

/**
 * The student's profile name as stored (untrimmed, so it hashes to the same
 * avatar colour as the roster's `student_name`), or the fallback when it is
 * missing or blank. Never the workspace name.
 */
export function studentDisplayName(profileName: string | null | undefined): string {
  return profileName && profileName.trim() ? profileName : STUDENT_NAME_FALLBACK
}
