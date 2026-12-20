import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useWorkspace } from '../lib/workspace-context'
import { useAgeGate } from './ageGate'
import { acceptCounselorInvite } from '../lib/billing'
import { AuthForm } from './AuthPage'
import { QuadMark } from '../components/QuadMark'
import { Spinner } from '../components/ui'
import { RoleDisclosure } from '../components/RoleDisclosure'
import { CLASS_YEAR_PATH } from './class-year-gate'

interface CInviteInfo {
  valid: boolean
  reason?: string
  counselor_name?: string
}

/* TWO VOCABULARIES — see JoinPage for the same defect. The preview RPC returns
   {not_found, revoked, expired, used}; accept_counselor_invite RAISES
   {not_authenticated, invite_not_found, invite_invalid,
   cannot_accept_own_invite, not_your_workspace}. No key intersected, so the
   fallback "It may have expired" was the only message that ever rendered — a
   counselor hit it forty seconds after minting a link he was about to email to
   180 families, and quit there. */
const PREVIEW_REASONS: Record<string, string> = {
  not_found: 'This invite link doesn’t exist. Double-check the link you were sent.',
  revoked: 'This invite was revoked by the counselor.',
  expired: 'This invite has expired. Ask your counselor for a fresh link.',
  used: 'This invite has already been used. Ask your counselor for a fresh link.',
}

const ACCEPT_REASONS: Record<string, string> = {
  not_authenticated: 'You need to be signed in to join. Sign in or create an account above.',
  invite_not_found: 'This invite link doesn’t exist. Double-check the link you were sent.',
  invite_invalid:
    'This invite is no longer usable — it was revoked, it expired, or it has already been used. Ask your counselor for a fresh link.',
  // The one nobody had copy for, and the one the counselor who was testing
  // their own link hit first.
  cannot_accept_own_invite:
    'This is your own invite link — send it to a student and they can open it. To see what they’ll see, open it signed out or in a private window.',
  not_your_workspace:
    'That workspace isn’t yours, so this invite can’t be applied to it. Open the link again without picking a workspace.',
}

/* A counselor-originated invite: the counselor brings a student onto Quad and
   onto their plan (the student's workspace gets Quad Plus, covered by the
   counselor). Mirrors JoinPage, but there's no existing workspace to join —
   accept_counselor_invite resolves or CREATES the student's own workspace. */
