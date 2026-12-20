import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  DndContext,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  Eye,
  EyeOff,
  GripVertical,
  Lightbulb,
  PenLine,
  Plus,
  School as SchoolIcon,
  Scale,
  Search,
  Sparkles,
  X,
} from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useWorkspace, useTableVersion } from '../../lib/workspace-context'
import {
  CATEGORY_BLURBS,
  CATEGORY_LABELS,
  ROUND_LABELS,
  addSchool,
  listBalance,
  scoreFit,
  selectivity,
} from '../../lib/schools'
import { searchCatalog } from '../../lib/catalog-search'
import { studentScores, type StudentScores } from '../../lib/profile'
import { logActivity, notifyUsers } from '../../lib/activity'
import { listBalance as balanceCounts } from '../../lib/brief'
import { andList, cap, plural } from '../../lib/brief-copy'
import { cls, fmtDate, fmtPct } from '../../lib/utils'
import { SCHOOL_NO_MATCH_HINT, SCHOOL_RESULT_STAT_LABELS, SUGGEST_COPY } from '../../lib/school-copy'
import { Dialog, EmptyState, Menu, useToast } from '../../components/ui'
import { StickerCost } from '../../components/StickerCost'
import type {
  AcademicProfile,
  CatalogSchool,
  Category,
  ListSchool,
  SchoolSuggestion,
  TestScore,
} from '../../lib/types'
import { outcomeLabel, type Outcome } from '../decisions-copy'

/* ---------------- Add / Suggest dialog ---------------- */

