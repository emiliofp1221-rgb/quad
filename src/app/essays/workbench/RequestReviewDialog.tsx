import { useEffect, useRef, useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Send } from 'lucide-react'
import { notifyUsers } from '../../../lib/activity'
import { versionLabel } from '../../../lib/essays'
import { Avatar, Dialog, useToast } from '../../../components/ui'
import type { EssayDraft, EssayReviewRequest } from '../../../lib/types'
import { ASK_ALREADY_ASKED, askButtonLabel } from './ask-copy'

/* "Please read this." The half of the review loop that was missing.

   Marking an essay reviewed was already possible, but only a reviewer could
   start it — there was no way for a student to put an essay in front of
   someone. Without this, a teacher's queue could only ever fill from the
   blunter signal of a draft moved to `awaiting_feedback`, which calls on
   everybody at once and so reliably calls on nobody. */

export default function RequestReviewDialog({
  client,
  wsId,
  essayId,
  essayTitle,
  draftId,
  versions,
  people,
  userId,
  myName,
  onClose,
  onSent,
}: {
  client: SupabaseClient
  wsId: string
  essayId: string
  essayTitle: string
  /** The version to ask about by default — the one currently open. */
  draftId: string | null
  /** Live versions the requester can point a reviewer at. */
  versions: EssayDraft[]
  people: Array<{ user_id: string; name: string }>
  userId: string
  myName: string
  onClose: () => void
  onSent: () => void
}) {
  const toast = useToast()
  const [pending, setPending] = useState<EssayReviewRequest[]>([])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  // Which version they'll be asked to read. Defaults to the open one; the picker
  // only appears when there's more than one version to choose between.
  const [targetDraft, setTargetDraft] = useState<string | null>(draftId)

  // True only once the pending query has come back without an error. Until
  // then we can't know who is already asked, so nobody is pre-ticked.
  const [pendingOk, setPendingOk] = useState(false)
  // Set when the person ticks or unticks a box; a load that lands later
  // leaves their choice alone.
  const touched = useRef(false)

  const others = people.filter((p) => p.user_id !== userId)

  /* With exactly one other person, and no pending ask of theirs on this
     essay (any version), that one name is the only sensible pick: start it
     ticked. Anything else — several people, an ask already out (which would
     make Ask a re-send or a silent re-point), or a load that hasn't
     succeeded — starts with nobody. Nothing is sent until Ask is pressed. */
  function initialPick(ok: boolean, rows: EssayReviewRequest[]): Set<string> {
    if (!ok || others.length !== 1) return new Set()
    const only = others[0].user_id
    return rows.some((r) => r.requested_of === only) ? new Set() : new Set([only])
  }

  useEffect(() => {
    client
      .from('essay_review_requests')
      .select('*')
      .eq('essay_id', essayId)
      .eq('status', 'pending')
      .then(({ data, error }) => {
        const rows = (data as EssayReviewRequest[]) ?? []
        setPending(rows)
        setPendingOk(!error)
        if (!touched.current) setPicked(initialPick(!error, rows))
      })
    // initialPick reads `others`, which only matters when this load lands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, essayId])

  // A person may hold at most one pending ask per essay (partial unique index);
  // this is it, if any.
  const existingFor = (uid: string) => pending.find((r) => r.requested_of === uid)
  const versionName = (id: string | null) => {
    const v = id ? versions.find((x) => x.id === id) : null
    return v ? versionLabel(v) : null
  }

  function toggle(id: string) {
    touched.current = true
    setPicked((s) => {
      const next = new Set(s)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  async function send() {
    if (picked.size === 0) return
    setSending(true)
    const ids = [...picked]
    // One live ask per (essay, person): re-point an existing pending ask to the
    // chosen version rather than stacking a second (which the unique index refuses).
    const now = new Date().toISOString()
    const toUpdate = ids.filter((id) => existingFor(id))
    const toInsert = ids.filter((id) => !existingFor(id))
    let error: unknown = null
    for (const id of toUpdate) {
      const row = existingFor(id)!
      const { error: e } = await client
        .from('essay_review_requests')
        .update({ draft_id: targetDraft, note: note.trim(), created_at: now })
        .eq('id', row.id)
      if (e) error = e
    }
    if (!error && toInsert.length > 0) {
      const { error: e } = await client.from('essay_review_requests').insert(
        toInsert.map((id) => ({
          essay_id: essayId,
          workspace_id: wsId,
          draft_id: targetDraft,
          requested_of: id,
          requested_by: userId,
          note: note.trim(),
        })),
      )
      if (e) error = e
    }
    setSending(false)
    if (error) {
      toast('Could not send that request.')
      return
    }
    notifyUsers({
      client,
      workspaceId: wsId,
      actorId: userId,
      userIds: ids,
      kind: 'review_request',
      title: `${myName} asked you to read “${essayTitle}”`,
      body: note.trim() || undefined,
      // Carry the version so the reviewer opens the one they were asked to read.
      link: `/app/essays/${essayId}${targetDraft ? `?v=${targetDraft}` : ''}`,
    })
    toast(`Asked ${ids.length} ${ids.length === 1 ? 'person' : 'people'} to read this.`)
    onSent()
    onClose()
  }

  return (
    <Dialog
      title="Ask for feedback"
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={send}
            disabled={picked.size === 0 || sending}
          >
            <Send /> {sending ? 'Sending…' : askButtonLabel(picked.size)}
          </button>
        </>
      }
    >
      {others.length === 0 ? (
        <p className="u-sm u-muted">
          Nobody else is on this application yet. Invite a counselor, teacher, or parent
          from the People page first.
        </p>
      ) : (
        <>
          <p className="u-sm u-muted" style={{ marginBottom: 12 }}>
            They'll get a notification and this essay will appear at the top of their
            queue until they've read it.
          </p>
          {versions.length > 1 && (
            <div className="field" style={{ marginBottom: 14 }}>
              <label className="field-label" htmlFor="ask-version">
                Which version?
              </label>
              <select
                id="ask-version"
                className="select"
                value={targetDraft ?? ''}
                onChange={(e) => {
                  // Who you're asking is per-version; a fresh version starts a fresh pick.
                  setTargetDraft(e.target.value || null)
                  setPicked(initialPick(pendingOk, pending))
                }}
              >
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {versionLabel(v)}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="u-stack" style={{ gap: 4 }}>
            {others.map((p) => {
              const existing = existingFor(p.user_id)
              // Already asked the version we're targeting → nothing to do (disabled).
              // Asked about a *different* version → re-pointable, not disabled.
              const sameVersion = !!existing && (existing.draft_id ?? null) === (targetDraft ?? null)
              const otherVersion =
                existing && !sameVersion ? versionName(existing.draft_id) ?? 'another version' : null
              return (
                <label
                  key={p.user_id}
                  className={`ask-row ${sameVersion ? 'ask-row-done' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={picked.has(p.user_id)}
                    onChange={() => toggle(p.user_id)}
                    disabled={sameVersion}
                  />
                  <Avatar name={p.name} size="sm" />
                  <span className="u-truncate" style={{ flex: 1 }}>
                    {p.name}
                  </span>
                  {sameVersion ? (
                    <span className="u-xs u-faint">{ASK_ALREADY_ASKED}</span>
                  ) : (
                    otherVersion && (
                      <span className="u-xs u-faint">Asked about {otherVersion} — re-point</span>
                    )
                  )}
                </label>
              )
            })}
          </div>
          <div className="field" style={{ marginTop: 14 }}>
            <label className="field-label" htmlFor="ask-note">
              Anything specific? <span className="u-faint">(optional)</span>
            </label>
            <textarea
              id="ask-note"
              className="textarea"
              rows={2}
              placeholder="Does the opening land? Is the ending too abrupt?"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </>
      )}
    </Dialog>
  )
}
