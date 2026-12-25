import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Plus,
} from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useWorkspace, useTableVersion } from '../lib/workspace-context'
import {
  borrowedNoun,
  collapseDay,
  deleteCalendarEvent,
  dropPastPlannedTests,
  edConflicts,
  fetchDatedItems,
  isCalendarEvent,
  KIND_COLOR,
  KIND_LABEL,
  type DatedItem,
} from '../lib/deadlines'
import { logActivity } from '../lib/activity'
import { andList, cap, plural } from '../lib/brief-copy'
import { cls, fmtDate, fmtDaysUntil, parseDateOnly, toDateOnly } from '../lib/utils'
import { ConfirmDialog, Dialog, EmptyState, useToast } from '../components/ui'
import { DatedRow } from '../components/DatedRow'
import { EventDialog } from './EventDialog'
import type { ListSchool } from '../lib/types'

/** How many named lines fit in a month cell before the rest becomes "+N more". */
const CELL_LINES = 3

/** "Thursday · in three days" — the whole of what a date means, once. */
function dayCaption(day: string): string {
  const weekday = parseDateOnly(day).toLocaleDateString('en-US', { weekday: 'long' })
  return `${weekday} · ${fmtDaysUntil(day)}`
}

const monthOf = (day: string) => {
  const d = parseDateOnly(day)
  return new Date(d.getFullYear(), d.getMonth(), 1)
}

