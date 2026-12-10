import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import type { Session, SupabaseClient } from '@supabase/supabase-js'
import { LogOut, Mail } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { guestSupabase } from '../../lib/supabase-guest'
import { claimShare, getShareInfo, type ShareInfo } from '../../lib/shares'
import { GoogleG } from '../../auth/AuthPage'
import { Spinner, useToast } from '../../components/ui'
import EssayWorkbench, { type EssayAccess, type WorkbenchPerson } from '../essays/workbench/EssayWorkbench'

type Step = 'boot' | 'gate' | 'sent' | 'ready' | 'dead'

const DEAD_COPY: Record<string, string> = {
  not_found: 'This link doesn’t exist — double-check it was copied completely.',
  revoked: 'This link was turned off by the essay’s owner.',
  expired: 'This link has expired.',
  ended: 'Your access to this essay has ended.',
}

/**
 * Public share-link surface (/essay/:token). No Quad account needed: guests
 * sign in with name + email (magic link — a "have a code?" path activates
 * automatically once custom SMTP exists), or with an existing Quad login.
 * Sessions for guests live in the isolated guest client, so a student opening
 * their own link keeps their member session.
 */
export default function GuestEssayPage() {
  const { token = '' } = useParams<{ token: string }>()
  const [step, setStep] = useState<Step>('boot')
  const [deadReason, setDeadReason] = useState('not_found')
  const [info, setInfo] = useState<ShareInfo | null>(null)
  const [client, setClient] = useState<SupabaseClient | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const [access, setAccess] = useState<EssayAccess>('comment')
  const [myName, setMyName] = useState('Guest')
  const [people, setPeople] = useState<WorkbenchPerson[]>([])

  // OAuth / magic-link redirects land here; hand the result to the guest client
  // explicitly (URL detection is off on both clients).
  const adoptHashSession = useCallback(async () => {
    // PKCE code flow (Google + same-device magic links): exchange the ?code= for
    // the guest session. The code_verifier is in the guest client's own storage.
    const code = new URLSearchParams(window.location.search).get('code')
    if (code) {
      await guestSupabase.auth.exchangeCodeForSession(code)
      window.history.replaceState(null, '', window.location.pathname)
      return
    }
    // There is deliberately no #access_token= fallback. Adopting tokens straight
    // from the fragment lets anyone fixate this client with a session they
    // minted: `/essay/<token>#access_token=<theirs>` would make the visitor's
    // comments on a student's essay post as the attacker. PKCE is the only way
    // in — the code_verifier lives in this browser, so a code minted elsewhere
    // is useless here. (The transition window for in-flight implicit links
    // closed at the v0.23.4 deploy.)
    if (window.location.hash.includes('access_token=')) {
      window.history.replaceState(null, '', window.location.pathname)
    }
  }, [])

  const refreshPeople = useCallback(async (c: SupabaseClient, essayId: string) => {
    // Names only, via a narrow SECURITY DEFINER RPC. A raw `profiles` read here
    // let a share-link guest harvest members' emails (audit M-4) — RLS is
    // row-level and could not hide the email column.
    const { data } = await c.rpc('essay_share_people', { p_essay_id: essayId })
    setPeople(((data as Array<{ id: string; name: string }>) ?? []).map((p) => ({ user_id: p.id, name: p.name })))
  }, [])

  const bootstrap = useCallback(async () => {
    await adoptHashSession()
    const [gs, ms] = await Promise.all([guestSupabase.auth.getSession(), supabase.auth.getSession()])
    /* The MEMBER session wins when both exist. It used to be the other way
       round, and the guest session is the one that never expires and that no
       button in the app can clear (auth-js `signOut` only touches its own
       storage key). So on a shared or family browser a stale guest identity —
       a sibling's teacher, the last person to use the library machine — was
       silently preferred over the person actually signed into Quad, and then
       enrolled into a different minor's essay by the claim below, with their
       comments and live edits recorded under that stale name.
       Whoever is signed into Quad right now is who is at the keyboard. */
    const active: { client: SupabaseClient; session: Session } | null = ms.data.session
      ? { client: supabase, session: ms.data.session }
      : gs.data.session
        ? { client: guestSupabase, session: gs.data.session }
        : null

    let shareInfo: ShareInfo
    try {
      shareInfo = await getShareInfo(active?.client ?? guestSupabase, token)
    } catch {
      setDeadReason('not_found')
      setStep('dead')
      return
    }
    setInfo(shareInfo)
    if (!shareInfo.valid) {
      setDeadReason(shareInfo.reason ?? 'not_found')
      setStep('dead')
      return
    }

    if (!active) {
      setStep('gate')
      return
    }

    try {
      const claim = await claimShare(active.client, token)
      setClient(active.client)
      setSession(active.session)
      setAccess(claim.access)
      const { data: prof } = await active.client
        .from('profiles')
        .select('name')
        .eq('id', active.session.user.id)
        .maybeSingle()
      setMyName(
        (prof as { name: string } | null)?.name ??
          (active.session.user.user_metadata?.name as string | undefined) ??
          'Guest',
      )
      await refreshPeople(active.client, shareInfo.essay_id!)
      setStep('ready')
    } catch {
      setDeadReason('ended')
      setStep('dead')
    }
  }, [adoptHashSession, refreshPeople, token])

  useEffect(() => {
    bootstrap()
  }, [bootstrap])

  // Names of new commenters/joiners appear over time.
  useEffect(() => {
    if (step !== 'ready' || !client || !info?.essay_id) return
    const essayId = info.essay_id
    const t = setInterval(() => refreshPeople(client, essayId), 30_000)
    return () => clearInterval(t)
  }, [step, client, info?.essay_id, refreshPeople])

  /* End the isolated guest session, whatever state the page is in. Reachable
     from the dead screen too, because that is where a stale guest identity on a
     shared machine most often strands someone. */
  async function clearGuestSession() {
    await guestSupabase.auth.signOut()
    window.location.reload()
  }

  async function signOut() {
    // Only end the isolated GUEST session. If a signed-in member opened this
    // share link, `client` is the member client and signOut() is global — it
    // would log them out of their real Quad account everywhere. Guests only;
    // a member leaves via the "Back to app" link instead.
    if (client === guestSupabase) await guestSupabase.auth.signOut()
    setClient(null)
    setSession(null)
    setStep('gate')
  }

  if (step === 'boot') {
    return (
      <div className="guest-shell guest-center">
        <Spinner />
      </div>
    )
  }

  if (step === 'dead') {
    return (
      <div className="guest-shell guest-center">
        <div className="card card-pad guest-card">
          <span className="brand display">Quad</span>
          <p className="u-sm u-muted" style={{ marginTop: 10 }}>
            {DEAD_COPY[deadReason] ?? DEAD_COPY.not_found}
          </p>
          <div className="u-row" style={{ marginTop: 14 }}>
            <Link to="/" className="btn btn-secondary">
              What’s Quad?
            </Link>
            {/* The guest session outlives every link that used it, never
                expires, and this screen was the one place it could strand a
                person with no way to clear it — the app's own sign-out cannot
                reach the guest client's storage key. A shared machine needs an
                exit that does not depend on a working share. */}
            <button className="btn btn-ghost" onClick={clearGuestSession}>
              Sign out of this device
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (step === 'gate' || step === 'sent') {
    return <GuestGate info={info!} token={token} step={step} onSent={() => setStep('sent')} onSignedIn={bootstrap} />
  }

  // ready
  return (
    <div className="guest-shell">
      <header className="guest-bar">
        <Link to="/" className="brand display" title="Made with Quad">
          Quad
        </Link>
        <span className="u-sm u-muted guest-bar-title">{info?.essay_title}</span>
        <span className="chip chip-neutral">
          {access === 'edit' ? 'Can edit' : access === 'comment' ? 'Can comment' : 'View only'}
        </span>
        <span className="u-xs u-faint" style={{ marginLeft: 'auto' }}>
          {myName}
        </span>
        {client === guestSupabase ? (
          <button className="btn btn-ghost btn-sm" onClick={signOut}>
            <LogOut /> Sign out
          </button>
        ) : (
          <Link to="/app" className="btn btn-ghost btn-sm">
            Back to app
          </Link>
        )}
      </header>
      <EssayWorkbench
        key={info!.essay_id}
        ctx={{
          client: client!,
          wsId: info!.workspace_id!,
          essayId: info!.essay_id!,
          userId: session!.user.id,
          myName,
          access,
          isWorkspaceMember: false,
          workspaceOwnerId: info!.owner_id ?? null,
          people,
          watchers: [],
          refetchTick: 0,
          essayTick: 0,
          onDeleted: () => {
            setDeadReason('ended')
            setStep('dead')
          },
        }}
      />
      <footer className="guest-foot u-xs u-faint">
        Shared with <Link to="/">Quad</Link> — the college application, together.
      </footer>
    </div>
  )
}

function GuestGate({
  info,
  token,
  step,
  onSent,
  onSignedIn,
}: {
  info: ShareInfo
  token: string
  step: 'gate' | 'sent'
  onSent: () => void
  onSignedIn: () => void
}) {
  const toast = useToast()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)

  const accessLine = useMemo(
    () =>
      info.access === 'edit'
        ? 'You’ll be able to read, comment, and edit.'
        : info.access === 'comment'
          ? 'You’ll be able to read, comment, and suggest edits.'
          : 'You’ll be able to read along.',
    [info.access],
  )

  async function googleSignIn() {
    setBusy(true)
    const { error } = await guestSupabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}/essay/${token}` },
    })
    if (error) {
      toast('Google sign-in could not start — use the email code instead')
      setBusy(false)
    }
  }

  async function sendLink() {
    if (!email.trim() || !name.trim()) {
      toast('Your name and email are all you need', 'error')
      return
    }
    setBusy(true)
    const { error } = await guestSupabase.auth.signInWithOtp({
      email: email.trim(),
      options: {
        shouldCreateUser: true,
        data: { name: name.trim() },
        emailRedirectTo: `${window.location.origin}/essay/${token}`,
      },
    })
    setBusy(false)
    if (error) {
      /* Was `/rate/i.test(error.message)`. Supabase puts "rate" in `error.code`
         (`over_email_send_rate_limit`) — the MESSAGE is "For security purposes,
         you can only request this after 30 seconds." So the branch never fired,
         and pressing Resend (the most predictable thing to do when a code is
         slow) told a guest their own email address was wrong. Match the code
         and the HTTP status, which is what actually carries this. */
      const status = (error as { status?: number }).status
      const rateLimited =
        status === 429 ||
        /rate|too many|after \d+ seconds/i.test(`${error.code ?? ''} ${error.message}`)
      toast(
        rateLimited
          ? 'Too many emails just now — wait a moment, or try Google above or a Quad account below'
          : 'Could not send the email — check the address',
        'error',
      )
      return
    }
    onSent()
  }

  async function verifyCode() {
    if (code.trim().length < 6) return
    setBusy(true)
    const { error } = await guestSupabase.auth.verifyOtp({
      email: email.trim(),
      token: code.trim(),
      type: 'email',
    })
    setBusy(false)
    if (error) {
      toast('That code didn’t work — check it or use the emailed link')
      return
    }
    onSignedIn()
  }

  async function passwordSignIn() {
    if (!email.trim() || !password) return
    setBusy(true)
    const { error } = await guestSupabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    })
    setBusy(false)
    if (error) {
      toast('Sign-in failed — check your email and password')
      return
    }
    onSignedIn()
  }

  return (
    <div className="guest-shell guest-center">
      <div className="card card-pad guest-card">
        <span className="brand display">Quad</span>
        <h1 className="guest-title display">
          {info.student_first} shared “{info.essay_title}” with you
        </h1>
        <p className="u-sm u-muted">{accessLine} No account needed — just your name and email.</p>

        {step === 'gate' ? (
          <>
            <button
              className="btn btn-secondary btn-lg"
              onClick={googleSignIn}
              disabled={busy}
              style={{ width: '100%' }}
            >
              <GoogleG /> Continue with Google
            </button>
            <div className="auth-or" role="separator">
              or get a code by email
            </div>
            <label className="field">
              <span className="field-label">Your name</span>
              <input
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Jordan Rivera"
              />
            </label>
            <label className="field">
              <span className="field-label">Email</span>
              <input
                className="input"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                onKeyDown={(e) => e.key === 'Enter' && sendLink()}
              />
            </label>
            <button className="btn btn-primary" onClick={sendLink} disabled={busy} style={{ width: '100%' }}>
              <Mail /> Email me a code
            </button>
            <p className="u-xs u-faint" style={{ marginTop: 8 }}>
              Come back any time the same way — your comments stay yours.
            </p>
          </>
        ) : (
          <>
            {/* The code's LENGTH is a GoTrue setting (`mailer_otp_length`), not
                something this component gets to decide. It was hard-coded to 6
                — maxLength, the copy, and the submit gate — while the live
                project issues 8, so a guest pasting the real code had it
                truncated on the way in and could never verify. Accept the range
                the setting can span and let the server judge the value.
                (Found by the pass-5 sweep, 2026-08-01.) */}
            <p className="u-sm" style={{ marginTop: 10 }}>
              <strong>Check your email</strong> — we sent a sign-in code to {email.trim()}.
            </p>
            <div className="u-row" style={{ gap: 8, marginTop: 10 }}>
              <input
                className="input"
                inputMode="numeric"
                maxLength={10}
                placeholder="Sign-in code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                onKeyDown={(e) => e.key === 'Enter' && verifyCode()}
                aria-label="Sign-in code"
                autoFocus
              />
              <button className="btn btn-primary" onClick={verifyCode} disabled={busy || code.trim().length < 6}>
                Verify
              </button>
            </div>
            <p className="u-xs u-faint" style={{ marginTop: 8 }}>
              The email also has a sign-in link that works on this device.
            </p>
            <button className="btn btn-ghost btn-sm" style={{ marginTop: 6 }} onClick={() => sendLink()}>
              Resend the email
            </button>
          </>
        )}

        <details style={{ marginTop: 14 }}>
          <summary className="u-sm u-muted">Already have a Quad account?</summary>
          <div className="u-stack" style={{ gap: 8, marginTop: 8 }}>
            <input
              className="input"
              type="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-label="Account email"
            />
            <input
              className="input"
              type="password"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-label="Password"
              onKeyDown={(e) => e.key === 'Enter' && passwordSignIn()}
            />
            <button className="btn btn-secondary" onClick={passwordSignIn} disabled={busy}>
              Sign in
            </button>
          </div>
        </details>
      </div>
    </div>
  )
}
