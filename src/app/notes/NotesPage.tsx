import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Check,
  ChevronLeft,
  Columns3,
  Layers,
  LayoutGrid,
  Link2,
  Maximize2,
  Minus,
  Palette,
  PenLine,
  Plus,
  School,
  Trash2,
  Unlink,
  X,
} from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { NOTES_COPY } from '../../lib/notes-copy'
import { useWorkspace, useTableVersion } from '../../lib/workspace-context'
import {
  createCluster,
  createNote,
  deleteCluster,
  deleteNote,
  fetchClusters,
  fetchNotes,
  newChecklistId,
  NOTE_COLORS,
  paletteClass,
  TOPIC_ORDER,
  TOPICS,
  updateCluster,
  updateNote,
  updateNotePosition,
  type ChecklistItem,
  type Note,
  type NoteCluster,
  type NoteColor,
  type NoteTopic,
} from '../../lib/notes'
import { cls, fmtAgo, fmtDate } from '../../lib/utils'
import { boardDrawOrder, nextNoteZ } from './notes-order'
import { ConfirmDialog, Dialog, Menu, useToast } from '../../components/ui'
import type { Essay, ListSchool } from '../../lib/types'

type Layout = 'board' | 'cols'

// The board/columns toggle is remembered for the browser-tab session so switching
// away and back (which remounts this page) keeps your last layout. A brand-new
// session has nothing stored and defaults to the board (the whiteboard).
const LAYOUT_KEY = 'quad:notes-layout'
function initialLayout(): Layout {
  const saved = sessionStorage.getItem(LAYOUT_KEY)
  return saved === 'cols' || saved === 'board' ? saved : 'board'
}

// The id of the note "New note" made in this tab while it is still open (#141).
const FRESH_KEY = 'quad:notes-fresh'

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

// The corner hint slowly cycles through every way to work the whiteboard, one
// tip at a time, instead of showing a single fixed line.
const BOARD_TIPS = [
  'Drag a note onto a stack to cluster it',
  'Click a stack to open it — a board inside the board',
  '⌘-scroll or pinch to zoom · drag the canvas to pan',
  'New note jots an essay spark, a question, or a to-do',
  'One board per workspace — everyone sees it, everyone can write',
  'Add a checklist to a note to track the little steps',
  'Link a note to a school or essay to jump straight there',
  'Recolor a note or switch its topic from inside it',
  'New cluster groups related notes into a named stack',
  'Inside a stack, drag to rearrange or take a note out',
  'Hit Fit to frame every note at once',
  'Switch to Columns to see notes grouped by topic',
]

function BoardHint() {
  const [i, setI] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setI((n) => (n + 1) % BOARD_TIPS.length), 6000)
    return () => clearInterval(id)
  }, [])
  return (
    <div className="board-hint" aria-live="polite">
      {/* key on the index so each tip re-triggers the fade-in animation */}
      <span key={i} className="board-hint-tip">
        {BOARD_TIPS[i]}
      </span>
    </div>
  )
}

/** Nothing anyone wrote: blank title and body, no checklist text, no link. Topic and colour don't count (#132). */
function isBlankNote(n: Pick<Note, 'title' | 'body' | 'checklist' | 'link_type'>): boolean {
  return (
    !(n.title ?? '').trim() &&
    !(n.body ?? '').trim() &&
    !(n.checklist ?? []).some((c) => (c.text ?? '').trim()) &&
    !n.link_type
  )
}

