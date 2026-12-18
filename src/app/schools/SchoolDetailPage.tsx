import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  ArrowLeft,
  CalendarClock,
  Check,
  CircleDollarSign,
  Plus,
  Trash2,
  UserRound,
} from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useWorkspace, useTableVersion } from '../../lib/workspace-context'
import {
  CATEGORY_LABELS,
  REQUIREMENT_TYPE_LABELS,
  ROUND_BLURBS,
  ROUND_LABELS,
  scoreFit,
  selectivity,
  STANDARD_REQUIREMENTS,
} from '../../lib/schools'
import { studentScores, type StudentScores } from '../../lib/profile'
import {
  UC_PIQ_CHOOSE, UC_PIQ_WORD_LIMIT, UC_REQUIREMENTS, isUCSchool, ucFilingDeadline, ucSchools,
} from '../../lib/uc'
import {
  RESIDENCY_LABELS, hasTwoRates, isResidencyOverride, residencyFor, stateName, stickerCost,
} from '../../lib/tuition'
import { COST_BASIS_UNKNOWN_LABEL, asCostBasis, costBasisNote } from '../../lib/cost-basis'
import { UC_COUNT_COPY } from '../../lib/brief-copy'
import { ESSAY_STATUS_LABELS } from '../../lib/essays'
import { logActivity } from '../../lib/activity'
import { cls, debounce, fmtAgo, fmtDate, fmtDaysUntil, fmtMoney, fmtPct, wordCount } from '../../lib/utils'
import { EDIT_REQUIREMENT_TIP, editRequirementLabel } from '../../lib/school-copy'
import { ConfirmDialog, Dialog, Spinner, useToast } from '../../components/ui'
import { CommentThread } from '../../components/CommentThread'
import { CategoryChip } from './SchoolsPage'
import { EssayInfoDialog } from '../essays/EssayInfoDialog'
import type {
  AcademicProfile,
  Category,
  Essay,
  ListSchool,
  Requirement,
  RequirementType,
  Round,
  TestScore,
} from '../../lib/types'
import { DECISION_COPY, outcomeLabel, statusShownForOutcome, type Outcome } from '../decisions-copy'

/**
 * A requirement's own information — what it is, what kind, when it's due.
 *
 * Adding one used to be a bare `window.prompt` for the title, with `type`
 * hard-coded to 'other' and `due_date` left null forever: three columns the
 * schema, the planner and `fetchDatedItems()` all read, and the UI never once
 * offered. A typo in the title was permanent, and a requirement could not be
 * given a deadline at all. Passing `req` puts it in edit mode.
 */
