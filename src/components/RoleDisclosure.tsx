import { MODULES, MODULE_LABELS, ROLE_LABELS, defaultPerm } from '../lib/permissions'
import type { PermLevel, Role } from '../lib/types'

/**
 * What accepting an invite actually grants, in the words of the page it grants
 * access to.
 *
 * THE CONSENT MOMENT USED TO DISCLOSE NOTHING. A minor granted an outsider
 * standing access to their essays, their grades and their school list, and the
 * page said only that the person would "help track your schools, essays and
 * deadlines". The only thing the student positively attested to on that screen
 * was being thirteen. Every fact needed to say more was already sitting in
 * `defaultPerm()` — so this reads it rather than restating it in prose that can
 * drift out of date. Change the permission matrix and this changes with it.
 *
 * `perms` overrides are per-member and are set AFTER someone joins, so what is
 * shown here is the role's default — which is exactly what is being agreed to
 * at this moment. The People page shows the live grid afterwards.
 */

const HEADINGS: Record<PermLevel, string> = {
  edit: 'Can see and change',
  comment: 'Can see and comment on',
  view: 'Can see, read-only',
  none: 'Cannot see at all',
}

const ORDER: PermLevel[] = ['edit', 'comment', 'view', 'none']

export function RoleDisclosure({ role, subject = 'They' }: { role: Role; subject?: string }) {
  const groups: Record<PermLevel, string[]> = { edit: [], comment: [], view: [], none: [] }
  for (const m of MODULES) groups[defaultPerm(role, m)].push(MODULE_LABELS[m])

  return (
    <div className="role-disclosure">
      <div className="rule-head">
        <span>What {ROLE_LABELS[role].toLowerCase()} access means</span>
      </div>
      <div className="rows plain">
        {ORDER.filter((lvl) => groups[lvl].length > 0).map((lvl) => (
          <div className="row" key={lvl} style={{ gridTemplateColumns: '150px minmax(0,1fr)' }}>
            <span className="meta">{HEADINGS[lvl]}</span>
            <span>{groups[lvl].join(' · ')}</span>
          </div>
        ))}
      </div>
      <p className="quiet" style={{ marginTop: 10, textTransform: 'none' }}>
        {subject} can also message you and see when you are online. Anything you type as a task
        title, a note or an essay title is visible to anyone with access to that area — Quad has no
        way to tell that “fee waiver paperwork” is private. You can change any of this per person,
        at any time, on the People page, and remove someone entirely.
      </p>
    </div>
  )
}
