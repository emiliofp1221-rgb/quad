import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  BackpackIcon,
  Briefcase,
  Check,
  Copy,
  GraduationCap,
  HeartHandshake,
  Link2,
  Users,
} from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useWorkspace } from '../lib/workspace-context'
import { createInvite, inviteLink, parseInviteToken } from '../lib/invites'
import { counselorInviteLink, createCounselorInvite, listCounselorInvites } from '../lib/billing'
import { QuadMark } from '../components/QuadMark'
import { COUNSELOR_INVITE_NAME, GRADE_COPY, PAGE_TITLES, WORKSPACE_CREATE_FAILED } from '../lib/auth-copy'
import { GRADES, classYearFor, type Grade } from '../lib/school-year'
import { ROLE_LABELS, roleWithArticle } from '../lib/permissions'
import { usePageTitle } from '../lib/usePageTitle'
import { Spinner, useToast } from '../components/ui'
import type { Profile, Role } from '../lib/types'

type RoleHint = NonNullable<Profile['role_hint']>

const ROLE_OPTIONS: Array<{ value: RoleHint; icon: React.ReactNode; label: string; blurb: string }> = [
  { value: 'student', icon: <GraduationCap />, label: 'Student', blurb: 'I’m applying to college' },
  { value: 'parent', icon: <HeartHandshake />, label: 'Parent / guardian', blurb: 'I’m supporting my student' },
  { value: 'counselor', icon: <Briefcase />, label: 'Counselor', blurb: 'I advise students professionally' },
  { value: 'mentor', icon: <BackpackIcon />, label: 'Mentor / other', blurb: 'I’m helping someone apply' },
]