export function SchoolPickerDialog({
  mode,
  onClose,
  onPicked,
  onSaved,
  existingNames,
}: {
  mode: 'add' | 'suggest'
  onClose: () => void
  onPicked?: (s: ListSchool) => void
  /** Called after a successful add or suggestion, so the page can re-read its
      list itself instead of waiting for a realtime event that may never come
      (#48). Never called on a failed insert. */
  onSaved?: () => void
  existingNames: Set<string>
}) {
  const { wsId, session, members, workspace, isSupportingAdult } = useWorkspace()
  const toast = useToast()
  const [q, setQ] = useState('')
  const [results, setResults] = useState<CatalogSchool[]>([])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [searched, setSearched] = useState(false)
  /* Suggest mode only (#184): a click on a result selects it; the Suggest
     button (or Enter in the note) sends the school and the note together.
     The name is fixed at selection, so the custom row can't drift with q. */
  const [selected, setSelected] = useState<{ cat: CatalogSchool | null; name: string } | null>(null)
  // Holds synchronously, so a double press or Enter plus a click sends once.
  const busyRef = useRef(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const noteRef = useRef<HTMLInputElement>(null)
  // Set once a school has been selected, so Change (not the first open,
  // which keeps autoFocus) moves focus back to the search box.
  const wasSelected = useRef(false)
  const formId = useId()
  const selectedId = useId()

  useEffect(() => {
    if (selected) {
      wasSelected.current = true
      noteRef.current?.focus()
    } else if (wasSelected.current) {
      searchRef.current?.focus()
    }
  }, [selected])

  useEffect(() => {
    const term = q.trim()
    if (term.length < 2) {
      setResults([])
      setSearched(false)
      return
    }
    const t = setTimeout(async () => {
      /* Names that start with the term, plus names with ANY of its words,
         ranked locally: see lib/catalog-search.ts for why both (#58). */
      setResults(await searchCatalog(supabase, term))
      setSearched(true)
    }, 220)
    return () => clearTimeout(t)
  }, [q])

  async function pick(cat: CatalogSchool | null) {
    if (!wsId || !session) return
    setBusy(true)
    const name = cat?.name ?? q.trim()
    try {
      const { count } = await supabase
        .from('list_schools')
        .select('*', { count: 'exact', head: true })
        .eq('workspace_id', wsId)
      const school = await addSchool({
        workspaceId: wsId,
        userId: session.user.id,
        catalog: cat ?? undefined,
        customName: name,
        position: count ?? 0,
      })
      toast(`${name} added to ${isSupportingAdult ? 'the' : 'your'} list`)
      onPicked?.(school)
      onSaved?.()
      onClose()
    } catch {
      toast('That didn’t go through — try again')
      setBusy(false)
    }
  }

  /** Suggest mode: sends the selected school with the note (#184). */
  async function send(e: React.FormEvent) {
    e.preventDefault()
    if (busyRef.current || !selected || !wsId || !session) return
    busyRef.current = true
    setBusy(true)
    const { cat, name } = selected
    try {
      const { error } = await supabase.from('school_suggestions').insert({
        workspace_id: wsId,
        catalog_id: cat?.id ?? null,
        name,
        note: note.trim(),
        suggested_by: session.user.id,
      })
      if (error) throw error
      const myName = members.find((m) => m.user_id === session.user.id)?.profile?.name ?? 'Someone'
      if (workspace) {
        notifyUsers({
          workspaceId: wsId,
          actorId: session.user.id,
          userIds: [workspace.owner_id],
          kind: 'suggestion',
          title: `${myName} suggested ${name}`,
          body: note.trim() || undefined,
          link: '/app/schools',
        })
      }
      logActivity({
        workspaceId: wsId,
        actorId: session.user.id,
        verb: 'school_suggested',
        summary: `suggested ${name}`,
      })
      toast(`Suggested ${name}`)
      onSaved?.()
      onClose()
    } catch {
      toast('That didn’t go through — try again')
      busyRef.current = false
      setBusy(false)
    }
  }

  const choose = (cat: CatalogSchool | null) =>
    mode === 'add' ? pick(cat) : setSelected({ cat, name: cat?.name ?? q.trim() })

  return (
    <Dialog
      title={mode === 'add' ? 'Add a school' : 'Suggest a school'}
      onClose={onClose}
      wide
      footer={
        selected && (
          <button
            type="submit"
            form={formId}
            className="btn btn-primary"
            aria-disabled={busy || undefined}
          >
            {SUGGEST_COPY.send}
            <span className="visually-hidden"> {selected.name}</span>
          </button>
        )
      }
    >
      {mode === 'suggest' && (
        <p className="u-muted" style={{ marginTop: -6 }}>
          Suggestions land in the student’s inbox — nothing is added until they accept.
        </p>
      )}
      {selected ? (
        <>
          <div className="school-selected">
            <div className="school-result-id" id={selectedId}>
              <strong>{selected.name}</strong>
              {selected.cat && (selected.cat.city || selected.cat.state) && (
                <span className="u-sm u-muted">
                  {[selected.cat.city, selected.cat.state].filter(Boolean).join(', ')}
                </span>
              )}
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelected(null)}>
              {SUGGEST_COPY.change}
            </button>
          </div>
          <form id={formId} onSubmit={send}>
            <label className="field">
              <span className="field-label">{SUGGEST_COPY.noteLabel}</span>
              <input
                ref={noteRef}
                className="input"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                aria-describedby={selectedId}
              />
            </label>
          </form>
        </>
      ) : (
        <>
      <div className="school-search">
        <Search />
        <input
          ref={searchRef}
          className="input"
          placeholder="Search 1,900+ U.S. colleges…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoFocus
        />
      </div>
      <div className="school-results">
        {results.map((r) => {
          const taken = existingNames.has(r.name.toLowerCase())
          return (
            <button
              key={r.id}
              className="school-result"
              disabled={taken || busy}
              onClick={() => choose(r)}
            >
              <div className="school-result-id">
                <strong>{r.name}</strong>
                <span className="u-sm u-muted">
                  {[r.city, r.state].filter(Boolean).join(', ')}
                </span>
              </div>
              <span className="school-result-stats u-tabular">
                {/* Each figure's label is in the DOM for screen readers; the
                    tooltip span is aria-hidden so its ::after text can't
                    repeat the label in the button's name (#86). */}
                {r.acceptance_rate_overall != null && (
                  <span>
                    <span className="visually-hidden">
                      {SCHOOL_RESULT_STAT_LABELS.acceptance} {fmtPct(r.acceptance_rate_overall)}
                    </span>
                    <span data-tip={SCHOOL_RESULT_STAT_LABELS.acceptance} aria-hidden="true">
                      {fmtPct(r.acceptance_rate_overall)}
                    </span>
                  </span>
                )}
                {r.sat_low != null && r.sat_high != null && (
                  <span>
                    <span className="visually-hidden">
                      {SCHOOL_RESULT_STAT_LABELS.sat} {r.sat_low}–{r.sat_high}
                    </span>
                    <span data-tip={SCHOOL_RESULT_STAT_LABELS.sat} aria-hidden="true">
                      {r.sat_low}–{r.sat_high}
                    </span>
                  </span>
                )}
              </span>
              {taken ? (
                <span className="chip chip-neutral">On list</span>
              ) : (
                <Plus className="school-result-add" />
              )}
            </button>
          )
        })}
        {searched && results.length === 0 && (
          <p className="u-sm u-muted" style={{ padding: '10px 2px' }}>
            No catalog match for “{q.trim()}”.
            <br />
            {SCHOOL_NO_MATCH_HINT}
          </p>
        )}
        {q.trim().length >= 2 && (
          <button className="school-result custom" disabled={busy} onClick={() => choose(null)}>
            <Sparkles />
            {mode === 'add' ? `Add “${q.trim()}” as a custom school` : `Suggest “${q.trim()}”`}
          </button>
        )}
      </div>
        </>
      )}
    </Dialog>
  )
}

/* ---------------- Category chip w/ menu ---------------- */