export default function NotesPage() {
  const { wsId, session, canEdit, me } = useWorkspace()
  const toast = useToast()
  const navigate = useNavigate()
  const version = useTableVersion('notes', 'note_clusters')
  const uid = session?.user.id ?? null

  const [notes, setNotes] = useState<Note[]>([])
  const [clusters, setClusters] = useState<NoteCluster[]>([])
  const [loaded, setLoaded] = useState(false)
  const [layout, setLayout] = useState<Layout>(initialLayout)
  const [openId, setOpenId] = useState<string | null>(null)
  // The cluster whose "room" (board-inside-the-board) is open. Board-only.
  const [openClusterId, setOpenClusterId] = useState<string | null>(null)
  const [naming, setNaming] = useState(false)
  const [deletingCluster, setDeletingCluster] = useState<NoteCluster | null>(null)
  // Which cluster a dragged loose note is currently hovering over (drop target).
  const [dragOverCluster, setDragOverCluster] = useState<string | null>(null)

  // Remember the last-used layout for the rest of the session.
  useEffect(() => {
    sessionStorage.setItem(LAYOUT_KEY, layout)
  }, [layout])
  const [active, setActive] = useState<Set<NoteTopic>>(() => new Set(TOPIC_ORDER))
  const [deleting, setDeleting] = useState<Note | null>(null)
  const [linking, setLinking] = useState(false)

  // Link picker fodder — the workspace's schools and application essays.
  const [schools, setSchools] = useState<ListSchool[]>([])
  const [essays, setEssays] = useState<Essay[]>([])

  // Local edits the server may not have yet (#119). A realtime echo of one
  // write refetches the notes; if a newer write to the same note is still
  // queued, in flight, or started after the fetch, the fetched row is stale.
  // Taking it would undo the newer edit on screen and remount its checklist
  // rows, dropping focus from the row the person is typing in.
  const writeSeq = useRef(0)
  const lastWriteSeq = useRef(new Map<string, number>())
  const inFlight = useRef(new Map<string, number>())
  const pending = useRef<{ id: string; patch: Partial<Note> } | null>(null)
  // The note "New note" made in this visit, while it is still open, and empty
  // new notes discarded on the way out (#132). A refetch racing the delete
  // must not bring a discarded note back onto the board.
  const freshId = useRef<string | null>(null)
  const discarded = useRef(new Set<string>())

  const load = useCallback(async () => {
    if (!wsId) return
    const startedAt = writeSeq.current
    const [rows, cls] = await Promise.all([fetchNotes(wsId), fetchClusters(wsId)])
    const newerHere = (id: string) =>
      pending.current?.id === id ||
      (inFlight.current.get(id) ?? 0) > 0 ||
      (lastWriteSeq.current.get(id) ?? 0) > startedAt
    setNotes((prev) =>
      rows.filter((r) => !discarded.current.has(r.id)).map((r) => (newerHere(r.id) ? (prev.find((p) => p.id === r.id) ?? r) : r)),
    )
    setClusters(cls)
    setLoaded(true)
  }, [wsId])

  useEffect(() => {
    load()
  }, [load, version])

  useEffect(() => {
    if (!wsId) return
    supabase
      .from('list_schools')
      .select('id, name')
      .eq('workspace_id', wsId)
      .order('position')
      .then(({ data }) => setSchools((data as ListSchool[]) ?? []))
    supabase
      .from('essays')
      .select('id, title, kind')
      .eq('workspace_id', wsId)
      .is('activity_entry_id', null)
      .order('created_at')
      .then(({ data }) => setEssays((data as Essay[]) ?? []))
  }, [wsId])

  const open = useMemo(() => notes.find((n) => n.id === openId) ?? null, [notes, openId])

  // The note we had open vanished (deleted here or elsewhere) — fall back to the
  // list, keeping whichever layout was in use.
  useEffect(() => {
    if (openId && loaded && !open) setOpenId(null)
  }, [openId, loaded, open])

  /* ---------- optimistic local + debounced writes ---------- */
  const patchLocal = useCallback((id: string, patch: Partial<Note>) => {
    setNotes((ns) => ns.map((n) => (n.id === id ? { ...n, ...patch } : n)))
  }, [])

  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Writes go out one at a time, in the order they were made. Two PATCHes of the
  // same column sent together can reach the server in either order, and the
  // older one landing last undid the newer (a tick lost after a reload).
  const writeChain = useRef<Promise<void>>(Promise.resolve())
  const write = useCallback((id: string, patch: Partial<Note>) => {
    writeSeq.current += 1
    lastWriteSeq.current.set(id, writeSeq.current)
    inFlight.current.set(id, (inFlight.current.get(id) ?? 0) + 1)
    writeChain.current = writeChain.current
      .then(() => updateNote(id, patch))
      .catch(() => {})
      .then(() => {
        const left = (inFlight.current.get(id) ?? 1) - 1
        if (left > 0) inFlight.current.set(id, left)
        else inFlight.current.delete(id)
      })
  }, [])

  const flush = useCallback(() => {
    const p = pending.current
    pending.current = null
    if (saveTimer.current) clearTimeout(saveTimer.current)
    if (p) write(p.id, p.patch)
  }, [write])

  // Title/body autosave: coalesce keystrokes into one write ~500ms after typing stops.
  const scheduleSave = useCallback(
    (id: string, patch: Partial<Note>) => {
      patchLocal(id, patch)
      const prev = pending.current && pending.current.id === id ? pending.current.patch : {}
      pending.current = { id, patch: { ...prev, ...patch } }
      if (saveTimer.current) clearTimeout(saveTimer.current)
      saveTimer.current = setTimeout(flush, 500)
    },
    [patchLocal, flush],
  )

  // An immediate, discrete field write (topic, color, checklist, link). Flush any
  // pending title/body first so writes never race out of order.
  const saveNow = useCallback(
    (id: string, patch: Partial<Note>) => {
      flush()
      patchLocal(id, patch)
      write(id, patch)
    },
    [flush, patchLocal, write],
  )

  // Flush pending edits when leaving a note or unmounting.
  useEffect(() => {
    return () => flush()
  }, [openId, flush])

  /* ---------- actions ---------- */
  async function handleNew() {
    if (!wsId) return
    // Scatter new notes so they don't stack perfectly on the board.
    const i = notes.length % 5
    try {
      // On top of every note on the board (#120). Read the board fresh too: a note
      // someone added since this page loaded may not be in local state yet.
      const onBoard = await fetchNotes(wsId)
      const created = await createNote(wsId, {
        topic: 'note',
        x: 40 + i * 26,
        y: 40 + i * 22,
        z: nextNoteZ([...notes, ...onBoard]),
        rotation: (i - 2) * 1.4,
      })
      setNotes((ns) => [created, ...ns])
      freshId.current = created.id
      sessionStorage.setItem(FRESH_KEY, created.id)
      setOpenId(created.id)
    } catch {
      toast('Could not create the note')
    }
  }

  // Leave the open note. "New note" saves a row at once, so a note this person
  // made in this visit and left empty is discarded here (#132), silently. Only
  // that note: never one opened from the board. The check runs on the flushed
  // values, so anything typed is saved and kept.
  function leaveOpen() {
    const id = openId
    const p = pending.current
    flush()
    const fresh = id !== null && freshId.current === id
    freshId.current = null
    if (!fresh) return
    if (sessionStorage.getItem(FRESH_KEY) === id) sessionStorage.removeItem(FRESH_KEY)
    const n = notes.find((x) => x.id === id)
    if (!n || !isBlankNote(p && p.id === id ? { ...n, ...p.patch } : n)) return
    discarded.current.add(id)
    setNotes((ns) => ns.filter((x) => x.id !== id))
    // After any queued write to this note, so a late PATCH can't follow the delete.
    writeChain.current = writeChain.current.then(() => deleteNote(id)).catch(() => {})
  }

  function openNote(id: string) {
    leaveOpen()
    setOpenId(id)
  }

  function backToList() {
    leaveOpen()
    setOpenId(null)
  }

  // Leaving Notes any other way (a top-nav tab or any in-app link unmounts the
  // page; a counselor switching student changes wsId) runs the same discard
  // (#141). The ref holds the latest render's leaveOpen, so the cleanup sees the
  // open note and its typed values.
  const leaveRef = useRef(leaveOpen)
  useLayoutEffect(() => {
    leaveRef.current = leaveOpen
  })
  useEffect(() => {
    if (!wsId) return
    return () => leaveRef.current()
  }, [wsId])

  // A reload never unmounts the page, so the note this tab made with "New note"
  // is remembered in sessionStorage until it is left (#141). On the next load,
  // read it again and delete it only if it is still blank, still this person's,
  // and unchanged since that read (updated_at moves on every edit).
  useEffect(() => {
    if (!uid) return
    const id = sessionStorage.getItem(FRESH_KEY)
    if (!id) return
    sessionStorage.removeItem(FRESH_KEY)
    void (async () => {
      const { data } = await supabase
        .from('notes')
        .select('id, author_id, title, body, checklist, link_type, updated_at')
        .eq('id', id)
        .maybeSingle()
      const n = data as Pick<Note, 'id' | 'author_id' | 'title' | 'body' | 'checklist' | 'link_type' | 'updated_at'> | null
      if (!n || n.author_id !== uid || !isBlankNote(n)) return
      const { data: gone } = await supabase
        .from('notes')
        .delete()
        .eq('id', id)
        .eq('author_id', uid)
        .eq('updated_at', n.updated_at)
        .select('id')
      if (!gone?.length) return
      discarded.current.add(id)
      setNotes((ns) => ns.filter((x) => x.id !== id))
    })()
  }, [uid])

  function setTopic(n: Note, topic: NoteTopic) {
    saveNow(n.id, { topic })
  }

  function setColor(n: Note, color: NoteColor | null) {
    saveNow(n.id, { color })
  }

  async function remove(n: Note) {
    setNotes((ns) => ns.filter((x) => x.id !== n.id))
    if (openId === n.id) setOpenId(null)
    await deleteNote(n.id)
    toast('Note deleted')
  }

  /* ---------- board position (Phase 2) ---------- */
  // One debounced write per note per drag settle, so a flurry of drags coalesces.
  const posTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  function moveNote(n: Note, rawX: number, rawY: number) {
    const x = clamp(rawX, 0, canvas.w - NOTE_W)
    const y = clamp(rawY, 0, canvas.h - NOTE_H)
    const maxZ = notes.reduce((m, o) => Math.max(m, o.z), 0)
    const z = n.z >= maxZ ? n.z : maxZ + 1 // bring the dragged note to the front
    patchLocal(n.id, { x, y, z })
    const timers = posTimers.current
    const prev = timers.get(n.id)
    if (prev) clearTimeout(prev)
    timers.set(
      n.id,
      setTimeout(() => {
        updateNotePosition(n.id, x, y, z)
        timers.delete(n.id)
      }, 400),
    )
  }

  /* ---------- clusters (v0.26.0) ---------- */
  // Notes in a cluster (unfiltered by the topic legend — the room shows them all).
  const notesIn = useCallback(
    (clusterId: string) => notes.filter((n) => n.cluster_id === clusterId),
    [notes],
  )

  // Hit-test a dropped/dragging loose note (top-left x/y in canvas coords) against
  // every cluster's rect, expanded by a small margin so a near-miss still clips.
  const clusterAt = useCallback(
    (x: number, y: number): NoteCluster | null => {
      const cx = x + NOTE_W / 2
      const cy = y + NOTE_H / 2
      const M = 24
      return (
        clusters.find(
          (c) => cx > c.x - M && cx < c.x + CLUSTER_W + M && cy > c.y - M && cy < c.y + CLUSTER_H + M,
        ) ?? null
      )
    },
    [clusters],
  )

  // Live drag feedback: highlight the cluster a loose note is hovering over.
  function noteDragOver(x: number, y: number) {
    const hit = clusterAt(x, y)?.id ?? null
    setDragOverCluster((prev) => (prev === hit ? prev : hit))
  }

  // Drop a loose note: onto a cluster → clip it in; otherwise → just reposition.
  function handleNoteDrop(n: Note, x: number, y: number) {
    const cluster = clusterAt(x, y)
    setDragOverCluster(null)
    if (!cluster || cluster.id === n.cluster_id) {
      moveNote(n, x, y)
      return
    }
    // Lay the newcomer into the next slot of the cluster's room grid.
    const count = notesIn(cluster.id).length
    const cxi = 40 + (count % 3) * 210
    const cyi = 40 + Math.floor(count / 3) * 176
    saveNow(n.id, { cluster_id: cluster.id, cluster_x: cxi, cluster_y: cyi })
    toast(`Added to “${cluster.name || 'cluster'}”`)
  }

  // Take a note out of its cluster — it lands loose on the board beside the stack.
  function unclipNote(n: Note, from: NoteCluster | null) {
    const x = Math.max(0, (from?.x ?? n.x) + CLUSTER_W + 30)
    const y = Math.max(0, from?.y ?? n.y)
    saveNow(n.id, { cluster_id: null, x, y })
    toast('Taken out of the cluster')
  }

  // Debounced writes for a cluster's board position (mirrors moveNote).
  const clusterPosTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  function moveCluster(c: NoteCluster, rawX: number, rawY: number) {
    const x = clamp(rawX, 0, canvas.w - CLUSTER_W)
    const y = clamp(rawY, 0, canvas.h - CLUSTER_H)
    setClusters((cs) => cs.map((k) => (k.id === c.id ? { ...k, x, y } : k)))
    const timers = clusterPosTimers.current
    const prev = timers.get(c.id)
    if (prev) clearTimeout(prev)
    timers.set(
      c.id,
      setTimeout(() => {
        updateCluster(c.id, { x, y })
        timers.delete(c.id)
      }, 400),
    )
  }

  // Drag a note around inside a cluster room (natural scale, so 1:1). Debounced.
  function moveNoteInCluster(n: Note, x: number, y: number) {
    patchLocal(n.id, { cluster_x: x, cluster_y: y })
    const timers = posTimers.current
    const prev = timers.get(n.id)
    if (prev) clearTimeout(prev)
    timers.set(
      n.id,
      setTimeout(() => {
        updateNote(n.id, { cluster_x: x, cluster_y: y })
        timers.delete(n.id)
      }, 400),
    )
  }

  const openCluster = (id: string) => setOpenClusterId(id)
  const closeCluster = () => setOpenClusterId(null)

  // Rename a cluster with a short debounce (mirrors the title/body autosave).
  const clusterNameTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  function renameCluster(id: string, name: string) {
    setClusters((cs) => cs.map((c) => (c.id === id ? { ...c, name } : c)))
    if (clusterNameTimer.current) clearTimeout(clusterNameTimer.current)
    clusterNameTimer.current = setTimeout(() => updateCluster(id, { name }), 500)
  }

  async function makeCluster(name: string) {
    if (!wsId) return
    const clean = name.trim() || 'Untitled cluster'
    const i = clusters.length
    try {
      const created = await createCluster(wsId, {
        name: clean,
        x: 60 + (i % 4) * 44,
        y: 60 + (i % 3) * 34,
      })
      setClusters((cs) => [...cs, created])
      setNaming(false)
      setLayout('board')
      toast(`Drag notes onto “${clean}” to fill it`)
    } catch {
      toast('Could not create the cluster')
    }
  }

  async function removeCluster(c: NoteCluster) {
    // The DB's `on delete set null` spills the notes loose; do it locally too so
    // they reappear on the board immediately.
    setClusters((cs) => cs.filter((x) => x.id !== c.id))
    setNotes((ns) => ns.map((n) => (n.cluster_id === c.id ? { ...n, cluster_id: null } : n)))
    if (openClusterId === c.id) setOpenClusterId(null)
    await deleteCluster(c.id)
    toast('Cluster removed · its notes came loose')
  }

  /* ---------- checklist ---------- */
  function addCheck(n: Note) {
    const item: ChecklistItem = { id: newChecklistId(), text: '', done: false }
    saveNow(n.id, { checklist: [...n.checklist, item] })
  }
  function setCheck(n: Note, id: string, patch: Partial<ChecklistItem>) {
    const checklist = n.checklist.map((c) => (c.id === id ? { ...c, ...patch } : c))
    // text edits debounce; done-toggles are discrete
    if ('text' in patch) scheduleSave(n.id, { checklist })
    else saveNow(n.id, { checklist })
  }
  function removeCheck(n: Note, id: string) {
    saveNow(n.id, { checklist: n.checklist.filter((c) => c.id !== id) })
  }

  /* ---------- link ---------- */
  function setLink(n: Note, link_type: 'school' | 'essay', link_id: string) {
    saveNow(n.id, { link_type, link_id })
    setLinking(false)
  }
  function clearLink(n: Note) {
    saveNow(n.id, { link_type: null, link_id: null })
  }
  function linkTarget(n: Note): { label: string; to: string } | null {
    if (!n.link_type || !n.link_id) return null
    if (n.link_type === 'school') {
      const s = schools.find((x) => x.id === n.link_id)
      return { label: s?.name ?? 'Linked school', to: `/app/schools/${n.link_id}` }
    }
    const e = essays.find((x) => x.id === n.link_id)
    return { label: e?.title || 'Linked essay', to: `/app/essays/${n.link_id}` }
  }

  /* ---------- derived ---------- */
  const shown = useMemo(() => notes.filter((n) => active.has(n.topic)), [notes, active])
  // The main board shows loose notes only — clustered ones live inside their stack.
  const looseShown = useMemo(() => shown.filter((n) => !n.cluster_id), [shown])
  // Painted back to front, so on equal z the note updated last is on top (#120).
  const boardNotes = useMemo(() => boardDrawOrder(looseShown), [looseShown])
  const presentTopics = useMemo(
    () => TOPIC_ORDER.filter((t) => notes.some((n) => n.topic === t)),
    [notes],
  )
  const clusterName = useCallback(
    (id: string | null) => (id ? (clusters.find((c) => c.id === id)?.name ?? '') : ''),
    [clusters],
  )
  const openCluster_ = useMemo(
    () => clusters.find((c) => c.id === openClusterId) ?? null,
    [clusters, openClusterId],
  )

  // The open cluster vanished (deleted here or elsewhere) — drop back to the board.
  useEffect(() => {
    if (openClusterId && loaded && !openCluster_) setOpenClusterId(null)
  }, [openClusterId, loaded, openCluster_])

  // One board per workspace (migration 000044): every role but Observer can write
  // on any note, whoever wrote it — no per-note condition left to make. Deleting
  // stays narrower: yours, or anything on your own board if you own the workspace
  // (the chat rule). RLS enforces both; this only decides what to render.
  const notesEditable = canEdit('notes')
  const canDelete = (n: Note) => n.author_id === uid || me?.role === 'owner'

  function toggleTopic(t: NoteTopic) {
    setActive((prev) => {
      const next = new Set(prev)
      if (next.has(t)) next.delete(t)
      else next.add(t)
      return next
    })
  }

  /* ---------- board zoom + pan ---------- */
  const boardWrapRef = useRef<HTMLDivElement>(null)
  const boardRef = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState(1)
  const [fitted, setFitted] = useState(false)
  const zoomRef = useRef(1)
  const pendingScroll = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    zoomRef.current = zoom
  }, [zoom])

  // Track the scroll viewport's size so the canvas can be sized to exactly fill it
  // at the minimum zoom — a finite board, not an ever-growing one.
  const [viewport, setViewport] = useState({ w: 1600, h: 900 })
  useLayoutEffect(() => {
    const wrap = boardWrapRef.current
    if (!wrap) return
    const measure = () => setViewport({ w: wrap.clientWidth, h: wrap.clientHeight })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(wrap)
    return () => ro.disconnect()
  }, [layout, loaded, notes.length === 0])

  // A FIXED, finite board: just big enough that the whole surface fits the panel at
  // the minimum (25%) zoom — no longer the ever-growing "infinite" canvas. We still
  // stretch to contain any note/cluster already sitting past that edge so nothing
  // placed earlier gets orphaned; live drags are clamped to these bounds (below).
  const canvas = useMemo(() => {
    let w = Math.max(1600, Math.round(viewport.w / MIN_ZOOM))
    let h = Math.max(1000, Math.round(viewport.h / MIN_ZOOM))
    for (const n of looseShown) {
      w = Math.max(w, n.x + NOTE_W + 40)
      h = Math.max(h, n.y + NOTE_H + 40)
    }
    for (const c of clusters) {
      w = Math.max(w, c.x + CLUSTER_W + 40)
      h = Math.max(h, c.y + CLUSTER_H + 40)
    }
    return { w, h }
  }, [viewport, looseShown, clusters])

  // After a zoom change we restore a staged scroll offset so the anchor point
  // (cursor or viewport center) stays put instead of the canvas lurching.
  useLayoutEffect(() => {
    const wrap = boardWrapRef.current
    if (wrap && pendingScroll.current) {
      wrap.scrollLeft = pendingScroll.current.x
      wrap.scrollTop = pendingScroll.current.y
      pendingScroll.current = null
    }
  }, [zoom])

  // Move the board to a target zoom + scroll offset. When the zoom actually
  // changes we STAGE the scroll so the post-resize layout effect above applies
  // it — the scroll sizer's dimensions change with zoom, so scrolling before
  // that resize would clamp against the old bounds. When the zoom is UNCHANGED
  // there is no re-render (setZoom bails) and therefore no layout effect, so we
  // must apply the scroll right now; otherwise "Fit" would silently fail to
  // recenter whenever the target zoom equals the current one — e.g. a handful of
  // notes that already fit at 100%. That drop was the "Fit doesn't always work".
  const applyView = useCallback((nextZoom: number, scrollX: number, scrollY: number) => {
    const nz = clampZoom(nextZoom)
    if (nz === zoomRef.current) {
      const wrap = boardWrapRef.current
      if (wrap) {
        wrap.scrollLeft = scrollX
        wrap.scrollTop = scrollY
      }
      return
    }
    pendingScroll.current = { x: scrollX, y: scrollY }
    setZoom(nz)
  }, [])

  const zoomAnchored = useCallback((next: number, ax?: number, ay?: number) => {
    const wrap = boardWrapRef.current
    const nz = clampZoom(next)
    if (!wrap) {
      setZoom(nz)
      return
    }
    const rect = wrap.getBoundingClientRect()
    const offX = (ax ?? rect.left + wrap.clientWidth / 2) - rect.left
    const offY = (ay ?? rect.top + wrap.clientHeight / 2) - rect.top
    const cur = zoomRef.current
    const cx = (wrap.scrollLeft + offX) / cur
    const cy = (wrap.scrollTop + offY) / cur
    applyView(nz, cx * nz - offX, cy * nz - offY)
  }, [applyView])

  const zoomStep = (dir: 1 | -1) => {
    setFitted(false)
    zoomAnchored(zoomRef.current * (dir === 1 ? 1.2 : 1 / 1.2))
  }
  const resetZoom = () => {
    setFitted(false)
    zoomAnchored(1)
  }

  // Frame every note: shrink just enough that the whole spread fits, never past 1×
  // (so we never zoom *in* — "no farther than necessary to show them"), then center.
  const fitToNotes = useCallback((): boolean => {
    const wrap = boardWrapRef.current
    const board = boardRef.current
    if (!wrap || !board) return false
    const els = Array.from(board.querySelectorAll<HTMLElement>('.postit-board, .cluster-stack'))
    if (els.length === 0) return false
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const el of els) {
      minX = Math.min(minX, el.offsetLeft)
      minY = Math.min(minY, el.offsetTop)
      maxX = Math.max(maxX, el.offsetLeft + el.offsetWidth)
      maxY = Math.max(maxY, el.offsetTop + el.offsetHeight)
    }
    const pad = 48
    minX -= pad
    minY -= pad
    maxX += pad
    maxY += pad
    const bw = maxX - minX
    const bh = maxY - minY
    const vpW = wrap.clientWidth
    const vpH = wrap.clientHeight
    const fit = clampZoom(Math.min(1, Math.min(vpW / bw, vpH / bh)))
    applyView(
      fit,
      minX * fit - Math.max(0, (vpW - bw * fit) / 2),
      minY * fit - Math.max(0, (vpH - bh * fit) / 2),
    )
    return true
  }, [applyView])

  const toggleFit = () => {
    if (fitted) {
      // Restore true size and land on the notes' corner rather than empty canvas.
      const board = boardRef.current
      let left = 0
      let top = 0
      if (board) {
        const els = Array.from(board.querySelectorAll<HTMLElement>('.postit-board, .cluster-stack'))
        if (els.length) {
          let minX = Infinity
          let minY = Infinity
          for (const el of els) {
            minX = Math.min(minX, el.offsetLeft)
            minY = Math.min(minY, el.offsetTop)
          }
          left = Math.max(0, minX - 40)
          top = Math.max(0, minY - 40)
        }
      }
      applyView(1, left, top)
      setFitted(false)
    } else if (fitToNotes()) {
      setFitted(true)
    }
  }

  // Drag the empty canvas to pan (mouse only — touch pans natively via scroll).
  const onBoardPan = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse') return
    const wrap = boardWrapRef.current
    if (!wrap) return
    if ((e.target as HTMLElement).closest('.postit, .cluster-stack')) return
    const startX = e.clientX
    const startY = e.clientY
    const sl = wrap.scrollLeft
    const st = wrap.scrollTop
    let panning = false
    try {
      wrap.setPointerCapture(e.pointerId)
    } catch {
      /* capture unavailable */
    }
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY
      if (!panning && Math.abs(dx) < 3 && Math.abs(dy) < 3) return
      panning = true
      wrap.classList.add('is-panning')
      wrap.scrollLeft = sl - dx
      wrap.scrollTop = st - dy
    }
    const up = (ev: PointerEvent) => {
      wrap.removeEventListener('pointermove', move)
      wrap.removeEventListener('pointerup', up)
      wrap.removeEventListener('pointercancel', up)
      try {
        wrap.releasePointerCapture(ev.pointerId)
      } catch {
        /* already released */
      }
      wrap.classList.remove('is-panning')
    }
    wrap.addEventListener('pointermove', move)
    wrap.addEventListener('pointerup', up)
    wrap.addEventListener('pointercancel', up)
  }

  // ⌘/Ctrl-scroll (and trackpad pinch, which surfaces as ctrl+wheel) zooms about the
  // cursor; plain scroll pans. Native non-passive listener so preventDefault sticks.
  useEffect(() => {
    const wrap = boardWrapRef.current
    if (!wrap || layout !== 'board') return
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      e.preventDefault()
      setFitted(false)
      zoomAnchored(zoomRef.current * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY)
    }
    wrap.addEventListener('wheel', onWheel, { passive: false })
    return () => wrap.removeEventListener('wheel', onWheel)
  }, [layout, notes.length, zoomAnchored])

  /* ---------- render ---------- */
  const dialogs = (
    <>
      {deleting && (
        <ConfirmDialog
          title="Delete this note?"
          message={`“${deleting.title || 'Untitled note'}” will be removed for good.`}
          confirmLabel="Delete"
          onConfirm={() => remove(deleting)}
          onClose={() => setDeleting(null)}
        />
      )}
      {linking && open && (
        <LinkDialog
          schools={schools}
          essays={essays}
          onPick={(type, id) => setLink(open, type, id)}
          onClose={() => setLinking(false)}
        />
      )}
      {naming && <NameClusterDialog onCreate={makeCluster} onClose={() => setNaming(false)} />}
      {deletingCluster && (
        <ConfirmDialog
          title="Remove this cluster?"
          message={`“${deletingCluster.name || 'Untitled cluster'}” goes away — its ${
            notesIn(deletingCluster.id).length
          } note${notesIn(deletingCluster.id).length === 1 ? '' : 's'} stay, just loose on the board.`}
          confirmLabel="Remove cluster"
          onConfirm={() => removeCluster(deletingCluster)}
          onClose={() => setDeletingCluster(null)}
        />
      )}
    </>
  )

  if (open) {
    return (
      <>
      <NoteSpace
        note={open}
        focusTitle={freshId.current === open.id}
        editable={notesEditable}
        deletable={canDelete(open)}
        link={linkTarget(open)}
        onBack={backToList}
        onTitle={(v) => scheduleSave(open.id, { title: v })}
        onBody={(v) => scheduleSave(open.id, { body: v })}
        onTopic={(t) => setTopic(open, t)}
        onColor={(c) => setColor(open, c)}
        onDelete={() => setDeleting(open)}
        onAddCheck={() => addCheck(open)}
        onCheck={(id, patch) => setCheck(open, id, patch)}
        onRemoveCheck={(id) => removeCheck(open, id)}
        onOpenLink={() => setLinking(true)}
        onClearLink={() => clearLink(open)}
        onNavigate={(to) => navigate(to)}
      />
      {dialogs}
      </>
    )
  }

  return (
    <div className="page rise-in notes-page">
      <div className="ph">
        <div>
          <h1 className="page-title">Notes</h1>
          <p className="ph-sub">
            Your whiteboard for the messy in-between — ideas, questions, and things to remember.
          </p>
        </div>
        <div className="notes-actions">
          <div className="notes-toggle" role="tablist" aria-label="Notes layout">
            <button
              role="tab"
              aria-selected={layout === 'board'}
              className={cls('notes-toggle-btn', layout === 'board' && 'on')}
              onClick={() => setLayout('board')}
            >
              <LayoutGrid /> Board
            </button>
            <button
              role="tab"
              aria-selected={layout === 'cols'}
              className={cls('notes-toggle-btn', layout === 'cols' && 'on')}
              onClick={() => {
                setOpenClusterId(null)
                setLayout('cols')
              }}
            >
              <Columns3 /> Columns
            </button>
          </div>
          {/* Observer can read the board but not write to it (RLS refuses), so it
              never gets a control that would only fail. */}
          {notesEditable && (
            <>
              <button className="btn btn-secondary" onClick={() => setNaming(true)}>
                <Layers /> New cluster
              </button>
              <button className="btn btn-accent" onClick={handleNew}>
                <Plus /> New note
              </button>
            </>
          )}
        </div>
      </div>

      {presentTopics.length > 0 && (
        <div className="topic-legend">
          {presentTopics.map((t) => (
            <button
              key={t}
              className={cls('topic-chip', `topic-${t}`, !active.has(t) && 'off')}
              onClick={() => toggleTopic(t)}
            >
              <span className="topic-dot" />
              {TOPICS[t].label}
            </button>
          ))}
        </div>
      )}

      {!loaded ? null : notes.length === 0 ? (
        notesEditable ? (
          <button className="notes-empty" onClick={handleNew}>
            <span className="notes-empty-plus">
              <Plus />
            </span>
            <strong>Start a note</strong>
            <span className="u-sm u-muted">
              Jot an essay spark, a question for your counselor, or a to-do. Everyone in the
              workspace shares this board.
            </span>
          </button>
        ) : (
          <div className="notes-empty is-static">
            <strong>Nothing on the board yet</strong>
            <span className="u-sm u-muted">
              This is the workspace whiteboard. Notes will show up here as they're added.
            </span>
          </div>
        )
      ) : layout === 'board' ? (
        <div className="board-frame">
          <div className="board-wrap" ref={boardWrapRef} onPointerDown={onBoardPan}>
            <div className="board-canvas" style={{ width: canvas.w * zoom, height: canvas.h * zoom }}>
              <div
                ref={boardRef}
                className="board"
                style={{ width: canvas.w, height: canvas.h, transform: `scale(${zoom})` }}
              >
                {clusters.map((c) => (
                  <ClusterStack
                    key={c.id}
                    cluster={c}
                    notes={notesIn(c.id)}
                    zoom={zoom}
                    maxX={canvas.w - CLUSTER_W}
                    maxY={canvas.h - CLUSTER_H}
                    dropTarget={dragOverCluster === c.id}
                    onOpen={() => openCluster(c.id)}
                    onDragEnd={(x, y) => moveCluster(c, x, y)}
                  />
                ))}
                {boardNotes.map((n) => (
                  <Postit
                    key={n.id}
                    note={n}
                    zoom={zoom}
                    maxX={canvas.w - NOTE_W}
                    maxY={canvas.h - NOTE_H}
                    onOpen={() => openNote(n.id)}
                    onDragMove={noteDragOver}
                    onDragEnd={(x, y) => handleNoteDrop(n, x, y)}
                    positioned
                  />
                ))}
              </div>
            </div>
          </div>
          <div className="board-controls">
            <button
              className={cls('board-ctl-fit', fitted && 'on')}
              onClick={toggleFit}
              title="Zoom out to fit every note"
            >
              <Maximize2 /> Fit
            </button>
            <div className="board-zoom">
              <button onClick={() => zoomStep(-1)} aria-label="Zoom out" title="Zoom out">
                <Minus />
              </button>
              <button className="board-zoom-pct" onClick={resetZoom} title="Reset to 100%">
                {Math.round(zoom * 100)}%
              </button>
              <button onClick={() => zoomStep(1)} aria-label="Zoom in" title="Zoom in">
                <Plus />
              </button>
            </div>
          </div>
          <BoardHint />
          {openCluster_ && (
            <ClusterRoom
              cluster={openCluster_}
              notes={notesIn(openCluster_.id)}
              editable={openCluster_.author_id === uid}
              onClose={closeCluster}
              onOpenNote={(id) => openNote(id)}
              onRename={(name) => renameCluster(openCluster_.id, name)}
              onMoveNote={(n, x, y) => moveNoteInCluster(n, x, y)}
              onTakeOut={(n) => unclipNote(n, openCluster_)}
              onDelete={() => setDeletingCluster(openCluster_)}
            />
          )}
        </div>
      ) : (
        <div className="note-cols">
          {presentTopics
            .filter((t) => active.has(t))
            .map((t) => {
              const col = shown.filter((n) => n.topic === t)
              if (col.length === 0) return null
              return (
                <div key={t} className={cls('note-col', `topic-${t}`)}>
                  <div className="note-col-head">
                    <span className="note-col-name">
                      <span className="topic-dot" />
                      {TOPICS[t].label}
                    </span>
                    <span className="note-col-n">{col.length}</span>
                  </div>
                  {col.map((n) => (
                    <Postit
                      key={n.id}
                      note={n}
                      clusterName={clusterName(n.cluster_id)}
                      onOpen={() => openNote(n.id)}
                    />
                  ))}
                </div>
              )
            })}
        </div>
      )}

      {dialogs}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* A single post-it, used by both the board (positioned + draggable) and    */
/* columns. On the board it's a div carrying its own pointer-drag with a     */
/* tap-vs-drag threshold; in columns it's a plain button.                    */
const DRAG_THRESHOLD = 4

// Board footprint of a post-it (matches .postit-board) and of a cluster stack
// (.cluster-stack) — used for drop hit-testing and canvas sizing.
const NOTE_W = 186
const NOTE_H = 150
const CLUSTER_W = 196
const CLUSTER_H = 170

// Board zoom bounds. We never zoom *in* past 1× on "fit" (see fitToNotes) so the
// board reads at true size when everything already fits; MIN_ZOOM sets how far the
// whole spread can shrink to come into view.
const MIN_ZOOM = 0.25
const MAX_ZOOM = 1.5
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z))

