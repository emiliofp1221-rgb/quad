import { useEffect, useId, useMemo, useState } from 'react'
import { Copy, Link2, UserPlus } from 'lucide-react'
import { useWorkspace } from '../../lib/workspace-context'
import {
  addStudentToPlan,
  counselorInviteLink,
  createCounselorInvite,
  listCounselorInvites,
  listCounselorSeats,
  PRICING,
  revokeCounselorInvite,
} from '../../lib/billing'
import { Dialog, useToast } from '../../components/ui'
import type { CounselorInvite } from '../../lib/types'
import { revealFocusedTab } from '../../lib/tabs'
import { ADD_STUDENT_COPY } from '../add-student-copy'

/* The counselor's "add a student" surface, used from the billing tab and the
   roster. Two ways in, both land the student on Quad Plus and add a seat (free
   through the 2026–27 season; $3/mo each at launch): invite someone new (email
   link), or add an existing advisee already on your caseload. */
export function AddStudentDialog({
  onClose,
  onChanged,
}: {
  onClose: () => void
  onChanged?: () => void
}) {
  const { session, memberships } = useWorkspace()
  const toast = useToast()
  const myId = session?.user.id ?? ''

  const [mode, setMode] = useState<'invite' | 'existing'>('invite')
  const [email, setEmail] = useState('')
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [invites, setInvites] = useState<CounselorInvite[]>([])
  const [seatedWs, setSeatedWs] = useState<Set<string>>(new Set())
  const [newLink, setNewLink] = useState<string | null>(null)
  const emailHelpId = useId()

  const advisees = useMemo(
    () => memberships.filter((m) => m.role === 'advisor'),
    [memberships],
  )
  const addable = advisees.filter((m) => !seatedWs.has(m.workspace_id))

  async function refresh() {
    const [inv, seats] = await Promise.all([
      listCounselorInvites(),
      myId ? listCounselorSeats(myId) : Promise.resolve([]),
    ])
    setInvites(inv.filter((i) => i.status === 'pending'))
    setSeatedWs(new Set(seats.map((s) => s.workspace_id)))
  }
  useEffect(() => {
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function makeInvite() {
    setBusy(true)
    try {
      const { token } = await createCounselorInvite(email.trim() || undefined, label.trim() || undefined)
      setNewLink(counselorInviteLink(token))
      setEmail('')
      setLabel('')
      await refresh()
      toast('Invite link ready — send it to your student')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not create the invite')
    } finally {
      setBusy(false)
    }
  }

  async function addExisting(wsId: string) {
    setBusy(true)
    try {
      await addStudentToPlan(wsId)
      await refresh()
      onChanged?.()
      toast('Student added to your plan')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not add the student')
    } finally {
      setBusy(false)
    }
  }

  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link)
      toast('Link copied')
    } catch {
      toast('Copy failed — select and copy manually')
    }
  }

  return (
    <Dialog title="Add a student" onClose={onClose} wide>
      <p className="u-sm u-muted">
        Each student you add gets <strong>Quad Plus</strong>, on you. Counselors are{' '}
        <strong>free at least through the 2026–27 application season</strong> — at launch
        it's a <strong>${PRICING.counselorBase}/mo</strong> base plus{' '}
        <strong>${PRICING.counselorSeat}/mo</strong> per student.
      </p>

      {/* The gap sits on a wrapper: at narrow widths .tabs sets its own
          negative margins to make room for the focus outline (#34). */}
      <div style={{ marginTop: 12 }}>
        <div className="tabs" role="tablist" onFocus={revealFocusedTab}>
          <button
            role="tab"
            className="tab"
            aria-selected={mode === 'invite'}
            onClick={() => setMode('invite')}
          >
            <UserPlus size={15} aria-hidden /> Invite a new student
          </button>
          <button
            role="tab"
            className="tab"
            aria-selected={mode === 'existing'}
            onClick={() => setMode('existing')}
          >
            <Link2 size={15} aria-hidden /> Add someone you advise
            {addable.length > 0 && ` (${addable.length})`}
          </button>
        </div>
      </div>

      {mode === 'invite' ? (
        <div className="set-fields" style={{ marginTop: 14 }}>
          {/* One wrapper so the help line sits under its input, not a .set-fields gap away
              (a <p> can't go inside the <label>). The words answer "will Quad email them?"
              before Create (#139). */}
          <div>
            <label className="field">
              <span className="field-label">Student email (optional)</span>
              <input
                className="input"
                type="email"
                placeholder="student@example.com"
                value={email}
                aria-describedby={emailHelpId}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <p className="field-help invite-email-help" id={emailHelpId}>
              {ADD_STUDENT_COPY.emailHelp}
            </p>
          </div>
          <label className="field">
            <span className="field-label">Label (optional)</span>
            <input
              className="input"
              placeholder="e.g. Maya — Class of 2027"
              value={label}
              maxLength={80}
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
          <div className="u-row">
            <button className="btn btn-primary" onClick={makeInvite} disabled={busy}>
              {busy ? 'Creating…' : 'Create invite link'}
            </button>
          </div>

          {newLink && (
            <div className="set-impact" style={{ marginTop: 4 }}>
              <div className="set-impact-head">Send this to your student</div>
              <div className="u-row" style={{ gap: 8, alignItems: 'center' }}>
                <input className="input" readOnly value={newLink} onFocus={(e) => e.target.select()} />
                <button className="btn btn-secondary" onClick={() => copy(newLink)}>
                  <Copy size={15} aria-hidden /> Copy
                </button>
              </div>
              <p className="u-xs u-muted">
                When they sign up and accept, their workspace joins your plan on Quad Plus.
              </p>
            </div>
          )}

          {invites.length > 0 && (
            <div style={{ marginTop: 8 }}>
              <div className="field-label" style={{ marginBottom: 6 }}>Pending invites</div>
              <ul className="set-impact-list">
                {invites.map((i) => (
                  <li key={i.id} className="u-row" style={{ justifyContent: 'space-between' }}>
                    <span className="u-sm">{i.label || i.student_email || 'Unlabeled invite'}</span>
                    <span className="u-row" style={{ gap: 8 }}>
                      <button className="btn btn-ghost btn-sm" onClick={() => copy(counselorInviteLink(i.token))}>
                        Copy link
                      </button>
                      <button
                        className="btn btn-ghost btn-sm"
                        onClick={async () => {
                          await revokeCounselorInvite(i.id)
                          await refresh()
                        }}
                      >
                        Revoke
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ) : (
        <div style={{ marginTop: 14 }}>
          {addable.length === 0 ? (
            <p className="u-sm u-muted">
              Everyone you advise is already on your plan. Invite a new student instead.
            </p>
          ) : (
            <ul className="set-impact-list">
              {addable.map((m) => (
                <li key={m.workspace_id} className="u-row" style={{ justifyContent: 'space-between' }}>
                  <span className="u-sm">{m.workspace?.name ?? 'Student'}</span>
                  <button
                    className="btn btn-secondary btn-sm"
                    disabled={busy}
                    onClick={() => addExisting(m.workspace_id)}
                  >
                    Add to plan
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Dialog>
  )
}
