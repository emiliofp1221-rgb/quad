import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Flag, Milestone, PartyPopper, RotateCcw } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useWorkspace, useTableVersion } from '../lib/workspace-context'
import { logActivity, notifyUsers } from '../lib/activity'
import { decisionRecipients, outcomeNoticeRecipients } from '../lib/decision-recipients'
import { studentDecisionsPath } from '../lib/caseload-signals'
import { cls, fmtMoney } from '../lib/utils'
import { PLANNER_LINKS } from '../lib/deadlines-shape'
import { ConfirmDialog, EmptyState, useToast } from '../components/ui'
import { confettiBurst } from '../components/confetti'
import { MoneyInput } from '../components/MoneyInput'
import type { Decision, ListSchool } from '../lib/types'
import { DECISION_COPY, OUTCOMES, appStatusForOutcome, decisionGroupLabel, decisionRowStatus } from './decisions-copy'
import { decisionsRow } from './decisions-row'
import { AID_SAVE_DELAY_MS, latestSaver } from './latest-save'

const ENROLL_TASKS = [
  'Pay the enrollment deposit',
  'Apply for housing',
  'Register for orientation',
  'Submit immunization forms',
  'Send final transcript',
]

export default function DecisionsPage() {
  const { wsId, session, members, canEdit, canView, isSupportingAdult, ownerName } = useWorkspace()
  const toast = useToast()
  const version = useTableVersion('list_schools', 'decisions', 'decision_aid')
  const [schools, setSchools] = useState<ListSchool[]>([])
  const [decisions, setDecisions] = useState<Map<string, Decision>>(new Map())
  const [uncommitting, setUncommitting] = useState<ListSchool | null>(null)
  const editable = canEdit('decisions')
  // The bell names the workspace's student, never whoever pressed the button
  // (#131): the owner's full name, like other bell lines, else ownerName.
  const studentName = members.find((m) => m.role === 'owner')?.profile?.name?.trim() || ownerName
  const seeMoney = canView('finance')

  const load = useCallback(async () => {
    if (!wsId) return
    const [ls, dc, da] = await Promise.all([
      supabase.from('list_schools').select('*').eq('workspace_id', wsId).order('position'),
      supabase.from('decisions').select('*').eq('workspace_id', wsId),
      supabase.from('decision_aid').select('*').eq('workspace_id', wsId),
    ])
    setSchools((ls.data as ListSchool[]) ?? [])
    // Aid figures live in the finance-gated decision_aid table (MED-1); overlay
    // them onto each decision so the read sites (d.coa, d.aid_grants, …) are
    // unchanged. A finance-denied caller gets no decision_aid rows, so the aid
    // stays absent — which the UI already hides behind its `seeMoney` gate.
    const aid = new Map(
      ((da.data as Array<Record<string, number | string | null>>) ?? []).map((a) => [a.list_school_id as string, a]),
    )
    setDecisions(
      new Map(
        ((dc.data as Decision[]) ?? []).map((d) => {
          const a = aid.get(d.list_school_id)
          return [
            d.list_school_id,
            a
              ? {
                  ...d,
                  coa: a.coa as number | null,
                  aid_grants: a.aid_grants as number | null,
                  aid_work_study: a.aid_work_study as number | null,
                  aid_loans: a.aid_loans as number | null,
                }
              : d,
          ]
        }),
      ),
    )
  }, [wsId])

  useEffect(() => {
    load()
  }, [load, version])

  const FINANCE_KEYS: Array<keyof Decision> = ['coa', 'aid_grants', 'aid_work_study', 'aid_loans']

  // The newest decisions, for saves that run after the render that queued them.
  const latest = useRef(decisions)
  useEffect(() => {
    latest.current = decisions
  }, [decisions])

  /**
   * Offer figures save once typing pauses, on blur, and before Commit (#160),
   * one save per figure in flight at a time, each sending the newest figure.
   * So a burst sends one save, and an earlier, shorter figure never lands last.
   */
  const [aidSaver] = useState(() =>
    latestSaver<{ schoolId: string; workspaceId: string; key: keyof Decision; n: number | null }>(
      async (_k, { schoolId, workspaceId, key, n }) => {
        // decision_aid references the decisions row, so make sure it exists. Insert
        // only: this save carries no decisions change, and overwriting would put
        // back an outcome or commitment saved since it was queued.
        const d = latest.current.get(schoolId) ?? ({ list_school_id: schoolId, workspace_id: workspaceId } as Decision)
        const { error } = await supabase.from('decisions').upsert(decisionsRow(d), { ignoreDuplicates: true })
        if (error) {
          toast(DECISION_COPY.saveFailed)
          return
        }
        // Only this figure (#158): a partial upsert keeps the other columns.
        const { error: ae } = await supabase
          .from('decision_aid')
          .upsert({ list_school_id: schoolId, workspace_id: workspaceId, [key]: n })
        if (ae) toast('Could not save aid')
      },
      AID_SAVE_DELAY_MS,
    ),
  )
  const figureKey = (schoolId: string, key: keyof Decision) => `${schoolId}:${key}`
  // Leaving the page saves what was typed.
  useEffect(() => () => void aidSaver.flushAll(), [aidSaver])

  function setFigure(school: ListSchool, key: keyof Decision, n: number | null) {
    if (!wsId) return
    const workspaceId = wsId
    setDecisions((prev) => {
      const d = prev.get(school.id) ?? ({ list_school_id: school.id, workspace_id: workspaceId } as Decision)
      return new Map(prev).set(school.id, { ...d, [key]: n })
    })
    aidSaver.set(figureKey(school.id, key), { schoolId: school.id, workspaceId, key, n })
  }

  /** Saves the decision. Returns false when the decisions write failed (it already toasted). */
  async function upsert(school: ListSchool, fields: Partial<Decision>): Promise<boolean> {
    if (!wsId) return false
    const existing = decisions.get(school.id)
    const next = { ...(existing ?? { list_school_id: school.id, workspace_id: wsId }), ...fields } as Decision
    setDecisions(new Map(decisions).set(school.id, next))
    // Non-finance fields go to `decisions`; the aid figures go to the
    // finance-gated `decision_aid` child table (MED-1). Split the write.
    const { error } = await supabase.from('decisions').upsert(decisionsRow(next))
    if (error) {
      toast(DECISION_COPY.saveFailed)
      return false
    }
    // Write only the figures this save changed (#158). A partial upsert keeps
    // the other columns, so two saves in flight can't put each other's old
    // value back; a new row gets null for the figures not sent.
    const aid = FINANCE_KEYS.filter((k) => k in fields)
    if (aid.length) {
      const { error: ae } = await supabase.from('decision_aid').upsert({
        list_school_id: next.list_school_id,
        workspace_id: next.workspace_id,
        ...Object.fromEntries(aid.map((k) => [k, fields[k] ?? null])),
      })
      if (ae) toast('Could not save aid')
    }
    return true
  }

  /** The last outcome this page saw saved per school, kept through a clear (#153). */
  const lastOutcome = useRef(new Map<string, NonNullable<Decision['outcome']>>())

  async function setOutcome(school: ListSchool, outcome: Decision['outcome']) {
    const prev = decisions.get(school.id)?.outcome ?? null
    // Pressing the saved outcome clears it, so pressing it again would look new:
    // the bell compares with the last outcome seen, not only the one on screen.
    const last = prev ?? lastOutcome.current.get(school.id) ?? null
    const saved = await upsert(school, {
      outcome,
      decided_on: outcome ? new Date().toISOString().slice(0, 10) : null,
    })
    // Only Accepted/Denied make a school 'decided'; Deferred/Waitlisted mean it
    // decides later (#117). Keep local state in step with the write, so
    // Accepted then Deferred sees 'decided' and puts 'submitted' back.
    const nextStatus = appStatusForOutcome(outcome, school.app_status)
    if (nextStatus) {
      const { error } = await supabase.from('list_schools').update({ app_status: nextStatus }).eq('id', school.id)
      if (!error) setSchools((prev) => prev.map((s) => (s.id === school.id ? { ...s, app_status: nextStatus } : s)))
    }
    // One activity row per outcome set to a new value (#121). Clearing, pressing
    // the saved outcome again, or a failed save writes none. Entity 'decision'
    // so only members who can view Decisions can read the row (activity_select).
    if (saved && outcome && outcome !== prev && wsId && session) {
      logActivity({
        workspaceId: wsId,
        actorId: session.user.id,
        verb: outcome,
        entityType: 'decision',
        entityId: school.id,
        summary: DECISION_COPY.activity(outcome, school.name),
      })
    }
    if (outcome === 'accepted' && wsId && session) confettiBurst()
    // One bell line per outcome set to a new value (#153): never for a clear, a
    // failed save, or the outcome it had before a clear. Accepted reaches every
    // member who can view Decisions (#154); deferred, waitlisted and denied only
    // the advisors among them. The link opens this student's Decisions.
    if (saved && outcome && outcome !== last && wsId && session) {
      notifyUsers({
        workspaceId: wsId,
        actorId: session.user.id,
        userIds: outcomeNoticeRecipients(members, outcome),
        kind: 'decision',
        title: DECISION_COPY.notice(outcome, studentName, school.name),
        link: studentDecisionsPath(wsId),
      })
    }
    if (saved) {
      if (prev) lastOutcome.current.set(school.id, prev)
      if (outcome) lastOutcome.current.set(school.id, outcome)
    }
  }

  // The enrollment checklist belongs to the commitment: remove the tasks we
  // auto-added for a school, but never anything already checked off — an undo
  // shouldn't erase work someone actually did. Returns how many were removed.
  async function removeEnrollmentTasks(schoolId: string) {
    const { data } = await supabase
      .from('tasks')
      .delete()
      .eq('list_school_id', schoolId)
      .in('title', ENROLL_TASKS)
      .neq('status', 'done')
      .select('id')
    return data?.length ?? 0
  }

  async function commit(school: ListSchool) {
    if (!wsId || !session) return
    // Save any figure still being typed for this school first (#160).
    await aidSaver.flushAll((k) => k.startsWith(`${school.id}:`))
    // Only one commitment at a time. Every write sends only the `decisions`
    // columns (the aid figures live in decision_aid), and the screen changes
    // only after the writes succeed (#155): never "Committed" on a failed save.
    const previous = [...decisions].filter(([sid, d]) => d.committed && sid !== school.id).map(([, d]) => d)
    const cleared: Decision[] = []
    let failed = false
    for (const d of previous) {
      const { error } = await supabase.from('decisions').upsert(decisionsRow({ ...d, committed: false }))
      if (error) {
        failed = true
        break
      }
      cleared.push(d)
    }
    const existing = decisions.get(school.id)
    const mine = {
      ...(existing ?? { list_school_id: school.id, workspace_id: wsId }),
      committed: true,
    } as Decision
    if (!failed) {
      const { error } = await supabase.from('decisions').upsert(decisionsRow(mine))
      failed = !!error
    }
    if (failed) {
      // Put back any pick already cleared, so it stays the one commitment. Its
      // enrollment tasks were never touched. If that write fails too, show what
      // the database holds: the pick is no longer committed.
      const next = new Map(decisions)
      for (const d of cleared) {
        const { error } = await supabase.from('decisions').upsert(decisionsRow(d))
        if (error) next.set(d.list_school_id, { ...d, committed: false })
      }
      setDecisions(next)
      toast(DECISION_COPY.saveFailed)
      return
    }
    const next = new Map(decisions)
    for (const d of cleared) next.set(d.list_school_id, { ...d, committed: false })
    next.set(school.id, mine)
    setDecisions(next)
    // The old pick's leftover checklist goes only once the new commitment is saved.
    for (const d of cleared) await removeEnrollmentTasks(d.list_school_id)
    confettiBurst()
    const rows = ENROLL_TASKS.map((t, i) => ({
      workspace_id: wsId,
      title: t,
      list_school_id: school.id,
      created_by: session.user.id,
      position: i,
    }))
    await supabase.from('tasks').insert(rows)
    logActivity({
      workspaceId: wsId,
      actorId: session.user.id,
      verb: 'committed',
      // 'decision', so activity_select hides it from members without Decisions view (#154).
      entityType: 'decision',
      entityId: school.id,
      summary: `committed to ${school.name}! 🎓`,
    })
    notifyUsers({
      workspaceId: wsId,
      actorId: session.user.id,
      userIds: decisionRecipients(members),
      kind: 'decision',
      title: DECISION_COPY.notice('committed', studentName, school.name),
      body: 'Enrollment tasks were added to the board.',
      link: '/app/decisions',
    })
    toast('Committed! Enrollment checklist added to Tasks.')
  }

  // Reverse a commitment — the escape hatch for a wrong pick or a mis-click.
  async function uncommit(school: ListSchool) {
    if (!wsId || !session) return
    await upsert(school, { committed: false })
    const removed = await removeEnrollmentTasks(school.id)
    logActivity({
      workspaceId: wsId,
      actorId: session.user.id,
      verb: 'uncommitted',
      entityType: 'decision',
      entityId: school.id,
      summary: `un-committed from ${school.name}`,
    })
    toast(
      removed > 0
        ? `Commitment cleared — removed ${removed} enrollment ${removed === 1 ? 'task' : 'tasks'}.`
        : 'Commitment cleared.',
    )
  }

  const relevant = schools.filter(
    (s) => s.app_status === 'submitted' || s.app_status === 'decided' || decisions.get(s.id)?.outcome,
  )
  const accepted = relevant.filter((s) => decisions.get(s.id)?.outcome === 'accepted')
  const committedSchool = relevant.find((s) => decisions.get(s.id)?.committed)

  const netCost = (d: Decision | undefined) => {
    if (!d || d.coa == null) return null
    return d.coa - (d.aid_grants ?? 0) - (d.aid_work_study ?? 0)
  }

  return (
    <div className="psheet wide page rise-in">
      <div className="ph">
        <div>
          <h1 className="page-title">Decisions</h1>
          <p className="ph-sub">Outcomes, offers side by side, and the final call.</p>
        </div>
      </div>

      {committedSchool && (
        <div className="commit-banner">
          <PartyPopper />
          <div style={{ flex: 1 }}>
            <strong>Committed to {committedSchool.name}</strong>
            <p className="u-sm" style={{ opacity: 0.85 }}>
              The enrollment checklist is in your <Link to={PLANNER_LINKS.todos} style={{ color: 'inherit', textDecoration: 'underline' }}>to-dos</Link>. Go be great.
            </p>
          </div>
          {editable && (
            <button className="btn btn-sm" onClick={() => setUncommitting(committedSchool)}>
              <RotateCcw /> Undo
            </button>
          )}
        </div>
      )}

      {relevant.length === 0 ? (
        <EmptyState icon={<Milestone />} title="No decisions yet">
          Once applications are submitted, log each outcome here — and when the offers
          come in, compare them side by side.
        </EmptyState>
      ) : (
        <div className="u-stack" style={{ gap: 10 }}>
          {relevant.map((s) => {
            const d = decisions.get(s.id)
            const outcome = d?.outcome ?? null
            return (
              <div className={cls('card card-pad decision-card', outcome && `dec-${outcome}`)} key={s.id}>
                <div className="u-spread" style={{ flexWrap: 'wrap', gap: 10 }}>
                  <div>
                    <strong style={{ fontSize: 'var(--text-md)' }}>{s.name}</strong>
                    <span className="u-sm u-muted"> · {decisionRowStatus(outcome, s.app_status)}</span>
                  </div>
                  <div className="u-row" style={{ flexWrap: 'wrap' }} role="group" aria-label={decisionGroupLabel(s.name)}>
                    {OUTCOMES.map((o) => (
                      <button
                        key={o.value}
                        className={cls('outcome-btn', outcome === o.value && `on ${o.value}`)}
                        aria-pressed={outcome === o.value}
                        disabled={!editable}
                        onClick={() => setOutcome(s, outcome === o.value ? null : o.value)}
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                </div>
                {outcome === 'accepted' && seeMoney && (
                  <div className="offer-fields">
                    {(
                      [
                        ['coa', 'Cost of attendance'],
                        ['aid_grants', 'Grants & scholarships'],
                        ['aid_work_study', 'Work-study'],
                        ['aid_loans', 'Loans offered'],
                      ] as const
                    ).map(([key, label]) => (
                      <label className="field" key={key}>
                        <span className="field-label">{label}</span>
                        <MoneyInput
                          className="cost-input u-tabular"
                          disabled={!editable}
                          value={d?.[key] as number | null | undefined}
                          placeholder="—"
                          onValue={(n) => setFigure(s, key, n)}
                          onBlur={() => void aidSaver.flush(figureKey(s.id, key))}
                        />
                      </label>
                    ))}
                    <div className="field">
                      <span className="field-label">True net / yr</span>
                      <div className="sat-total u-tabular">{fmtMoney(netCost(d))}</div>
                    </div>
                  </div>
                )}
                {outcome === 'accepted' && editable && !d?.committed && (
                  <button
                    className="btn btn-primary btn-sm decision-commit"
                    style={{ alignSelf: 'flex-start' }}
                    onClick={() => commit(s)}
                  >
                    <Flag /> Commit to {s.name}
                  </button>
                )}
                {outcome === 'accepted' && editable && d?.committed && (
                  <div className="u-row" style={{ alignSelf: 'flex-start', alignItems: 'center', gap: 10 }}>
                    <span className="u-sm" style={{ color: 'var(--brand)', fontWeight: 'var(--fw-semibold)' }}>
                      Committed ✓
                    </span>
                    <button className="btn btn-ghost btn-sm" onClick={() => setUncommitting(s)}>
                      <RotateCcw /> Uncommit
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {accepted.length >= 2 && seeMoney && (
        <>
          <h2 className="section-title rule-head-h">Offers side by side</h2>
          <div className="card" style={{ overflowX: 'auto' }}>
            <table className="table">
              <thead>
                <tr>
                  <th />
                  {accepted.map((s) => (
                    <th key={s.id}>{s.name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    ['Cost of attendance', (d: Decision | undefined) => fmtMoney(d?.coa)],
                    ['Grants (free money)', (d: Decision | undefined) => fmtMoney(d?.aid_grants)],
                    ['Work-study', (d: Decision | undefined) => fmtMoney(d?.aid_work_study)],
                    ['Loans (borrowed)', (d: Decision | undefined) => fmtMoney(d?.aid_loans)],
                    ['True net per year', (d: Decision | undefined) => <strong>{fmtMoney(netCost(d))}</strong>],
                  ] as const
                ).map(([label, get]) => (
                  <tr key={label as string}>
                    <td className="compare-label">{label}</td>
                    {accepted.map((s) => (
                      <td key={s.id} className="u-tabular">
                        {get(decisions.get(s.id))}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="u-xs u-faint" style={{ marginTop: 8 }}>
            Grants and work-study reduce what {isSupportingAdult ? `${ownerName ?? 'the student'} pays` : 'you pay'}; loans don't — they defer it.
          </p>
        </>
      )}

      {uncommitting && (
        <ConfirmDialog
          title={`Uncommit from ${uncommitting.name}?`}
          message={`This clears your commitment and removes the enrollment tasks that were added for ${uncommitting.name}. Anything you've already checked off stays on the board — and you can commit again anytime.`}
          confirmLabel="Uncommit"
          onConfirm={() => uncommit(uncommitting)}
          onClose={() => setUncommitting(null)}
        />
      )}
    </div>
  )
}
