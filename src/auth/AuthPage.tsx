import { useId, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { QuadMark } from '../components/QuadMark'
import { safeNextPath } from '../lib/utils'
import { AUTH_MESSAGES, friendlyAuthError } from './authErrors'
import { SIGNUP_LEGAL } from '../lib/legal-copy'
import { PAGE_TITLES, PASSWORD_HINT } from '../lib/auth-copy'
import { usePageTitle } from '../lib/usePageTitle'

/** One sentence for both sign-up paths, so they can't drift apart. */
const AGE_ERROR = AUTH_MESSAGES.ageRequired

/** Google's four-color G, inline so no external asset is needed. */
export function GoogleG({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden>
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.7 1.22 9.2 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  )
}

export function AuthForm({
  mode,
  onDone,
  next,
}: {
  mode: 'login' | 'signup'
  onDone: () => void
  /** Where Google sign-in should land afterwards; defaults to the current page. */
  next?: string
}) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [ageOk, setAgeOk] = useState(false)
  const [error, setErrorText] = useState<string | null>(null)
  // Bumped on every error so the alert's text node is replaced and a screen
  // reader announces it again, even when the same message repeats.
  const [errorSeq, setErrorSeq] = useState(0)
  const [busy, setBusy] = useState(false)
  const errorId = useId()
  const pwId = useId()
  const pwHintId = useId()
  const ageErrorId = useId()
  const ageRef = useRef<HTMLInputElement>(null)
  // The age message sits under its box, never in the top banner (#51): at 200%
  // zoom, focusing the box scrolls the banner off screen.
  const ageError = error === AGE_ERROR
  const bannerError = error && !ageError ? error : null

  function setError(msg: string | null) {
    setErrorText(msg)
    if (msg) setErrorSeq((n) => n + 1)
  }

  async function googleSignIn() {
    // The 13+ age gate applies to Google signups too — the OAuth button doesn't
    // pass through the form submit, so enforce the attestation here.
    // The button stays enabled so it can explain itself: set the error first, so
    // the alert holds it when focus lands on the box that fixes it.
    if (mode === 'signup' && !ageOk) {
      setError(AGE_ERROR)
      ageRef.current?.focus()
      return
    }
    setError(null)
    setBusy(true)
    const dest = next ?? window.location.pathname + window.location.search
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(dest)}`,
      },
    })
    if (error) {
      setError(friendlyAuthError(error))
      setBusy(false)
    }
    // On success the browser navigates away to Google.
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      if (mode === 'signup') {
        // COPPA age gate: Quad is 13+. We record the attestation (and when it was
        // made) on the user so there's an auditable trail that consent was taken.
        if (!ageOk) {
          setError(AGE_ERROR)
          setBusy(false)
          ageRef.current?.focus()
          return
        }
        const { error } = await supabase.auth.signUp({
          email,
          password,
          options: {
            data: { name: name.trim(), age_attested: true, age_attested_at: new Date().toISOString() },
          },
        })
        if (error) throw error
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email, password })
        if (error) throw error
      }
      onDone()
    } catch (err) {
      // Never show the raw message: it's backend or browser wording, not Quad's.
      setError(friendlyAuthError(err))
      setBusy(false)
    }
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      {/* Always present, so assistive tech is already watching it when an error lands.
          Visually hidden (and empty) while there is no error. */}
      <div id={errorId} role="alert" className={bannerError ? 'auth-error' : 'visually-hidden'}>
        {bannerError && <span key={errorSeq}>{bannerError}</span>}
      </div>
      {mode === 'signup' && (
        <label className="field">
          <span className="field-label">Your name</span>
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Jordan Rivera"
            required
            autoComplete="name"
          />
        </label>
      )}
      <label className="field">
        <span className="field-label">Email</span>
        <input
          className="input"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          required
          autoComplete="email"
          aria-describedby={bannerError ? errorId : undefined}
        />
      </label>
      {mode === 'signup' ? (
        // Not a wrapping <label>: the hint would become part of the field's name.
        <div className="field">
          <label className="field-label" htmlFor={pwId}>
            Password
          </label>
          <input
            id={pwId}
            className="input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={8}
            autoComplete="new-password"
            aria-describedby={bannerError ? `${errorId} ${pwHintId}` : pwHintId}
          />
          <span className="field-hint" id={pwHintId}>
            {PASSWORD_HINT}
          </span>
        </div>
      ) : (
        <label className="field">
          <span className="field-label">Password</span>
          <input
            className="input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoComplete="current-password"
            aria-describedby={bannerError ? errorId : undefined}
          />
        </label>
      )}
      {mode === 'signup' && (
        <div className="field">
          <label className="field-check">
            <input
              ref={ageRef}
              type="checkbox"
              checked={ageOk}
              onChange={(e) => {
                setAgeOk(e.target.checked)
                // Ticking answers the age error, and only that one.
                if (e.target.checked && ageError) setError(null)
              }}
              required
              aria-invalid={ageError || undefined}
              aria-describedby={ageError ? ageErrorId : undefined}
            />
            <span>I’m 13 years or older.</span>
          </label>
          {/* The only live region that holds the age message, always present so it is
              announced; re-keyed by errorSeq so a repeat press is announced again. */}
          <p id={ageErrorId} role="alert" className={ageError ? 'field-error' : 'visually-hidden'}>
            {ageError && <span key={errorSeq}>{AGE_ERROR}</span>}
          </p>
        </div>
      )}
      {mode === 'signup' && (
        // A sibling of the 13+ label, never inside it, so following a link can't
        // toggle the box. New tab, so the typed name, email and password survive.
        <p className="u-xs u-muted">
          {SIGNUP_LEGAL.before}
          <a href="/terms" target="_blank" rel="noopener noreferrer" className="inline-link">
            {SIGNUP_LEGAL.terms}
            <span className="visually-hidden">{SIGNUP_LEGAL.newTab}</span>
          </a>
          {SIGNUP_LEGAL.middle}
          <a href="/privacy" target="_blank" rel="noopener noreferrer" className="inline-link">
            {SIGNUP_LEGAL.privacy}
            <span className="visually-hidden">{SIGNUP_LEGAL.newTab}</span>
          </a>
          {SIGNUP_LEGAL.after}
        </p>
      )}
      <button className="btn btn-primary btn-lg" type="submit" disabled={busy}>
        {busy ? 'One moment…' : mode === 'signup' ? 'Create account' : 'Sign in'}
      </button>
      <div className="auth-or" role="separator">
        or
      </div>
      <button
        type="button"
        className="btn btn-secondary btn-lg"
        onClick={googleSignIn}
        disabled={busy}
      >
        <GoogleG /> Continue with Google
      </button>
    </form>
  )
}

export default function AuthPage({ mode }: { mode: 'login' | 'signup' }) {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  // Only same-origin relative paths — a `?next=` pointing off-site is a phishing redirect.
  const next = safeNextPath(params.get('next'))
  usePageTitle(mode === 'signup' ? PAGE_TITLES.signup : PAGE_TITLES.login)

  return (
    <div className="auth-layout">
      <aside className="auth-brand">
        <Link to="/" className="auth-brand-word" style={{ color: 'inherit' }}>
          <QuadMark size={26} />
          Quad
        </Link>
        <h2 className="display">
          The college application, done&nbsp;together.
        </h2>
        <p className="auth-brand-foot">
          One shared workspace for your school list, deadlines, and essays — with the
          people helping you get there.
        </p>
        <svg className="auth-lawn" viewBox="0 0 600 200" aria-hidden preserveAspectRatio="none">
          <path d="M0 120 Q150 60 300 110 T600 90 V200 H0 Z" fill="#37604a" />
          <path d="M0 160 Q200 110 400 150 T600 140 V200 H0 Z" fill="#41725a" />
        </svg>
      </aside>
      <main className="auth-panel">
        <div className="auth-card rise-in">
          {/* Shown only ≤860px, where the side panel (and its brand link) is hidden. */}
          <Link to="/" className="flow-brand auth-mobile-brand">
            <QuadMark size={24} />
            Quad
          </Link>
          <h1>{mode === 'signup' ? 'Create your account' : 'Welcome back'}</h1>
          <p className="u-muted">
            {mode === 'signup'
              ? 'Free while in beta. No credit card, just a plan.'
              : 'Sign in to pick up where you left off.'}
          </p>
          <AuthForm mode={mode} next={next} onDone={() => navigate(next, { replace: true })} />
          <p className="auth-switch">
            {mode === 'signup' ? (
              <>
                Already have an account?{' '}
                <Link className="inline-link" to={`/login?next=${encodeURIComponent(next)}`}>
                  Sign in
                </Link>
              </>
            ) : (
              <>
                New to Quad?{' '}
                <Link className="inline-link" to={`/signup?next=${encodeURIComponent(next)}`}>
                  Create an account
                </Link>
              </>
            )}
          </p>
        </div>
      </main>
    </div>
  )
}
