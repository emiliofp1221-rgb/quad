import { useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { AlertTriangle } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useWorkspace } from '../lib/workspace-context'
import { deleteAccount, deletionImpact, FileSweepError } from '../lib/account'
import { safeNextPath } from '../lib/utils'
import { AGE_COPY } from '../lib/age-copy'
import { QuadMark } from '../components/QuadMark'
import { Spinner } from '../components/ui'

/**
 * The one-time 13+ question (#13). Google sign-in never records an age
 * confirmation, so every signed-in account whose answer isn't on record is
 * sent here (by AuthCallback, RequireAgeConfirmed and the join pages) before it
 * can reach anything else.
 *
 * Not wrapped in RequireAuth: after "No" the account is deleted and signed out,
 * and this page still has to say why.
 */
export default function AgeConfirmPage() {
  const { authReady, session, ageStatus, refreshAgeStatus, memberships, membershipsReady, membershipsFailed } =
    useWorkspace()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const next = safeNextPath(params.get('next'))
  const [removed, setRemoved] = useState(false)
  const [busy, setBusy] = useState<'yes' | 'no' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)

  const userId = session?.user.id ?? ''
  const { owned } = useMemo(() => deletionImpact(memberships, userId), [memberships, userId])

  const ready = authReady && !!session && ageStatus !== 'loading' && membershipsReady
  const view: 'removed' | 'question' | null = removed ? 'removed' : ready && ageStatus === 'unconfirmed' ? 'question' : null

  useEffect(() => {
    if (!view) return
    const prev = document.title
    document.title = AGE_COPY.pageTitle
    return () => {
      document.title = prev
    }
  }, [view])

  // Focus the heading whenever a state appears, so a screen reader starts at
  // the question (or at why the account went).
  useEffect(() => {
    if (view) headingRef.current?.focus()
  }, [view])

  async function answerYes() {
    if (busy) return
    setError(null)
    setBusy('yes')
    const { error: rpcError } = await supabase.rpc('confirm_age')
    if (rpcError) {
      setError(AGE_COPY.yesFailed)
      setBusy(null)
      return
    }
    await refreshAgeStatus()
    navigate(next, { replace: true })
  }

  async function answerNo() {
    if (busy || membershipsFailed) return
    setError(null)
    setBusy('no')
    try {
      // Owned workspaces' files are swept first, as in Settings; the account
      // stays signed in on any failure.
      await deleteAccount(owned.map((m) => m.workspace_id))
    } catch (e) {
      setError(e instanceof FileSweepError ? e.message : AGE_COPY.noFailed)
      setBusy(null)
      return
    }
    // The removed state goes up BEFORE sign-out, so the signed-out redirect to
    // /login can't win the render (the race at SettingsPage's delete).
    setRemoved(true)
    // Local scope: the server session died with the account; only this
    // browser's copy is left to clear.
    await supabase.auth.signOut({ scope: 'local' })
  }

  if (view === 'removed') {
    return (
      <div className="flow-page">
        <span className="flow-brand">
          <QuadMark size={24} />
          Quad
        </span>
        <div className="flow-card rise-in">
          <h1 ref={headingRef} tabIndex={-1}>
            {AGE_COPY.removedHeading}
          </h1>
          <p className="flow-sub">{AGE_COPY.removedSub}</p>
          {/* A hard navigation: tears down realtime channels and workspace state. */}
          <a href="/" className="btn btn-secondary btn-lg">
            {AGE_COPY.removedHome}
          </a>
        </div>
      </div>
    )
  }

  if (authReady && !session) return <Navigate to="/login" replace />
  if (ready && ageStatus === 'confirmed') return <Navigate to={next} replace />
  if (view !== 'question') {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}>
        <Spinner />
      </div>
    )
  }

  const shownError = error ?? (membershipsFailed ? AGE_COPY.membershipsFailed : null)

  return (
    <div className="flow-page">
      <span className="flow-brand">
        <QuadMark size={24} />
        Quad
      </span>
      <div className="flow-card rise-in">
        <h1 ref={headingRef} tabIndex={-1}>
          {AGE_COPY.heading}
        </h1>
        <p className="flow-sub">{AGE_COPY.sub}</p>

        {shownError && (
          <div className="auth-error" role="alert">
            {shownError}
          </div>
        )}

        {/* Both secondary on purpose: an age screen must be neutral. Busy uses
            aria-disabled, not disabled, so focus stays on the pressed button (#26). */}
        <div className="age-choices">
          <button
            type="button"
            className="btn btn-secondary btn-lg"
            aria-disabled={busy ? true : undefined}
            onClick={answerYes}
          >
            {busy === 'yes' ? AGE_COPY.busy : AGE_COPY.yes}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-lg"
            // Disabled only when we can't say what "No" would delete.
            disabled={membershipsFailed}
            aria-disabled={busy ? true : undefined}
            onClick={answerNo}
          >
            {busy === 'no' ? AGE_COPY.busy : AGE_COPY.no}
          </button>
        </div>

        {owned.length === 0 ? (
          membershipsFailed ? null : (
            <p className="u-sm u-muted" style={{ marginTop: 16 }}>
              {AGE_COPY.noImpactPlain}
            </p>
          )
        ) : (
          <div className="set-impact set-impact-danger" style={{ marginTop: 16 }}>
            <div className="set-impact-head">
              <AlertTriangle size={16} aria-hidden />
              {owned.length === 1 ? AGE_COPY.impactHeadOne : AGE_COPY.impactHeadMany}
            </div>
            <ul className="set-impact-list">
              {owned.map((m) => (
                <li key={m.workspace_id}>{m.workspace?.name}</li>
              ))}
            </ul>
            <p className="u-xs u-muted">{AGE_COPY.impactBody(owned.length)}</p>
          </div>
        )}

        <p className="u-sm u-muted age-signed-in">
          {AGE_COPY.signedInAs} <strong>{session?.user.email}</strong>.
        </p>
      </div>
    </div>
  )
}
