import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useWorkspace } from '../lib/workspace-context'
import { logActivity } from '../lib/activity'
import { fmtDate } from '../lib/utils'
import { Dialog, useToast } from '../components/ui'
import type { ListSchool, WsEvent } from '../lib/types'

/**
 * Add an event, or edit one that already exists.
 *
 * Editing is new. `events_update` has been in the schema since the first
 * migration and nothing ever called it, so fixing a typo in an event title
 * meant deleting the row and retyping it. `notes` was in the same position — a
 * real column that no surface ever wrote or showed.
 *
 * Lives in its own module because both the Planner's schedule and the
 * calendar's month/agenda views open it, and neither should have to import the
 * other page to do so.
 */
export function EventDialog({
  date,
  eventId,
  onClose,
  onSaved,
}: {
  /** Which day a NEW event lands on. Ignored when editing. */
  date: string
  /** Present when editing an existing row. */
  eventId?: string
  onClose: () => void
  onSaved: () => void
}) {
  const { wsId, session } = useWorkspace()
  const toast = useToast()
  const editing = !!eventId
  const [title, setTitle] = useState('')
  const [kind, setKind] = useState<WsEvent['kind']>('other')
  const [when, setWhen] = useState(date)
  const [notes, setNotes] = useState('')
  const [schools, setSchools] = useState<ListSchool[]>([])
  const [schoolId, setSchoolId] = useState('')
  const [ready, setReady] = useState(!editing)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!wsId) return
    supabase
      .from('list_schools')
      .select('*')
      .eq('workspace_id', wsId)
      .order('position')
      .then(({ data }) => setSchools((data as ListSchool[]) ?? []))
  }, [wsId])

  useEffect(() => {
    if (!eventId) return
    let live = true
    supabase
      .from('events')
      .select('*')
      .eq('id', eventId)
      .maybeSingle()
      .then(({ data }) => {
        if (!live || !data) return
        const e = data as WsEvent
        setTitle(e.title)
        setKind(e.kind)
        setWhen(e.date)
        setNotes(e.notes ?? '')
        setSchoolId(e.list_school_id ?? '')
        setReady(true)
      })
    return () => {
      live = false
    }
  }, [eventId])

  async function save() {
    if (!wsId || !session || !title.trim() || !when || busy) return
    setBusy(true)
    const fields = {
      title: title.trim(),
      date: when,
      kind,
      list_school_id: schoolId || null,
      notes: notes.trim(),
    }

    if (editing) {
      /* An RLS-refused UPDATE is not an error: PostgREST filters it to zero
         rows and hands back `error: null`. Count the rows, don't trust the
         absence of an error. */
      const { data, error } = await supabase
        .from('events')
        .update(fields)
        .eq('id', eventId)
        .select()
      if (error || !data?.length) {
        toast('Could not save that event', 'error')
        setBusy(false)
        return
      }
      logActivity({
        workspaceId: wsId,
        actorId: session.user.id,
        verb: 'event_edited',
        summary: `updated “${fields.title}” on the calendar`,
      })
      toast(`Saved “${fields.title}”`)
    } else {
      const { error } = await supabase
        .from('events')
        .insert({ ...fields, workspace_id: wsId, created_by: session.user.id })
      if (error) {
        toast('Could not add the event', 'error')
        setBusy(false)
        return
      }
      logActivity({
        workspaceId: wsId,
        actorId: session.user.id,
        verb: 'event_added',
        summary: `added “${fields.title}” to the calendar for ${fmtDate(when)}`,
      })
    }
    onSaved()
    onClose()
  }

  return (
    <Dialog
      title={editing ? 'Edit this event' : 'Add to calendar'}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={save}
            disabled={!title.trim() || !ready || busy}
          >
            {editing ? 'Save changes' : 'Add'}
          </button>
        </>
      }
    >
      {/* Editing has to read the row back first (notes and the school live
          nowhere in the calendar's own item stream). Empty inputs during that
          fetch read as "this event has no title", so say what is happening
          instead of showing a form that is briefly a lie. */}
      {!ready ? (
        <p className="note-line">Loading this event…</p>
      ) : (
      <>
      <label className="field">
        <span className="field-label">What</span>
        <input
          className="input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Campus visit, SAT retake, FAFSA opens…"
          autoFocus
        />
      </label>
      <div className="u-row" style={{ gap: 12, alignItems: 'stretch' }}>
        <label className="field" style={{ flex: 1 }}>
          <span className="field-label">Date</span>
          <input type="date" className="input" value={when} onChange={(e) => setWhen(e.target.value)} />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span className="field-label">Type</span>
          <select className="select" value={kind} onChange={(e) => setKind(e.target.value as WsEvent['kind'])}>
            <option value="other">General</option>
            <option value="deadline">Deadline</option>
            <option value="test">Test date</option>
            <option value="visit">Campus visit</option>
            <option value="aid">Financial aid</option>
          </select>
        </label>
      </div>
      <label className="field">
        <span className="field-label">School (optional)</span>
        <select className="select" value={schoolId} onChange={(e) => setSchoolId(e.target.value)}>
          <option value="">Whole workspace</option>
          {schools.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">Notes (optional)</span>
        <textarea
          className="input"
          rows={3}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="What to bring, who to ask for, where to be…"
        />
      </label>
      </>
      )}
    </Dialog>
  )
}