// The post-it's inner content, shared by the board tile, the columns card, and a
// cluster room note. `clusterName`, when set, adds the "IN …" clip tag (columns).
function PostitInner({ note, clusterName }: { note: Note; clusterName?: string }) {
  const link = note.link_type
  const checks = note.checklist.slice(0, 3)
  return (
    <>
      <span className="pi-topic">
        <span className="topic-dot" />
        {TOPICS[note.topic].label}
      </span>
      <span className="pi-title">{note.title || 'Untitled note'}</span>
      {note.checklist.length > 0 ? (
        <span className="pi-checks">
          {checks.map((c) => (
            <span key={c.id} className={cls('pi-check', c.done && 'done')}>
              <span className="pi-box">{c.done && <Check />}</span>
              <span className="u-truncate">{c.text || 'Untitled'}</span>
            </span>
          ))}
          {note.checklist.length > 3 && (
            <span className="pi-more">+{note.checklist.length - 3} more</span>
          )}
        </span>
      ) : (
        note.body && <span className="pi-body">{note.body}</span>
      )}
      {clusterName && (
        <span className="pi-clip">
          <Layers /> {clusterName}
        </span>
      )}
      <span className="pi-foot">
        <span className="pi-date">edited {fmtAgo(note.updated_at)}</span>
        <span className="pi-flags">
          {link && <Link2 className="pi-flag" aria-label="Linked" />}
        </span>
      </span>
      <span className="pi-corner" aria-hidden />
    </>
  )
}