export function CategoryChip({
  school,
  editable,
  onChange,
}: {
  school: Pick<ListSchool, 'category'>
  editable: boolean
  onChange: (c: Category | null) => void
}) {
  const label = school.category ? CATEGORY_LABELS[school.category] : 'Sort'
  const klass =
    school.category === 'reach'
      ? 'chip-reach'
      : school.category === 'target'
        ? 'chip-target'
        : school.category === 'safety'
          ? 'chip-safety'
          : 'chip-outline'
  if (!editable) {
    return school.category ? <span className={`chip ${klass}`}>{label}</span> : null
  }
  return (
    <Menu
      trigger={(open, toggle) => (
        <button
          className={`chip ${klass}`}
          aria-expanded={open}
          onClick={(e) => {
            e.stopPropagation()
            toggle()
          }}
        >
          {label}
        </button>
      )}
    >
      {(close) => (
        <>
          {/* The menu used to be four bare words. Nothing anywhere in the app
              defined reach, target or safety — see CATEGORY_BLURBS. */}
          {(['reach', 'target', 'safety'] as Category[]).map((c) => (
            <button
              key={c}
              className="menu-item menu-item-def"
              onClick={(e) => {
                e.stopPropagation()
                onChange(c)
                close()
              }}
            >
              <span className="dot" style={{ background: `var(--cat-${c})` }} />
              <span className="def-body">
                <strong>{CATEGORY_LABELS[c]}</strong>
                <span className="def-blurb">{CATEGORY_BLURBS[c]}</span>
              </span>
            </button>
          ))}
          <button
            className="menu-item"
            onClick={(e) => {
              e.stopPropagation()
              onChange(null)
              close()
            }}
          >
            <X /> Clear
          </button>
        </>
      )}
    </Menu>
  )
}

/* ---------------- Sortable row ---------------- */

function SchoolRow({
  school,
  rank,
  scores,
  essayCount,
  draggable,
  editable,
  onCategory,
  onHide,
  outcome,
}: {
  school: ListSchool
  rank: number
  scores: StudentScores | null
  essayCount: number
  draggable: boolean
  /* Was hardcoded `editable` on the chip below, so the Ranking view offered a
     read-only user a working Sort menu while the table view (line ~800) threaded
     the real value. */
  editable: boolean
  onCategory: (id: string, c: Category | null) => void
  onHide: (id: string) => void
  /** The saved decision, read under the member's decisions perm (#126); undefined shows nothing. */
  outcome?: Outcome
}) {
  const navigate = useNavigate()
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: school.id,
    disabled: !draggable,
  })
  const fit = scoreFit(school, scores)
  const sel = selectivity(school.acceptance_rate)
  const dueText = school.round_date
    ? `${fmtDate(school.round_date, false).toUpperCase()}${school.round ? ` · ${ROUND_SHORT[school.round] ?? ''}` : ''}`
    : school.round
      ? ROUND_LABELS[school.round].toUpperCase()
      : ''

  return (
    <div
      ref={setNodeRef}
      className={cls('ledger-row', isDragging && 'dragging')}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      onClick={() => navigate(`/app/schools/${school.id}`)}
    >
      {draggable ? (
        <button
          className="ledger-grip"
          aria-label={`Reorder ${school.name}`}
          {...attributes}
          {...listeners}
          onClick={(e) => e.stopPropagation()}
        >
          <GripVertical style={{ width: 13, height: 13 }} />
        </button>
      ) : (
        <span />
      )}
      <span className="ledger-rank">{rank}</span>
      <span className="ledger-name">
        <strong>{school.name}</strong>
        <span className="loc">
          {[school.city, school.state].filter(Boolean).join(', ')}
          {sel ? ` · ${sel}` : ''}
        </span>
      </span>
      <span className="ledger-facts">
        {/* The school's own numbers — not the student's score restated once
            per row, which is what the old card wall did fifteen times. */}
        <span>{school.acceptance_rate != null ? fmtPct(school.acceptance_rate) : ''}</span>
        <span>{school.sat_low != null ? `${school.sat_low}–${school.sat_high}` : ''}</span>
        <span className="fit">{fit ? fit.short : ''}</span>
        <span className="due">
          {dueText}
          {/* #126: the outcome as plain text, from the decisions-copy label, never "decided".
              On desktop it takes its own line in the fixed-width cell (see app.css). */}
          {outcome && (
            <span className="due-outcome">
              {dueText && <span className="due-sep"> · </span>}
              {outcomeLabel(outcome)}
            </span>
          )}
        </span>
        <CategoryChip
          school={school}
          editable={editable}
          onChange={(c) => onCategory(school.id, c)}
        />
      </span>
      <span className="ledger-essays meta" aria-hidden={essayCount === 0}>
        {essayCount > 0 && (
          <>
            <PenLine style={{ width: 11, height: 11 }} /> {essayCount}
          </>
        )}
      </span>
      {/* The row is a click-to-navigate div, so this has to stop the event or
          hiding a school also opens it. Kept as its own grid column rather
          than a hover-only affordance — this list is used on phones, where
          there is no hover. */}
      {editable ? (
        <button
          className="ledger-hide"
          aria-label={`Hide ${school.name}`}
          title="Hide from the list"
          onClick={(e) => {
            e.stopPropagation()
            onHide(school.id)
          }}
        >
          <EyeOff style={{ width: 13, height: 13 }} />
        </button>
      ) : (
        /* Keeps the class (and so the mobile grid-area) even when empty — an
           unplaced child would be auto-placed into an implicit extra row. */
        <span className="ledger-hide" aria-hidden />
      )}
    </div>
  )
}

