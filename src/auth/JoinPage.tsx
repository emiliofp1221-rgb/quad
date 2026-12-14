import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useWorkspace } from '../lib/workspace-context'
import { useAgeGate } from './ageGate'
import { roleWithArticle } from '../lib/permissions'
import { AuthForm } from './AuthPage'
import { QuadMark } from '../components/QuadMark'
import { Spinner } from '../components/ui'
import { RoleDisclosure } from '../components/RoleDisclosure'
import type { Role } from '../lib/types'

interface InviteInfo {
  valid: boolean
  reason?: string
  workspace_name?: string
  inviter_name?: string
  role?: Role
}

/* TWO VOCABULARIES, AND THEY ARE NOT THE SAME ONE.

   `get_invite_info` returns a `reason` from {not_found, revoked, expired,
   used}. `accept_invite` RAISES from {not_authenticated, invite_not_found,
   invite_invalid}. One map was used for both, so no accept-path key ever
   matched and the fallback — "It may have expired" — was the only thing anyone
   ever saw, whatever had actually happened. */
const PREVIEW_REASONS: Record<string, string> = {
  not_found: 'This invite link doesn’t exist. Double-check the link you were sent.',
  revoked: 'This invite was revoked by the workspace owner.',
  expired: 'This invite has expired. Ask for a fresh link.',
  used: 'This invite has already been used. Ask for a fresh link.',
}

const ACCEPT_REASONS: Record<string, string> = {
  not_authenticated: 'You need to be signed in to join. Sign in above and try again.',
  invite_not_found: 'This invite link doesn’t exist. Double-check the link you were sent.',
  // The RPC folds revoked / expired / fully-used into one raise, so the copy
  // has to cover all three honestly rather than guess at which.
  invite_invalid:
    'This invite is no longer usable — it was revoked, it expired, or it has already been used. Ask for a fresh link.',
}

export default function JoinPage() {
  const { token } = useParams<{ token: string }>()
  const navigate = useNavigate()
  const { authReady, session, setWsId, refreshMemberships, refreshProfile } = useWorkspace()
  const [info, setInfo] = useState<InviteInfo | null>(null)
  const [mode, setMode] = useState<'signup' | 'login'>('signup')
  const [error, setError] = useState<string | null>(null)
  const [accepting, setAccepting] = useState(false)
  // A signed-in account must have confirmed it is 13+ before it can accept (#13).
  const ageGate = useAgeGate()

  useEffect(() => {
    if (!token) return
    supabase
      .rpc('get_invite_info', { invite_token: token })
      .then(({ data, error }) => {
        if (error) setInfo({ valid: false, reason: 'not_found' })
        else setInfo(data as InviteInfo)
      })
  }, [token])

  async function accept() {
    if (!token || ageGate) return
    setAccepting(true)
    setError(null)
    const { data, error } = await supabase.rpc('accept_invite', { invite_token: token })
    if (error) {
      setError(
        ACCEPT_REASONS[error.message] ??
          'Could not accept this invite. Ask whoever sent it for a fresh link.',
      )
      setAccepting(false)
      return
    }
    // Collaborators skip the student onboarding flow.
    await supabase.from('profiles').update({ onboarded: true }).eq('id', session!.user.id)
    await refreshProfile()
    await refreshMemberships()
    setWsId(data as string)
    navigate('/app', { replace: true })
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
            <h1>Join {info.workspace_name}</h1>
            <p className="flow-sub">
              <strong>{info.inviter_name}</strong> invited you to join their college
              application workspace as{' '}
              <strong>{roleWithArticle(info.role ?? 'viewer')}</strong>.
            </p>
            <RoleDisclosure role={info.role ?? 'viewer'} />
            {error && (
              <div className="auth-error" style={{ marginBottom: 14 }}>
                {error}
              </div>
            )}
            {session ? (
              <button className="btn btn-primary btn-lg" onClick={accept} disabled={accepting}>
                {accepting ? 'Joining…' : 'Accept invite'}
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