export default function CounselorJoinPage() {
  const { token } = useParams<{ token: string }>()
  const navigate = useNavigate()
  const { authReady, session, setWsId, refreshMemberships, refreshProfile, refreshEntitlement } = useWorkspace()
  const [info, setInfo] = useState<CInviteInfo | null>(null)
  const [mode, setMode] = useState<'signup' | 'login'>('signup')
  const [error, setError] = useState<string | null>(null)
  const [accepting, setAccepting] = useState(false)
  // Whether the visitor was already signed in when they landed (vs. signing up
  // right here), so we only AUTO-accept the fresh-signup case.
  const arrivedSignedIn = useRef<boolean | null>(null)
  const autoTried = useRef(false)
  // A signed-in account must have confirmed it is 13+ before it can accept,
  // by click or automatically (#13).
  const ageGate = useAgeGate()
  const ageBlocked = ageGate !== null

  useEffect(() => {
    if (!token) return
    supabase
      .rpc('get_counselor_invite_info', { invite_token: token })
      .then(({ data, error }) => {
        if (error) setInfo({ valid: false, reason: 'not_found' })
        else setInfo(data as CInviteInfo)
      })
  }, [token])

  useEffect(() => {
    if (authReady && arrivedSignedIn.current === null) arrivedSignedIn.current = !!session
  }, [authReady, session])

  /* A brand-new student signs up in the embedded form; once their session lands,
     finish the join for them so it's one smooth step, not "sign up, then click".

     `arrivedSignedIn === false` alone does NOT mean "brand-new account" — it
     means "the page loaded signed out", which is equally true of an EXISTING
     student who signs in right here. That case auto-accepted too, attaching the
     inviter as an `advisor` on the student's real workspace — their essays,
     GPA, test scores, documents and chat — with no confirmation click and no
     notification. Accepting an invite is a grant over a minor's data, so the
     only thing that may skip the click is the case where there was nothing to
     grant a moment ago. `mode` is what actually distinguishes the two. */
  useEffect(() => {
    if (
      authReady && session && info?.valid && !ageBlocked &&
      arrivedSignedIn.current === false && mode === 'signup' && !autoTried.current
    ) {
      autoTried.current = true
      accept()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, session, info, mode, ageBlocked])

  async function accept() {
    if (!token || ageGate) return
    setAccepting(true)
    setError(null)
    try {
      const wsId = await acceptCounselorInvite(token)
      // The student now owns a workspace, so skip the rest of student onboarding.
      // But a workspace made by the invite has no class year, and self-signup's
      // grade question was never asked (#170). Ask the database, not the loaded
      // memberships, which are stale inside this closure. A year already set is
      // never asked about again, so it is never overwritten.
      const { data: ws } = await supabase.from('workspaces').select('grad_year').eq('id', wsId).maybeSingle()
      const needsYear = !ws || (ws as { grad_year: number | null }).grad_year == null
      // onboarded stays false until the year is saved: the /app guard reads it,
      // so a reload, Back or a later sign-in returns to the question.
      await supabase.from('profiles').update({ onboarded: !needsYear }).eq('id', session!.user.id)
      await refreshProfile()
      await refreshMemberships()
      setWsId(wsId)
      await refreshEntitlement()
      navigate(needsYear ? CLASS_YEAR_PATH : '/app', { replace: true })
    } catch (e) {
      const msg = e instanceof Error ? e.message : ''
      setError(
        ACCEPT_REASONS[msg] ??
          'Could not accept this invite. Ask your counselor for a fresh link.',
      )
      setAccepting(false)
    }
  }

  if (ageGate) return ageGate

  return (
    <div className="flow-page">
      <Link to="/" className="flow-brand">
        <QuadMark size={24} />
        Quad
      </Link>
      <div className="flow-card rise-in">
        {!info || !authReady ? (
          <Spinner label="Checking your invite…" />
        ) : !info.valid ? (
          <>
            <h1>This link won’t work</h1>
            <p className="flow-sub">{PREVIEW_REASONS[info.reason ?? ''] ?? 'Invalid invite link.'}</p>
            <Link className="btn btn-secondary" to="/">
              Back to Quad
            </Link>
          </>
        ) : (
          <>
            <h1>Start your application with {info.counselor_name}</h1>
            <p className="flow-sub">
              <strong>{info.counselor_name}</strong> invited you to Quad as your counselor. When you
              join, they'll help track your schools, essays and deadlines — and your workspace gets{' '}
              <strong>Quad Plus</strong>, on them.
            </p>
            <RoleDisclosure role="advisor" subject="Your counselor" />
            {error && (
              <div className="auth-error" style={{ marginBottom: 14 }}>
                {error}
              </div>
            )}
            {session ? (
              <button className="btn btn-primary btn-lg" onClick={accept} disabled={accepting}>
                {accepting ? 'Setting up…' : 'Accept & start'}
              </button>
            ) : (
              <>
                <AuthForm mode={mode} onDone={() => { /* session change re-renders */ }} />
                <p className="auth-switch">
                  {mode === 'signup' ? (
                    <>
                      Already have an account?{' '}
                      <button className="u-strong" style={{ color: 'var(--moss)' }} onClick={() => setMode('login')}>
                        Sign in
                      </button>
                    </>
                  ) : (
                    <>
                      New here?{' '}
                      <button className="u-strong" style={{ color: 'var(--moss)' }} onClick={() => setMode('signup')}>
                        Create an account
                      </button>
                    </>
                  )}
                </p>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
