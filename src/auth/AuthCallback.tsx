import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { Spinner } from '../components/ui'
import { safeNextPath } from '../lib/utils'
import { confirmAgePath } from './ageGate'

/**
 * OAuth landing pad. Both auth clients have detectSessionInUrl off (the guest
 * surface owns its own hash parsing), so Google redirects land here and the
 * tokens are handed to the main client explicitly before continuing to `next`.
 */
export default function AuthCallback() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [failed, setFailed] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const query = new URLSearchParams(window.location.search)
      const code = query.get('code')
      const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
      const access_token = hash.get('access_token')
      const providerError =
        query.get('error_description') ?? query.get('error') ??
        hash.get('error_description') ?? hash.get('error')
      const goNext = () => navigate(safeNextPath(params.get('next')), { replace: true })

      // PKCE code flow: exchange the ?code= for a session. The code_verifier
      // lives in THIS browser's storage, so a code minted for/by an attacker
      // can't be redeemed here — no session fixation.
      if (code) {
        const { error } = await supabase.auth.exchangeCodeForSession(code)
        window.history.replaceState(null, '', window.location.pathname)
        if (cancelled) return
        if (error) return setFailed(error.message)
        // Google never sends the 13+ answer, so ask before anything else
        // (#13). A failed read counts as unconfirmed: never let through on an
        // error. The step itself sends confirmed accounts straight on.
        const { data: confirmed, error: ageError } = await supabase.rpc('age_confirmed')
        if (cancelled) return
        if (ageError || confirmed !== true) {
          navigate(confirmAgePath(safeNextPath(params.get('next'))), { replace: true })
        } else {
          goNext()
        }
        return
      }

      // No #access_token= fallback, deliberately. Adopting tokens from the
      // fragment is session fixation: an attacker mints a session on their own
      // throwaway account and sends `/auth/callback#access_token=<theirs>`, and
      // everything the victim then writes — essays, GPA, test scores, uploads —
      // lands in the attacker's workspace. Only the PKCE branch above can
      // establish a session, because the code_verifier is in this browser.
      window.history.replaceState(null, '', window.location.pathname + window.location.search)
      if (!cancelled) {
        setFailed(
          access_token
            ? 'That sign-in link is no longer supported. Please sign in again.'
            : (providerError ?? 'The sign-in redirect was missing its tokens.'),
        )
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (failed) {
    return (
      <div className="page" style={{ display: 'grid', placeItems: 'center', minHeight: '100vh' }}>
        <div className="card card-pad" style={{ maxWidth: 380 }}>
          <p className="u-sm">Google sign-in didn’t complete: {failed}</p>
          <Link className="btn btn-secondary" to="/login" style={{ marginTop: 12 }}>
            Back to sign in
          </Link>
        </div>
      </div>
    )
  }

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}>
      <Spinner label="Signing you in…" />
    </div>
  )
}