function Postit({
  note,
  onOpen,
  onDragEnd,
  onDragMove,
  clusterName,
  positioned,
  zoom = 1,
  maxX = Infinity,
  maxY = Infinity,
}: {
  note: Note
  onOpen: () => void
  onDragEnd?: (x: number, y: number) => void
  onDragMove?: (x: number, y: number) => void
  clusterName?: string
  positioned?: boolean
  zoom?: number
  maxX?: number
  maxY?: number
}) {
  const ref = useRef<HTMLDivElement>(null)

  // Pointer drag (mouse + touch via Pointer Events). A move under the threshold
  // is a tap → open; past it → reposition. The live drag mutates the element's
  // style directly for smoothness, committing to state on release.
  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!positioned || !onDragEnd) return
    const el = ref.current
    if (!el) return
    const startX = e.clientX
    const startY = e.clientY
    const ox = note.x
    const oy = note.y
    let moved = false
    el.setPointerCapture(e.pointerId)
    el.style.transition = 'none'
    el.style.zIndex = '999'
    el.style.cursor = 'grabbing'

    const move = (ev: PointerEvent) => {
      // Threshold is a screen-space nudge; the committed position is canvas-space, so
      // divide the travel by the board's zoom (a note under a 0.5× board moves half as
      // far on screen as in canvas coordinates).
      const sdx = ev.clientX - startX
      const sdy = ev.clientY - startY
      if (!moved && (Math.abs(sdx) > DRAG_THRESHOLD || Math.abs(sdy) > DRAG_THRESHOLD)) moved = true
      if (moved) {
        const x = Math.max(0, Math.min(maxX, ox + sdx / zoom))
        const y = Math.max(0, Math.min(maxY, oy + sdy / zoom))
        el.style.left = `${x}px`
        el.style.top = `${y}px`
        onDragMove?.(x, y) // live drop-target highlighting
      }
    }
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      try {
        el.releasePointerCapture(ev.pointerId)
      } catch {
        /* pointer already released */
      }
      el.style.transition = ''
      el.style.zIndex = ''
      el.style.cursor = ''
      if (!moved) {
        onOpen()
        return
      }
      const x = Math.max(0, Math.min(maxX, ox + (ev.clientX - startX) / zoom))
      const y = Math.max(0, Math.min(maxY, oy + (ev.clientY - startY) / zoom))
      onDragEnd(x, y)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  if (positioned) {
    return (
      <div
        ref={ref}
        className={cls('postit', paletteClass(note), 'postit-board')}
        style={{ left: note.x, top: note.y, transform: `rotate(${note.rotation}deg)`, zIndex: note.z }}
        role="button"
        tabIndex={0}
        onPointerDown={onPointerDown}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onOpen()
          }
        }}
      >
        <PostitInner note={note} />
      </div>
    )
  }

  return (
    <button className={cls('postit', paletteClass(note))} onClick={onOpen}>
      <PostitInner note={note} clusterName={clusterName} />
    </button>
  )
}

