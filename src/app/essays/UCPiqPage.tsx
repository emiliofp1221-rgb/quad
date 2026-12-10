import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowLeft, Check } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useTableVersion, useWorkspace } from '../../lib/workspace-context'
import { ESSAY_STATUS_LABELS } from '../../lib/essays'
import { logActivity } from '../../lib/activity'
import {
  UC_PIQ_CHOOSE,
  UC_PIQ_PROMPTS,
  UC_PIQ_WORD_LIMIT,
  createUCPiqEssay,
  piqCoverage,
  ucCampusFor,
  ucPiqTitle,
  ucSchools,
} from '../../lib/uc'
import { spell } from '../../lib/brief-copy'
import { cls, wordCount } from '../../lib/utils'
import { ConfirmDialog, Dialog, Spinner, useToast } from '../../components/ui'
import type { Essay, ListSchool } from '../../lib/types'

/**
 * The UC Personal Insight Questions — eight prompts, four answers, one set for
 * every UC campus on the list.
 *
 * A HUB PAGE, not a dialog, on the `ActivityWritingPage` precedent: it holds all
 * eight prompts, the counter, the campus list and the remove path, and is
 * reachable from both the Essays page and any UC school page. A dialog would
 * have to be mounted twice.
 *
 * It writes `essays` directly rather than going through `EssayInfoDialog`,
 * exactly as `ensureActivityEssays()` does — title, prompt and the 350-word
 * limit are derived from `UC_PIQ_PROMPTS`, so there is nothing to ask.
 */