export default function CalendarPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { wsId, canView, canEdit, members, isSupportingAdult, ownerName, session } = useWorkspace()
  const toast = useToast()
  const version = useTableVersion(
    'list_schools', 'requirements', 'tasks', 'events', 'scholarships', 'essays', 'test_scores',
  )
  const [fetched, setItems] = useState<DatedItem[]>([])
  const [schools, setSchools] = useState<ListSchool[]>([])
  /* Embedded, the Planner owns the view switch and its Schedule view IS the
     agenda — so this page is month-only there. Standalone on a phone the
     agenda is far more usable than a cramped grid. (Forcing month when
     embedded also fixes the Planner's "Month" tab rendering an agenda on a
     phone, which it did for as long as the two views shared this state.) */
  const [view, setView] = useState<'month' | 'agenda'>(() =>
    !embedded && typeof window !== 'undefined' && window.matchMedia('(max-width: 700px)').matches
      ? 'agenda'
      : 'month',
  )
  const [cursor, setCursor] = useState(() => {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth(), 1)
  })
  const [selectedDay, setSelectedDay] = useState<string | null>(null)
  const [editor, setEditor] = useState<{ date: string; eventId?: string } | null>(null)
  const [removing, setRemoving] = useState<DatedItem | null>(null)

  const load = useCallback(async () => {
    if (!wsId) return
    const [all, ls] = await Promise.all([
      // Calendar shows the student's planned test dates (#182); Today never does.
      fetchDatedItems(wsId, canView('finance'), canView('essays'), {
        includeTests: true,
        includeProfile: canView('profile'),
      }),
      supabase.from('list_schools').select('*').eq('workspace_id', wsId),
    ])
    setItems(all)
    setSchools((ls.data as ListSchool[]) ?? [])
  }, [wsId, canView])

  useEffect(() => {
    load()
  }, [load, version])

  // A planned test is never overdue: once its day passes it leaves (#182).
  const todayDate = toDateOnly(new Date())
  const items = useMemo(() => dropPastPlannedTests(fetched, todayDate), [fetched, todayDate])

  const byDay = useMemo(() => {
    const map = new Map<string, DatedItem[]>()
    for (const it of items) {
      const list = map.get(it.date) ?? []
      list.push(it)
      map.set(it.date, list)
    }
    return map
  }, [items])

  const conflicts = edConflicts(schools)
  const today = toDateOnly(new Date())
  const editable = canEdit('planning')

  /* month grid */
  const weeks = useMemo(() => {
    const first = new Date(cursor)
    const start = new Date(first)
    start.setDate(1 - ((first.getDay() + 6) % 7)) // Monday-start grid
    const days: Date[] = []
    for (let i = 0; i < 42; i++) {
      const d = new Date(start)
      d.setDate(start.getDate() + i)
      days.push(d)
    }
    return days
  }, [cursor])

  const monthKey = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}`
  const inMonth = useMemo(() => items.filter((i) => i.date.startsWith(monthKey)), [items, monthKey])

  /* An empty month used to be a dead end: the grid opens on today, and a
     student whose whole application season sits two months out saw nothing at
     all with no hint that there was anywhere to go.
     The grid always renders 42 days, so its first and last cells spill into the
     neighbouring months — if the next thing is already on screen in one of
     those, pointing at it would be telling someone to go where they are. */
  const nextElsewhere = useMemo(() => {
    const visibleTo = toDateOnly(weeks[weeks.length - 1])
    const next = items.find((i) => i.date >= today && !i.date.startsWith(monthKey))
    return next && next.date > visibleTo ? next : null
  }, [items, today, monthKey, weeks])

  const upcoming = useMemo(() => {
    const overdue = items.filter((i) => !i.done && i.date < today)
    const ahead = items.filter((i) => i.date >= today)
    return { overdue, ahead: ahead.slice(0, 40) }
  }, [items, today])

  const monthLabel = cursor.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
  const showingThisMonth = monthKey === today.slice(0, 7)

  /* Deleting is offered ONLY for `events` rows — see isCalendarEvent() for why
     the other four kinds are read-only here. `editable` mirrors the RLS
     `events_delete` policy (can_edit(workspace_id,'planning')), so an Observer
     never sees the control and would be refused by the database anyway. */
  async function removeEvent(it: DatedItem) {
    const err = await deleteCalendarEvent(it)
    if (err) {
      toast('Could not remove that event', 'error')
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

  const rowProps = (it: DatedItem) => ({
    editable,
    assigneeName: members.find((m) => m.user_id === it.assignedTo)?.profile?.name ?? null,
    onEdit: (row: DatedItem) => setEditor({ date: row.date, eventId: row.rowId }),
    onRemove: (row: DatedItem) => setRemoving(row),
  })

  function DayDialog({ day, onClose }: { day: string; onClose: () => void }) {
    const list = byDay.get(day) ?? []
    // The day sheet is where a collapsed grid cell opens up: every item on the
    // date, named, never summarised away.
    // Which kinds on this day are borrowed from elsewhere, so the missing
    // Remove control reads as deliberate rather than broken.
    const borrowed = [
      ...new Set(
        list.filter((it) => !isCalendarEvent(it)).map(borrowedNoun),
      ),
    ]
    return (
      <Dialog
        title={fmtDate(day)}
        onClose={onClose}
        footer={
          editable ? (
            <button className="btn btn-primary" onClick={() => setEditor({ date: day })}>
              <Plus /> Add to this day
            </button>
          ) : undefined
        }
      >
        <p className="quiet" style={{ marginTop: -4 }}>
          {dayCaption(day)}
          {list.length > 0 && ` · ${plural(list.length, 'thing')}`}
        </p>
        {list.length === 0 ? (
          <p className="note-line" style={{ marginTop: 14 }}>
            Nothing scheduled.
          </p>
        ) : (
          /* `armed` keeps the edit and remove controls visible here rather than
             waiting for a hover — this sheet is the deliberate "manage this
             day" surface, and a control nobody can find is a control that does
             not exist. */
          <div className="rows plain" style={{ marginTop: 14 }}>
            {list.map((it) => (
              <DatedRow key={it.id} it={it} armed {...rowProps(it)} />
            ))}
          </div>
        )}
        {editable && borrowed.length > 0 && (
          <p className="note-line" style={{ marginTop: 14 }}>
            {cap(andList(borrowed))} belong to the thing that owns them — open one to change it
            where it lives. Only what was added here can be removed here.
          </p>
        )}
      </Dialog>
    )
  }

  return (
    <div className={embedded ? 'planner-embed' : 'psheet page rise-in'}>
      {!embedded && (
        <div className="ph">
          <div>
            <h1 className="page-title">Calendar</h1>
            <p className="ph-sub">
              Every date in one place — application rounds, requirements, to-dos and whatever
              else you put here.
            </p>
          </div>
          <div className="ph-actions">
            <div className="seg" role="tablist" aria-label="View">
              <button aria-pressed={view === 'month'} onClick={() => setView('month')}>
                Month
              </button>
              <button aria-pressed={view === 'agenda'} onClick={() => setView('agenda')}>
                Agenda
              </button>
            </div>
          </div>
        </div>
      )}

      {conflicts.length > 1 && (
        <div className="balance-note" style={{ background: 'var(--danger-bg)', color: 'var(--danger-text)' }}>
          <AlertTriangle />
          {conflicts.map((s) => s.name).join(' and ')} are both set to Early Decision — only
          one school can be ED.
        </div>
      )}

      {view === 'month' ? (
        <section className="sec tight">
          {/* The calendar's own controls live here, NOT in the page header —
              embedded in the Planner that header is hidden, which left the
              Month view with no way to add an event at all. */}
          <div className="cal-bar">
            <div className="cal-nav">
              <button
                className="btn-icon"
                aria-label="Previous month"
                onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))}
              >
                <ChevronLeft />
              </button>
              <h2 className="cal-month">{monthLabel}</h2>
              <button
                className="btn-icon"
                aria-label="Next month"
                onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))}
              >
                <ChevronRight />
              </button>
              {!showingThisMonth && (
                <button
                  className="linkish"
                  onClick={() => {
                    const now = new Date()
                    setCursor(new Date(now.getFullYear(), now.getMonth(), 1))
                  }}
                >
                  Today
                </button>
              )}
            </div>
            <div className="cal-bar-end">
              <span className="quiet">
                {inMonth.length === 0 ? 'nothing this month' : plural(inMonth.length, 'thing')}
              </span>
              {editable && (
                <button className="btn btn-primary btn-sm" onClick={() => setEditor({ date: selectedDay ?? today })}>
                  <Plus /> Add
                </button>
              )}
            </div>
          </div>

          <div className="cal-grid">
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
              <div className="cal-dow" key={d}>
                {d}
              </div>
            ))}
            {weeks.map((d) => {
              const key = toDateOnly(d)
              const thisMonth = d.getMonth() === cursor.getMonth()
              const list = byDay.get(key) ?? []
              // Same collapse rule as the Planner's Schedule view: a pile of
              // application rounds is one named line, not a row of dots.
              const entries = collapseDay(list)
              const shown = entries.slice(0, CELL_LINES)
              const hidden = entries.length - shown.length
              return (
                <button
                  key={key}
                  className={cls(
                    'cal-cell',
                    !thisMonth && 'dim',
                    key === today && 'today',
                    selectedDay === key && 'selected',
                  )}
                  onClick={() => setSelectedDay(key)}
                  aria-label={
                    list.length === 0
                      ? fmtDate(key)
                      : `${fmtDate(key)} — ${entries.map((e) => e.title).join('; ')}`
                  }
                >
                  <span className="cal-num">{d.getDate()}</span>
                  {entries.length > 0 && (
                    <>
                      <span className="cal-entries">
                        {shown.map((e) => (
                          <span
                            key={e.key}
                            className={cls('cal-entry', e.done && 'done', e.collapsed && 'lead')}
                            title={`${e.collapsed ? e.title : KIND_LABEL[e.kind]} · ${e.collapsed ? e.sub : e.title}`}
                          >
                            <span className="cal-entry-rule" style={{ background: KIND_COLOR[e.kind] }} />
                            <span className="cal-entry-text">{e.short}</span>
                          </span>
                        ))}
                        {hidden > 0 && <span className="cal-more">+{hidden} more</span>}
                      </span>
                      {/* A phone cell has no room for a name — so it gets a
                          count, which is at least an honest fact. It used to
                          get anonymous coloured dots. */}
                      <span className="cal-tally" aria-hidden>
                        {list.length}
                      </span>
                    </>
                  )}
                </button>
              )
            })}
          </div>

          {inMonth.length === 0 && nextElsewhere && (
            <p className="note-line cal-empty">
              Nothing in {cursor.toLocaleDateString('en-US', { month: 'long' })}. The next date is{' '}
              {fmtDate(nextElsewhere.date)} — {nextElsewhere.title}.{' '}
              <button className="linkish" onClick={() => setCursor(monthOf(nextElsewhere.date))}>
                Jump there
              </button>
            </p>
          )}

          <div className="cal-legend">
            {/* A planned test shares the event's ivy, so it has no swatch of its own (#182). */}
            {Object.entries(KIND_LABEL).filter(([k]) => k !== 'test').map(([k, l]) => (
              <span key={k} className="cal-legend-item">
                <span className="cal-entry-rule" style={{ background: KIND_COLOR[k as DatedItem['kind']] }} />
                {l}
              </span>
            ))}
          </div>

          {/* The confirm takes the screen on its own, then the day sheet comes
              back — minus the event that was removed. */}
          {selectedDay && !editor && !removing && (
            <DayDialog day={selectedDay} onClose={() => setSelectedDay(null)} />
          )}
        </section>
      ) : (
        <>
          {upcoming.overdue.length > 0 && (
            <section className="sec tight">
              <div className="rule-head">
                <span>Slipped past</span>
                <span className="quiet">{plural(upcoming.overdue.length, 'thing')}</span>
              </div>
              <div className="rows">
                {upcoming.overdue.map((it) => (
                  <DatedRow
                    key={it.id}
                    it={it}
                    showDate
                    trailing={<span className="meta warn">{fmtDaysUntil(it.date)}</span>}
                    {...rowProps(it)}
                  />
                ))}
              </div>
              <p className="note-line" style={{ marginTop: 12 }}>
                Late is a fact, not a verdict. Each of these is still doable.
              </p>
            </section>
          )}
          {upcoming.ahead.length === 0 && upcoming.overdue.length === 0 ? (
            <EmptyState icon={<CalendarDays />} title="A clear calendar">
              Deadlines from {isSupportingAdult ? `${ownerName ?? 'this student'}’s` : 'your'} schools,
              requirements, and tasks will gather here automatically.
            </EmptyState>
          ) : (
            groupByMonth(upcoming.ahead).map(([label, list]) => (
              <section key={label} className="sec tight">
                <div className="rule-head">
                  <span>{label}</span>
                  <span className="quiet">{plural(list.length, 'thing')}</span>
                </div>
                <div className="rows">
                  {list.map((it) => (
                    <DatedRow key={it.id} it={it} showDate {...rowProps(it)} />
                  ))}
                </div>
              </section>
            ))
          )}
        </>
      )}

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

function groupByMonth(items: DatedItem[]): Array<[string, DatedItem[]]> {
  const out: Array<[string, DatedItem[]]> = []
  for (const it of items) {
    const label = parseDateOnly(it.date).toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric',
    })
    const last = out[out.length - 1]
    if (last && last[0] === label) last[1].push(it)
    else out.push([label, [it]])
  }
  return out
}
