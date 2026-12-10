import { ROLE_LABELS } from './permissions'
import type { Role } from './types'

/**
 * The personas Quad is built for, mapped onto the roles that actually exist.
 * Role is what the database stores; label is who that role is in the product.
 *
 * The `teacher` role (added in migration 000014) is surfaced as "Other": a
 * supporting adult who can comment on essays but only observe elsewhere. The
 * role key stays `teacher` in the database and permission logic.
 *
 * LABELS COME FROM `ROLE_LABELS`, they are not repeated here. This file used to
 * carry its own copy, and the two disagreed in production — see the note over
 * ROLE_LABELS.
 */
export interface Persona {
  role: Role
  label: string
  blurb: string
}

export const PERSONAS: Persona[] = (
  [
    { role: 'owner', blurb: 'Owns the workspace · edit everywhere' },
    { role: 'supporter', blurb: 'Comments · profile & docs read-only' },
    { role: 'advisor', blurb: 'Comments · no finance' },
    { role: 'teacher', blurb: 'Comments on essays · read-only elsewhere' },
    { role: 'viewer', blurb: 'Read-only · no finance or docs' },
  ] as const
).map((p) => ({ ...p, label: ROLE_LABELS[p.role] }))

export function personaFor(role: Role): Persona {
  return PERSONAS.find((p) => p.role === role) ?? PERSONAS[0]
}
