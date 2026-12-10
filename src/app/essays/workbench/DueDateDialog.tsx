import { useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setEssayDueDate } from '../../../lib/essays'
import { fmtDate, fmtDaysUntil } from '../../../lib/utils'
import { Dialog, useToast } from '../../../components/ui'

/**
 * Put a date on a piece of writing — or take it back off.
 *
 * `essays.due_date` has existed since migration 000035 and nothing in the app
 * ever wrote it, so the column's whole promise ("an OPTIONAL, student-set
 * target") was unreachable: the only writer was the demo seed. This is that
 * writer, and the calendar's `essay` kind is what reads it.
 *
 * The copy carries the design's one rule about this field. Blank is the norm
 * and blank must never nag, so the dialog says so out loud rather than
 * presenting an empty date input that reads like an unanswered question.
 * Members only — see setEssayDueDate() for why a share-link guest is refused.
 */
export function DueDateDialog({
  essayId,
  current,
  client,
  onClose,
  onSaved,
}: {
  essayId: string
  /** The date already on the essay, or null. */
  current: string | null
  client?: SupabaseClient
  onClose: () => void
  onSaved: (next: string | null) => void
}) {
  const toast = useToast()
  const [date, setDate] = useState(current ?? '')
  const [busy, setBusy] = useState(false)

  async function commit(next: string | null) {
    if (busy) return
    setBusy(true)
    const err = await setEssayDueDate(essayId, next, client)
    if (err) {
      toast('Could not save that date', 'error')
      setBusy(false)
      return
    }
    onSaved(next)
    toast(next ? `Due ${fmtDate(next)} — it's on the calendar.` : 'Date removed.')
    onClose()
  }

  return (
    <Dialog
      title="Due date"
      onClose={onClose}
      footer={
        <>
          {current && (
            <button
              className="btn btn-ghost"
              style={{ marginRight: 'auto' }}
              onClick={() => commit(null)}
              disabled={busy}
            >
              Remove date
            </button>
          )}
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => commit(date)} disabled={!date || busy}>
            {current ? 'Save' : 'Add to calendar'}
          </button>
        </>
      }
    >
      <p className="note-line" style={{ marginTop: -4 }}>
        Optional. Give this one a date and it joins the Planner with everything else that has
        one. Leave it blank and nothing will chase you for it — most essays never need a date of
        their own.
      </p>
      <label className="field" style={{ marginTop: 16 }}>
        <span className="field-label">Target date</span>
        <input
          type="date"
          className="input"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          autoFocus
        />
      </label>
      {date && (
        <p className="quiet" style={{ marginTop: -6 }}>
          {fmtDate(date)} · {fmtDaysUntil(date)}
        </p>
      )}
    </Dialog>
  )
}
