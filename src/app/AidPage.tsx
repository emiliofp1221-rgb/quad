import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { CircleDollarSign, ExternalLink, HandCoins, Pencil, Plus, Trash2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useWorkspace, useTableVersion } from '../lib/workspace-context'
import { logActivity } from '../lib/activity'
import { costBasesMixed, MIXED_BASIS_NOTE } from '../lib/cost-basis'
import { fmtDate, fmtDaysUntil, fmtMoney, safeExternalUrl } from '../lib/utils'
import { UC_FEE_WAIVER_CAMPUSES, isUCSchool, ucFees, ucSchools } from '../lib/uc'
import { hasTwoRates } from '../lib/tuition'
import { AID_TASKS_ADDED, COST_CELL_LABELS, COST_ROW_NAMES, HOME_STATE_PROMPT, SCHOLARSHIP_ROW_NAMES, UC_FEES_COPY } from './aid-copy'
import { HOME_STATE_SETTINGS_PATH } from '../lib/settings-tabs'
import { Dialog, EmptyState, useToast } from '../components/ui'
import { StickerCost } from '../components/StickerCost'
import type { ListSchool, Scholarship } from '../lib/types'

const SCH_STATUS: Record<Scholarship['status'], string> = {
  found: 'Found',
  applying: 'Applying',
  submitted: 'Submitted',
  won: 'Won',
  lost: 'Not this time',
}

/**
 * A scholarship's information. Passing `scholarship` puts it in edit mode.
 *
 * Create-only until v0.28.1 — the status dropdown on the row was the whole of
 * what could change afterwards, so a deadline typed wrong, an amount that
 * turned out to be different, or a link that moved could only be fixed by
 * deleting the row and losing its status with it.
 */
function ScholarshipDialog({
  scholarship,
  onSaved,
  onClose,
}: {
  scholarship?: Scholarship
  onSaved?: () => void
  onClose: () => void
}) {
  const { wsId, session } = useWorkspace()
  const toast = useToast()
  const [name, setName] = useState(scholarship?.name ?? '')
  const [amount, setAmount] = useState(scholarship?.amount?.toString() ?? '')
  const [deadline, setDeadline] = useState(scholarship?.deadline ?? '')
  const [url, setUrl] = useState(scholarship?.url ?? '')
  const [notes, setNotes] = useState(scholarship?.notes ?? '')
  const [saving, setSaving] = useState(false)

  async function save() {
    if (!wsId || !session || !name.trim()) return
    const fields = {
      name: name.trim(),
      amount: amount ? Number(amount) : null,
      deadline: deadline || null,
      url: url || null,
      notes,
    }
    setSaving(true)
    if (scholarship) {
      // .select() and check the row: an RLS-refused UPDATE is filtered to zero
      // rows and returns `error: null`, so `if (error)` alone reports success.
      const { data, error } = await supabase
        .from('scholarships')
        .update(fields)
        .eq('id', scholarship.id)
        .select()
        .maybeSingle()
      setSaving(false)
      if (error || !data) {
        toast('Could not save the scholarship')
        return
      }
      onSaved?.()
      onClose()
      return
    }
    const { error } = await supabase.from('scholarships').insert({
      workspace_id: wsId,
      ...fields,
      created_by: session.user.id,
    })
    setSaving(false)
    if (error) {
      toast('Could not add the scholarship')
      return
    }
    logActivity({
      workspaceId: wsId,
      actorId: session.user.id,
      verb: 'scholarship_added',
      summary: `added the ${name.trim()} scholarship`,
      // finance module — so the scholarship name is hidden from finance-denied
      // roles in the feed (LOW-1).
      entityType: 'scholarship',
    })
    onSaved?.()
    onClose()
  }

  return (
    <Dialog
      title={scholarship ? 'Scholarship' : 'Track a scholarship'}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={!name.trim() || saving}>
            {scholarship ? 'Save' : 'Add'}
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">Name</span>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Coca-Cola Scholars…" autoFocus />
      </label>
      <div className="u-row" style={{ gap: 12 }}>
        <label className="field" style={{ flex: 1 }}>
          <span className="field-label">Amount</span>
          <input className="input" type="number" min={0} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="20000" />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span className="field-label">Deadline</span>
          <input className="input" type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
        </label>
      </div>
      <label className="field">
        <span className="field-label">Link</span>
        <input className="input" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
      </label>
      <label className="field">
        <span className="field-label">Notes / requirements</span>
        <textarea className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
    </Dialog>
  )
}