export default function UCPiqPage() {
  const { wsId, session, canEdit } = useWorkspace()
  const toast = useToast()
  const navigate = useNavigate()
  const version = useTableVersion('essays', 'list_schools')
  const editable = canEdit('essays')
  const [piqs, setPiqs] = useState<Essay[]>([])
  const [schools, setSchools] = useState<ListSchool[]>([])
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState<number | null>(null)
  /** The question a "start a fifth" warning is pending for, or null. */
  const [confirmExtra, setConfirmExtra] = useState<number | null>(null)
  const [removing, setRemoving] = useState<Essay | null>(null)

  const load = useCallback(async () => {
    if (!wsId) return
    const [es, ls] = await Promise.all([
      supabase
        .from('essays')
        .select('*')
        .eq('workspace_id', wsId)
        .not('uc_piq_number', 'is', null)
        .order('uc_piq_number'),
      supabase.from('list_schools').select('*').eq('workspace_id', wsId).order('position'),
    ])
    setPiqs((es.data as Essay[]) ?? [])
    setSchools((ls.data as ListSchool[]) ?? [])
    setLoaded(true)
  }, [wsId])

  useEffect(() => {
    load()
  }, [load, version])

  const byNumber = useMemo(() => {
    const m = new Map<number, Essay>()
    for (const e of piqs) if (e.uc_piq_number != null) m.set(e.uc_piq_number, e)
    return m
  }, [piqs])

  const campuses = useMemo(() => ucSchools(schools), [schools])
  const chosen = piqs.length
  const coverage = useMemo(
    () => piqCoverage(piqs.map((e) => e.uc_piq_number ?? 0)),
    [piqs],
  )

  async function choose(n: number) {
    if (!editable || !wsId || !session) return
    setConfirmExtra(null)
    setBusy(n)
    const essay = await createUCPiqEssay({ wsId, n })
    setBusy(null)
    if (!essay) {
      toast('Could not start that question', 'error')
      return
    }
    logActivity({
      workspaceId: wsId,
      actorId: session.user.id,
      verb: 'essay_added',
      entityType: 'essay',
      entityId: essay.id,
      summary: `started ${ucPiqTitle(n)}`,
    })
    navigate(`/app/essays/${essay.id}`)
  }

  /** Past the fourth, warn — never block. The only undo for a disabled button
      is deleting an essay, and deleting a PIQ destroys the draft and every
      version through the FK cascade. */
  function pick(n: number) {
    if (chosen >= UC_PIQ_CHOOSE) setConfirmExtra(n)
    else choose(n)
  }

  async function remove(essay: Essay) {
    setRemoving(null)
    const { error } = await supabase.from('essays').delete().eq('id', essay.id)
    if (error) {
      toast('Could not remove that answer', 'error')
      return
    }
    load()
  }

  if (!loaded) {
    return (
      <div className="page">
        <Spinner />
      </div>
    )
  }

  return (
    <div className="psheet page rise-in">
      <Link to="/app/essays" className="crumb">
        <ArrowLeft /> Essays
      </Link>

      <div className="ph">
        <div>
          <h1 className="page-title">UC Personal Insight Questions</h1>
          <p className="ph-sub">
            Four of eight, {UC_PIQ_WORD_LIMIT} words each. The same four answers go to every
            UC campus on your list — you write them once.
          </p>
        </div>
      </div>

      {campuses.length > 0 ? (
        <div className="uc-campuses">
          {campuses.map((s) => (
            <Link key={s.id} to={`/app/schools/${s.id}`} className="tag tag-ivy">
              {ucCampusFor(s)?.short ?? s.name}
            </Link>
          ))}
        </div>
      ) : (
        <p className="brief-empty">
          No UC campuses on your list yet. These answers are still yours to write —
          they’ll attach to every UC you add. <Link to="/app/schools">Add a school →</Link>
        </p>
      )}

      <section className="sec">
        <div className="rule-head">
          <span>The eight questions</span>
          <span className="uc-count">
            <span className="uc-pips" aria-hidden="true">
              {Array.from({ length: Math.max(UC_PIQ_CHOOSE, chosen) }, (_, i) => (
                <i
                  key={i}
                  className={cls('uc-pip', i < chosen && 'on', i >= UC_PIQ_CHOOSE && 'extra')}
                />
              ))}
            </span>
            <span className="quiet">
              {chosen} of {UC_PIQ_CHOOSE} chosen
            </span>
          </span>
        </div>

        {/* UC: "All questions are equal… there is no advantage or disadvantage to
            choosing certain questions over others." So every row is styled the
            same — Quad must never rank them or recommend one. */}
        <div className="prompt-library uc-picker">
          {UC_PIQ_PROMPTS.map((q) => {
            const essay = byNumber.get(q.n)
            const words = essay ? wordCount(essay.content) : 0
            const over = words > UC_PIQ_WORD_LIMIT
            const body = (
              <>
                <span className="uc-n">{String(q.n).padStart(2, '0')}</span>
                <span>
                  <span className="uc-theme">{q.theme}</span>
                  <span className="uc-prompt">{q.prompt}</span>
                </span>
              </>
            )
            if (essay) {
              return (
                <div key={q.n} className="uc-q is-chosen">
                  <Link to={`/app/essays/${essay.id}`} className="uc-q-open">
                    {body}
                  </Link>
                  <span className="uc-act">
                    <span className={cls('meta', over && 'warn')}>
                      {words} / {UC_PIQ_WORD_LIMIT}
                    </span>
                    <span className={`tag st-chip st-${essay.status}`}>
                      {ESSAY_STATUS_LABELS[essay.status]}
                    </span>
                    {editable && (
                      <button
                        className="linkish danger u-xs"
                        onClick={() => setRemoving(essay)}
                      >
                        Remove
                      </button>
                    )}
                  </span>
                </div>
              )
            }
            return (
              <div key={q.n} className="uc-q">
                {body}
                <span className="uc-act">
                  {editable && (
                    <button
                      className="btn btn-secondary btn-sm"
                      disabled={busy === q.n}
                      onClick={() => pick(q.n)}
                    >
                      {busy === q.n ? 'Starting…' : 'Choose'}
                    </button>
                  )}
                </span>
              </div>
            )
          })}
        </div>

        {chosen >= UC_PIQ_CHOOSE && (
          <p className="uc-warn">
            <Check className="inline-icon" style={{ width: 14, height: 14, flex: 'none' }} />
            <span>
              <strong>That’s four.</strong> UC reads four answers — start another only if you
              want to draft two and pick between them.
            </span>
          </p>
        )}

        {/* ---------------- what the four cover ----------------
            UC asks for four answers that show different sides of you, so it is
            worth saying what ground the chosen ones cover.

            TWO RULES, both load-bearing (see piqCoverage()'s header and
            tests/uc.spec.ts). It describes the QUESTIONS, never the student —
            "1 and 7 both ask about your effect on other people" is a fact about
            two prompts; "you seem focused on leadership" is a reading of a
            person. And it never recommends a question, because UC's own
            guidance is that all eight are given equal consideration. */}
        {chosen > 0 && (
          <div className="uc-cover-block">
            <div className="quiet">What your {spell(chosen)} cover</div>
            <div className="uc-cover">
              {coverage.covered.map((c) => (
                <span key={c.key} className="tag tag-ivy">{c.label}</span>
              ))}
            </div>
            {coverage.overlaps.map((o) => (
              <p key={o.label} className="u-sm u-muted" style={{ marginTop: 8 }}>
                Questions {o.numbers.join(' and ')} both ask about {o.phrase}. That is allowed
                — UC gives every question equal consideration — but four different angles give
                a reader more of you.
              </p>
            ))}
          </div>
        )}
      </section>

      {/* A plain Dialog, NOT ConfirmDialog: that one hardcodes `btn-danger`, and
          a red button would say this destroys something. It does not — UC's own
          guidance is that all eight questions are equal, and drafting a fifth to
          choose between is a normal thing to do. The whole point of warning
          instead of blocking is undone by styling it as damage. */}
      {confirmExtra != null && (
        <Dialog
          title="Start a fifth answer?"
          onClose={() => setConfirmExtra(null)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setConfirmExtra(null)}>
                Never mind
              </button>
              <button className="btn btn-primary" onClick={() => choose(confirmExtra)}>
                Start it anyway
              </button>
            </>
          }
        >
          <p className="u-muted">
            UC reads four Personal Insight Questions. Starting “{ucPiqTitle(confirmExtra)}” is
            fine if you want to draft an extra and choose between them — just remember only
            four are submitted.
          </p>
        </Dialog>
      )}

      {removing && (
        <ConfirmDialog
          title={`Remove “${removing.title}”?`}
          message="The draft, all versions, and all feedback will be permanently removed."
          confirmLabel="Remove"
          onConfirm={() => remove(removing)}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  )
}
