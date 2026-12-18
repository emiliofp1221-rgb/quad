import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import {
  AlertTriangle,
  Bell,
  CreditCard,
  Download,
  KeyRound,
  Loader2,
  LogOut,
  ShieldCheck,
  User,
  Users,
} from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useWorkspace } from '../lib/workspace-context'
import { buildAccountExport, deleteAccount, deletionImpact, downloadJson } from '../lib/account'
import { ROLE_LABELS } from '../lib/permissions'
import { US_STATES, stateName } from '../lib/tuition'
import { logActivity } from '../lib/activity'
import {
  NOTIFICATION_KINDS,
  loadNotificationPrefs,
  saveMutedKinds,
} from '../lib/notification-prefs'
import { ConfirmDialog, Dialog, useToast } from '../components/ui'
import BillingSection from './billing/BillingSection'
import JoinWorkspaceDialog from './JoinWorkspaceDialog'
import type { NotificationKind, Profile, WorkspaceMember } from '../lib/types'
import { revealFocusedTab } from '../lib/tabs'
import { HOME_STATE_FIELD_ID, settingsTabFrom, type SettingsTab } from '../lib/settings-tabs'

const ROLE_HINTS: Array<{ value: NonNullable<Profile['role_hint']>; label: string }> = [
  { value: 'student', label: 'Student' },
  { value: 'parent', label: 'Parent' },
  { value: 'counselor', label: 'Counselor' },
  { value: 'mentor', label: 'Mentor' },
  { value: 'other', label: 'Other' },
]

type Tab = SettingsTab

/* ---------------- Profile ---------------- */

function ProfileSection() {
  const { profile, refreshProfile } = useWorkspace()
  const toast = useToast()
  const [name, setName] = useState(profile?.name ?? '')
  const [roleHint, setRoleHint] = useState<string>(profile?.role_hint ?? '')
  const [saving, setSaving] = useState(false)

  const dirty = name.trim() !== (profile?.name ?? '') || roleHint !== (profile?.role_hint ?? '')

  async function save() {
    if (!profile || !name.trim()) return
    setSaving(true)
    const { error } = await supabase
      .from('profiles')
      .update({ name: name.trim(), role_hint: roleHint || null })
      .eq('id', profile.id)
    setSaving(false)
    if (error) {
      toast('Could not save your profile')
      return
    }
    await refreshProfile()
    toast('Profile saved')
  }

  return (
    <div className="card card-pad set-section">
      <div className="card-title">Your profile</div>
      <p className="u-sm u-muted">
        This is the name collaborators see on your comments and in the workspace member list.
      </p>

      <div className="set-fields">
        <label className="field">
          <span className="field-label">Name</span>
          <input
            className="input"
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
          />
        </label>

        <label className="field">
          <span className="field-label">I am a…</span>
          <select
            className="select"
            value={roleHint}
            onChange={(e) => setRoleHint(e.target.value)}
          >
            <option value="">Prefer not to say</option>
            {ROLE_HINTS.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span className="field-label">Email</span>
          <input className="input" value={profile?.email ?? ''} disabled readOnly />
          <span className="field-hint">
            Your email is how you sign in and can’t be changed here yet.
          </span>
        </label>
      </div>

      <div className="set-actions">
        <button className="btn btn-primary" disabled={!dirty || !name.trim() || saving} onClick={save}>
          {saving ? 'Saving…' : 'Save changes'}
        </button>
      </div>
    </div>
  )
}

/* ---------------- Workspace ---------------- */

/** The owner labels a collaborator — `workspace_members.title`, which the People
 *  page renders under their name. Only the owner can write a member row
 *  (`members_update_owner` is `is_owner(workspace_id)` both ways), so this
 *  section is owner-only in the UI because it is owner-only underneath. */
function MemberTitleRow({ member }: { member: WorkspaceMember }) {
  const { refreshMembers } = useWorkspace()
  const toast = useToast()
  const [value, setValue] = useState(member.title ?? '')

  useEffect(() => {
    setValue(member.title ?? '')
  }, [member.title])

  async function commit() {
    const next = value.trim()
    if (next === (member.title ?? '')) return
    const { error } = await supabase
      .from('workspace_members')
      .update({ title: next || null })
      .eq('workspace_id', member.workspace_id)
      .eq('user_id', member.user_id)
    if (error) {
      toast('Could not save that title')
      setValue(member.title ?? '')
      return
    }
    await refreshMembers()
    toast('Title saved')
  }

  return (
    <label className="set-team-row">
      <span className="set-team-who">
        <strong>{member.profile?.name ?? 'Member'}</strong>
        <span className="u-xs u-faint">{ROLE_LABELS[member.role]}</span>
      </span>
      <input
        className="input"
        value={value}
        maxLength={60}
        placeholder="Mom, College counselor, Coach…"
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        }}
      />
    </label>
  )
}