export default function OnboardingPage() {
  const navigate = useNavigate()
  usePageTitle(PAGE_TITLES.onboarding)
  const toast = useToast()
  const {
    session,
    profile,
    refreshProfile,
    memberships,
    membershipsReady,
    refreshMemberships,
    setWsId,
  } = useWorkspace()
  const [step, setStep] = useState(0)
  const [roleHint, setRoleHint] = useState<RoleHint | null>(null)
  const [wsName, setWsName] = useState('')
  // No grade until the student picks one, so grad_year is never saved from a
  // default: any pre-selected year is a senior's year (#87).
  const [grade, setGrade] = useState<Grade | null>(null)
  const [gradeError, setGradeError] = useState(false)
  // Bumped on every press with no grade so the alert is spoken again.
  const [gradeErrorSeq, setGradeErrorSeq] = useState(0)
  const gradeRef = useRef<HTMLSelectElement>(null)
  const gradeErrorId = useId()
  const [busy, setBusy] = useState(false)
  const [createdWsId, setCreatedWsId] = useState<string | null>(null)
  const [links, setLinks] = useState<Array<{ role: Exclude<Role, 'owner'>; url: string }>>([])
  const [pasted, setPasted] = useState('')
  const [pasteError, setPasteError] = useState<string | null>(null)
  // Bumped on every failed paste so the alert's content remounts and a screen
  // reader speaks the same message again (AuthForm's errorSeq pattern).
  const [pasteErrorSeq, setPasteErrorSeq] = useState(0)
  // A counselor's student invite links. `name` is the invite's label (or, for
  // one made in the "Add a student" dialog, its email); only the counselor sees it (#78).
  const [cLinks, setCLinks] = useState<Array<{ id?: string; url: string; name?: string }>>([])
  const [cName, setCName] = useState('')
  const cNameRef = useRef<HTMLInputElement>(null)
  const cNameHintId = useId()
  // Each step swaps the whole card, so the control that had focus disappears.
  // A step the person moved to gets focus on its heading, so a screen reader
  // announces the new step and Tab continues from inside it. Loading the page,
  // including the automatic resume past the role step, leaves focus alone.
  const headingRef = useRef<HTMLHeadingElement>(null)
  const focusHeadingOnStep = useRef(false)

  function goToStep(next: number) {
    focusHeadingOnStep.current = true
    setStep(next)
  }

  useEffect(() => {
    if (!focusHeadingOnStep.current) return
    focusHeadingOnStep.current = false
    headingRef.current?.focus()
  }, [step])

  const userId = session?.user.id
  const firstName = profile?.name.split(' ')[0] ?? 'My'
  const isStudent = roleHint === 'student'
  const isCounselor = roleHint === 'counselor'
  const today = new Date()

  // A student who already owns a workspace (they reloaded "Invite your people",
  // or came back to /onboarding) resumes at the invite step for that workspace.
  // Showing them the role picker again let "Create workspace" make a second one
  // (#59). Only an owned workspace counts: a collaborator in someone else's
  // workspace may still create their own.
  const ownedWsId = memberships.find((m) => m.role === 'owner')?.workspace_id ?? null
  const resumeOwned =
    membershipsReady &&
    ownedWsId !== null &&
    createdWsId === null &&
    step < 2 &&
    (roleHint ?? profile?.role_hint ?? 'student') === 'student'

  useEffect(() => {
    if (!resumeOwned || !ownedWsId) return
    setRoleHint('student')
    setCreatedWsId(ownedWsId)
    setWsId(ownedWsId)
    setStep(2)
  }, [resumeOwned, ownedWsId, setWsId])

  // A counselor (or any adult) with no student yet is bounced back here by the
  // app guard on every visit — resume them at their role's step instead of the
  // role picker. A student who owns a workspace resumes above.
  useEffect(() => {
    if (step === 0 && roleHint === null && profile?.role_hint && profile.role_hint !== 'student') {
      setRoleHint(profile.role_hint)
      setStep(1)
    }
  }, [profile, step, roleHint])

  // Show a counselor the student invites they've already created, so returning
  // here doesn't lose the links they need to send.
  useEffect(() => {
    if (roleHint !== 'counselor') return
    listCounselorInvites()
      .then((invs) =>
        setCLinks(
          invs
            .filter((i) => i.status === 'pending')
            .map((i) => ({
              id: i.id,
              url: counselorInviteLink(i.token),
              name: i.label?.trim() || i.student_email || undefined,
            })),
        ),
      )
      .catch(() => {})
  }, [roleHint])

  async function chooseRole(r: RoleHint) {
    setRoleHint(r)
    if (userId) await supabase.from('profiles').update({ role_hint: r }).eq('id', userId)
    if (r === 'student' && !wsName) setWsName(`${firstName}’s applications`)
    goToStep(1)
  }

  async function makeCounselorInvite(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    // Never an email here: a first name or initials is enough (#78, counsel).
    const name = cName.trim() || undefined
    try {
      const { token } = await createCounselorInvite(undefined, name)
      const url = counselorInviteLink(token)
      setCLinks((l) => [{ url, name }, ...l])
      setCName('')
      await navigator.clipboard.writeText(url).catch(() => {})
      toast('Invite link copied — send it to your student')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not create the invite')
    } finally {
      setBusy(false)
      // Ready for the next student's name (or a retry, which keeps what was typed).
      cNameRef.current?.focus()
    }
  }

  async function createWorkspace() {
    if (!userId || !wsName.trim()) return
    if (grade === null) {
      setGradeError(true)
      setGradeErrorSeq((n) => n + 1)
      gradeRef.current?.focus()
      return
    }
    setBusy(true)
    // Ask the database, not the loaded memberships, whether this account
    // already owns a workspace: the list can be stale (another tab, a failed
    // fetch). If it does, carry on with that one instead of making a second.
    const { data: owned, error: ownedError } = await supabase
      .from('workspace_members')
      .select('workspace_id')
      .eq('user_id', userId)
      .eq('role', 'owner')
      .limit(1)
    if (ownedError) {
      toast(WORKSPACE_CREATE_FAILED)
      setBusy(false)
      return
    }
    const existing = (owned as Array<{ workspace_id: string }> | null)?.[0]?.workspace_id
    if (existing) {
      setCreatedWsId(existing)
      setWsId(existing)
      await refreshMemberships()
      setBusy(false)
      goToStep(2)
      return
    }
    const { data: wsId, error } = await supabase.rpc('create_workspace', {
      ws_name: wsName.trim(),
      ws_grad_year: classYearFor(new Date(), grade),
    })
    if (error || !wsId) {
      toast(WORKSPACE_CREATE_FAILED)
      setBusy(false)
      return
    }
    setCreatedWsId(wsId as string)
    setWsId(wsId as string)
    await refreshMemberships()
    setBusy(false)
    goToStep(2)
  }

  async function makeLink(role: 'supporter' | 'advisor' | 'teacher' | 'viewer') {
    if (!userId || !createdWsId) return
    try {
      const invite = await createInvite({ workspaceId: createdWsId, createdBy: userId, role })
      const url = inviteLink(invite.token)
      setLinks((l) => [...l, { role, url }])
      await navigator.clipboard.writeText(url).catch(() => {})
      toast('Invite link copied to clipboard')
    } catch {
      toast('Could not create the invite')
    }
  }

  /* Leaving onboarding only works if there is a workspace to land in: the app
     guard sends a membership-less account straight back here, so "Skip for now"
     looked broken to every adult who took it — you clicked and got the same
     screen, with no way out and nothing explaining why. An adult with nobody to
     support gets an honest resting step (step 4) instead of that loop. */
  async function finish() {
    if (!userId) return
    setBusy(true)
    await supabase.from('profiles').update({ onboarded: true }).eq('id', userId)
    await refreshProfile()
    await refreshMemberships()
    const { count, error } = await supabase
      .from('workspace_members')
      .select('workspace_id', { count: 'exact', head: true })
      .eq('user_id', userId)
    setBusy(false)
    // On a failed count, fall through to /app rather than stranding someone who
    // does have a workspace — the guard's bounce is the old behaviour, not worse.
    if (!error && !count && !createdWsId) {
      goToStep(4)
      return
    }
    navigate('/app', { replace: true })
  }

  async function signOut() {
    await supabase.auth.signOut()
    navigate('/', { replace: true })
  }

  async function joinByPaste() {
    const token = parseInviteToken(pasted)
    if (!token) {
      setPasteError('That doesn’t look like a Quad invite link.')
      setPasteErrorSeq((n) => n + 1)
      return
    }
    navigate(`/join/${token}`)
  }

  // Until we know whether this account owns a workspace, show no step at all:
  // a quick click on the role picker could otherwise start a second create.
  if (!membershipsReady || resumeOwned) {
    return (
      <div className="flow-page">
        <Spinner />
      </div>
    )
  }

  return (
    <div className="flow-page">
      <span className="flow-brand">
        <QuadMark size={24} />
        Quad
      </span>
      <div className="flow-card rise-in">
        <div className="flow-steps" aria-hidden>
          <span className={step >= 0 ? 'on' : ''} />
          <span className={step >= 1 ? 'on' : ''} />
          <span className={step >= 2 ? 'on' : ''} />
        </div>

        {step === 0 && (
          <>
            <h1 ref={headingRef} tabIndex={-1}>Welcome to Quad</h1>
            <p className="flow-sub">Tell us who you are so we can set things up right.</p>
            <div className="role-grid">
              {ROLE_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  className="role-option"
                  aria-pressed={roleHint === o.value}
                  onClick={() => chooseRole(o.value)}
                >
                  {o.icon}
                  <strong>{o.label}</strong>
                  <small>{o.blurb}</small>
                </button>
              ))}
            </div>
          </>
        )}

        {step === 1 && isStudent && (
          <>
            <h1 ref={headingRef} tabIndex={-1}>Name your workspace</h1>
            <p className="flow-sub">
              Your workspace holds everything — schools, deadlines, essays — and you decide
              who else can see it.
            </p>
            <div className="u-stack">
              <label className="field">
                <span className="field-label">Workspace name</span>
                <input
                  className="input"
                  value={wsName}
                  onChange={(e) => setWsName(e.target.value)}
                  placeholder="Jordan’s applications"
                />
              </label>
              <label className="field">
                <span className="field-label">{GRADE_COPY.label}</span>
                <select
                  ref={gradeRef}
                  className="select"
                  value={grade ?? ''}
                  aria-invalid={gradeError || undefined}
                  aria-describedby={gradeError ? gradeErrorId : undefined}
                  onChange={(e) => {
                    setGrade(Number(e.target.value) as Grade)
                    setGradeError(false)
                  }}
                >
                  <option value="" disabled>
                    {GRADE_COPY.placeholder}
                  </option>
                  {GRADES.map((g) => (
                    <option key={g} value={g}>
                      {GRADE_COPY.option(g, classYearFor(today, g))}
                    </option>
                  ))}
                </select>
                {/* Always present so it is announced; re-keyed per press (AuthPage's age error). */}
                <span
                  id={gradeErrorId}
                  role="alert"
                  className={gradeError ? 'field-error' : 'visually-hidden'}
                >
                  {gradeError && <span key={gradeErrorSeq}>{GRADE_COPY.error}</span>}
                </span>
              </label>
              <button
                className="btn btn-primary btn-lg"
                onClick={createWorkspace}
                disabled={busy || !wsName.trim()}
              >
                {busy ? 'Creating…' : 'Create workspace'}
              </button>
            </div>
          </>
        )}

        {step === 1 && isCounselor && (
          <>
            <h1 ref={headingRef} tabIndex={-1}>Bring a student onto Quad</h1>
            <p className="flow-sub">
              Send a student their own invite link. They create an account, get their own
              workspace with <strong>Quad Plus</strong> on you, and show up on your
              dashboard. Counselors are free at least through the 2026–27 application season.
            </p>
            <div className="u-stack">
              <form className="u-stack" onSubmit={makeCounselorInvite}>
                <label className="field">
                  <span className="field-label">{COUNSELOR_INVITE_NAME.label}</span>
                  <input
                    ref={cNameRef}
                    className="input"
                    value={cName}
                    maxLength={80}
                    autoComplete="off"
                    aria-describedby={cNameHintId}
                    onChange={(e) => setCName(e.target.value)}
                  />
                  <span className="field-hint" id={cNameHintId}>
                    {COUNSELOR_INVITE_NAME.hint}
                  </span>
                </label>
                <button type="submit" className="btn btn-primary btn-lg" disabled={busy}>
                  <Briefcase /> {cLinks.length ? 'Create another invite link' : 'Create a student invite link'}
                </button>
              </form>
              {cLinks.map((l, i) => (
                <div className="invite-link-row" key={l.id ?? `${i}-${l.url}`}>
                  {l.name ? (
                    <span className="chip chip-neutral invite-link-name" title={l.name}>
                      {l.name}
                    </span>
                  ) : (
                    <span className="chip chip-neutral">{COUNSELOR_INVITE_NAME.fallback}</span>
                  )}
                  <code>{l.url}</code>
                  <button
                    type="button"
                    className="btn-icon"
                    aria-label={
                      l.name ? COUNSELOR_INVITE_NAME.copyLinkFor(l.name) : COUNSELOR_INVITE_NAME.copyLink
                    }
                    onClick={() => {
                      navigator.clipboard.writeText(l.url)
                      toast('Copied')
                    }}
                  >
                    <Copy />
                  </button>
                </div>
              ))}
              {cLinks.length > 0 && (
                <p className="u-sm u-muted">
                  Send a link to each student. As they accept, they’ll appear on your
                  dashboard — open Quad any time to check.
                </p>
              )}
              <button className="btn btn-secondary btn-lg" onClick={finish} disabled={busy}>
                <Check /> {cLinks.length ? 'Done for now' : 'Skip for now'}
              </button>
              <p className="u-sm u-muted">
                A student invited <em>you</em> to their workspace instead?{' '}
                <button
                  type="button" className="inline-link"
                  onClick={() => goToStep(3)}
                >
                  Paste their link
                </button>
                .
              </p>
            </div>
          </>
        )}

        {((step === 1 && !isStudent && !isCounselor) || step === 3) && (
          <>
            <h1 ref={headingRef} tabIndex={-1}>Join your student</h1>
            <p className="flow-sub">
              Quad workspaces belong to students. Paste the invite link your student sent
              you and you’ll land right in their workspace.
            </p>
            <div className="u-stack">
              <label className="field">
                <span className="field-label">Invite link</span>
                <input
                  className="input"
                  value={pasted}
                  onChange={(e) => {
                    setPasted(e.target.value)
                    setPasteError(null)
                  }}
                  placeholder="https://…/join/abc123"
                  aria-invalid={pasteError ? 'true' : undefined}
                  aria-describedby={pasteError ? 'paste-error' : undefined}
                />
                {pasteError && (
                  <span id="paste-error" role="alert" className="field-error">
                    <span key={pasteErrorSeq}>{pasteError}</span>
                  </span>
                )}
              </label>
              <button className="btn btn-primary btn-lg" onClick={joinByPaste} disabled={!pasted.trim()}>
                <Link2 /> Use invite link
              </button>
              <p className="u-sm u-muted">
                No link yet? Ask your student to open <strong>People → Invite</strong> in
                their workspace. You can also{' '}
                <button
                  type="button" className="inline-link"
                  onClick={finish}
                  disabled={busy}
                >
                  skip for now
                </button>
                {isCounselor && (
                  <>
                    {' '}or{' '}
                    <button
                      type="button" className="inline-link"
                      onClick={() => goToStep(1)}
                    >
                      go back to inviting a student
                    </button>
                  </>
                )}
                .
              </p>
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <h1 ref={headingRef} tabIndex={-1}>Invite your people</h1>
            <p className="flow-sub">
              Quad is better together — a parent for the money questions, a counselor for
              the essays. Each link is single-use and sets that person’s role.
            </p>
            <div className="u-stack">
              <div className="u-row" style={{ flexWrap: 'wrap' }}>
                <button className="btn btn-secondary" onClick={() => makeLink('supporter')}>
                  <HeartHandshake /> Invite {roleWithArticle('supporter').toLowerCase()}
                </button>
                <button className="btn btn-secondary" onClick={() => makeLink('advisor')}>
                  <Briefcase /> Invite {roleWithArticle('advisor').toLowerCase()}
                </button>
                <button className="btn btn-secondary" onClick={() => makeLink('teacher')}>
                  <GraduationCap /> Invite someone else
                </button>
                <button className="btn btn-secondary" onClick={() => makeLink('viewer')}>
                  <Users /> Invite {roleWithArticle('viewer').toLowerCase()}
                </button>
              </div>
              {links.map((l, i) => (
                <div className="invite-link-row" key={i}>
                  <span className="chip chip-neutral">{ROLE_LABELS[l.role]}</span>
                  <code>{l.url}</code>
                  <button
                    className="btn-icon"
                    aria-label="Copy link"
                    onClick={() => {
                      navigator.clipboard.writeText(l.url)
                      toast('Copied')
                    }}
                  >
                    <Copy />
                  </button>
                </div>
              ))}
              <button className="btn btn-primary btn-lg" onClick={finish} disabled={busy}>
                <Check /> {links.length > 0 ? 'Done — open my workspace' : 'Skip for now'}
              </button>
            </div>
          </>
        )}

        {step === 4 && (
          <>
            <h1 ref={headingRef} tabIndex={-1}>Nothing to open yet</h1>
            <p className="flow-sub">
              Your account is saved. Quad workspaces belong to students, so{' '}
              {isCounselor
                ? 'your dashboard fills in as the students you invited accept their links.'
                : 'you’ll land in your student’s workspace as soon as they send you an invite link.'}
            </p>
            <div className="u-stack">
              <button
                className="btn btn-primary btn-lg"
                onClick={() => {
                  setPasteError(null)
                  goToStep(3)
                }}
              >
                <Link2 /> I have an invite link
              </button>
              {isCounselor && (
                <button className="btn btn-secondary btn-lg" onClick={() => goToStep(1)}>
                  <Briefcase /> Invite another student
                </button>
              )}
              <p className="u-sm u-muted">
                Signed in as <strong>{session?.user.email}</strong> — signing back in later
                brings you straight here.{' '}
                <button type="button" className="inline-link" onClick={signOut}>
                  Sign out
                </button>
                .
              </p>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
