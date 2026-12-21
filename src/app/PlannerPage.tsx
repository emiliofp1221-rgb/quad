import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from 'react'
import { CalendarDays, ChevronDown, ChevronRight, Plus } from 'lucide-react'
import { useWorkspace, useTableVersion } from '../lib/workspace-context'
import {
  collapseDay,
  deleteCalendarEvent,
  dropPastPlannedTests,
  fetchDatedItems,
  SCHEDULE_COPY,
  type DatedItem,
  type DayEntry,
} from '../lib/deadlines'
import { daysBetween } from '../lib/brief'
import { PLANNER_COPY } from '../lib/planner-copy'
import { usePageTitle } from '../lib/usePageTitle'
import { plural, spell } from '../lib/brief-copy'
import { logActivity } from '../lib/activity'
import { fmtDate, toDateOnly } from '../lib/utils'
import { ConfirmDialog, EmptyState, useToast } from '../components/ui'
import { DatedRow } from '../components/DatedRow'
import { EventDialog } from './EventDialog'
import CalendarPage from './CalendarPage'
import TasksPage from './TasksPage'

/* Planner — Calendar and Tasks under one roof (v0.27.0).

   They were always the same `planning` module; splitting them cost a nav slot
   that Essays needed, and it meant a student had to know which of two pages a
   thing lived on before they could look for it.

   The Schedule view is the new one, and it exists to solve one problem: nine
   schools sharing November 1 used to render as nine identical rows. Here a
   date with more than two application deadlines collapses into a single line —
   `collapseDay()` in lib/deadlines.ts, shared with the month grid so the two
   views can never disagree about what a day looks like. The collapsed line now
   OPENS on click rather than being a dead end.
   The Month and To-dos views are the existing pages, unchanged in behaviour. */

type View = 'schedule' | 'month' | 'todos'

interface DayGroup {
  date: string
  rows: DayEntry[]
}

