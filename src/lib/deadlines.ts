/* The data half of the deadline layer. The rules — what a day collapses to,
   which kinds the calendar owns, how a kind is labelled and coloured — live in
   ./deadlines-shape, which imports nothing that touches the browser so its
   node-run spec can exercise them. This file re-exports that module, so
   `from './deadlines'` still resolves everything it always did. */

import { supabase } from './supabase'
import { ROUND_LABELS } from './schools'
import type { DatedItem } from './deadlines-shape'
import type { PlannedTestRow } from './deadlines-shape'
import { isCalendarEvent, plannedTestItems, PLANNER_LINKS } from './deadlines-shape'
import { todayKey } from './brief-copy'
import type { Essay, ListSchool, Requirement, Scholarship, Task, WsEvent } from './types'

export * from './deadlines-shape'

/**
 * Delete an `events` row. Returns an error message, or null on success.
 * RLS (`events_delete`) independently requires `can_edit(workspace_id,
 * 'planning')`, so a viewer is refused by the database even if a caller
 * forgets the client-side gate.
 */
export async function deleteCalendarEvent(it: DatedItem): Promise<string | null> {
  if (!isCalendarEvent(it)) return 'Only calendar events can be removed here.'
  const { error } = await supabase.from('events').delete().eq('id', it.rowId)
  return error ? error.message : null
}

/** The columns an essay contributes to the stream — never its text. */
type DatedEssay = Pick<
  Essay,
  'id' | 'title' | 'due_date' | 'status' | 'list_school_id' | 'activity_entry_id' | 'activity_section'
>

/**
 * One unified stream of everything with a date in the workspace.
 * `includeFinance` / `includeEssays` should reflect the caller's permission on
 * those two modules — RLS refuses either way, but asking for rows the reader
 * cannot see just to drop them is a wasted round trip.
 *
 * Planned test dates (#182) are opt-in and off by default: only Planner,
 * Calendar and student Today ask for them (`includeTests`), and only when the
 * reader can see the profile module (`includeProfile`, which test_scores' RLS
 * also requires). Today splits the 'test' items off at once and counts them
 * only on its Planner desk row (#188), so a test date never reaches Next up,
 * the overdue count or any brief count. The counselor's student page never
 * passes it.
 */
export async function fetchDatedItems(
  wsId: string,
  includeFinance: boolean,
  includeEssays: boolean,
  opts: { includeTests?: boolean; includeProfile?: boolean } = {},
): Promise<DatedItem[]> {
  const includeTests = opts.includeTests === true && opts.includeProfile === true
  const [schoolsQ, reqsQ, tasksQ, eventsQ, scholarshipsQ, essaysQ, testsQ] = await Promise.all([
    supabase.from('list_schools').select('*').eq('workspace_id', wsId),
    supabase.from('requirements').select('*').eq('workspace_id', wsId).not('due_date', 'is', null),
    supabase.from('tasks').select('*').eq('workspace_id', wsId).not('due_date', 'is', null),
    supabase.from('events').select('*').eq('workspace_id', wsId),
    includeFinance
      ? supabase.from('scholarships').select('*').eq('workspace_id', wsId).not('deadline', 'is', null)
      : Promise.resolve({ data: [] as Scholarship[] }),
    // Only the ones a student deliberately dated. `due_date` is NULL for almost
    // every essay and must stay that way — see the desk rules in essays.ts.
    includeEssays
      ? supabase
          .from('essays')
          .select('id, title, due_date, status, list_school_id, activity_entry_id, activity_section')
          .eq('workspace_id', wsId)
          .not('due_date', 'is', null)
      : Promise.resolve({ data: [] as DatedEssay[] }),
    // The date and what the test is — never the scores.
    includeTests
      ? supabase
          .from('test_scores')
          .select('id, kind, subject, test_date, planned')
          .eq('workspace_id', wsId)
          .eq('planned', true)
          .not('test_date', 'is', null)
      : Promise.resolve({ data: [] as PlannedTestRow[] }),
  ])

  const schools = (schoolsQ.data as ListSchool[]) ?? []
  const byId = new Map(schools.map((s) => [s.id, s]))
  const items: DatedItem[] = []

  for (const s of schools) {
    if (s.round_date) {
      items.push({
        id: `round-${s.id}`,
        rowId: s.id,
        date: s.round_date,
        title: `${s.name} — ${s.round ? ROUND_LABELS[s.round] : 'application'} deadline`,
        kind: 'round',
        schoolId: s.id,
        schoolName: s.name,
        done: s.app_status === 'submitted' || s.app_status === 'decided',
        link: `/app/schools/${s.id}`,
      })
    }
  }

  for (const r of (reqsQ.data as Requirement[]) ?? []) {
    const school = byId.get(r.list_school_id)
    items.push({
      id: `req-${r.id}`,
      rowId: r.id,
      date: r.due_date!,
      title: r.title,
      kind: 'requirement',
      schoolId: r.list_school_id,
      schoolName: school?.name ?? null,
      assignedTo: r.assigned_to,
      done: r.status === 'done' || r.status === 'na',
      link: `/app/schools/${r.list_school_id}`,
    })
  }

  for (const t of (tasksQ.data as Task[]) ?? []) {
    items.push({
      id: `task-${t.id}`,
      rowId: t.id,
      date: t.due_date!,
      title: t.title,
      kind: 'task',
      schoolId: t.list_school_id,
      schoolName: t.list_school_id ? (byId.get(t.list_school_id)?.name ?? null) : null,
      assignedTo: t.assigned_to,
      done: t.status === 'done',
      link: PLANNER_LINKS.todos,
    })
  }

  for (const e of (eventsQ.data as WsEvent[]) ?? []) {
    items.push({
      id: `event-${e.id}`,
      rowId: e.id,
      date: e.date,
      title: e.title,
      kind: 'event',
      eventKind: e.kind,
      schoolId: e.list_school_id,
      schoolName: e.list_school_id ? (byId.get(e.list_school_id)?.name ?? null) : null,
      link: PLANNER_LINKS.month,
    })
  }

  // After the events, so a same-day "Test date" event can stand in for it.
  items.push(...plannedTestItems((testsQ.data as PlannedTestRow[]) ?? [], items, todayKey()))

  for (const sc of (scholarshipsQ.data as Scholarship[]) ?? []) {
    items.push({
      id: `sch-${sc.id}`,
      rowId: sc.id,
      date: sc.deadline!,
      title: `${sc.name} scholarship`,
      kind: 'scholarship',
      done: sc.status === 'submitted' || sc.status === 'won' || sc.status === 'lost',
      link: '/app/aid',
    })
  }

  for (const e of (essaysQ.data as DatedEssay[]) ?? []) {
    items.push({
      id: `essay-${e.id}`,
      rowId: e.id,
      date: e.due_date!,
      // An activity/honor entry's two drafts share the entry's title, so the
      // section is the only thing telling them apart on a calendar.
      title: e.activity_section ? `${e.title} — ${e.activity_section}` : e.title,
      kind: 'essay',
      schoolId: e.list_school_id,
      schoolName: e.list_school_id ? (byId.get(e.list_school_id)?.name ?? null) : null,
      done: e.status === 'final',
      // Linked drafts open at their entry's hub, the same place the writing tab
      // sends them; everything else opens the essay.
      link: e.activity_entry_id
        ? `/app/essays/activity/${e.activity_entry_id}`
        : `/app/essays/${e.id}`,
    })
  }

  items.sort((a, b) => a.date.localeCompare(b.date))
  return items
}