function WorkspaceSection() {
  const { workspace, isOwner, members, persona, refreshMemberships, session } = useWorkspace()
  const toast = useToast()
  const [name, setName] = useState(workspace?.name ?? '')
  const [gradYear, setGradYear] = useState(workspace?.grad_year ? String(workspace.grad_year) : '')
  const [homeState, setHomeState] = useState(workspace?.home_state ?? '')
  const [saving, setSaving] = useState(false)
  const [showJoin, setShowJoin] = useState(false)
  const location = useLocation()
  const homeStateRef = useRef<HTMLSelectElement>(null)
  const focusedHomeState = useRef(false)
  const homeStateLabelId = useId()
  const homeStateHintId = useId()

  // Aid & costs links here with #home-state (#95): put focus on the field so a
  // screen reader announces it first. Once per arrival, and only when the field
  // is on screen (an owner's workspace has loaded).
  const showsHomeState = !!workspace && isOwner
  useEffect(() => {
    if (focusedHomeState.current || !showsHomeState) return
    if (location.hash !== `#${HOME_STATE_FIELD_ID}`) return
    focusedHomeState.current = true
    homeStateRef.current?.focus()
  }, [showsHomeState, location.hash])

  // Resync when the active workspace (or its stored values) change — switching
  // workspaces from the masthead leaves this page mounted, and after a save the
  // refreshed row is the truth. Depending on the VALUES rather than the object
  // means a re-render that changes nothing never clobbers what is being typed.
  useEffect(() => {
    setName(workspace?.name ?? '')
    setGradYear(workspace?.grad_year ? String(workspace.grad_year) : '')
    setHomeState(workspace?.home_state ?? '')
  }, [workspace?.id, workspace?.name, workspace?.grad_year, workspace?.home_state])

  const gradYearOptions = useMemo(() => {
    const now = new Date().getFullYear()
    const years = new Set<number>()
    for (let y = now - 1; y <= now + 5; y++) years.add(y)
    // Keep an already-stored year that has fallen out of the window, or the
    // select would render blank and quietly offer to overwrite it.
    if (workspace?.grad_year) years.add(workspace.grad_year)
    return [...years].sort((a, b) => a - b)
  }, [workspace?.grad_year])

  const collaborators = useMemo(() => members.filter((m) => m.role !== 'owner'), [members])

  const nextYear = gradYear === '' ? null : Number(gradYear)
  const nextState = homeState === '' ? null : homeState
  const dirty =
    !!workspace &&
    (name.trim() !== workspace.name ||
      nextYear !== workspace.grad_year ||
      nextState !== workspace.home_state)

  async function save() {
    if (!workspace || !isOwner || !name.trim()) return
    const changes: string[] = []
    if (name.trim() !== workspace.name) changes.push(`renamed the workspace to “${name.trim()}”`)
    if (nextYear !== workspace.grad_year) {
      changes.push(
        nextYear ? `set the graduating class to ${nextYear}` : 'cleared the graduating class',
      )
    }
    if (nextState !== workspace.home_state) {
      changes.push(
        nextState ? `set the home state to ${stateName(nextState)}` : 'cleared the home state',
      )
    }
    setSaving(true)
    const { error } = await supabase
      .from('workspaces')
      .update({ name: name.trim(), grad_year: nextYear, home_state: nextState })
      .eq('id', workspace.id)
    setSaving(false)
    if (error) {
      toast('Could not save the workspace')
      return
    }
    await refreshMemberships()
    if (session && changes.length > 0) {
      logActivity({
        workspaceId: workspace.id,
        actorId: session.user.id,
        verb: 'workspace_updated',
        summary: changes.join(' and '),
      })
    }
    toast('Workspace saved')
  }

  if (!workspace) {
    return (
      <div className="card card-pad set-section">
        <div className="card-title">Workspace</div>
        <p className="u-sm u-muted">
          You are not in a workspace yet. Join one with a code or an invite link.
        </p>
        <div className="u-row">
          <button className="btn btn-secondary" onClick={() => setShowJoin(true)}>
            <Users /> Join a workspace
          </button>
        </div>
        {showJoin && <JoinWorkspaceDialog onClose={() => setShowJoin(false)} />}
      </div>
    )
  }

  return (
    <>
      <div className="card card-pad set-section">
        <div className="card-title">{isOwner ? 'This workspace' : workspace.name}</div>

        {isOwner ? (
          <>
            <p className="u-sm u-muted">
              The name every collaborator sees, and the class year that labels this application on
              a parent’s or counselor’s dashboard.
            </p>

            <div className="set-fields">
              <label className="field">
                <span className="field-label">Workspace name</span>
                <input
                  className="input"
                  value={name}
                  maxLength={80}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>

              <label className="field">
                <span className="field-label">Graduating class</span>
                <select
                  className="select"
                  value={gradYear}
                  onChange={(e) => setGradYear(e.target.value)}
                >
                  <option value="">Not set</option>
                  {gradYearOptions.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
                <span className="field-hint">
                  Shown as “Class of {nextYear ?? '—'}” wherever someone supports more than one
                  student.
                </span>
              </label>

              {/* A public university publishes two costs of attendance, and
                  which one is yours depends only on where you live. Asked once
                  here rather than school by school; a school that needs an
                  exception (WUE, a parent in another state) overrides it on its
                  own page. Left blank, Quad shows both rates and claims
                  neither — it does not guess. */}
              <label className="field">
                {/* Named by its label alone, with the hint as its description:
                    the wrapping <label> would otherwise fold the hint into the
                    name, and a deep link that focuses this field (#95) should
                    announce "Home state" first. */}
                <span className="field-label" id={homeStateLabelId}>
                  Home state
                </span>
                <select
                  ref={homeStateRef}
                  id={HOME_STATE_FIELD_ID}
                  className="select"
                  aria-labelledby={homeStateLabelId}
                  aria-describedby={homeStateHintId}
                  value={homeState}
                  onChange={(e) => setHomeState(e.target.value)}
                >
                  <option value="">Not set</option>
                  {US_STATES.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <span className="field-hint" id={homeStateHintId}>
                  {nextState
                    ? `Public universities in ${stateName(nextState)} show their in-state cost; everywhere else shows out-of-state.`
                    : 'Decides which of a public university’s two costs applies to you. Until it’s set, both are shown and neither is claimed.'}
                </span>
              </label>
            </div>

            <div className="set-actions">
              <button
                className="btn btn-primary"
                disabled={!dirty || !name.trim() || saving}
                onClick={save}
              >
                {saving ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </>
        ) : (
          <p className="u-sm u-muted">
            Your role here is {persona ? persona.label : 'collaborator'}
            {workspace.grad_year ? ` · Class of ${workspace.grad_year}` : ''}. Only the student can
            rename their workspace or change what each person can see.
          </p>
        )}
      </div>

      {isOwner && (
        <div className="card card-pad set-section">
          <div className="card-title">How your team is labelled</div>
          <p className="u-sm u-muted">
            An optional title next to each person’s name on the People page — useful when two
            people share a role.
          </p>
          {collaborators.length === 0 ? (
            <p className="u-sm u-muted">
              Nobody else is in this workspace yet. <Link to="/app/people">Invite someone</Link>.
            </p>
          ) : (
            <div className="set-team">
              {collaborators.map((m) => (
                <MemberTitleRow key={m.user_id} member={m} />
              ))}
            </div>
          )}
        </div>
      )}

      <div className="card card-pad set-section">
        <div className="card-title">Access</div>
        <p className="u-sm u-muted">
          {isOwner
            ? 'Per-person access — what each collaborator can see, comment on, or edit, module by module — lives with the people it applies to.'
            : 'What you can see here is set by the student.'}
        </p>
        <div className="u-row set-access-actions">
          <Link className="btn btn-secondary" to="/app/people">
            <ShieldCheck /> {isOwner ? 'Manage access on People' : 'See who else is here'}
          </Link>
          <button className="btn btn-ghost" onClick={() => setShowJoin(true)}>
            <Users /> Join another workspace
          </button>
        </div>
      </div>

      {showJoin && <JoinWorkspaceDialog onClose={() => setShowJoin(false)} />}
    </>
  )
}

/* ---------------- Notifications ---------------- */

function NotificationsSection() {
  const { session } = useWorkspace()
  const toast = useToast()
  const userId = session?.user.id ?? null
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable' | 'error'>('loading')
  const [muted, setMuted] = useState<NotificationKind[]>([])
  // The whole list is written on every toggle, so a second click landing before
  // the first save resolves must build on the first click's list, not on the
  // state React has rendered so far.
  const mutedRef = useRef<NotificationKind[]>([])

  useEffect(() => {
    if (!userId) return
    let cancelled = false
    loadNotificationPrefs(userId)
      .then((prefs) => {
        if (cancelled) return
        if (!prefs) {
          setStatus('unavailable')
          return
        }
        mutedRef.current = prefs.muted
        setMuted(prefs.muted)
        setStatus('ready')
      })
      .catch(() => {
        if (!cancelled) setStatus('error')
      })
    return () => {
      cancelled = true
    }
  }, [userId])

  async function toggle(kind: NotificationKind) {
    if (!userId) return
    const before = mutedRef.current
    const next = before.includes(kind) ? before.filter((k) => k !== kind) : [...before, kind]
    mutedRef.current = next
    setMuted(next)
    try {
      await saveMutedKinds(userId, next)
    } catch {
      mutedRef.current = before
      setMuted(before)
      toast('Could not save that preference')
    }
  }

  return (
    <div className="card card-pad set-section">
      <div className="card-title">What reaches your bell</div>
      <p className="u-sm u-muted">
        Turn a category off and Quad stops writing those notifications for you at all — nothing is
        collected and hidden. Anything already in your bell stays until you clear it.
      </p>

      {status === 'loading' && (
        <p className="u-sm u-muted">
          <Loader2 className="spin inline-icon" size={14} aria-hidden /> Loading your preferences…
        </p>
      )}

      {status === 'error' && (
        <p className="u-sm u-muted">Could not load your preferences. Reload the page to try again.</p>
      )}

      {status === 'unavailable' && (
        <div className="set-note">
          <p className="u-sm">
            Notification preferences need a database change that hasn’t been applied to this
            environment yet. Rather than show switches that would silently do nothing, they are
            hidden until it lands.
          </p>
        </div>
      )}

      {status === 'ready' && (
        <div className="set-toggles">
          {NOTIFICATION_KINDS.map((k) => {
            const on = !muted.includes(k.kind)
            return (
              <div className="set-toggle-row" key={k.kind}>
                <span className="set-toggle-copy">
                  <strong>{k.label}</strong>
                  <span className="u-xs u-muted">{k.hint}</span>
                </span>
                <button
                  className="switch"
                  role="switch"
                  aria-checked={on}
                  aria-label={`Notify me about ${k.label.toLowerCase()}`}
                  onClick={() => toggle(k.kind)}
                />
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/* ---------------- Security ---------------- */

function SecuritySection() {
  const { session, profile } = useWorkspace()
  const toast = useToast()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /* EVERY password change is confirmed with an emailed nonce, not just the
     first one set on a passwordless account.

     The old flow re-verified the current password with signInWithPassword() and
     then called updateUser({ password }) with no nonce — which meant the check
     lived entirely in this component. Anyone holding a stolen session token
     (shared laptop, copied localStorage, an XSS anywhere on the origin) skipped
     the UI and set a new password in one request, took the account and locked
     the family out of a minor's essays, transcript and documents. The client is
     not a boundary.

     GoTrue's SECURITY_UPDATE_PASSWORD_REQUIRE_REAUTHENTICATION makes the nonce
     mandatory server-side; that setting is only safe to enable once BOTH paths
     send one, which is what this does. Keep them together: turning the flag on
     without the nonce refuses every password change, and sending the nonce
     without the flag is back to a client-side-only check. */
  const [nonce, setNonce] = useState('')
  const [nonceSent, setNonceSent] = useState(false)

  // Google-only accounts have no password to verify against, so they get a
  // "set one" flow instead of a "change it" one.
  const hasPassword = useMemo(
    () => (session?.user.identities ?? []).some((i) => i.provider === 'email'),
    [session],
  )

  const tooShort = next.length > 0 && next.length < 8
  const mismatch = confirm.length > 0 && next !== confirm
  const canSubmit =
    next.length >= 8 &&
    next === confirm &&
    (hasPassword ? current.length > 0 : true) &&
    (!nonceSent || nonce.trim().length > 0) &&
    !busy

  async function submit() {
    setError(null)
    setBusy(true)
    try {
      if (!nonceSent) {
        if (hasPassword) {
          // Knowing the current password is still required — it fails fast
          // without spending an email, and it means a thief needs the password
          // AND the inbox. It is no longer the only gate.
          const { error: reauth } = await supabase.auth.signInWithPassword({
            email: profile?.email ?? '',
            password: current,
          })
          if (reauth) {
            setError('That current password isn’t right.')
            return
          }
        }
        const { error: re } = await supabase.auth.reauthenticate()
        if (re) {
          setError(re.message)
          return
        }
        setNonceSent(true)
        toast('Check your email for a code to confirm.')
        return
      }

      const { error: upd } = await supabase.auth.updateUser({
        password: next,
        nonce: nonce.trim(),
      })
      if (upd) {
        setError(
          /nonce|token|expired|invalid/i.test(upd.message)
            ? 'That code isn’t right, or it expired. Start again to get a new one.'
            : upd.message,
        )
        return
      }

      /* A password change ends every OTHER session. Without this the whole
         exercise is half-done: the stolen session this flow exists to defeat
         keeps working after the owner changes their password. `scope: 'others'`
         keeps this browser signed in. Best-effort — the password did change, so
         never report failure here as a failed change. */
      const { error: revoked } = await supabase.auth.signOut({ scope: 'others' })

      setCurrent('')
      setNext('')
      setConfirm('')
      setNonce('')
      setNonceSent(false)
      toast(
        revoked
          ? hasPassword
            ? 'Password updated'
            : 'Password set'
          : hasPassword
            ? 'Password updated — other devices signed out'
            : 'Password set — other devices signed out',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card card-pad set-section">
      <div className="card-title">{hasPassword ? 'Change password' : 'Set a password'}</div>
      <p className="u-sm u-muted">
        {hasPassword
          ? 'Use at least 8 characters. We’ll email you a code to confirm it’s you. You’ll stay signed in on this device — everywhere else gets signed out.'
          : 'You signed up with Google. Adding a password lets you sign in either way — we’ll email you a code to confirm it’s you.'}
      </p>

      <div className="set-fields">
        {hasPassword && (
          <label className="field">
            <span className="field-label">Current password</span>
            <input
              className="input"
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
            />
          </label>
        )}

        <label className="field">
          <span className="field-label">New password</span>
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            value={next}
            aria-invalid={tooShort ? 'true' : undefined}
            onChange={(e) => setNext(e.target.value)}
          />
          {tooShort && <span className="field-error">Use at least 8 characters.</span>}
        </label>

        <label className="field">
          <span className="field-label">Confirm new password</span>
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            value={confirm}
            aria-invalid={mismatch ? 'true' : undefined}
            onChange={(e) => setConfirm(e.target.value)}
          />
          {mismatch && <span className="field-error">These don’t match.</span>}
        </label>

        {nonceSent && (
          <label className="field">
            <span className="field-label">Email code</span>
            <input
              className="input"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={nonce}
              onChange={(e) => setNonce(e.target.value)}
            />
            <span className="u-xs u-muted">We emailed you a code to confirm it’s you.</span>
          </label>
        )}
      </div>

      {error && <div className="field-error">{error}</div>}

      <div className="set-actions">
        <button className="btn btn-primary" disabled={!canSubmit} onClick={submit}>
          {busy
            ? 'Saving…'
            : nonceSent
              ? hasPassword
                ? 'Confirm & update password'
                : 'Confirm & set password'
              : hasPassword
                ? 'Continue'
                : 'Set password'}
        </button>
      </div>
    </div>
  )
}

/** Revoke every refresh token on the account, not just this browser's. The one
 *  control that matters after "I left it signed in on the library computer" —
 *  changing the password alone does NOT end other sessions. */
function SessionsSection() {
  const toast = useToast()
  const [confirming, setConfirming] = useState(false)

  async function signOutEverywhere() {
    const { error } = await supabase.auth.signOut({ scope: 'global' })
    if (error) {
      toast('Could not sign out everywhere')
      return
    }
    // This session is revoked too, so tear the tab down rather than soft-navigate.
    window.location.replace('/login')
  }

  return (
    <div className="card card-pad set-section">
      <div className="card-title">Signed-in devices</div>
      <p className="u-sm u-muted">
        Signs you out of Quad on every phone, tablet and computer — including this one. Use it if
        you left yourself signed in somewhere you shouldn’t have. Changing your password does not
        do this on its own.
      </p>
      <div className="u-row">
        <button className="btn btn-secondary" onClick={() => setConfirming(true)}>
          <LogOut /> Sign out everywhere
        </button>
      </div>

      {confirming && (
        <ConfirmDialog
          title="Sign out everywhere?"
          message="Every device signed in as you will be signed out, this one included. You'll need to sign in again — your work is untouched."
          confirmLabel="Sign out everywhere"
          onConfirm={signOutEverywhere}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  )
}

/* ---------------- Delete confirmation ---------------- */

function DeleteDialog({ onClose }: { onClose: () => void }) {
  const { session, memberships } = useWorkspace()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const userId = session?.user.id ?? ''
  const { owned, joined } = useMemo(
    () => deletionImpact(memberships, userId),
    [memberships, userId],
  )

  async function confirmDelete() {
    if (busy) return
    setError(null)
    setBusy(true)
    try {
      // The owned workspace ids go in so the uploaded files can be swept from
      // the vault first — after the RPC runs nobody can reach them, ever.
      await deleteAccount(owned.map((m) => m.workspace_id))
      await supabase.auth.signOut()
      // Hard navigation rather than router push: the account is gone, so tear
      // down every open realtime channel and all in-memory workspace state.
      // (A soft navigate loses a race with RequireAuth and lands on /login.)
      window.location.replace('/')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete the account')
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="Delete your account"
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            className="btn btn-danger"
            disabled={typed !== 'delete'}
            // aria-disabled while busy, not disabled: a disabled button drops
            // keyboard focus to <body> (#26). confirmDelete returns early.
            aria-disabled={busy || undefined}
            onClick={confirmDelete}
          >
            {busy ? 'Deleting…' : 'Delete my account'}
          </button>
        </>
      }
    >
      <p className="u-sm">
        This can’t be undone. Here’s exactly what happens:
      </p>

      {owned.length > 0 && (
        <div className="set-impact set-impact-danger">
          <div className="set-impact-head">
            <AlertTriangle size={16} aria-hidden />
            {owned.length === 1 ? 'This workspace is deleted' : 'These workspaces are deleted'}
          </div>
          <ul className="set-impact-list">
            {owned.map((m) => (
              <li key={m.workspace_id}>{m.workspace?.name}</li>
            ))}
          </ul>
          <p className="u-xs u-muted">
            You own {owned.length === 1 ? 'it' : 'them'}, so everything inside — schools, essays,
            drafts, tasks and comments — goes too, for everyone who has access.
          </p>
        </div>
      )}

      {joined.length > 0 && (
        <div className="set-impact">
          <div className="set-impact-head">
            {joined.length === 1 ? 'This workspace is untouched' : 'These workspaces are untouched'}
          </div>
          <ul className="set-impact-list">
            {joined.map((m) => (
              <li key={m.workspace_id}>{m.workspace?.name}</li>
            ))}
          </ul>
          <p className="u-xs u-muted">
            You’ll be removed as a member. The student’s work stays exactly as it is, and the
            feedback you left stays readable — just no longer attributed to you.
          </p>
        </div>
      )}

      <label className="field" style={{ marginTop: 16 }}>
        <span className="field-label">
          Type <strong>delete</strong> to confirm
        </span>
        <input
          className="input"
          value={typed}
          autoComplete="off"
          onChange={(e) => setTyped(e.target.value)}
        />
      </label>

      {error && (
        <div className="field-error" role="alert">
          {error}
        </div>
      )}
    </Dialog>
  )
}

/* ---------------- Data ---------------- */

function DataSection() {
  const { session, profile } = useWorkspace()
  const toast = useToast()
  const [exporting, setExporting] = useState(false)
  const [confirming, setConfirming] = useState(false)

  async function runExport() {
    if (!session) return
    setExporting(true)
    try {
      const payload = await buildAccountExport(session.user.id)
      const stamp = new Date().toISOString().slice(0, 10)
      const slug = (profile?.name ?? 'account').toLowerCase().replace(/[^a-z0-9]+/g, '-')
      downloadJson(`quad-export-${slug}-${stamp}.json`, payload)
      toast('Export downloaded')
    } catch {
      toast('Could not build the export')
    } finally {
      setExporting(false)
    }
  }

  return (
    <>
      <div className="card card-pad set-section">
        <div className="card-title">Export your data</div>
        <p className="u-sm u-muted">
          Downloads everything you can see — your profile and every workspace you belong to,
          including schools, essays and their drafts, tasks, comments and decisions — as a single
          JSON file. Uploaded files are listed by name; download those from Materials.
        </p>
        <div className="u-row">
          <button className="btn btn-secondary" onClick={runExport} disabled={exporting}>
            {exporting ? (
              <>
                <Loader2 className="spin" size={16} aria-hidden /> Gathering…
              </>
            ) : (
              <>
                <Download size={16} aria-hidden /> Download my data
              </>
            )}
          </button>
        </div>
      </div>

      <div className="card card-pad set-section danger-zone">
        <div className="card-title">Delete your account</div>
        <p className="u-sm u-muted">
          Permanently deletes your sign-in and profile. Workspaces you own are deleted with it —
          including every file uploaded to them. Workspaces you were invited into are left alone.
          Download your data first if you want a copy.
        </p>
        <div className="u-row">
          <button className="btn btn-danger" onClick={() => setConfirming(true)}>
            Delete account…
          </button>
        </div>
      </div>

      {confirming && <DeleteDialog onClose={() => setConfirming(false)} />}
    </>
  )
}

/* ---------------- Page ---------------- */

export default function SettingsPage() {
  const { workspace, isOwner } = useWorkspace()
  // Billing when returning from Stripe Checkout (?billing=success|cancel),
  // Workspace when another screen links there (?tab=workspace), else Profile.
  const location = useLocation()
  const [tab, setTab] = useState<Tab>(() => settingsTabFrom(location.search))

  const tabs: Array<{ id: Tab; label: string; icon: typeof User }> = [
    { id: 'profile', label: 'Profile', icon: User },
    { id: 'workspace', label: 'Workspace', icon: Users },
    { id: 'notifications', label: 'Notifications', icon: Bell },
    { id: 'security', label: 'Security', icon: KeyRound },
    { id: 'billing', label: 'Billing', icon: CreditCard },
    { id: 'data', label: 'Your data', icon: Download },
  ]

  return (
    <div className="page">
      <div className="ph">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="ph-sub">
            {isOwner && workspace
              ? 'Your account, your workspace, and what reaches you.'
              : 'Your account, your sign-in, and what reaches you.'}
          </p>
        </div>
      </div>

      <div className="tabs" role="tablist" onFocus={revealFocusedTab}>
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            className="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
          >
            <t.icon size={15} aria-hidden /> {t.label}
          </button>
        ))}
      </div>

      <div className="set-stack">
        {tab === 'profile' && <ProfileSection />}
        {tab === 'workspace' && <WorkspaceSection />}
        {tab === 'notifications' && <NotificationsSection />}
        {tab === 'security' && (
          <>
            <SecuritySection />
            <SessionsSection />
          </>
        )}
        {tab === 'billing' && <BillingSection />}
        {tab === 'data' && <DataSection />}
      </div>
    </div>
  )
}