export default function PlannerPage() {
  const { wsId, canView, canEdit, session, isSupportingAdult, ownerName } = useWorkspace()
  /* #191: a supporting adult reads whose Planner this is, as Messages does
     (#91). ownerName is null until the active workspace's members land, so a
     switch never shows the previous student's name. The owner reads no name. */
  const who = isSupportingAdult ? ownerName : null
  usePageTitle(who ? PLANNER_COPY.titleFor(who) : PLANNER_COPY.title)
  const toast = useToast()
  const version = useTableVersion(
    'list_schools', 'requirements', 'tasks', 'events', 'scholarships', 'essays', 'test_scores',
  )
  const [view, setView] = useState<View>(() => {
    const v = new URLSearchParams(window.location.search).get('view')
    return v === 'month' || v === 'todos' ? v : 'schedule'
  })
  const [dated, setDated] = useState<DatedItem[]>([])
  const [loaded, setLoaded] = useState(false)
  const [opened, setOpened] = useState<Set<string>>(() => new Set())
  const [removing, setRemoving] = useState<DatedItem | null>(null)
  const [editor, setEditor] = useState<{ date: string; eventId?: string } | null>(null)

  const load = useCallback(async () => {
    if (!wsId) return
    // Planner shows the student's planned test dates (#182); Today never does.
    setDated(
      await fetchDatedItems(wsId, canView('finance'), canView('essays'), {
        includeTests: true,
        includeProfile: canView('profile'),
      }),
    )
    setLoaded(true)
  }, [wsId, canView])

  useEffect(() => {
    load()
  }, [load, version])

  const now = new Date()
  const editable = canEdit('planning')

  /* "Add a date" (#28): the Schedule empty state promises it, so the screen
     carries the button. The shared Dialog hands focus back to its opener; but
     the empty-state button unmounts once the first date lands, and focus would
     drop to <body>. When that happens, the header button takes it. */
  const headerAddRef = useRef<HTMLButtonElement>(null)
  const addDate = () => setEditor({ date: toDateOnly(new Date()) })
  const addButton = (ref?: Ref<HTMLButtonElement>) => (
    <button type="button" className="btn btn-primary" ref={ref} onClick={addDate}>
      <Plus /> {SCHEDULE_COPY.add}
    </button>
  )

  function toggle(key: string) {
    setOpened((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  /* Only `events` rows are the calendar's own — see isCalendarEvent(). */
  async function removeEvent(it: DatedItem) {
    const err = await deleteCalendarEvent(it)
    if (err) {
      toast('Could not remove that event')
      return
    }
    if (wsId && session) {
      logActivity({
        workspaceId: wsId,
        actorId: session.user.id,
        verb: 'event_removed',
        summary: `removed “${it.title}” from the calendar`,
      })
    }
    toast(`Removed “${it.title}”`)
    load()
  }

  const { groups, overdue } = useMemo(() => {
    // A planned test is never late: once its day passes it leaves (#182).
    const live = dropPastPlannedTests(dated, toDateOnly(now)).filter((d) => !d.done)
    const late = live.filter((d) => daysBetween(now, d.date) < 0)
    const ahead = live
      .filter((d) => daysBetween(now, d.date) >= 0)
      .sort((a, b) => a.date.localeCompare(b.date))

    const byDate = new Map<string, DatedItem[]>()
    for (const d of ahead) {
      const list = byDate.get(d.date) ?? []
      list.push(d)
      byDate.set(d.date, list)
    }

    // The whole point of this view: a wall becomes a line. The rule itself
    // lives in lib/deadlines.ts so the month grid collapses identically.
    const out: DayGroup[] = [...byDate.entries()].map(([date, list]) => ({
      date,
      rows: collapseDay(list),
    }))

    return { groups: out, overdue: late }
  }, [dated, now])

  const isEmpty = loaded && groups.length === 0 && overdue.length === 0
  const showEmpty = view === 'schedule' && isEmpty
  const wasEmpty = useRef(showEmpty)
  useEffect(() => {
    if (wasEmpty.current && !showEmpty && !editor) {
      const active = document.activeElement
      if (!active || active === document.body) headerAddRef.current?.focus()
    }
    wasEmpty.current = showEmpty
  }, [showEmpty, editor])

  /* The row itself now lives in components/DatedRow — the schedule, the month
     grid's day sheet and the agenda all render the same one. */
  const rowProps = {
    editable,
    onEdit: (row: DatedItem) => setEditor({ date: row.date, eventId: row.rowId }),
    onRemove: (row: DatedItem) => setRemoving(row),
  }

  /** A collapsed pile stays one line — but it opens, so "nine applications
   *  close" can tell you which nine without becoming nine rows by default. */
  function ScheduleRow({ entry }: { entry: DayEntry }) {
    if (!entry.collapsed) return <DatedRow it={entry.items[0]} {...rowProps} />
    const open = opened.has(entry.key)
    return (
      <>
        <button
          className="row hoverable row-open"
          style={{ gridTemplateColumns: 'minmax(0,1fr) auto auto' }}
          aria-expanded={open}
          onClick={() => toggle(entry.key)}
        >
          <span>
            <strong>{entry.title}</strong>
            <span className="rsub">{entry.sub}</span>
          </span>
          <span className="tag tag-clay" style={{ justifySelf: 'end' }}>
            the big one
          </span>
          {open ? (
            <ChevronDown className="row-chev" />
          ) : (
            <ChevronRight className="row-chev" />
          )}
        </button>
        {open && entry.items.map((it) => <DatedRow key={it.id} it={it} nested {...rowProps} />)}
      </>
    )
  }

  return (
    <div className="psheet page rise-in">
      <div className="ph">
        <div>
          <h1 className="page-title">
            {PLANNER_COPY.heading}
            {who && (
              <span className="ph-who">
                <span className="visually-hidden">{PLANNER_COPY.forWho}</span>
                {who}
              </span>
            )}
          </h1>
          <p className="ph-sub">
            Dates and to-dos in one place. Nine things sharing one deadline is one line, not nine.
          </p>
        </div>
        <div className="ph-actions">
          <div className="seg" role="tablist" aria-label="View">
            <button aria-pressed={view === 'schedule'} onClick={() => setView('schedule')}>
              Schedule
            </button>
            <button aria-pressed={view === 'month'} onClick={() => setView('month')}>
              Month
            </button>
            <button aria-pressed={view === 'todos'} onClick={() => setView('todos')}>
              To-dos
            </button>
          </div>
          {view === 'schedule' && editable && addButton(headerAddRef)}
        </div>
      </div>

      {view === 'schedule' && (
        <>
          {overdue.length > 0 && (
            <section className="sec tight">
              <div className="rule-head">
                <span>Slipped past</span>
                <span className="quiet">{plural(overdue.length, 'thing').toUpperCase()}</span>
              </div>
              <div className="rows">
                {overdue.map((o) => {
                  const late = Math.abs(daysBetween(now, o.date))
                  return (
                    <DatedRow
                      key={o.id}
                      it={o}
                      showDate
                      trailing={
                        <span className="meta">
                          {late === 1 ? 'yesterday' : `${spell(late)} days ago`}
                        </span>
                      }
                      {...rowProps}
                    />
                  )
                })}
              </div>
              <p className="note-line" style={{ marginTop: 12 }}>
                Late is a fact, not a verdict. Each of these is still doable.
              </p>
            </section>
          )}

          {isEmpty ? (
            <EmptyState
              icon={<CalendarDays />}
              title={SCHEDULE_COPY.emptyTitle}
              action={editable ? addButton() : undefined}
            >
              {editable ? SCHEDULE_COPY.emptyEditable : SCHEDULE_COPY.emptyReadOnly}
            </EmptyState>
          ) : (
            <section className="sec tight">
              <div className="rule-head">
                <span>Everything with a date</span>
              </div>
              <div className="rows">
                {groups.map((g) => (
                  <div key={g.date}>
                    <div className="quiet" style={{ margin: '18px 0 2px' }}>
                      {new Date(`${g.date}T12:00:00`).toLocaleDateString('en-US', {
                        weekday: 'short',
                      })}{' '}
                      · {fmtDate(g.date, false)} ·{' '}
                      {relative(daysBetween(now, g.date))}
                    </div>
                    {g.rows.map((r) => (
                      <ScheduleRow key={r.key} entry={r} />
                    ))}
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {/* The existing pages, embedded rather than rewritten — their behaviour
          (drag between lanes, add dialogs, month grid) is good and was never
          the problem. `embedded` drops their own page chrome. */}
      {view === 'month' && <CalendarPage embedded />}
      {view === 'todos' && <TasksPage embedded />}

      {editor && (
        <EventDialog
          date={editor.date}
          eventId={editor.eventId}
          onClose={() => setEditor(null)}
          onSaved={load}
        />
      )}

      {removing && (
        <ConfirmDialog
          title="Remove this event?"
          message={`“${removing.title}” on ${fmtDate(removing.date)} will be removed from the calendar for everyone in this workspace.`}
          confirmLabel="Remove"
          onConfirm={() => removeEvent(removing)}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  )
}

function relative(days: number): string {
  if (days === 0) return 'today'
  if (days === 1) return 'tomorrow'
  if (days <= 21) return `in ${plural(days, 'day')}`
  return `in ${plural(Math.round(days / 7), 'week')}`
}