/** Short round labels — the ledger has a fixed column, and "Restrictive EA"
    does not fit in it. */
const ROUND_SHORT: Record<string, string> = {
  ed: 'ED', ed2: 'ED II', ea: 'EA', rea: 'REA', rd: 'RD', rolling: 'ROLLING',
}

/* ---------------- Compare table ---------------- */

function CompareTable({
  schools,
  scores,
  essayCounts,
  homeState,
}: {
  schools: ListSchool[]
  scores: StudentScores | null
  essayCounts: Map<string, number>
  homeState: string | null
}) {
  if (schools.length === 0) {
    return (
      <EmptyState icon={<Scale />} title="Nothing to compare yet">
        Add at least two schools to see them side by side.
      </EmptyState>
    )
  }
  const rows: Array<{ label: string; get: (s: ListSchool) => React.ReactNode }> = [
    { label: 'Location', get: (s) => [s.city, s.state].filter(Boolean).join(', ') || '—' },
    {
      label: 'Category',
      get: (s) => (s.category ? CATEGORY_LABELS[s.category] : '—'),
    },
    { label: 'Acceptance', get: (s) => fmtPct(s.acceptance_rate) },
    { label: 'ED acceptance', get: (s) => fmtPct(s.acceptance_rate_ed) },
    { label: 'RD acceptance', get: (s) => fmtPct(s.acceptance_rate_rd) },
    {
      label: 'SAT mid-50%',
      get: (s) => (s.sat_low != null ? `${s.sat_low}–${s.sat_high}` : '—'),
    },
    {
      label: 'ACT mid-50%',
      get: (s) => (s.act_low != null ? `${s.act_low}–${s.act_high}` : '—'),
    },
    {
      label: 'Fit',
      get: (s) => {
        const f = scoreFit(s, scores)
        return f ? <span className={`chip fit-${f.label}`}>{f.text}</span> : '—'
      },
    },
    { label: 'Undergrads', get: (s) => s.undergrad_population?.toLocaleString() ?? '—' },
    {
      // Not "Sticker cost": this column stacks two incompatible units. A full
      // cost of attendance sits beside a tuition-and-fees-only figure, and read
      // as one number that is a $71,000 gap between Michigan and Ferris State
      // which does not exist. The header stays neutral about the unit and
      // `StickerCost` names it per row (000058).
      label: 'Yearly cost',
      get: (s) => <StickerCost school={s} homeState={homeState} />,
    },
    { label: 'Round', get: (s) => (s.round ? ROUND_LABELS[s.round] : '—') },
    { label: 'Status', get: (s) => s.app_status.replace('_', ' ') },
    {
      label: 'Essays',
      get: (s) => {
        const n = essayCounts.get(s.id) ?? 0
        return n > 0 ? `${n} essay${n === 1 ? '' : 's'}` : '—'
      },
    },
  ]
  return (
    <div className="compare-wrap card">
      <table className="table compare-table">
        <thead>
          <tr>
            <th />
            {schools.map((s) => (
              <th key={s.id}>
                <Link to={`/app/schools/${s.id}`}>{s.name}</Link>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <td className="compare-label">{r.label}</td>
              {schools.map((s) => (
                <td key={s.id}>{r.get(s)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/* ---------------- Page ---------------- */

export default function SchoolsPage() {
  const { wsId, session, members, workspace, canEdit, canComment, canView, isSupportingAdult, ownerName } =
    useWorkspace()
  const toast = useToast()
  const version = useTableVersion(
    'list_schools',
    'school_suggestions',
    'academic_profiles',
    'test_scores',
    'essays',
    'decisions',
  )
  const [schools, setSchools] = useState<ListSchool[]>([])
  const [suggestions, setSuggestions] = useState<SchoolSuggestion[]>([])
  const [essayCounts, setEssayCounts] = useState<Map<string, number>>(new Map())
  /** Saved outcomes by list_school_id (#126). Empty with decisions:none or a failed read. */
  const [outcomes, setOutcomes] = useState<Map<string, Outcome>>(new Map())
  const decisionsVisible = canView('decisions')
  const [scores, setScores] = useState<StudentScores | null>(null)
  const [view, setView] = useState<'rank' | 'categories' | 'compare'>('rank')
  const [dialog, setDialog] = useState<'add' | 'suggest' | null>(null)
  const [loaded, setLoaded] = useState(false)
  // The ranking is a settled list, not a fidget toy — drag handles stay hidden
  // until "Edit list" is pressed, so a stray drag can't quietly reorder it.
  const [reordering, setReordering] = useState(false)
  // Hidden schools are collapsed behind a count by default — revealing them is
  // a view state, never persisted, so the page always opens focused.
  const [showHidden, setShowHidden] = useState(false)
  const editable = canEdit('schools')

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 160, tolerance: 6 } }),
  )

  const load = useCallback(async () => {
    if (!wsId) return
    const [ls, sg, ap, es, ts, dc] = await Promise.all([
      supabase.from('list_schools').select('*').eq('workspace_id', wsId).order('position'),
      supabase
        .from('school_suggestions')
        .select('*')
        .eq('workspace_id', wsId)
        .eq('status', 'pending')
        .order('created_at'),
      supabase.from('academic_profiles').select('*').eq('workspace_id', wsId).maybeSingle(),
      supabase.from('essays').select('list_school_id, activity_entry_id').eq('workspace_id', wsId),
      // The fit indicator's real source: test_scores is the table the Profile
      // page writes. academic_profiles' score columns are the fallback — see
      // studentScores().
      supabase.from('test_scores').select('*').eq('workspace_id', wsId),
      // Only when the member may see decisions: with decisions:none no query is sent.
      decisionsVisible
        ? supabase.from('decisions').select('list_school_id, outcome').eq('workspace_id', wsId)
        : Promise.resolve(null),
    ])
    const byOutcome = new Map<string, Outcome>()
    if (dc && !dc.error)
      for (const d of (dc.data as Array<{ list_school_id: string; outcome: Outcome | null }>) ?? [])
        if (d.outcome) byOutcome.set(d.list_school_id, d.outcome)
    setOutcomes(byOutcome)
    setSchools((ls.data as ListSchool[]) ?? [])
    setSuggestions((sg.data as SchoolSuggestion[]) ?? [])
    const counts = new Map<string, number>()
    for (const e of (es.data as Array<{ list_school_id: string | null; activity_entry_id: string | null }>) ?? []) {
      if (e.activity_entry_id || !e.list_school_id) continue
      counts.set(e.list_school_id, (counts.get(e.list_school_id) ?? 0) + 1)
    }
    setEssayCounts(counts)
    setScores(studentScores((ap.data as AcademicProfile) ?? null, (ts.data as TestScore[]) ?? []))
    setLoaded(true)
  }, [wsId, decisionsVisible])

  useEffect(() => {
    load()
  }, [load, version])

  const existingNames = useMemo(
    () => new Set(schools.map((s) => s.name.toLowerCase())),
    [schools],
  )

  /* HIDING IS A VIEW STATE OF THIS PAGE AND NOTHING MORE (migration 000056).
     A hidden school is still on the list: its round still reaches the Planner,
     its requirements, aid and essays are untouched, and every other module
     counts it exactly as before. Nothing outside this file may filter on
     `hidden_at` — decluttering a list must never quietly withdraw an
     application. The section below says so to the student in as many words. */
  const visible = useMemo(() => schools.filter((s) => !s.hidden_at), [schools])
  const hidden = useMemo(() => schools.filter((s) => s.hidden_at), [schools])
  const balance = listBalance(visible)

  async function onDragEnd(e: DragEndEvent) {
    const { active, over } = e
    if (!over || active.id === over.id) return
    const oldIndex = visible.findIndex((s) => s.id === active.id)
    const newIndex = visible.findIndex((s) => s.id === over.id)
    if (oldIndex < 0 || newIndex < 0) return
    const reordered = arrayMove(visible, oldIndex, newIndex)
    /* Only the visible rows are draggable, so positions have to be written
       back into the slots those rows already occupied — renumbering the
       visible subset 0..n would otherwise collide with every hidden school's
       position and scramble the order the moment they came back. */
    const slots = schools
      .map((s, i) => (s.hidden_at ? null : i))
      .filter((i): i is number => i != null)
    const next = [...schools]
    reordered.forEach((s, i) => {
      next[slots[i]] = s
    })
    setSchools(next)
    await Promise.all(
      next.map((s, i) =>
        s.position === i
          ? null
          : supabase.from('list_schools').update({ position: i }).eq('id', s.id),
      ),
    )
  }

  /* Set aside / bring back. An RLS-refused UPDATE returns `error: null` with
     zero rows (see setCategory below), so the row count is the evidence. */
  async function setHidden(id: string, hide: boolean) {
    const s = schools.find((x) => x.id === id)
    const before = s?.hidden_at ?? null
    const value = hide ? new Date().toISOString() : null
    setSchools((list) => list.map((x) => (x.id === id ? { ...x, hidden_at: value } : x)))
    const { data, error } = await supabase
      .from('list_schools')
      .update({ hidden_at: value })
      .eq('id', id)
      .select('id')
    if (error || (data ?? []).length === 0) {
      setSchools((list) => list.map((x) => (x.id === id ? { ...x, hidden_at: before } : x)))
      toast(
        error ? 'Could not hide that school' : 'Could not hide that school — check your access',
        'error',
      )
      return
    }
    if (hide) toast(`${s?.name ?? 'School'} hidden — still on your list`)
  }

  async function setCategory(id: string, c: Category | null) {
    const s = schools.find((x) => x.id === id)
    const before = s?.category ?? null
    setSchools((list) => list.map((x) => (x.id === id ? { ...x, category: c } : x)))
    /* AN RLS-REFUSED UPDATE IS NOT AN ERROR. PostgREST filters the statement to
       zero rows and returns `error: null`, so an `if (error)` check passes and
       the optimistic state stands — a read-only user relabelled a reach school
       as a safety, watched the list-shape sentence rewrite itself to something
       untrue, and left believing it. `.select()` makes the row count the
       evidence: no row back means no row written. Worth copying anywhere else
       an optimistic update only checks `error`. */
    const { data, error } = await supabase
      .from('list_schools')
      .update({ category: c })
      .eq('id', id)
      .select('id')
    if (error || (data ?? []).length === 0) {
      setSchools((list) => list.map((x) => (x.id === id ? { ...x, category: before } : x)))
      toast(error ? 'Could not update category' : 'Could not update category — check your access')
      return
    }
    if (s && wsId && session && c) {
      logActivity({
        workspaceId: wsId,
        actorId: session.user.id,
        verb: 'school_categorized',
        entityType: 'school',
        entityId: id,
        summary: `marked ${s.name} as a ${CATEGORY_LABELS[c].toLowerCase()}`,
      })
    }
  }

  async function acceptSuggestion(sg: SchoolSuggestion) {
    if (!wsId || !session) return
    let cat: CatalogSchool | undefined
    if (sg.catalog_id) {
      const { data } = await supabase
        .from('schools_catalog')
        .select('*')
        .eq('id', sg.catalog_id)
        .maybeSingle()
      cat = (data as CatalogSchool) ?? undefined
    }
    try {
      await addSchool({
        workspaceId: wsId,
        userId: session.user.id,
        catalog: cat,
        customName: sg.name,
        position: schools.length,
      })
      await supabase
        .from('school_suggestions')
        .update({ status: 'accepted' })
        .eq('id', sg.id)
      notifyUsers({
        workspaceId: wsId,
        actorId: session.user.id,
        userIds: [sg.suggested_by],
        kind: 'suggestion',
        title: `Your suggestion ${sg.name} made the list`,
        link: '/app/schools',
      })
      toast(`${sg.name} added`)
    } catch {
      toast('Could not accept suggestion')
    }
  }

  async function dismissSuggestion(sg: SchoolSuggestion) {
    await supabase.from('school_suggestions').update({ status: 'dismissed' }).eq('id', sg.id)
  }

  const byCategory = (c: Category | null) => visible.filter((s) => (s.category ?? null) === c)

  /* On the Categories board only "To sort" cards carry the Sort chip, so a
     pick moves the card into a link-only column and the chip (and the focus on
     it) unmounts (#67). Once the board has re-rendered, give focus to the
     "To sort" chip now in that place (or the one before it), else to the
     school's new card. Only when focus was lost to <body>: anything that moved
     it on purpose is left alone. */
  const boardRef = useRef<HTMLDivElement>(null)
  const boardPick = useRef<{ id: string; index: number } | null>(null)
  const sortOnBoard = (id: string, c: Category | null) => {
    if (c) boardPick.current = { id, index: byCategory(null).findIndex((s) => s.id === id) }
    setCategory(id, c)
  }
  useEffect(() => {
    const pick = boardPick.current
    const board = boardRef.current
    if (!pick) return
    if (!board) {
      boardPick.current = null
      return
    }
    const unsorted = byCategory(null)
    if (unsorted.some((s) => s.id === pick.id)) return
    boardPick.current = null
    const active = document.activeElement
    if (active && active !== document.body) return
    const next = unsorted[pick.index] ?? unsorted[pick.index - 1]
    const target = next
      ? board.querySelector<HTMLElement>(`[data-sort-id="${window.CSS.escape(next.id)}"] button.chip`)
      : board.querySelector<HTMLElement>(`a[data-school-id="${window.CSS.escape(pick.id)}"]`)
    target?.focus()
  }, [visible])

  /* The balance, as a sentence the page opens with rather than an occasional
     warning strip. It always describes the shape; the flag clause only appears
     when `listBalance` (lib/schools) actually has a concern. */
  const counts = balanceCounts(visible)
  const warning = balance
  const balanceSentence = (() => {
    if (visible.length === 0) return null
    if (counts.unsorted === visible.length) {
      return `${cap(plural(visible.length, 'school'))} on the list, none sorted yet — sorting them is what makes this line tell you something.`
    }
    const shape = andList([
      plural(counts.reach, 'reach', 'reaches'),
      plural(counts.target, 'target'),
      plural(counts.safety, 'safety', 'safeties'),
    ])
    const unsortedClause = counts.unsorted
      ? `, with ${plural(counts.unsorted, 'still unsorted', 'still unsorted')}`
      : ''
    return `${cap(plural(visible.length, 'school'))}: ${shape}${unsortedClause}.`
  })()

  return (
    <div className="psheet wide page rise-in">
      <div className="ph">
        <div>
          <h1 className="page-title">Schools</h1>
          <p className="ph-sub">
            {schools.length === 0
              ? isSupportingAdult
                ? `Build the list that fits ${ownerName ?? 'this student'}.`
                : 'Build the list that fits you.'
              : 'The order is yours. The facts beside each school are theirs.'}
          </p>
        </div>
        <div className="ph-actions">
          <div className="seg" role="tablist" aria-label="View">
            <button aria-pressed={view === 'rank'} onClick={() => setView('rank')}>
              Ranking
            </button>
            <button aria-pressed={view === 'categories'} onClick={() => setView('categories')}>
              Categories
            </button>
            <button aria-pressed={view === 'compare'} onClick={() => setView('compare')}>
              Compare
            </button>
          </div>
          {editable && view === 'rank' && schools.length > 1 && (
            <button
              className={cls('linkish', reordering && 'is-on')}
              onClick={() => setReordering((r) => !r)}
              aria-pressed={reordering}
            >
              {reordering ? 'Lock the order' : 'Re-rank'}
            </button>
          )}
          {/* #73: one accent per screen. While the empty state's own Add
              button shows, the header Add stays hidden. */}
          {editable ? (
            loaded && schools.length === 0 ? null : (
              <button className="btn btn-accent" onClick={() => setDialog('add')}>
                <Plus /> Add a school
              </button>
            )
          ) : canComment('schools') ? (
            <button className="btn btn-accent" onClick={() => setDialog('suggest')}>
              <Lightbulb /> Suggest
            </button>
          ) : null}
        </div>
      </div>

      {balanceSentence && (
        <>
          <p className="ledger-balance">
            {balanceSentence}
            {warning && (
              <>
                {' '}
                <span className="flag">{warning}</span>
              </>
            )}
          </p>
          <div className="ledger-tally">
            <span>{counts.reach} REACH</span>
            <span>{counts.target} TARGET</span>
            <span>{counts.safety} SAFETY</span>
            {counts.unsorted > 0 && <span>{counts.unsorted} TO SORT</span>}
          </div>
        </>
      )}

      {suggestions.length > 0 && (
        <section className="sec tight">
          <div className="rule-head">
            <span>Suggested for the list</span>
            <span className="quiet">NOTHING IS ADDED UNTIL YOU ACCEPT</span>
          </div>
          <div className="rows">
            {suggestions.map((sg) => {
              const by = members.find((m) => m.user_id === sg.suggested_by)?.profile?.name
              return (
                <div className="row suggestion-card" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }} key={sg.id}>
                  <span>
                    <strong>{sg.name}</strong>
                    <span className="rsub">from {by ?? 'someone'}</span>
                    {sg.note && <div className="note-line" style={{ marginTop: 4 }}>“{sg.note}”</div>}
                  </span>
                  {editable && (
                    <span style={{ display: 'flex', gap: 12, justifySelf: 'end' }}>
                      <button className="linkish" onClick={() => acceptSuggestion(sg)}>
                        Add it
                      </button>
                      <button className="linkish" style={{ color: 'var(--text-muted)' }} onClick={() => dismissSuggestion(sg)}>
                        Pass
                      </button>
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        </section>
      )}

      {loaded && schools.length === 0 ? (
        <EmptyState
          icon={<SchoolIcon />}
          title="No schools yet"
          action={
            editable ? (
              <button className="btn btn-accent" onClick={() => setDialog('add')}>
                <Plus /> {isSupportingAdult ? 'Add the first school' : 'Add your first school'}
              </button>
            ) : undefined
          }
        >
          Search the catalog of 1,900+ U.S. colleges — stats included — or add any school
          by hand.
        </EmptyState>
      ) : view === 'rank' ? (
        <>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={visible.map((s) => s.id)} strategy={verticalListSortingStrategy}>
              <div className="ledger">
                {visible.map((s, i) => (
                  <SchoolRow
                    key={s.id}
                    school={s}
                    rank={i + 1}
                    scores={scores}
                    essayCount={essayCounts.get(s.id) ?? 0}
                    draggable={editable && reordering}
                    editable={editable}
                    onCategory={setCategory}
                    onHide={(id) => setHidden(id, true)}
                    outcome={outcomes.get(s.id)}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>
          {visible.length === 0 && (
            <p className="u-sm u-muted" style={{ marginTop: 24 }}>
              Every school on the list is hidden right now.
            </p>
          )}
          <div className="ledger-foot">
            <span className="quiet">
              {editable
                ? reordering
                  ? 'DRAG TO RE-RANK — THE ORDER IS YOURS TO ARGUE WITH'
                  : 'FIT IS INFORMATIONAL — IT DESCRIBES OVERLAP, IT NEVER PREDICTS'
                : 'FIT IS INFORMATIONAL — IT DESCRIBES OVERLAP, IT NEVER PREDICTS'}
            </span>
            <button className="golink" onClick={() => setView('compare')}>
              Compare side by side
            </button>
          </div>
        </>
      ) : view === 'categories' ? (
        <div className="cat-board" ref={boardRef}>
          {(['reach', 'target', 'safety'] as Category[]).map((c) => (
            <section className="cat-col" key={c}>
              <header className={`cat-col-head cat-${c}`}>
                {CATEGORY_LABELS[c]}
                <span>{byCategory(c).length}</span>
              </header>
              <p className="cat-col-def">{CATEGORY_BLURBS[c]}</p>
              {byCategory(c).map((s) => (
                <Link
                  to={`/app/schools/${s.id}`}
                  className="cat-card card card-hover"
                  key={s.id}
                  data-school-id={s.id}
                >
                  <strong>{s.name}</strong>
                  <span className="u-xs u-muted">
                    {fmtPct(s.acceptance_rate)} accept
                    {s.sat_low != null ? ` · SAT ${s.sat_low}–${s.sat_high}` : ''}
                    {(essayCounts.get(s.id) ?? 0) > 0
                      ? ` · ${essayCounts.get(s.id)} essay${essayCounts.get(s.id) === 1 ? '' : 's'}`
                      : ''}
                  </span>
                </Link>
              ))}
              {byCategory(c).length === 0 && <p className="u-xs u-faint">Nothing here yet</p>}
            </section>
          ))}
          {byCategory(null).length > 0 && (
            <section className="cat-col">
              <header className="cat-col-head">
                To sort<span>{byCategory(null).length}</span>
              </header>
              {byCategory(null).map((s) => (
                <div className="cat-card card" key={s.id} data-sort-id={s.id}>
                  <div className="u-spread">
                    <Link to={`/app/schools/${s.id}`}>
                      <strong>{s.name}</strong>
                    </Link>
                    <CategoryChip school={s} editable={editable} onChange={(c) => sortOnBoard(s.id, c)} />
                  </div>
                </div>
              ))}
            </section>
          )}
        </div>
      ) : (
        <CompareTable
          schools={visible}
          scores={scores}
          essayCounts={essayCounts}
          homeState={workspace?.home_state ?? null}
        />
      )}

      {hidden.length > 0 && (
        <section className="sec tight">
          <div className="rule-head">
            <span>Hidden</span>
            <button
              className="linkish"
              onClick={() => setShowHidden((v) => !v)}
              aria-expanded={showHidden}
            >
              {showHidden ? 'Collapse' : `Show ${hidden.length}`}
            </button>
          </div>
          {/* Said plainly, because the alternative is a student who hides a
              school in October and believes its deadline went with it. */}
          <p className="u-xs u-muted" style={{ marginTop: -4, marginBottom: showHidden ? 12 : 0 }}>
            {cap(plural(hidden.length, 'school'))} set aside. {hidden.length === 1 ? 'It stays' : 'They stay'} on
            your list — deadlines, requirements, aid and essays are untouched.
          </p>
          {showHidden && (
            <div className="rows">
              {hidden.map((s) => (
                <div className="row" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }} key={s.id}>
                  <span>
                    <Link to={`/app/schools/${s.id}`}>
                      <strong>{s.name}</strong>
                    </Link>
                    <span className="rsub">
                      {[s.city, s.state].filter(Boolean).join(', ')}
                      {s.hidden_at ? ` · hidden ${fmtDate(s.hidden_at, false)}` : ''}
                    </span>
                  </span>
                  {editable && (
                    <button
                      className="linkish"
                      style={{ justifySelf: 'end' }}
                      onClick={() => setHidden(s.id, false)}
                    >
                      <Eye className="inline-icon" style={{ width: 13, height: 13 }} /> Show again
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {dialog && (
        <SchoolPickerDialog
          mode={dialog}
          onClose={() => setDialog(null)}
          onSaved={load}
          existingNames={existingNames}
        />
      )}
    </div>
  )
}
