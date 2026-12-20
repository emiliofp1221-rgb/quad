import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useWorkspace } from '../lib/workspace-context'
import { CLASS_YEAR_STEP, PAGE_TITLES } from '../lib/auth-copy'
import { classYearFor, type Grade } from '../lib/school-year'
import { usePageTitle } from '../lib/usePageTitle'
import { QuadMark } from '../components/QuadMark'
import { Spinner } from '../components/ui'
import { GradeField } from './GradeField'
import { classYearTarget } from './class-year-gate'

/* A student who joins from a counselor invite gets a workspace with no class
   year, so the counselor's roster can't say "Class of …" and Today counts every
   grade down to a senior's deadlines (#170). This one-question step asks the
   same grade question as self-signup. It lives on its own route, guarded from
   /app, because a used invite link can't be reopened to ask it again. */
export default function ClassYearPage() {
  usePageTitle(PAGE_TITLES.classYear)
  const navigate = useNavigate()
  const { session, profile, refreshProfile, memberships, membershipsReady, refreshMemberships, wsId } =
    useWorkspace()
  const [grade, setGrade] = useState<Grade | null>(null)
  const [gradeError, setGradeError] = useState(false)
  const [gradeErrorSeq, setGradeErrorSeq] = useState(0)
  const [saveFailed, setSaveFailed] = useState(false)
  const [saveFailedSeq, setSaveFailedSeq] = useState(0)
  const [busy, setBusy] = useState(false)
  // Set once the year is saved, so the page doesn't bounce to /app before the
  // profile write and refreshes finish.
  const [done, setDone] = useState(false)
  const gradeRef = useRef<HTMLSelectElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const submitRef = useRef<HTMLButtonElement>(null)
  const ready = !!profile && membershipsReady
  const target = ready ? classYearTarget(memberships, wsId) : null
  const userId = session?.user.id

  // The card replaces the join page, so its heading takes focus and a screen
  // reader announces the step (OnboardingPage's step pattern).
  const shown = ready && target !== null
  useEffect(() => {
    if (shown) headingRef.current?.focus()
  }, [shown])

  // Nothing to ask (another tab saved it, or the URL was typed): don't leave the
  // account half set up on the way out.
  const nothingToAsk = ready && target === null && !done
  useEffect(() => {
    if (!nothingToAsk || !userId || profile?.onboarded) return
    void supabase.from('profiles').update({ onboarded: true }).eq('id', userId).then(() => refreshProfile())
  }, [nothingToAsk, userId, profile?.onboarded, refreshProfile])

  async function save(e: FormEvent) {
    e.preventDefault()
    if (busy || !target || !userId) return
    if (grade === null) {
      setGradeError(true)
      setGradeErrorSeq((n) => n + 1)
      gradeRef.current?.focus()
      return
    }
    setBusy(true)
    setSaveFailed(false)
    // The year first: a tab closed after this write leaves the year saved, and
    // the guard lets them through. A refused update returns 0 rows, no error.
    const { data, error } = await supabase
      .from('workspaces')
      .update({ grad_year: classYearFor(new Date(), grade) })
      .eq('id', target)
      .select('id')
    if (error || !data || data.length === 0) {
      setSaveFailed(true)
      setSaveFailedSeq((n) => n + 1)
      setBusy(false)
      // Disabling the button while saving can drop focus to the page; put it back.
      requestAnimationFrame(() => submitRef.current?.focus())
      return
    }
    setDone(true)
    await supabase.from('profiles').update({ onboarded: true }).eq('id', userId)
    await refreshProfile()
    await refreshMemberships()
    navigate('/app', { replace: true })
  }

  async function signOut() {
    await supabase.auth.signOut()
    navigate('/', { replace: true })
  }

  if (!ready || done) {
    return (
      <div className="flow-page">
        <Spinner />
      </div>
    )
  }
  if (target === null) return <Navigate to="/app" replace />

  return (
    <div className="flow-page">
      <span className="flow-brand">
        <QuadMark size={24} />
        Quad
      </span>
      <div className="flow-card rise-in">
        <h1 ref={headingRef} tabIndex={-1}>
          {CLASS_YEAR_STEP.heading}
        </h1>
        <p className="flow-sub">{CLASS_YEAR_STEP.sub}</p>
        <form className="u-stack" onSubmit={save} noValidate>
          <GradeField
            value={grade}
            onChange={(g) => {
              setGrade(g)
              setGradeError(false)
            }}
            error={gradeError}
            errorSeq={gradeErrorSeq}
            selectRef={gradeRef}
          />
          <div role="alert">
            {saveFailed && (
              <div key={saveFailedSeq} className="auth-error">
                {CLASS_YEAR_STEP.saveFailed}
              </div>
            )}
          </div>
          <button ref={submitRef} type="submit" className="btn btn-primary btn-lg" disabled={busy}>
            {busy ? CLASS_YEAR_STEP.saving : CLASS_YEAR_STEP.submit}
          </button>
          <p className="u-sm u-muted">
            {CLASS_YEAR_STEP.signedInAs} <strong>{session?.user.email}</strong>.{' '}
            <button type="button" className="inline-link" onClick={signOut}>
              {CLASS_YEAR_STEP.signOut}
            </button>
          </p>
        </form>
      </div>
    </div>
  )
}