/* ------------------------------------------------------------------ */
/* A cluster on the board: a stack of layered cards. Tap → open the room;    */
/* drag → reposition (same tap-vs-drag threshold as a post-it).              */
function ClusterStack({
  cluster,
  notes,
  zoom,
  maxX = Infinity,
  maxY = Infinity,
  dropTarget,
  onOpen,
  onDragEnd,
}: {
  cluster: NoteCluster
  notes: Note[]
  zoom: number
  maxX?: number
  maxY?: number
  dropTarget: boolean
  onOpen: () => void
  onDragEnd: (x: number, y: number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const top = notes[0] ?? null
  const count = notes.length
  const empty = count === 0
  const MAX_TITLES = 4

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    e.stopPropagation() // never start a board pan from the stack
    const el = ref.current
    if (!el) return
    const startX = e.clientX
    const startY = e.clientY
    const ox = cluster.x
    const oy = cluster.y
    let moved = false
    el.setPointerCapture(e.pointerId)
    el.style.transition = 'none'
    el.style.zIndex = '999'
    el.style.cursor = 'grabbing'
    const move = (ev: PointerEvent) => {
      const sdx = ev.clientX - startX
      const sdy = ev.clientY - startY
      if (!moved && (Math.abs(sdx) > DRAG_THRESHOLD || Math.abs(sdy) > DRAG_THRESHOLD)) moved = true
      if (moved) {
        el.style.left = `${Math.max(0, Math.min(maxX, ox + sdx / zoom))}px`
        el.style.top = `${Math.max(0, Math.min(maxY, oy + sdy / zoom))}px`
      }
    }
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      try {
        el.releasePointerCapture(ev.pointerId)
      } catch {
        /* already released */
      }
      el.style.transition = ''
      el.style.zIndex = ''
      el.style.cursor = ''
      if (!moved) {
        onOpen()
        return
      }
      onDragEnd(
        Math.max(0, Math.min(maxX, ox + (ev.clientX - startX) / zoom)),
        Math.max(0, Math.min(maxY, oy + (ev.clientY - startY) / zoom)),
      )
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  return (
    <div
      ref={ref}
      className={cls('cluster-stack', paletteClass(top ?? { color: null, topic: 'note' }), dropTarget && 'drop-target')}
      style={{ left: cluster.x, top: cluster.y, zIndex: cluster.z }}
      role="button"
      tabIndex={0}
      aria-label={`Cluster ${cluster.name || 'Untitled'}, ${count} notes`}
      onPointerDown={onPointerDown}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen()
        }
      }}
    >
      <span className="cluster-layer cluster-layer-2" aria-hidden />
      <span className="cluster-layer cluster-layer-1" aria-hidden />
      <div className={cls('cluster-top', empty && 'is-empty')}>
        <div className="cluster-head">
          <span className="topic-dot" />
          <span className="cluster-name">{cluster.name || 'Untitled cluster'}</span>
          <span className="cluster-count">{count || '—'}</span>
        </div>
        {empty ? (
          <div className="cluster-empty-note">Drag notes onto the stack to add them.</div>
        ) : (
          <ul className="cluster-list">
            {notes.slice(0, MAX_TITLES).map((n) => (
              <li key={n.id} className="cluster-list-item">
                <span className="cluster-list-dot" aria-hidden />
                <span className="u-truncate">{n.title || 'Untitled note'}</span>
              </li>
            ))}
            {count > MAX_TITLES && (
              <li className="cluster-list-more">+{count - MAX_TITLES} more</li>
            )}
          </ul>
        )}
        <div className="cluster-hint">
          <Layers /> {empty ? 'DROP NOTES HERE' : 'CLICK TO OPEN'}
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* The focused note editor.                                            */
function NoteSpace({
  note,
  focusTitle,
  editable,
  deletable,
  link,
  onBack,
  onTitle,
  onBody,
  onTopic,
  onColor,
  onDelete,
  onAddCheck,
  onCheck,
  onRemoveCheck,
  onOpenLink,
  onClearLink,
  onNavigate,
}: {
  note: Note
  /** This note was just made by "New note": its title takes focus on open (#142). */
  focusTitle: boolean
  editable: boolean
  /** Author, or the workspace owner — narrower than `editable` on purpose. */
  deletable: boolean
  link: { label: string; to: string } | null
  onBack: () => void
  onTitle: (v: string) => void
  onBody: (v: string) => void
  onTopic: (t: NoteTopic) => void
  onColor: (c: NoteColor | null) => void
  onDelete: () => void
  onAddCheck: () => void
  onCheck: (id: string, patch: Partial<ChecklistItem>) => void
  onRemoveCheck: (id: string) => void
  onOpenLink: () => void
  onClearLink: () => void
  onNavigate: (to: string) => void
}) {
  // Local mirror for the inputs so a realtime refetch can't clobber typing.
  const [title, setTitle] = useState(note.title)
  const [body, setBody] = useState(note.body)
  useEffect(() => {
    setTitle(note.title)
    setBody(note.body)
    // Re-seed only when the identity of the open note changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note.id])

  // A note "New note" just made opens with focus in its title, so typing lands
  // there (#142). Once per note: a re-render, autosave or refetch never moves
  // focus out of the field someone is typing in. A note opened from the board
  // keeps focus where it was, so a phone keyboard doesn't pop up for reading.
  const titleRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (focusTitle && editable) titleRef.current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note.id])

  // Checklist keyboard flow (#119): a row added by "Add item" or by Enter takes
  // focus, so typing lands in it instead of pressing the button again.
  const checkInputs = useRef(new Map<string, HTMLInputElement>())
  const focusNewRow = useRef(false)
  const checkCount = note.checklist.length
  const lastCheckId = note.checklist[checkCount - 1]?.id
  useEffect(() => {
    if (!focusNewRow.current || !lastCheckId) return
    focusNewRow.current = false
    checkInputs.current.get(lastCheckId)?.focus()
  }, [checkCount, lastCheckId])

  function addCheckAndFocus() {
    focusNewRow.current = true
    onAddCheck()
  }

  function onCheckKeyDown(e: React.KeyboardEvent<HTMLInputElement>, index: number) {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    e.preventDefault()
    if (!editable) return
    const next = note.checklist[index + 1]
    if (next) {
      checkInputs.current.get(next.id)?.focus()
      return
    }
    // Last row: Enter adds a row only when this one has text, so a held or
    // repeated Enter can't build a chain of blank items.
    if (e.repeat || !e.currentTarget.value.trim()) return
    addCheckAndFocus()
  }

  return (
    <div className="page rise-in notes-page">
      <button className="ns-back" onClick={onBack}>
        <ChevronLeft /> Back to notes
      </button>

      <div className={cls('ns-card', paletteClass(note))}>
        <div className="ns-band" />
        <div className="ns-inner">
          <div className="ns-topicrow">
            {editable ? (
              <Menu
                align="left"
                trigger={(open, toggle) => (
                  <button className="ns-topic" onClick={toggle} aria-expanded={open}>
                    <span className="topic-dot" />
                    {TOPICS[note.topic].label}
                  </button>
                )}
              >
                {(close) => (
                  <>
                    {TOPIC_ORDER.map((t) => (
                      <button
                        key={t}
                        className={cls('menu-item', `topic-${t}`)}
                        onClick={() => {
                          onTopic(t)
                          close()
                        }}
                      >
                        <span className="topic-dot" />
                        {TOPICS[t].label}
                        {t === note.topic && <Check className="ns-menu-check" />}
                      </button>
                    ))}
                  </>
                )}
              </Menu>
            ) : (
              <span className="ns-topic ns-topic-static">
                <span className="topic-dot" />
                {TOPICS[note.topic].label}
              </span>
            )}

            <div className="ns-tools">
              {editable && (
                <Menu
                  align="right"
                  trigger={(open, toggle) => (
                    <button className="ns-tool" onClick={toggle} title="Note color" aria-expanded={open}>
                      <Palette />
                    </button>
                  )}
                >
                  {(close) => (
                    <div className="color-menu">
                      <div className="color-grid">
                        {NOTE_COLORS.map((c) => (
                          <button
                            key={c.key}
                            className={cls('color-swatch', `note-color-${c.key}`, note.color === c.key && 'on')}
                            aria-label={c.label}
                            title={c.label}
                            onClick={() => {
                              onColor(c.key)
                              close()
                            }}
                          />
                        ))}
                      </div>
                      <button
                        className="menu-item color-reset"
                        onClick={() => {
                          onColor(null)
                          close()
                        }}
                      >
                        Match topic
                        {!note.color && <Check className="ns-menu-check" />}
                      </button>
                    </div>
                  )}
                </Menu>
              )}
              {deletable && (
                <button className="ns-tool ns-tool-danger" onClick={onDelete} title="Delete note">
                  <Trash2 />
                </button>
              )}
            </div>
          </div>

          <input
            ref={titleRef}
            className="ns-title"
            value={title}
            readOnly={!editable}
            placeholder="Untitled note"
            aria-label="Note title"
            onChange={(e) => {
              setTitle(e.target.value)
              onTitle(e.target.value)
            }}
          />

          <div className="ns-meta">
            <span>CREATED {fmtDate(note.created_at).toUpperCase()}</span>
            <span>EDITED {fmtAgo(note.updated_at).toUpperCase()}</span>
          </div>

          <textarea
            className="ns-body"
            value={body}
            readOnly={!editable}
            placeholder="Start writing…"
            aria-label="Note body"
            rows={6}
            onChange={(e) => {
              setBody(e.target.value)
              onBody(e.target.value)
            }}
          />

          <div className="ns-h">Checklist</div>
          <div className="ns-checklist">
            {note.checklist.map((c, i) => (
              <div key={c.id} className={cls('ns-checkrow', c.done && 'done')}>
                <button
                  className="ns-box"
                  aria-label={c.done ? 'Mark not done' : 'Mark done'}
                  disabled={!editable}
                  onClick={() => onCheck(c.id, { done: !c.done })}
                >
                  {c.done && <Check />}
                </button>
                <input
                  ref={(el) => {
                    if (el) checkInputs.current.set(c.id, el)
                    else checkInputs.current.delete(c.id)
                  }}
                  className="ns-check-text"
                  value={c.text}
                  readOnly={!editable}
                  placeholder="List item"
                  aria-label={NOTES_COPY.checklistItemLabel(i + 1)}
                  onChange={(e) => onCheck(c.id, { text: e.target.value })}
                  onKeyDown={(e) => onCheckKeyDown(e, i)}
                />
                {editable && (
                  <button className="ns-check-x" aria-label="Remove item" onClick={() => onRemoveCheck(c.id)}>
                    <X />
                  </button>
                )}
              </div>
            ))}
            {editable && (
              <button className="ns-add-check" onClick={addCheckAndFocus}>
                <Plus /> Add item
              </button>
            )}
            {note.checklist.length === 0 && !editable && <p className="u-sm u-muted">No checklist.</p>}
          </div>

          {link ? (
            <div className="ns-linkcard">
              <span className={cls('ns-link-ic', note.link_type === 'school' ? 'topic-visit' : 'topic-essay')}>
                {note.link_type === 'school' ? <School /> : <PenLine />}
              </span>
              <div className="ns-link-t">
                <div className="ns-link-title">Linked to {link.label}</div>
                <div className="ns-link-sub u-sm u-muted">
                  Jump straight to this {note.link_type} from the note
                </div>
              </div>
              <button className="btn btn-ghost btn-sm" onClick={() => onNavigate(link.to)}>
                Open →
              </button>
              {editable && (
                <button className="ns-check-x" aria-label="Remove link" onClick={onClearLink}>
                  <Unlink />
                </button>
              )}
            </div>
          ) : (
            editable && (
              <button className="ns-add-link" onClick={onOpenLink}>
                <Link2 /> Link to a school or essay
              </button>
            )
          )}
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Pick a school or essay to link.                                     */
function LinkDialog({
  schools,
  essays,
  onPick,
  onClose,
}: {
  schools: ListSchool[]
  essays: Essay[]
  onPick: (type: 'school' | 'essay', id: string) => void
  onClose: () => void
}) {
  return (
    <Dialog title="Link this note" onClose={onClose}>
      <div className="link-picker">
        <div className="link-group">
          <div className="link-group-h">
            <School /> Schools
          </div>
          {schools.length === 0 && <p className="u-sm u-muted">No schools on the list yet.</p>}
          {schools.map((s) => (
            <button key={s.id} className="link-opt" onClick={() => onPick('school', s.id)}>
              <span className="u-truncate">{s.name}</span>
            </button>
          ))}
        </div>
        <div className="link-group">
          <div className="link-group-h">
            <PenLine /> Essays
          </div>
          {essays.length === 0 && <p className="u-sm u-muted">No essays yet.</p>}
          {essays.map((e) => (
            <button key={e.id} className="link-opt" onClick={() => onPick('essay', e.id)}>
              <span className="u-truncate">{e.title || 'Untitled essay'}</span>
            </button>
          ))}
        </div>
      </div>
    </Dialog>
  )
}

/* ------------------------------------------------------------------ */
/* The cluster "room": a board-inside-the-board. Its notes live at their      */
/* cluster_x/cluster_y at natural scale; tap opens a note, drag rearranges.   */
function ClusterRoom({
  cluster,
  notes,
  editable,
  onClose,
  onOpenNote,
  onRename,
  onMoveNote,
  onTakeOut,
  onDelete,
}: {
  cluster: NoteCluster
  notes: Note[]
  editable: boolean
  onClose: () => void
  onOpenNote: (id: string) => void
  onRename: (name: string) => void
  onMoveNote: (n: Note, x: number, y: number) => void
  onTakeOut: (n: Note) => void
  onDelete: () => void
}) {
  const label = `${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`
  return (
    <div className="cluster-room-overlay" onPointerDown={onClose}>
      <div className="cluster-room" onPointerDown={(e) => e.stopPropagation()}>
        <div className="cluster-room-head">
          <span className="cluster-room-ic">
            <Layers />
          </span>
          <div className="cluster-room-titles">
            {editable ? (
              <input
                className="cluster-room-name"
                value={cluster.name}
                placeholder="Untitled cluster"
                aria-label="Cluster name"
                onChange={(e) => onRename(e.target.value)}
              />
            ) : (
              <div className="cluster-room-name cluster-room-name-static">
                {cluster.name || 'Untitled cluster'}
              </div>
            )}
            <div className="cluster-room-sub">{label} · A BOARD INSIDE THE BOARD</div>
          </div>
          {editable && (
            <button className="ns-tool ns-tool-danger" onClick={onDelete} title="Remove cluster">
              <Trash2 />
            </button>
          )}
          <button className="ns-tool" onClick={onClose} title="Close">
            <X />
          </button>
        </div>

        <div className="cluster-room-board">
          {notes.length === 0 ? (
            <div className="cluster-room-empty">
              <Layers />
              <p>Nothing clipped in yet.</p>
              <span className="u-sm u-muted">
                Close this and drag notes onto the stack to fill it.
              </span>
            </div>
          ) : (
            notes.map((n) => (
              <RoomNote
                key={n.id}
                note={n}
                editable={editable}
                onOpen={() => onOpenNote(n.id)}
                onMove={(x, y) => onMoveNote(n, x, y)}
                onTakeOut={() => onTakeOut(n)}
              />
            ))
          )}
          <div className="cluster-room-foot">
            {editable ? 'ARRANGE FREELY · THE OUTER BOARD STAYS TIDY' : 'READ-ONLY · SHARED CLUSTER'}
          </div>
        </div>
      </div>
    </div>
  )
}

/* A note inside a cluster room — tap opens it, drag repositions it (1:1). */
function RoomNote({
  note,
  editable,
  onOpen,
  onMove,
  onTakeOut,
}: {
  note: Note
  editable: boolean
  onOpen: () => void
  onMove: (x: number, y: number) => void
  onTakeOut: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const el = ref.current
    if (!el) return
    const startX = e.clientX
    const startY = e.clientY
    const ox = note.cluster_x
    const oy = note.cluster_y
    let moved = false
    el.setPointerCapture(e.pointerId)
    el.style.transition = 'none'
    el.style.zIndex = '50'
    if (editable) el.style.cursor = 'grabbing'

    const move = (ev: PointerEvent) => {
      const sdx = ev.clientX - startX
      const sdy = ev.clientY - startY
      if (!moved && (Math.abs(sdx) > DRAG_THRESHOLD || Math.abs(sdy) > DRAG_THRESHOLD)) moved = true
      if (moved && editable) {
        el.style.left = `${Math.max(0, ox + sdx)}px`
        el.style.top = `${Math.max(0, oy + sdy)}px`
      }
    }
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      try {
        el.releasePointerCapture(ev.pointerId)
      } catch {
        /* already released */
      }
      el.style.transition = ''
      el.style.zIndex = ''
      el.style.cursor = ''
      if (!moved) {
        onOpen()
        return
      }
      if (editable) onMove(Math.max(0, ox + (ev.clientX - startX)), Math.max(0, oy + (ev.clientY - startY)))
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  return (
    <div
      ref={ref}
      className={cls('postit', 'postit-board', 'cluster-room-note', paletteClass(note))}
      style={{ left: note.cluster_x, top: note.cluster_y }}
      role="button"
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen()
        }
      }}
    >
      <PostitInner note={note} />
      {editable && (
        <button
          className="cluster-room-takeout"
          title="Take out of the cluster"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onTakeOut}
        >
          <Unlink /> Take out
        </button>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Name a new cluster. Enter or "Create" commits.                       */
const CLUSTER_NAME_IDEAS = ['Early decision', 'Rec letters', 'Financial aid', 'Common App']
function NameClusterDialog({
  onCreate,
  onClose,
}: {
  onCreate: (name: string) => void
  onClose: () => void
}) {
  const [name, setName] = useState('')
  return (
    <Dialog title="Name this cluster" onClose={onClose}>
      <div className="name-cluster">
        <p className="u-sm u-muted">It rides on the top note of the stack. You can rename it later.</p>
        <input
          className="name-cluster-input"
          value={name}
          placeholder="Brown — early decision"
          aria-label="Cluster name"
          autoFocus
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onCreate(name)
          }}
        />
        <div className="name-cluster-ideas">
          {CLUSTER_NAME_IDEAS.map((s) => (
            <button key={s} className="name-cluster-chip" onClick={() => setName(s)}>
              {s}
            </button>
          ))}
        </div>
        <div className="name-cluster-actions">
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-accent" onClick={() => onCreate(name)}>
            <Layers /> Create cluster
          </button>
        </div>
      </div>
    </Dialog>
  )
}
