import type { Module, PermLevel, Role, WorkspaceMember } from './types'

export const MODULES: Module[] = [
  'schools',
  'planning',
  'essays',
  'profile',
  'finance',
  'decisions',
  'docs',
  'notes',
]

/**
 * A permission row is named after THE PAGE IT GOVERNS, in that page's own
 * words. Five of the eight used to have their own vocabulary — "Documents"
 * governed a page called Materials, "Deadlines & tasks" governed Planner — so a
 * collaborator reading the access grid could not map a row to anything they had
 * seen in the nav. The nav labels are in AppShell's NAV; keep these matching.
 *
 * `planning` genuinely governs two pages, and saying so is better than picking
 * one and hiding the other.
 */
export const MODULE_LABELS: Record<Module, string> = {
  schools: 'Schools',
  planning: 'Planner & Materials',
  essays: 'Essays',
  profile: 'Profile',
  finance: 'Aid & costs',
  decisions: 'Decisions',
  docs: 'Document vault',
  notes: 'Notes',
}

/**
 * What each role is CALLED in the product. One list, and there is exactly one:
 * this shipped as Student / Supporter / Advisor / Other / Viewer while
 * `PERSONAS` in ./personas.ts shipped Student / Parent / Counselor / Other /
 * Observer, both of them user-visible. People met three vocabularies in a
 * single session — the invite page, the People page and the app switcher — and
 * read it as an unfinished rename, which is what it was.
 *
 * The persona names win, because they are the ones CLAUDE.md documents and the
 * ones a parent recognises as themselves. `PERSONAS` imports these rather than
 * repeating them, so the two cannot drift apart again. The DATABASE keys
 * (`supporter`, `advisor`, `teacher`, `viewer`) are untouched — this is
 * vocabulary, not schema.
 */
export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Student',
  supporter: 'Parent',
  advisor: 'Counselor',
  teacher: 'Other',
  viewer: 'Observer',
}

/** "a Parent" / "an Observer". The invite pages rendered a hardcoded "a" in
    front of a label, so `teacher` — surfaced as "Other" — produced "as a
    Other" on the one page a new collaborator reads most carefully. */
export function roleWithArticle(role: Role): string {
  const label = ROLE_LABELS[role]
  return `${/^[aeiou]/i.test(label) ? 'an' : 'a'} ${label}`
}

/** Mirror of default_perm() in the database — keep in sync. */
export function defaultPerm(role: Role, module: Module): PermLevel {
  switch (role) {
    case 'owner':
      return 'edit'
    case 'supporter':
      // The whiteboard is one shared board per workspace (migration 000044) —
      // every role but Observer can write on it.
      if (module === 'notes') return 'edit'
      return module === 'profile' || module === 'docs' ? 'view' : 'comment'
    case 'advisor':
      if (module === 'finance') return 'none'
      if (module === 'notes') return 'edit'
      if (module === 'profile' || module === 'decisions' || module === 'docs') return 'view'
      return 'comment'
    case 'teacher':
      // A viewer that can react to an essay — reading and responding is the
      // whole job. Everything else stays observation. (Migration 000014.)
      if (module === 'notes') return 'edit'
      if (module === 'finance' || module === 'docs') return 'none'
      if (module === 'essays') return 'comment'
      return 'view'
    case 'viewer':
      // Strictly read-only everywhere, notes included: sees the shared board,
      // cannot write to it. The only role that can't. (Migration 000044.)
      return module === 'finance' || module === 'docs' ? 'none' : 'view'
  }
}

export function effectivePerm(member: Pick<WorkspaceMember, 'role' | 'perms'>, module: Module): PermLevel {
  return member.perms?.[module] ?? defaultPerm(member.role, module)
}

const ORDER: PermLevel[] = ['none', 'view', 'comment', 'edit']

export function atLeast(level: PermLevel, min: PermLevel): boolean {
  return ORDER.indexOf(level) >= ORDER.indexOf(min)
}
