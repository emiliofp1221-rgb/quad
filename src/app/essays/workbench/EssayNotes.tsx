import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Plus, StickyNote, Trash2 } from 'lucide-react'
import { useTableVersion, useWorkspace } from '../../../lib/workspace-context'
import { debounce, fmtAgo } from '../../../lib/utils'
import { Avatar, ConfirmDialog, useToast } from '../../../components/ui'
import type { Note } from '../../../lib/notes'
import type { WorkbenchPerson } from './EssayWorkbench'

/**
 * The essay-side notes rail. These are ordinary workspace "notes" (the
 * whiteboard table) deep-linked to this essay via link_type='essay' — so a note
 * jotted here also shows up on /app/notes, and vice versa.
 *
 * Since migration 000044 the whiteboard is ONE shared board per workspace: every
 * note here is visible to the whole workspace and writable by every role but
 * Observer. There is no private/shared distinction any more. What separates this
 * from the Discussion above is subject, not privacy — the Discussion is a thread
 * about the essay, these are working notes that also live on the board.
 *
 * The notes module perm comes from useWorkspace(), NOT the workbench's `editable`
 * (that one is essay-edit access — a parent is comment-only on essays and a full
 * editor on notes, so reusing it would lock the wrong people out).
 *
 * Member-only: the workbench renders this behind ctx.isWorkspaceMember, and the
 * notes table is gated by workspace membership, so the guest share-link surface
 * never reaches it.
 */
export default function EssayNotes({
  client,
  wsId,
  essayId,
  userId,
  people,
}: {
  client: SupabaseClient
  wsId: string
  essayId: string
  userId: string
  people: WorkbenchPerson[]
}) {
  const toast = useToast()
  const version = useTableVersion('notes')
  const { canEdit, me } = useWorkspace()
  const editable = canEdit('notes')
  // Deleting stays narrower than editing: yours, or anything on the board if you
  // own the workspace (mirrors chat, and what notes_delete enforces).
  const canDelete = (n: Note) => n.author_id === userId || me?.role === 'owner'
  const [notes, setNotes] = useState<Note[]>([])
  const [text, setText] = useState('')
  const [adding, setAdding] = useState(false)
  const [confirmDel, setConfirmDel] = useState<Note | null>(null)

  const load = useCallback(async () => {
    const { data } = await client
      .from('notes')
      .select('*')
      .eq('workspace_id', wsId)
      .eq('link_type', 'essay')
      .eq('link_id', essayId)
      .order('created_at', { ascending: true })
    setNotes((data as Note[]) ?? [])
  }, [client, wsId, essayId])

  useEffect(() => {
    load()
  }, [load, version])

  async function add() {
    const body = text.trim()
    if (!body || adding) return
    setAdding(true)
    const { error } = await client.from('notes').insert({
      workspace_id: wsId,
      author_id: userId,
      topic: 'essay',
      body,
      link_type: 'essay',
      link_id: essayId,
    })
    setAdding(false)
    if (error) {
      toast('Could not save the note')
      return
    }
    setText('')
    load()
  }

  async function saveBody(id: string, body: string) {
    await client.from('notes').update({ body }).eq('id', id)
  }

  async function remove(n: Note) {
    setNotes((ns) => ns.filter((x) => x.id !== n.id))
    await client.from('notes').delete().eq('id', n.id)
  }

  const nameOf = (id: string | null) =>
    id == null ? 'Former member' : people.find((p) => p.user_id === id)?.name ?? 'Member'

  return (
    <div className="enotes">
      <div className="u-caps enotes-head">
        <StickyNote style={{ width: 13, height: 13, verticalAlign: '-2px' }} /> Notes
        {notes.length > 0 && <span className="side-count">{notes.length}</span>}
      </div>
      <p className="u-xs u-muted" style={{ margin: '0 0 6px' }}>
        Working notes for this essay, shared with the workspace. They also live on your Notes board.
      </p>

      {notes.map((n) => (
        <EssayNoteCard
          key={n.id}
          note={n}
          mine={n.author_id === userId}
          editable={editable}
          deletable={canDelete(n)}
          authorName={nameOf(n.author_id)}
          onBody={(body) => saveBody(n.id, body)}
          onDelete={() => setConfirmDel(n)}
        />
      ))}

      {editable && (
      <div className="enote-compose">
        <textarea
          className="textarea"
          style={{ minHeight: 46 }}
          placeholder="Jot a note for this essay…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              add()
            }
          }}
        />
        <button className="btn btn-secondary btn-sm" onClick={add} disabled={adding || !text.trim()}>
          <Plus /> Add note
        </button>
      </div>
      )}

      {confirmDel && (
        <ConfirmDialog
          title="Delete this note?"
          message="It will be removed from the essay and your Notes board."
          confirmLabel="Delete"
          onConfirm={() => remove(confirmDel)}
          onClose={() => setConfirmDel(null)}
        />
      )}
    </div>
  )
}

function EssayNoteCard({
  note,
  mine,
  editable,
  deletable,
  authorName,
  onBody,
  onDelete,
}: {
  note: Note
  /** Only used for the "You"/name byline now — not for what you may do. */
  mine: boolean
  editable: boolean
  deletable: boolean
  authorName: string
  onBody: (body: string) => void
  onDelete: () => void
}) {
  // Local mirror so a realtime refetch can't clobber what's being typed. Re-seed
  // only when the note identity changes, not on every parent re-render.
  const [body, setBody] = useState(note.body)
  useEffect(() => {
    setBody(note.body)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note.id])

  const onBodyRef = useRef(onBody)
  onBodyRef.current = onBody
  const debouncedSave = useMemo(() => debounce((v: string) => onBodyRef.current(v), 600), [])

  return (
    <div className="enote card">
      <div className="enote-top">
        <Avatar name={authorName} size="sm" />
        <strong className="u-xs">{mine ? 'You' : authorName}</strong>
        <time className="u-xs u-faint" style={{ marginLeft: 'auto' }}>
          {fmtAgo(note.updated_at)}
        </time>
      </div>
      {editable ? (
        <textarea
          className="textarea enote-body"
          value={body}
          aria-label="Note"
          onChange={(e) => {
            setBody(e.target.value)
            debouncedSave(e.target.value)
          }}
        />
      ) : (
        <p className="u-sm enote-body-static">{note.body}</p>
      )}
      {deletable && (
        <div className="enote-actions">
          <button className="btn-icon enote-del" onClick={onDelete} aria-label="Delete note" data-tip="Delete">
            <Trash2 />
          </button>
        </div>
      )}
    </div>
  )
}