function RequirementDialog({
  req,
  listSchoolId,
  position,
  onSaved,
  onRemoved,
  onClose,
}: {
  /** Edit this requirement. Omit to add one. */
  req: Requirement | null
  listSchoolId: string
  /** Where a new one lands in the checklist. */
  position: number
  onSaved: (r: Requirement) => void
  onRemoved: (id: string) => void
  onClose: () => void
}) {
  const { wsId } = useWorkspace()
  const toast = useToast()
  const [title, setTitle] = useState(req?.title ?? '')
  const [type, setType] = useState<RequirementType>(req?.type ?? 'other')
  const [due, setDue] = useState(req?.due_date ?? '')
  const [saving, setSaving] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)

  async function save() {
    if (!wsId || !title.trim()) return
    const fields = { title: title.trim(), type, due_date: due || null }
    setSaving(true)
    // .select() and check the row: an RLS-refused write is filtered to zero
    // rows and returns `error: null`, so `if (error)` alone reports success.
    const { data, error } = req
      ? await supabase.from('requirements').update(fields).eq('id', req.id).select().maybeSingle()
      : await supabase
          .from('requirements')
          .insert({ workspace_id: wsId, list_school_id: listSchoolId, ...fields, status: 'todo', position })
          .select()
          .maybeSingle()
    setSaving(false)
    if (error || !data) {
      toast(req ? 'Could not save that requirement' : 'Could not add that requirement')
      return
    }
    onSaved(data as Requirement)
    onClose()
  }

  async function remove() {
    if (!req) return
    const { error } = await supabase.from('requirements').delete().eq('id', req.id)
    if (error) {
      toast('Could not remove that requirement')
      return
    }
    onRemoved(req.id)
    onClose()
  }

  return (
    <Dialog
      title={req ? 'Requirement' : 'Add a requirement'}
      onClose={onClose}
      footer={
        <>
          {req && (
            <button
              className="btn btn-danger"
              style={{ marginRight: 'auto' }}
              onClick={() => setConfirmRemove(true)}
            >
              <Trash2 /> Remove
            </button>
          )}
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={!title.trim() || saving}>
            {req ? 'Save' : 'Add'}
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">What needs doing</span>
        <input
          className="input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Official transcript sent…"
          autoFocus
        />
      </label>
      <div className="u-row" style={{ gap: 12, alignItems: 'stretch', flexWrap: 'wrap' }}>
        <label className="field" style={{ flex: 1, minWidth: 150 }}>
          <span className="field-label">Kind</span>
          <select
            className="select"
            value={type}
            onChange={(e) => setType(e.target.value as RequirementType)}
          >
            {Object.entries(REQUIREMENT_TYPE_LABELS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="field" style={{ flex: 1, minWidth: 150 }}>
          <span className="field-label">Due</span>
          <input
            type="date"
            className="input"
            value={due}
            onChange={(e) => setDue(e.target.value)}
          />
          <span className="field-help">
            Optional. A date here shows up on the planner and the calendar.
          </span>
        </label>
      </div>

      {confirmRemove && (
        <ConfirmDialog
          title={`Remove “${req?.title}”?`}
          message="It comes off this school's checklist for everyone. Nothing else is affected."
          confirmLabel="Remove"
          onConfirm={remove}
          onClose={() => setConfirmRemove(false)}
        />
      )}
    </Dialog>
  )
}

export default function SchoolDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { wsId, session, workspace, isOwner, canEdit, canView, isSupportingAdult, ownerName } =
    useWorkspace()
  const toast = useToast()
  const version = useTableVersion(
    'list_schools',
    'academic_profiles',
    'test_scores',
    'essays',
    'requirements',
    'decisions',
  )
  const [school, setSchool] = useState<ListSchool | null>(null)
  /** The saved decision, read under the member's own decisions perm and RLS (#126).
      null = not shown (decisions:none, or the read failed); { outcome: null } = readable, none yet. */
  const [decision, setDecision] = useState<{ outcome: Outcome | null } | null>(null)
  const decisionsVisible = canView('decisions')
  /** Every school on the list — only for the "set the UC deadline everywhere"
      action, which is about the other campuses, not this one. */
  const [allSchools, setAllSchools] = useState<ListSchool[]>([])
  const [essays, setEssays] = useState<Essay[]>([])
  /** The workspace's UC Personal Insight Questions — shown on a UC page only. */
  const [piqs, setPiqs] = useState<Essay[]>([])
  const [reqs, setReqs] = useState<Requirement[]>([])
  const [scores, setScores] = useState<StudentScores | null>(null)
  const [notes, setNotes] = useState('')
  const [deleting, setDeleting] = useState(false)
  /** `{ req: null }` adds one, `{ req }` edits it — null means closed. */
  const [reqDialog, setReqDialog] = useState<{ req: Requirement | null } | null>(null)
  const [addingEssay, setAddingEssay] = useState(false)
  const [missing, setMissing] = useState(false)
  const notesSaved = useRef('')
  const editable = canEdit('schools')
  const essaysEditable = canEdit('essays')

  const load = useCallback(async () => {
    if (!wsId || !id) return
    const [ls, ap, es, rq, ts, pq, all, dc] = await Promise.all([
      supabase.from('list_schools').select('*').eq('id', id).maybeSingle(),
      supabase.from('academic_profiles').select('*').eq('workspace_id', wsId).maybeSingle(),
      supabase.from('essays').select('*').eq('list_school_id', id).order('created_at'),
      supabase.from('requirements').select('*').eq('list_school_id', id).order('position'),
      // See studentScores(): test_scores is what the Profile page writes, and
      // the fit row read columns nothing but the demo seed ever populated.
      supabase.from('test_scores').select('*').eq('workspace_id', wsId),
      /* The UC Personal Insight Questions — a PROJECTION, keyed on
         `uc_piq_number`, never on `list_school_id` (a PIQ has none). The same
         rows render on every UC campus page. Fetched unconditionally rather
         than after resolving isUCSchool(), which would need `school.name` from
         this very batch and turn one round trip into a waterfall; it is at most
         eight rows and `essays_uc_piq_idx` covers it. */
      supabase
        .from('essays')
        .select('*')
        .eq('workspace_id', wsId)
        .not('uc_piq_number', 'is', null)
        .order('uc_piq_number'),
      supabase.from('list_schools').select('*').eq('workspace_id', wsId).order('position'),
      // Only when the member may see decisions: with decisions:none no query is sent.
      decisionsVisible
        ? supabase.from('decisions').select('outcome').eq('list_school_id', id).maybeSingle()
        : Promise.resolve(null),
    ])
    setDecision(
      !dc || dc.error ? null : { outcome: ((dc.data as { outcome: Outcome | null } | null)?.outcome ?? null) },
    )
    if (!ls.data) {
      setMissing(true)
      return
    }
    const s = ls.data as ListSchool
    setSchool(s)
    setEssays((es.data as Essay[]) ?? [])
    setPiqs((pq.data as Essay[]) ?? [])
    setAllSchools((all.data as ListSchool[]) ?? [])
    setReqs((rq.data as Requirement[]) ?? [])
    setScores(studentScores((ap.data as AcademicProfile) ?? null, (ts.data as TestScore[]) ?? []))
    setNotes((prev) => {
      // Don't clobber local edits mid-typing on realtime refresh.
      if (notesSaved.current === '' && prev === '') return s.notes
      return prev
    })
  }, [wsId, id, decisionsVisible])

  useEffect(() => {
    load()
  }, [load, version])

  const reqDone = reqs.filter((r) => r.status === 'done' || r.status === 'na').length

  /** Optimistic toggle — a checklist that waits on the network feels broken. */
  async function toggleReq(r: Requirement) {
    if (!editable) return
    const next = r.status === 'done' || r.status === 'na' ? 'todo' : 'done'
    setReqs((list) => list.map((x) => (x.id === r.id ? { ...x, status: next } : x)))
    const { error } = await supabase.from('requirements').update({ status: next }).eq('id', r.id)
    if (error) {
      setReqs((list) => list.map((x) => (x.id === r.id ? { ...x, status: r.status } : x)))
      toast('Could not update that requirement')
      return
    }
    if (next === 'done' && wsId && session && school) {
      logActivity({
        workspaceId: wsId,
        actorId: session.user.id,
        verb: 'requirement_done',
        entityType: 'school',
        entityId: school.id,
        summary: `checked off “${r.title}” for ${school.name}`,
      })
    }
  }

  /** Fold a saved requirement back into the list, whether it's new or edited. */
  function absorbReq(r: Requirement) {
    setReqs((list) => (list.some((x) => x.id === r.id) ? list.map((x) => (x.id === r.id ? r : x)) : [...list, r]))
  }

  /** The old auto-added six, now opt-in: one click instead of appearing uninvited.
      On a UC campus it offers UC_REQUIREMENTS instead — the standard six do not
      merely miss the mark there, they INVENT three tasks (UC asks for no
      recommendation letters, no official transcript before admission, and no
      test scores at all). Still never automatic: `addSchool()` is untouched. */
  async function useStandardChecklist() {
    if (!editable || !wsId || !id) return
    const template = school && isUCSchool(school) ? UC_REQUIREMENTS : STANDARD_REQUIREMENTS
    const { data, error } = await supabase
      .from('requirements')
      .insert(
        template.map((r, i) => ({
          workspace_id: wsId,
          list_school_id: id,
          title: r.title,
          type: r.type,
          status: 'todo',
          position: reqs.length + i,
        })),
      )
      .select()
    if (error || !data) {
      toast('Could not add the checklist')
      return
    }
    setReqs((list) => [...list, ...(data as Requirement[])])
  }

  /* UC is ONE application with ONE filing deadline for every campus, so setting
     it school-by-school is busywork that also invites them to drift apart. This
     writes every UC on the list at once — and counts the returned rows, because
     an RLS-refused UPDATE comes back `error: null` with none. */
  const ucDeadline = useMemo(
    () => ucFilingDeadline(workspace?.grad_year),
    [workspace?.grad_year],
  )
  /** How many UC campuses do not already carry the filing deadline. */
  const ucDeadlineGap = useMemo(
    () => ucSchools(allSchools).filter((s) => s.round_date !== ucDeadline).length,
    [allSchools, ucDeadline],
  )

  async function setUCDeadlineEverywhere() {
    if (!editable || !wsId) return
    const ids = ucSchools(allSchools).filter((s) => s.round_date !== ucDeadline).map((s) => s.id)
    if (ids.length === 0) return
    const { data, error } = await supabase
      .from('list_schools')
      .update({ round_date: ucDeadline })
      .in('id', ids)
      .select('id')
    if (error || (data ?? []).length === 0) {
      toast('Could not set the UC deadline', 'error')
      return
    }
    toast(
      ids.length === 1
        ? 'UC filing deadline set.'
        : `UC filing deadline set on ${ids.length} campuses.`,
    )
    load()
  }

  const saveNotes = useMemo(
    () =>
      debounce(async (schoolId: string, value: string) => {
        notesSaved.current = value
        await supabase.from('list_schools').update({ notes: value }).eq('id', schoolId)
      }, 700),
    [],
  )

  async function patch(fields: Partial<ListSchool>, summary?: string) {
    if (!school) return
    setSchool({ ...school, ...fields })
    const { error } = await supabase.from('list_schools').update(fields).eq('id', school.id)
    if (error) toast('Could not save')
    else if (summary && wsId && session) {
      logActivity({
        workspaceId: wsId,
        actorId: session.user.id,
        verb: 'school_updated',
        entityType: 'school',
        entityId: school.id,
        summary,
      })
    }
  }

  async function removeSchool() {
    if (!school || !wsId || !session) return
    await supabase.from('list_schools').delete().eq('id', school.id)
    logActivity({
      workspaceId: wsId,
      actorId: session.user.id,
      verb: 'school_removed',
      summary: `removed ${school.name} from the list`,
    })
    navigate('/app/schools')
  }

  if (missing) {
    return (
      <div className="page">
        <p className="u-muted">This school isn’t on the list anymore.</p>
        <Link className="btn btn-secondary" to="/app/schools" style={{ marginTop: 12 }}>
          <ArrowLeft /> Back to schools
        </Link>
      </div>
    )
  }

  if (!school) {
    return (
      <div className="page">
        <Spinner />
      </div>
    )
  }

  const fit = scoreFit(school, scores)
  const sel = selectivity(school.acceptance_rate)
  const isUC = isUCSchool(school)
  /* #126: with a saved outcome the select shows what appStatusForOutcome
     implies and is locked; otherwise the stored status, as before. */
  const savedOutcome = decision?.outcome ?? null
  const statusLocked = savedOutcome !== null
  const statusShown = savedOutcome ? statusShownForOutcome(savedOutcome, school.app_status) : school.app_status
  const costBasis = asCostBasis(school.cost_basis)

  /* Which of this school's two published rates to lead with. All four values
     come out of lib/tuition.ts so the school page, the compare table and the Aid
     table cannot disagree about a number this expensive to get wrong. */
  const homeState = workspace?.home_state ?? null
  const twoRates = hasTwoRates(school)
  const appliedResidency = residencyFor(school, homeState)
  const override = isResidencyOverride(school, homeState)
  const homeStateName = stateName(homeState)
  const sticker = stickerCost(school, homeState)

  return (
    <div className="psheet page rise-in">
      <Link to="/app/schools" className="crumb">
        <ArrowLeft /> Schools
      </Link>

      <div className="detail-head">
        <div className="detail-title">
          <h1 className="page-title">{school.name}</h1>
          <p className="ph-sub">
            {[school.city, school.state].filter(Boolean).join(', ')}
            {sel ? ` · ${sel}` : ''}
            {school.undergrad_population
              ? ` · ${school.undergrad_population.toLocaleString()} undergrads`
              : ''}
          </p>
        </div>
        <div className="u-row" style={{ flexWrap: 'wrap' }}>
          <CategoryChip
            school={school}
            editable={editable}
            onChange={(c: Category | null) =>
              patch(
                { category: c },
                c ? `marked ${school.name} as a ${CATEGORY_LABELS[c].toLowerCase()}` : undefined,
              )
            }
          />
          {fit && <span className={`chip fit-${fit.label}`}>{fit.text}</span>}
          {editable && (
            <button className="btn-icon" aria-label="Remove school" data-tip="Remove from list" onClick={() => setDeleting(true)}>
              <Trash2 />
            </button>
          )}
        </div>
      </div>

      <div className="detail-plan card card-pad">
        <div className="detail-plan-fields">
          <label className="field">
            <span className="field-label">Application round</span>
            <select
              className="select"
              value={school.round ?? ''}
              disabled={!editable}
              onChange={(e) => {
                const r = (e.target.value || null) as Round | null
                patch(
                  { round: r },
                  r ? `set ${school.name} to ${ROUND_LABELS[r]}` : undefined,
                )
              }}
            >
              <option value="">Not decided</option>
              {Object.entries(ROUND_LABELS).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
            {/* Seven terms, no definitions anywhere in the product — and the
                one that matters most ("binding") is the one a first-time
                applicant is least likely to know. See ROUND_BLURBS.

                On a UC the whole vocabulary is wrong: there is no Early
                Decision or Early Action, one application covers every campus,
                and picking "Regular Decision" here is a student guessing at a
                question UC never asked them. */}
            <span className="field-help">
              {isUC
                ? 'UC has no Early Decision or Early Action. One application covers every campus, and there is a single filing deadline for all of them.'
                : school.round
                  ? ROUND_BLURBS[school.round]
                  : 'Early Decision is binding — you may apply to only one school and must attend if admitted. Early Action and Regular Decision are not.'}
            </span>
          </label>
          <label className="field">
            <span className="field-label">Deadline</span>
            <input
              type="date"
              className="input"
              value={school.round_date ?? ''}
              disabled={!editable}
              onChange={(e) => patch({ round_date: e.target.value || null })}
            />
            {/* One date for every campus, so offer it for every campus at once —
                but only as a button. Never bulk-fill a date the student did not
                ask for; that is the wall the desk design removes. */}
            {isUC && editable && ucDeadlineGap > 0 && (
              <span className="field-help">
                <button className="linkish" onClick={setUCDeadlineEverywhere}>
                  Set {fmtDate(ucDeadline, false)} on{' '}
                  {UC_COUNT_COPY.campusGap(ucDeadlineGap)}
                </button>{' '}
                — UC's filing deadline is the same for all of them.
              </span>
            )}
          </label>
          {/* #126: "Decided" is never picked by hand. Only an outcome recorded in
              Decisions writes it, so the option renders (disabled) only when the
              value shown is 'decided'. A saved outcome locks the select at the
              status that outcome implies, so the two can't disagree. */}
          <div>
            <label className="field">
              <span className="field-label">Status</span>
              <select
                className="select"
                value={statusShown}
                disabled={!editable || statusLocked}
                onChange={(e) => {
                  const v = e.target.value as ListSchool['app_status']
                  patch(
                    { app_status: v },
                    v === 'submitted' ? `submitted the application to ${school.name} 🎉` : undefined,
                  )
                }}
              >
                <option value="considering">Considering</option>
                <option value="applying">Applying</option>
                <option value="submitted">Submitted</option>
                {statusShown === 'decided' && (
                  <option value="decided" disabled>
                    Decided
                  </option>
                )}
              </select>
              {statusLocked && <span className="field-help">{DECISION_COPY.statusLocked}</span>}
            </label>
            {decision &&
              (decision.outcome || statusShown === 'submitted' || statusShown === 'decided') && (
                <p className="field-help school-outcome">
                  {decision.outcome ? (
                    <>
                      {DECISION_COPY.schoolOutcomePrefix}
                      <strong>{outcomeLabel(decision.outcome)}</strong>.
                    </>
                  ) : (
                    DECISION_COPY.noDecisionYet
                  )}{' '}
                  {/* The name starts with the visible words (WCAG 2.5.3) and adds the
                      school. aria-label, not a hidden span: Chrome puts a stray space
                      before an absolutely positioned span in the computed name. */}
                  <Link
                    to="/app/decisions"
                    className="inline-link"
                    aria-label={
                      (decision.outcome ? DECISION_COPY.changeLink : DECISION_COPY.recordLink) +
                      DECISION_COPY.linkSchool(school.name)
                    }
                  >
                    {decision.outcome ? DECISION_COPY.changeLink : DECISION_COPY.recordLink}
                  </Link>
                </p>
              )}
          </div>
          <label className="field">
            <span className="field-label">Platform</span>
            <input
              className="input"
              placeholder="Common App…"
              value={school.app_platform ?? ''}
              disabled={!editable}
              onChange={(e) => setSchool({ ...school, app_platform: e.target.value })}
              onBlur={(e) => patch({ app_platform: e.target.value || null })}
            />
          </label>
        </div>
        {school.round_date && (
          <p className="u-sm u-muted" style={{ marginTop: 10 }}>
            <CalendarClock className="inline-icon" style={{ width: 13, height: 13, verticalAlign: '-2px' }} />{' '}
            {school.round ? ROUND_LABELS[school.round] : 'Deadline'} is{' '}
            <strong>{fmtDate(school.round_date)}</strong> — {fmtDaysUntil(school.round_date)}.
          </p>
        )}
      </div>

      {/* ---------- Requirements ----------
          Every school gets DEFAULT_REQUIREMENTS on add (lib/schools.ts), but
          nothing on this page ever rendered them — the rows existed in the
          database and drove the planner and the caseload RPCs while being
          invisible on the one page they belong to. Restored in v0.27.0. */}
      <section className="sec">
        <div className="rule-head">
          <span>Requirements</span>
          <span className="quiet">
            {reqDone} / {reqs.length} DONE
          </span>
        </div>
        {reqs.length === 0 ? (
          <p className="brief-empty">
            No requirements tracked for this school.
            {editable && ' Add what this one actually needs, or start from the standard list.'}
          </p>
        ) : (
          <div className="rows">
            {reqs.map((r) => {
              const done = r.status === 'done' || r.status === 'na'
              return (
                <div
                  key={r.id}
                  className={cls('row req-check-row', done && 'is-done')}
                  style={{ gridTemplateColumns: '20px minmax(0,1fr) auto' }}
                >
                  <button
                    type="button"
                    className="checkbox"
                    role="checkbox"
                    aria-checked={done}
                    aria-label={done ? `Mark ${r.title} not done` : `Mark ${r.title} done`}
                    disabled={!editable}
                    onClick={() => toggleReq(r)}
                  >
                    {done && <Check />}
                  </button>
                  {editable ? (
                    <button
                      className="req-title req-title-edit"
                      data-tip={EDIT_REQUIREMENT_TIP}
                      aria-label={editRequirementLabel(r.title)}
                      onClick={() => setReqDialog({ req: r })}
                    >
                      {r.title}
                    </button>
                  ) : (
                    <span className="req-title">{r.title}</span>
                  )}
                  <span className="meta">
                    {r.due_date
                      ? `${fmtDate(r.due_date, false)}${done ? '' : ` · ${fmtDaysUntil(r.due_date)}`}`
                      : done
                        ? 'done'
                        : ''}
                  </span>
                </div>
              )
            })}
          </div>
        )}
        {editable && (
          <div className="req-actions">
            <button className="linkish" onClick={() => setReqDialog({ req: null })}>
              + Add a requirement
            </button>
            {reqs.length === 0 && (
              <button className="linkish" onClick={useStandardChecklist}>
                {isUC ? 'Use the UC checklist' : 'Use the standard checklist'}
              </button>
            )}
          </div>
        )}
      </section>

      {/* ---------- The UC Personal Insight Questions ----------
          A PROJECTION, not a per-school list: these rows are keyed on
          `uc_piq_number`, so the identical set renders on every UC campus page
          from the same database rows. Nothing is created here — creating on page
          load is exactly the mistake the opt-in requirements rule exists to
          prevent, at eight rows instead of six. */}
      {isUC && (
        <section className="sec">
          <div className="rule-head">
            <span>University of California</span>
            <span className="quiet">
              {piqs.length} of {UC_PIQ_CHOOSE} chosen · shared set
            </span>
          </div>
          <div className="uc-banner">
            <span className="uc-banner-mark">UC</span>
            <div>
              <p>
                {school.name} has <strong>no campus-specific essays</strong>. It reads the
                four Personal Insight Questions you answer once for the whole UC system —{' '}
                {UC_PIQ_WORD_LIMIT} words each.
              </p>
            </div>
          </div>
          {piqs.length > 0 && (
            <div className="rows" style={{ marginTop: 16 }}>
              {piqs.map((e) => (
                <div key={e.id} className="row" style={{ gridTemplateColumns: 'minmax(0,1fr) auto auto' }}>
                  <Link to={`/app/essays/${e.id}`} className="essay-row-title">
                    <strong>{e.title}</strong>
                  </Link>
                  <span className="meta">
                    {wordCount(e.content)}
                    {e.word_limit ? ` / ${e.word_limit}` : ''} words
                  </span>
                  <span className={`tag st-chip st-${e.status}`}>{ESSAY_STATUS_LABELS[e.status]}</span>
                </div>
              ))}
            </div>
          )}
          {essaysEditable && (
            <div className="act" style={{ marginTop: 12 }}>
              <Link className="linkish" to="/app/essays/uc">
                {piqs.length === 0
                  ? 'Choose your four questions →'
                  : piqs.length < UC_PIQ_CHOOSE
                    ? 'Choose the rest →'
                    : 'All eight questions →'}
              </Link>
            </div>
          )}
        </section>
      )}

      <section className="card card-pad" style={{ marginBottom: 18 }}>
        <div className="u-spread" style={{ marginBottom: essays.length ? 12 : 4 }}>
          <h2 className="card-title">Essays &amp; supplements</h2>
          {essaysEditable && (
            <button className="btn btn-secondary btn-sm" onClick={() => setAddingEssay(true)}>
              <Plus /> Add essay
            </button>
          )}
        </div>
        {essays.length === 0 ? (
          <p className="u-sm u-muted">
            {/* The generic invitation is actively wrong on a UC page: an essay
                pinned to this campus is invisible on every other UC. */}
            {isUC ? (
              <>No campus-specific essays — UC does not ask for them. Your Personal Insight
                Questions are above.</>
            ) : (
              <>
                No essays tied to {school.name} yet.
                {essaysEditable
                  ? ' Add one here — or pick this school when you create an essay — and it’ll gather on this page.'
                  : ''}
              </>
            )}
          </p>
        ) : (
          <div className="essay-grid">
            {essays.map((e) => (
              <Link key={e.id} to={`/app/essays/${e.id}`} className="essay-card card card-hover">
                <span className={`chip st-chip st-${e.status}`}>{ESSAY_STATUS_LABELS[e.status]}</span>
                <strong className="essay-card-title">{e.title}</strong>
                {e.prompt && <p className="essay-card-prompt">{e.prompt}</p>}
                <div className="essay-card-foot">
                  <span className="u-xs u-tabular u-muted">
                    {wordCount(e.content)}
                    {e.word_limit ? ` / ${e.word_limit}` : ''} words
                  </span>
                  {e.last_edited_at && (
                    <span className="u-xs u-faint" style={{ marginLeft: 'auto' }}>
                      {fmtAgo(e.last_edited_at)}
                    </span>
                  )}
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>

      <div className="detail-grid">
        <div className="u-stack">
          <section className="card card-pad">
            <h2 className="card-title">Notes</h2>
            <textarea
              className="textarea"
              style={{ marginTop: 10, minHeight: 120 }}
              placeholder="Impressions, campus visit notes, pros & cons…"
              value={notes}
              disabled={!editable}
              onChange={(e) => {
                setNotes(e.target.value)
                saveNotes(school.id, e.target.value)
              }}
            />
          </section>
        </div>

        <div className="u-stack">
          <section className="card card-pad stat-card">
            <h2 className="card-title">By the numbers</h2>
            <dl className="stat-list u-tabular">
              <div>
                <dt>Acceptance</dt>
                <dd>{fmtPct(school.acceptance_rate)}</dd>
              </div>
              {school.acceptance_rate_ed != null && (
                <div>
                  <dt>ED acceptance</dt>
                  <dd>{fmtPct(school.acceptance_rate_ed)}</dd>
                </div>
              )}
              {school.acceptance_rate_rd != null && (
                <div>
                  <dt>RD acceptance</dt>
                  <dd>{fmtPct(school.acceptance_rate_rd)}</dd>
                </div>
              )}
              {/* UC IS TEST-BLIND, AND A DASH HERE LIES ABOUT WHY.
                  Every UC row in the catalog has empty SAT/ACT columns, so these
                  two read "—" — which says "we don't have that number" when the
                  truth is "the number does not exist, because UC does not look".
                  A student who sees a dash goes hunting for it. (Note this is
                  NOT a reason to suppress the fit chip: `scoreFit()` already
                  returns null for every UC precisely because those columns are
                  empty, and a looser rule would strip a CORRECT chip from
                  Dominican University of California, which has real data.) */}
              <div>
                <dt>SAT mid-50%</dt>
                <dd>
                  {isUC ? 'Not considered' : school.sat_low != null ? `${school.sat_low}–${school.sat_high}` : '—'}
                </dd>
              </div>
              <div>
                <dt>ACT mid-50%</dt>
                <dd>
                  {isUC ? 'Not considered' : school.act_low != null ? `${school.act_low}–${school.act_high}` : '—'}
                </dd>
              </div>
              {/* "Sticker cost" alone was the OUT-OF-STATE figure for every
                  public university, and the in-state one — already in the
                  catalog — was thrown away on add. Michigan read $86,405
                  against an in-state $39,699. Both are kept since 000051; which
                  of them LEADS is now the student's to say (000057). */}
              <div>
                <dt>{sticker?.label ?? COST_BASIS_UNKNOWN_LABEL}</dt>
                <dd>{sticker ? fmtMoney(sticker.amount) : '—'}</dd>
              </div>
              {sticker?.other && (
                <div>
                  <dt>{sticker.other.label}</dt>
                  <dd className="u-faint">{fmtMoney(sticker.other.amount)}</dd>
                </div>
              )}
            </dl>

            {/* The choice, offered only where there is one to make. A school
                with a single published rate gets no toggle — see hasTwoRates(). */}
            {twoRates && (
              <div style={{ marginTop: 12 }}>
                <div className="seg" role="group" aria-label="Which tuition rate applies">
                  {(['in_state', 'out_of_state'] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      aria-pressed={appliedResidency === r}
                      disabled={!editable}
                      onClick={() =>
                        patch(
                          // Clicking the rate that is already applied clears the
                          // override rather than pinning it — otherwise the row
                          // silently stops following a corrected home state.
                          { residency: school.residency === r ? null : r },
                          `set ${school.name} to the ${RESIDENCY_LABELS[r].toLowerCase()} rate`,
                        )
                      }
                    >
                      {RESIDENCY_LABELS[r]}
                    </button>
                  ))}
                </div>
                <p className="u-xs u-faint" style={{ marginTop: 8 }}>
                  {appliedResidency == null ? (
                    isOwner ? (
                      <>
                        This school charges two different rates.{' '}
                        <Link to="/app/settings">Set your home state</Link> and every public
                        university follows it, or pick one here just for {school.name}.
                      </>
                    ) : (
                      <>
                        This school charges two different rates. Which one applies follows the
                        student’s home state, which isn’t set yet.
                      </>
                    )
                  ) : override ? (
                    <>
                      Set by hand for {school.name}
                      {homeStateName ? `, overriding ${homeStateName} residency` : ''}. Click it
                      again to go back to following the home state.
                    </>
                  ) : (
                    <>
                      Following {homeStateName ?? 'the home state'} residency. Pick the other one
                      to override it here — reciprocity like WUE or a parent in another state.
                    </>
                  )}
                </p>
              </div>
            )}
            {/* What the figure MEASURES, as distinct from which rate it is.
                A bulk catalog row is tuition and fees only, so the number
                above excludes housing, food and books — the single most
                expensive thing a student can misread here (000058). */}
            {sticker && costBasisNote(costBasis) && (
              <p className="u-xs u-faint" style={{ marginTop: 10 }}>
                <CircleDollarSign className="inline-icon" style={{ width: 11, height: 11, verticalAlign: '-1.5px' }} />{' '}
                {costBasisNote(costBasis)}
              </p>
            )}
            {isUC && (
              <p className="u-xs u-faint" style={{ marginTop: 10 }}>
                UC is test-blind — SAT and ACT scores are not considered in admission or
                scholarship decisions.
              </p>
            )}
            {fit && (
              <p className="u-xs u-faint" style={{ marginTop: 10 }}>
                <UserRound className="inline-icon" style={{ width: 11, height: 11, verticalAlign: '-1.5px' }} /> Fit
                compares {isSupportingAdult ? `${ownerName ?? 'this student'}’s` : 'your'} scores
                in <Link to="/app/profile">Profile</Link> to reported ranges — informational,
                never a prediction.
              </p>
            )}
          </section>

          {canView('schools') && (
            <section className="card card-pad">
              <CommentThread
                entityType="school"
                entityId={school.id}
                entityLabel={school.name}
                link={`/app/schools/${school.id}`}
              />
            </section>
          )}
        </div>
      </div>

      {deleting && (
        <ConfirmDialog
          title={`Remove ${school.name}?`}
          message="This removes the school, its requirements, and its comments from the workspace. Essays tied to it are kept — they just stop pointing at this school."
          confirmLabel="Remove"
          onConfirm={removeSchool}
          onClose={() => setDeleting(false)}
        />
      )}

      {reqDialog && id && (
        <RequirementDialog
          req={reqDialog.req}
          listSchoolId={id}
          position={reqs.length}
          onSaved={absorbReq}
          onRemoved={(rid) => setReqs((list) => list.filter((x) => x.id !== rid))}
          onClose={() => setReqDialog(null)}
        />
      )}

      {addingEssay && (
        <EssayInfoDialog
          defaultKind="supplement"
          defaultSchoolId={school.id}
          onClose={() => setAddingEssay(false)}
        />
      )}
    </div>
  )
}