export default function AidPage() {
  const {
    wsId, session, members, workspace, isOwner,
    canEdit, canView, canComment, isSupportingAdult, ownerName,
  } = useWorkspace()
  const toast = useToast()
  /* The nav hides this page from a finance-denied role and nothing stopped that
     role typing the URL. RLS held — no row ever leaked — but the page then
     reduced over the empty set and printed "Application fees due $0" as a fact,
     under a subtitle promising the money is shared "with the right people, and
     only the right people". Same gate as DecisionsPage. */
  const seeMoney = canView('finance')
  const version = useTableVersion('list_schools', 'list_school_finance', 'scholarships', 'tasks')
  const [schools, setSchools] = useState<ListSchool[]>([])
  const [scholarships, setScholarships] = useState<Scholarship[]>([])
  /** `{}` tracks a new one, `{ scholarship }` edits it — null means closed. */
  const [dialog, setDialog] = useState<{ scholarship?: Scholarship } | null>(null)
  const [aidTasksAdded, setAidTasksAdded] = useState(false)
  const schoolEditable = canEdit('schools')

  const load = useCallback(async () => {
    if (!wsId) return
    const [ls, lf, sc, tk] = await Promise.all([
      supabase.from('list_schools').select('*').eq('workspace_id', wsId).order('position'),
      supabase.from('list_school_finance').select('*').eq('workspace_id', wsId),
      supabase.from('scholarships').select('*').eq('workspace_id', wsId).order('deadline', { ascending: true, nullsFirst: false }),
      supabase.from('tasks').select('title').eq('workspace_id', wsId).ilike('title', '%FAFSA%'),
    ])
    // net_price/app_fee/fee_waived live in the finance-gated list_school_finance
    // table (MED-2); overlay them so the read sites (s.net_price, …) are unchanged.
    // A finance-denied caller gets no rows here, so those stay absent.
    const fin = new Map(
      ((lf.data as Array<Record<string, number | boolean | string | null>>) ?? []).map((f) => [f.list_school_id as string, f]),
    )
    setSchools(
      ((ls.data as ListSchool[]) ?? []).map((s) => {
        const f = fin.get(s.id)
        return f
          ? { ...s, net_price: f.net_price as number | null, app_fee: f.app_fee as number | null, fee_waived: !!f.fee_waived }
          : s
      }),
    )
    setScholarships((sc.data as Scholarship[]) ?? [])
    setAidTasksAdded(((tk.data as Array<{ title: string }>) ?? []).length > 0)
  }, [wsId])

  useEffect(() => {
    load()
  }, [load, version])

  const SCHOOL_FINANCE_KEYS = ['net_price', 'app_fee', 'fee_waived']

  async function patchSchool(id: string, fields: Partial<ListSchool>) {
    setSchools((list) => list.map((s) => (s.id === id ? { ...s, ...fields } : s)))
    // Finance fields -> finance-gated list_school_finance (MED-2); anything else
    // stays on list_schools. AidPage only patches finance today, but split defensively.
    const fin: Record<string, unknown> = {}
    const base: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(fields)) {
      if (SCHOOL_FINANCE_KEYS.includes(k)) fin[k] = v
      else base[k] = v
    }
    if (Object.keys(base).length) await supabase.from('list_schools').update(base).eq('id', id)
    if (Object.keys(fin).length) {
      await supabase.from('list_school_finance').upsert({ list_school_id: id, workspace_id: wsId, ...fin })
    }
  }

  async function setSchStatus(s: Scholarship, status: Scholarship['status']) {
    await supabase.from('scholarships').update({ status }).eq('id', s.id)
    if (status === 'won' && wsId && session) {
      logActivity({
        workspaceId: wsId,
        actorId: session.user.id,
        verb: 'scholarship_won',
        summary: `won the ${s.name} scholarship 🎉`,
        // finance module — hidden from finance-denied roles in the feed (LOW-1).
        entityType: 'scholarship',
        entityId: s.id,
      })
    }
  }

  async function addAidTasks() {
    if (!wsId || !session) return
    const supporter = members.find((m) => m.role === 'supporter')
    const rows = [
      { title: 'File the FAFSA', notes: 'fafsa.gov — opens Oct 1. Most schools require it for any aid.' },
      { title: 'Check CSS Profile requirements', notes: 'Many private colleges require the CSS Profile on top of the FAFSA.' },
    ].map((r, i) => ({
      workspace_id: wsId,
      title: r.title,
      notes: r.notes,
      assigned_to: supporter?.user_id ?? null,
      created_by: session.user.id,
      position: i,
    }))
    const { error } = await supabase.from('tasks').insert(rows)
    if (error) toast('Could not add tasks')
    else {
      toast(supporter ? `Aid tasks added — assigned to ${supporter.profile?.name}` : AID_TASKS_ADDED)
      setAidTasksAdded(true)
    }
  }

  /* Never render a total computed from an RLS-filtered set as a plain number.
     A fee is OPTIONAL and typed by hand, so an empty column means "nobody has
     entered these", not "they are free" — twelve schools with nothing entered
     rendered "$0". Count what the total actually covers and say so. */
  /* UC campuses are left out (#180): the "UC application (estimate)" row is the
     only place UC fees are described, because it alone knows UC's per-campus
     and waiver rules. Counting them here too gave one campus two statuses and
     put a fee typed on a UC row into both figures. */
  const feeSchools = schools.filter((s) => !isUCSchool(s))
  const priced = feeSchools.filter((s) => !s.fee_waived && s.app_fee != null)
  const waived = feeSchools.filter((s) => s.fee_waived).length
  const untracked = feeSchools.length - priced.length - waived
  const feesTotal = priced.reduce((n, s) => n + (s.app_fee ?? 0), 0)
  const mixedCostBasis = costBasesMixed(schools)

  /* How many schools on this list publish two different rates — the only ones a
     home state changes anything for. */
  const twoRateCount = schools.filter(hasTwoRates).length

  /* UC is one application charged per campus. Nine campuses is nine fees, and
     the waiver stops at four — the arithmetic nobody does until the bill. */
  const ucCampuses = ucSchools(schools)
  const ucCampusCount = ucCampuses.length
  const ucFee = ucFees({
    campuses: ucCampusCount,
    // A student who ticked "fee waived" on any UC is telling us they have one.
    hasWaiver: ucCampuses.some((s) => s.fee_waived),
  })

  if (!seeMoney) {
    return (
      <div className="psheet wide page rise-in">
        <div className="ph">
          <div>
            <h1 className="page-title">Aid &amp; costs</h1>
          </div>
        </div>
        <EmptyState icon={<CircleDollarSign />} title="Money is hidden for you">
          The student's costs, application fees and scholarships aren't shared with your
          role. The owner can change that on the People page, per module.
        </EmptyState>
      </div>
    )
  }

  return (
    <div className="psheet wide page rise-in">
      <div className="ph">
        <div>
          <h1 className="page-title">Aid &amp; costs</h1>
          <p className="ph-sub">
            The money side, shared with the right people — and only the right people.
          </p>
        </div>
        {canComment('planning') && !aidTasksAdded && (
          <button className="btn btn-secondary" onClick={addAidTasks}>
            <HandCoins /> Add FAFSA &amp; CSS tasks
          </button>
        )}
      </div>

      {/* Was "Application fees & cost of attendance", which was untrue for
          1,573 of the 1,971 catalog rows: those hold tuition and fees only.
          The heading no longer claims a unit the rows underneath may not be
          in — each row says which it is instead (000058). */}
      <h2 className="section-title rule-head-h" style={{ marginTop: 0 }}>
        Application fees &amp; yearly costs
      </h2>
      {schools.length === 0 ? (
        <EmptyState icon={<CircleDollarSign />} title="No schools yet">
          Add schools to the list and their costs will gather here.
        </EmptyState>
      ) : (
        <div className="card table-scroll aid-costs-scroll">
          <table className="table aid-costs">
            <thead>
              <tr>
                <th>School</th>
                <th>App fee</th>
                <th>Waived?</th>
                <th>Yearly cost</th>
                <th>{isSupportingAdult ? 'Net price est.' : 'Your net price est.'}</th>
              </tr>
            </thead>
            <tbody>
              {schools.map((s) => (
                <tr key={s.id}>
                  {/* At ≤767px each row stacks into a block (#178, app.css). The
                      cell labels show only there, where thead is hidden. The
                      control labels are aria-hidden: each control's name
                      already starts with the same words (COST_ROW_NAMES). */}
                  <td className="aid-name-cell">
                    <strong>{s.name}</strong>
                  </td>
                  <td className="aid-fee-cell">
                    <span className="aid-cell-label" aria-hidden="true">
                      {COST_CELL_LABELS.appFee}
                    </span>
                    <input
                      className="input cost-input u-tabular"
                      type="number"
                      min={0}
                      disabled={!schoolEditable}
                      value={s.app_fee ?? ''}
                      placeholder="—"
                      aria-label={COST_ROW_NAMES.appFee(s.name)}
                      onChange={(e) =>
                        patchSchool(s.id, { app_fee: e.target.value === '' ? null : Number(e.target.value) })
                      }
                    />
                  </td>
                  <td className="aid-waived-cell">
                    <span className="aid-cell-label" aria-hidden="true">
                      {COST_CELL_LABELS.waived}
                    </span>
                    <button
                      className="switch"
                      role="switch"
                      aria-checked={s.fee_waived}
                      disabled={!schoolEditable}
                      onClick={() => patchSchool(s.id, { fee_waived: !s.fee_waived })}
                      aria-label={COST_ROW_NAMES.waived(s.name)}
                    />
                  </td>
                  <td className="u-tabular aid-yearly-cell">
                    {/* Readable, not aria-hidden: once the stacked layout drops
                        table semantics, this is what says which figure this is. */}
                    <span className="aid-cell-label">{COST_CELL_LABELS.yearly}</span>
                    <StickerCost school={s} homeState={workspace?.home_state ?? null} />
                  </td>
                  <td className="aid-net-cell">
                    <span className="aid-cell-label" aria-hidden="true">
                      {COST_CELL_LABELS.netPrice}
                    </span>
                    <input
                      className="input cost-input u-tabular"
                      type="number"
                      min={0}
                      disabled={!schoolEditable}
                      value={s.net_price ?? ''}
                      placeholder="run NPC →"
                      aria-label={COST_ROW_NAMES.netPrice(s.name)}
                      onChange={(e) =>
                        patchSchool(s.id, { net_price: e.target.value === '' ? null : Number(e.target.value) })
                      }
                    />
                  </td>
                </tr>
              ))}
              {/* Hidden when every school is a UC: the UC row below gives the
                  only fee figure there is (#180, copywriter's call). */}
              {feeSchools.length > 0 && (
              <tr className="aid-total-row">
                <td className="u-strong">Application fees due</td>
                <td className="u-strong u-tabular" colSpan={4}>
                  {priced.length === 0 ? (
                    <span className="quiet">
                      Not tracked — no fee entered for{' '}
                      {ucCampusCount > 0
                        ? UC_FEES_COPY.nonUcNoun(feeSchools.length)
                        : feeSchools.length === 1 ? 'this school' : 'any of these schools'}
                      {waived > 0 ? ` (${waived} waived)` : ''}
                      {ucCampusCount > 0 ? UC_FEES_COPY.pointer : ''}
                    </span>
                  ) : (
                    <>
                      {fmtMoney(feesTotal)}
                      <span className="u-xs u-faint" style={{ marginLeft: 8 }}>
                        across {priced.length} of {feeSchools.length}
                        {waived > 0 ? ` · ${waived} waived` : ''}
                        {untracked > 0 ? ` · ${untracked} not tracked` : ''}
                        {ucCampusCount > 0 ? UC_FEES_COPY.pointer : ''}
                      </span>
                    </>
                  )}
                </td>
              </tr>
              )}
              {/* UC charges PER CAMPUS on one application — the part that
                  surprises people, because everything else about UC is "one".
                  Shown as an estimate with the arithmetic visible, and only when
                  a UC is actually on the list. The per-campus fee is a published
                  number that changes yearly, so it is labelled an estimate
                  rather than folded into the total above, which is money the
                  student typed in themselves. */}
              {ucCampusCount > 0 && (
                <tr className="aid-total-row">
                  <td className="u-strong">UC application (estimate)</td>
                  <td className="u-tabular" colSpan={4}>
                    {fmtMoney(ucFee.total)}
                    <span className="u-xs u-faint" style={{ marginLeft: 8 }}>
                      {ucFee.charged} × {fmtMoney(ucFee.perCampus)} per campus
                      {ucFee.waived > 0 ? ` · ${ucFee.waived} covered by the waiver` : ''}
                      {ucFee.waived === 0 && ucCampusCount > UC_FEE_WAIVER_CAMPUSES
                        ? ` · a waiver would cover ${UC_FEE_WAIVER_CAMPUSES}`
                        : ''}
                    </span>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {/* A public university quotes two prices, and until Quad is told where the
          student lives it cannot say which one is theirs — so it shows both and
          names neither. The prompt is the shortest route to the fix; without it
          the out-of-state figure just sits there looking authoritative. Counted,
          not asserted: it only appears when the list actually contains a school
          with two rates. */}
      {twoRateCount > 0 && !workspace?.home_state && (
        <p className="u-xs u-faint" style={{ marginTop: 8 }}>
          {twoRateCount === 1 ? 'One school here charges' : `${twoRateCount} schools here charge`} a
          different rate in-state.{' '}
          {isOwner ? (
            <>
              <Link to={HOME_STATE_SETTINGS_PATH}>{HOME_STATE_PROMPT.link}</Link> and Quad will lead with the rate
              that applies.
            </>
          ) : (
            'Both rates are shown until the student sets their home state in Settings.'
          )}
        </p>
      )}
      {/* A different warning from the one above, and both can be true at once:
          that one is about WHICH rate applies, this is about what the figures
          MEASURE. Only shown when the list really does mix units — a list that
          is all cost-of-attendance is comparable and needs no hedge. */}
      {mixedCostBasis && (
        <p className="u-xs u-faint" style={{ marginTop: 8 }}>
          <CircleDollarSign className="inline-icon" style={{ width: 11, height: 11, verticalAlign: '-1.5px' }} />{' '}
          {MIXED_BASIS_NOTE}
        </p>
      )}
      <p className="u-xs u-faint" style={{ marginTop: 8 }}>
        “Net price est.” is what each school's own net-price calculator says
        {isSupportingAdult ? ` ${ownerName ?? 'the student'}’s family` : ' your family'} would
        actually pay — worth 10 minutes per school.
      </p>

      <div className="u-spread" style={{ margin: '30px 0 12px' }}>
        <h2 className="section-title rule-head-h" style={{ margin: 0 }}>
          Scholarships
        </h2>
        {canComment('finance') && (
          <button className="btn btn-secondary btn-sm" onClick={() => setDialog({})}>
            <Plus /> Track one
          </button>
        )}
      </div>

      {scholarships.length === 0 ? (
        <EmptyState icon={<HandCoins />} title="No scholarships tracked">
          Log every opportunity with its deadline — the whole family can add finds.
        </EmptyState>
      ) : (
        <div className="u-stack" style={{ gap: 8 }}>
          {scholarships.map((s) => (
            <div className="card sch-row" key={s.id}>
              <div className="sch-text">
                {/* The name flows as text, so the link icon follows its last
                    word; the word joiner keeps the icon from wrapping alone. */}
                <div className="sch-name">
                  <strong>{s.name}</strong>
                  {safeExternalUrl(s.url) && (
                    <>
                      {'\u2060'}
                      <a
                        className="sch-link"
                        href={safeExternalUrl(s.url)!}
                        target="_blank"
                        rel="noreferrer noopener"
                        aria-label={SCHOLARSHIP_ROW_NAMES.link(s.name)}
                      >
                        <ExternalLink style={{ width: 13, height: 13 }} />
                      </a>
                    </>
                  )}
                </div>
                <span className="u-xs u-muted">
                  {[
                    s.amount != null && fmtMoney(s.amount),
                    s.deadline && `due ${fmtDate(s.deadline)} (${fmtDaysUntil(s.deadline)})`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {s.notes && <p className="u-sm u-muted">{s.notes}</p>}
              </div>
              <select
                className="select"
                style={{ width: 130, height: 32 }}
                aria-label={SCHOLARSHIP_ROW_NAMES.status(s.name)}
                value={s.status}
                disabled={!canComment('finance')}
                onChange={(e) => setSchStatus(s, e.target.value as Scholarship['status'])}
              >
                {Object.entries(SCH_STATUS).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
              {/* Same gate as `scholarships_update` in RLS — comment on finance,
                  which is also who may add one. Delete stays narrower. */}
              {canComment('finance') && (
                <button
                  className="btn-icon"
                  aria-label={`Edit ${s.name}`}
                  data-tip="Edit details"
                  onClick={() => setDialog({ scholarship: s })}
                >
                  <Pencil />
                </button>
              )}
              {canEdit('finance') && (
                <button
                  className="btn-icon"
                  aria-label={SCHOLARSHIP_ROW_NAMES.remove(s.name)}
                  onClick={() => supabase.from('scholarships').delete().eq('id', s.id).then(() => load())}
                >
                  <Trash2 />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {dialog && (
        <ScholarshipDialog
          scholarship={dialog.scholarship}
          onSaved={load}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  )
}
