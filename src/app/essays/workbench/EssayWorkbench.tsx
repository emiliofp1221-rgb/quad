import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import type { SupabaseClient } from '@supabase/supabase-js'
import * as Y from 'yjs'
import { ySyncPluginKey } from 'y-prosemirror'
import { ySyncPluginKey as editorSyncKey } from '@tiptap/y-tiptap'
import type { Editor } from '@tiptap/react'
import type { Transaction } from '@tiptap/pm/state'
import { diffWords } from 'diff'
import {
  ArrowLeft,
  ArrowLeftRight,
  CalendarPlus,
  Camera,
  Check,
  CheckCheck,
  CornerDownRight,
  Eye,
  FilePlus2,
  FileText,
  GitFork,
  Heart,
  HelpCircle,
  History,
  Info,
  Link2,
  Maximize2,
  MessageCircle,
  MessageSquarePlus,
  Minimize2,
  Pencil,
  Replace,
  RotateCcw,
  Stamp,
  Trash2,
  X,
} from 'lucide-react'
import { generateHTML } from '@tiptap/core'
import DOMPurify from 'dompurify'
import {
  DRAFT_STATUS_LABELS,
  ESSAY_STATUS_LABELS,
  draftStatusToEssayStatus,
  locateAnchor,
  makeAnchor,
  postEssayComment,
  snapshotVersion,
  versionLabel,
} from '../../../lib/essays'
import { BASE_EXTENSIONS } from '../../../lib/collab/schema'
import { extractMentions, logActivity, notifyUsers } from '../../../lib/activity'
import { firstNameOf } from '../../../lib/brief'
import { charLimitFor } from '../../../lib/profile'
import { avatarColor, cls, debounce, fmtAgo, fmtDate, wordCount } from '../../../lib/utils'
import { EssayDocStore } from '../../../lib/collab/persistence'
import { SupabaseYjsProvider } from '../../../lib/collab/provider'
import { bytesToBase64, plainTextToPMJson } from '../../../lib/collab/ydoc'
import { Avatar, ConfirmDialog, Dialog, Spinner, useToast } from '../../../components/ui'
import { MentionComposer } from '../../../components/CommentThread'
import { EssayInfoDialog } from '../EssayInfoDialog'
import { queueSave } from './save-queue'
import type {
  Comment,
  Essay,
  EssayDraft,
  EssayRead,
  EssayReview,
  EssayReviewRequest,
  EssayVersion,
} from '../../../lib/types'
import TipTapDoc, { type SelectionInfo } from './TipTapDoc'
import EssayNotes from './EssayNotes'
import {
  captureRelPositions,
  plainTextFromDoc,
  resolveRelPositions,
  textOffsetToPos,
  type AnchorV2,
} from './anchors'
import { setHighlights, type HighlightRange, type HighlightWidget } from './highlights'
import { clearSpelling, setSpelling, type SpellRange } from './spelling'
import SpellPopover, { type SpellTarget } from './SpellPopover'
import {
  addWorkspaceWord,
  buildQuadWords,
  createLookup,
  fetchVocabulary,
  findAll,
  findingsLabel,
  normalizeWord,
  type Finding,
  type Lookup,
  type SchoolCheck,
  type Vocabulary,
} from '../../../lib/spellcheck'
import ShareDialog from './ShareDialog'
import RequestReviewDialog from './RequestReviewDialog'
import { DueDateDialog } from './DueDateDialog'
import { revealFocusedTab } from '../../../lib/tabs'
import { essayFeedbackPath, FEEDBACK_HASH } from '../../../lib/essay-links'
import { openFeedback, openVersionId, unreadFeedback } from '../../../lib/feedback'
import { COMMENT_ROW_NAMES, DISCUSSION_COPY } from '../../row-actions-copy'
import { essayEditorName } from '../../../lib/a11y-copy'

type FeedbackFilter = 'all' | 'comments' | 'suggestions' | 'praise' | 'questions' | 'unread'

const TAG_META: Record<'praise' | 'question', { label: string; chip: string }> = {
  praise: { label: 'Praise', chip: 'chip-safety' },
  question: { label: 'Question', chip: 'chip-plum' },
}

export type EssayAccess = 'view' | 'comment' | 'edit'

export interface WorkbenchPerson {
  user_id: string
  name: string
}

/**
 * Everything the essay surface needs from its host. The member page builds
 * this from useWorkspace(); the guest page (share links) builds it from a
 * share grant — the workbench itself never touches workspace context.
 */
export interface WorkbenchCtx {
  client: SupabaseClient
  wsId: string
  essayId: string
  userId: string
  myName: string
  access: EssayAccess
  isWorkspaceMember: boolean
  workspaceOwnerId: string | null
  people: WorkbenchPerson[]
  watchers: string[]
  /** Bumps when comments / reviews / versions change. */
  refetchTick: number
  /** Bumps when the essays table changes. */
  essayTick: number
  backTo?: string
  /** Deep-linked version to open first (from a `?v=` review-request link). */
  initialDraftId?: string | null
  onDeleted?: () => void
}

/* `diffWords` is superlinear and both sides are collaborator-written essay text
   with no length bound anywhere — an edit-capable collaborator or an edit-share
   guest can plant the input. Measured at ~4.7s of blocked main thread for 6,000
   divergent words, which is a frozen tab, not a slow one. College essays are
   short (the longest real budget here is 650 words), so a cap well above any
   legitimate version still refuses the pathological case. Above it, show the
   two versions rather than a diff — degraded, not broken. */
const DIFF_MAX_CHARS = 40_000

function WordDiff({ a, b }: { a: string; b: string }) {
  const tooLong = a.length + b.length > DIFF_MAX_CHARS
  const parts = useMemo(() => (tooLong ? [] : diffWords(a, b)), [a, b, tooLong])
  if (tooLong) {
    return (
      <span className="word-diff">
        <del>{a}</del>
        <ins>{b}</ins>
      </span>
    )
  }
  return (
    <span className="word-diff">
      {parts.map((p, i) =>
        p.added ? <ins key={i}>{p.value}</ins> : p.removed ? <del key={i}>{p.value}</del> : <span key={i}>{p.value}</span>,
      )}
    </span>
  )
}

/** Inline content segments for a suggestion replacement (newlines -> hard breaks). */
function inlineSegments(text: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  const lines = text.split('\n')
  lines.forEach((line, i) => {
    if (line) out.push({ type: 'text', text: line })
    if (i < lines.length - 1) out.push({ type: 'hardBreak' })
  })
  return out
}

/* Expanded-writing preference. Presentation memory, like the brief's flourish
   key — deliberately local, so it costs no round trip and never leaves the
   device. Private mode simply means the preference doesn't stick. */
const EXPAND_KEY = 'quad.essay.expanded'

function readExpandPref(): boolean {
  try {
    return localStorage.getItem(EXPAND_KEY) === '1'
  } catch {
    return false
  }
}

function writeExpandPref(on: boolean): void {
  try {
    localStorage.setItem(EXPAND_KEY, on ? '1' : '0')
  } catch {
    /* private mode — the preference just doesn't persist */
  }
}

/* Whether Quad's checker is on. A per-device editor preference, not user data,
   so localStorage rather than a column — same reasoning as EXPAND_KEY above.
   Defaults ON: the browser's checker is switched off in TipTapDoc, so a missing
   preference must not leave the writer with no spell check at all. */
const SPELL_KEY = 'quad.essay.spellcheck'

function readSpellPref(): boolean {
  try {
    return localStorage.getItem(SPELL_KEY) !== '0'
  } catch {
    return true
  }
}

function writeSpellPref(on: boolean): void {
  try {
    localStorage.setItem(SPELL_KEY, on ? '1' : '0')
  } catch {
    /* private mode — the preference just doesn't persist */
  }
}

/** The squiggle class per finding kind. `.sp` carries the shared underline. */
function spellClass(f: Finding): string {
  return cls(
    'sp',
    f.kind === 'school' && (f.tier === 1 ? 'sp-school' : 'sp-school-soft'),
    f.kind === 'doubled' && 'sp-doubled',
    f.kind === 'spelling' && 'sp-word',
  ) as string
}

export default function EssayWorkbench({ ctx }: { ctx: WorkbenchCtx }) {
  const { client, essayId, userId, access } = ctx
  const toast = useToast()

  const [essay, setEssay] = useState<Essay | null>(null)
  const [comments, setComments] = useState<Comment[]>([])
  const [versions, setVersions] = useState<EssayVersion[]>([])
  const [reviews, setReviews] = useState<EssayReview[]>([])
  const [reviewRequests, setReviewRequests] = useState<EssayReviewRequest[]>([])
  const [reads, setReads] = useState<EssayRead[]>([])
  const [drafts, setDrafts] = useState<EssayDraft[]>([])
  const [selectedDraftId, setSelectedDraftId] = useState<string | null>(null)
  const [previewDraft, setPreviewDraft] = useState<EssayDraft | null>(null)
  const [newMenuOpen, setNewMenuOpen] = useState(false)
  const [renaming, setRenaming] = useState<EssayDraft | null>(null)
  const [renameText, setRenameText] = useState('')
  const [confirmDeleteVersion, setConfirmDeleteVersion] = useState<EssayDraft | null>(null)
  const [compareA, setCompareA] = useState('current')
  const [compareB, setCompareB] = useState('')
  const [compareOpen, setCompareOpen] = useState(false)
  const [filter, setFilter] = useState<FeedbackFilter>('all')
  const [composeTag, setComposeTag] = useState<'praise' | 'question' | null>(null)
  const [replyTo, setReplyTo] = useState<string | null>(null)
  const [tab, setTab] = useState<'feedback' | 'history' | 'details'>('feedback')
  /** Expanded writing: the essay's chrome above and below the doc box (title,
      prompt, review asks, footer) is hidden and the box grows into
      that space. Vertical only — the sidebar and feedback rail don't move.

      STICKY, because on a phone it is not a flourish — it is the difference
      between ~10 visible lines and ~24, which is the difference between
      re-reading a paragraph and re-reading a sentence. It did not survive a
      reload or a navigation, so the fix had to be re-applied every single time
      the writer came back. Preference, not data: localStorage, and a failure
      to read it just means "not expanded". */
  const [expanded, setExpanded] = useState(readExpandPref)
  const [saveState, setSaveState] = useState<'saved' | 'dirty' | 'saving'>('saved')
  const [selection, setSelection] = useState<SelectionInfo | null>(null)
  const [composing, setComposing] = useState<'comment' | 'suggest' | null>(null)
  const [suggestText, setSuggestText] = useState('')
  const [activeComment, setActiveComment] = useState<string | null>(null)
  const [previewVersion, setPreviewVersion] = useState<EssayVersion | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [editingInfo, setEditingInfo] = useState(false)
  const [clearDiscOpen, setClearDiscOpen] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [asking, setAsking] = useState(false)
  const [dating, setDating] = useState(false)
  const [pingTick, setPingTick] = useState(0)
  const [missing, setMissing] = useState(false)
  const [docError, setDocError] = useState(false)
  const [ydoc, setYdoc] = useState<Y.Doc | null>(null)
  const [liveProvider, setLiveProvider] = useState<SupabaseYjsProvider | null>(null)
  const [watchersLive, setWatchersLive] = useState<string[] | null>(null)
  const [plainText, setPlainText] = useState('')

  /* ---------- spell check ---------- */
  const [spellOn, setSpellOn] = useState(readSpellPref)
  const [vocab, setVocab] = useState<Vocabulary | null>(null)
  /* The findings AND the exact text they were computed from. The push effect
     refuses to paint when the document has moved on — offsets from a stale
     snapshot would squiggle the wrong words. */
  const [findings, setFindings] = useState<{ text: string; list: Finding[] }>({ text: '', list: [] })
  const [editorTick, setEditorTick] = useState(0)
  const [spellTarget, setSpellTarget] = useState<SpellTarget | null>(null)
  const [spellSuggestions, setSpellSuggestions] = useState<string[]>([])
  /** Bumped when the dictionary finishes loading, to re-run the first check. */
  const [dictTick, setDictTick] = useState(0)
  const lookupRef = useRef<Lookup | null>(null)
  const findingsRef = useRef<Finding[]>([])
  /** Words waved off for this sitting only. Deliberately not persisted —
      "skip for now" is a different promise from "add to Quad's words". */
  const ignoredRef = useRef<Set<string>>(new Set())
  const docWrapRef = useRef<HTMLDivElement>(null)

  const editorRef = useRef<Editor | null>(null)
  const storeRef = useRef<EssayDocStore | null>(null)
  const providerRef = useRef<SupabaseYjsProvider | null>(null)
  /** The version holding typed words its plain copies don't have yet. */
  const dirtyRef = useRef<string | null>(null)
  /** Counts local edits, so a finishing save can tell if more was typed. */
  const editSeqRef = useRef(0)
  const lastSnapshotRef = useRef<{ at: number; content: string } | null>(null)
  const selectionSnapshotRef = useRef<SelectionInfo | null>(null)
  const composingRef = useRef<typeof composing>(null)
  const initialContentRef = useRef<string | null>(null)
  const seededOriginalRef = useRef(false)
  const essayRef = useRef<Essay | null>(null)
  const myNameRef = useRef(ctx.myName)
  const pendingAnchorRef = useRef<AnchorV2 | null>(null)
  const upgradedAnchorsRef = useRef<Set<string>>(new Set())

  composingRef.current = composing
  essayRef.current = essay
  myNameRef.current = ctx.myName

  useEffect(() => {
    writeExpandPref(expanded)
  }, [expanded])

  // Esc collapses. Dialogs opened from the workbench own Esc themselves, so
  // only listen while expanded and nothing else is layered on.
  useEffect(() => {
    if (!expanded) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpanded(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [expanded])

  // Parallel visions of this essay (all editable); frozen rows are the legacy
  // linear drafts kept read-only for reference. (`versions` — the EssayVersion
  // snapshots — is separate state.)
  const liveVersions = drafts.filter((d) => !d.frozen)
  const frozenDrafts = drafts.filter((d) => d.frozen)
  // The essay's "current" version = the one edited most recently. Autosave keeps
  // essays.active_draft_id pointed at whatever version was last written, so this
  // is just the tab we tag "Latest" — there's no user-chosen active version.
  const latestDraftId = essay?.active_draft_id ?? null
  const openVersion = drafts.find((d) => d.id === selectedDraftId) ?? null
  const openVersionRef = useRef<EssayDraft | null>(null)
  openVersionRef.current = openVersion
  const draftsRef = useRef<EssayDraft[]>([])
  draftsRef.current = drafts

  const editable = access === 'edit'
  const commenter = access === 'comment' || access === 'edit'

  const personName = useCallback(
    (id: string | null | undefined) =>
      // A null author is a collaborator who deleted their account; their
      // comments stay readable, just no longer attributed to anyone.
      id == null ? 'Former collaborator' : ctx.people.find((p) => p.user_id === id)?.name,
    [ctx.people],
  )

  /* ---------- load (metadata + feedback; never the doc text) ---------- */
  const load = useCallback(async () => {
    const [es, cm, vs, rv, rr, rd, dr] = await Promise.all([
      client.from('essays').select('*').eq('id', essayId).maybeSingle(),
      client
        .from('comments')
        .select('*')
        .eq('entity_type', 'essay')
        .eq('entity_id', essayId)
        .order('created_at'),
      client
        .from('essay_versions')
        .select('*')
        .eq('essay_id', essayId)
        .order('created_at', { ascending: false }),
      client.from('essay_reviews').select('*').eq('essay_id', essayId),
      client
        .from('essay_review_requests')
        .select('*')
        .eq('essay_id', essayId)
        .eq('status', 'pending')
        .order('created_at'),
      client.from('essay_reads').select('*').eq('essay_id', essayId),
      client.from('essay_drafts').select('*').eq('essay_id', essayId).order('draft_number'),
    ])
    if (!es.data) {
      setMissing(true)
      return
    }
    const e = es.data as Essay
    setEssay(e)
    setComments((cm.data as Comment[]) ?? [])
    setVersions((vs.data as EssayVersion[]) ?? [])
    setReviews((rv.data as EssayReview[]) ?? [])
    setReviewRequests((rr.data as EssayReviewRequest[]) ?? [])
    setReads((rd.data as EssayRead[]) ?? [])
    setDrafts((dr.data as EssayDraft[]) ?? [])
    if (initialContentRef.current == null) {
      initialContentRef.current = e.content
      setPlainText(e.content)
    }
  }, [client, essayId])

  useEffect(() => {
    load()
  }, [load, ctx.refetchTick, ctx.essayTick, pingTick])

  /* Guests have no workspace channel — peers' refetch pings + a slow poll drive them. */
  useEffect(() => {
    if (ctx.isWorkspaceMember) return
    const t = setInterval(() => setPingTick((n) => n + 1), 30_000)
    return () => clearInterval(t)
  }, [ctx.isWorkspaceMember])

  const ping = useCallback((table: string) => {
    providerRef.current?.sendRefetchPing(table)
    setPingTick((n) => n + 1)
  }, [])

  /* ---------- pick the open version once metadata lands, keep it valid ---------- */
  const initialDraftAppliedRef = useRef(false)
  useEffect(() => {
    if (drafts.length === 0) return
    const live = drafts.filter((d) => !d.frozen)
    const stillValid = selectedDraftId != null && live.some((d) => d.id === selectedDraftId)
    if (stillValid) return
    // Honor a `?v=` deep link once (someone was asked to read this exact version),
    // as long as it points at a real live version.
    if (!initialDraftAppliedRef.current) {
      initialDraftAppliedRef.current = true
      const wanted = ctx.initialDraftId
      if (wanted && live.some((d) => d.id === wanted)) {
        setSelectedDraftId(wanted)
        return
      }
    }
    const active = essay?.active_draft_id
    setSelectedDraftId(openVersionId(active, drafts))
  }, [drafts, essay?.active_draft_id, selectedDraftId, ctx.initialDraftId])

  /* ---------- doc lifecycle: one Yjs doc per OPEN version ----------
     Rebuilds on a version switch: the channel is per-version, so peers only
     sync/see carets on the same vision. Channel first (buffering), then load,
     then flush. */
  useEffect(() => {
    if (!selectedDraftId) return
    const draftId = selectedDraftId
    const fallback =
      draftsRef.current.find((d) => d.id === draftId)?.content ?? initialContentRef.current ?? ''
    const doc = new Y.Doc()
    const store = new EssayDocStore(client, draftId, essayId, userId, doc, access === 'edit')
    store.onDirty = () => setSaveState('dirty')
    store.onSaved = (ok) => {
      if (!ok) setSaveState('dirty')
    }
    const provider = new SupabaseYjsProvider(client, draftId, doc, store, {
      id: userId,
      name: myNameRef.current,
      color: avatarColor(userId),
      canEdit: access === 'edit',
    })
    store.shouldCompact = () => provider.isLeaderForCompaction()
    provider.onPeersChange = (peers) => setWatchersLive(peers.map((p) => p.user.name))
    provider.onRefetchPing = () => setPingTick((n) => n + 1)
    storeRef.current = store
    providerRef.current = provider
    let cancelled = false
    ;(async () => {
      // A refused/failed join degrades to solo editing — everything still works.
      const live = await provider.connect()
      await store.load(fallback)
      provider.markLoaded()
      if (!cancelled) {
        setYdoc(doc)
        setLiveProvider(live ? provider : null)
      }
    })().catch(() => {
      if (!cancelled) setDocError(true)
    })
    return () => {
      cancelled = true
      storeRef.current = null
      providerRef.current = null
      setYdoc(null)
      setLiveProvider(null)
      setWatchersLive(null)
      provider.destroy()
      void store.destroy().finally(() => doc.destroy())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, selectedDraftId, essayId, userId, access])

  /* Peer doc updates arrive via the essays version counter (Phase 1: no broadcast yet). */
  useEffect(() => {
    if (ctx.essayTick > 0) void storeRef.current?.fetchTail()
  }, [ctx.essayTick])

  /* ---------- derived-content autosave (essays.content stays plain text) ---------- */
  /** Write one version's plain text + rich JSON, and mirror it onto the essay.
      The version you're editing IS the essay's current one — there's no "active
      version" to pick — so cards, word count and the review queue always follow
      the most recently edited version. Call it through queueSave. */
  const writeDerived = useCallback(
    async (e: Essay, openId: string, value: string, pmJson: unknown, uid: string) => {
      const draft = await client
        .from('essay_drafts')
        .update({ content: value, content_rich: pmJson as Record<string, unknown> | null })
        .eq('id', openId)
      const fields: Partial<Essay> = {
        active_draft_id: openId,
        content: value,
        last_edited_by: uid,
        last_edited_at: new Date().toISOString(),
      }
      if (e.status === 'not_started') fields.status = 'drafting'
      const essay = await client.from('essays').update(fields).eq('id', e.id)
      return { draftErr: draft.error, essayErr: essay.error }
    },
    [client],
  )

  const persistContent = useMemo(
    () =>
      debounce((typedIn: Essay, value: string, pmJson: unknown, uid: string, openId: string | null) => {
        const seq = editSeqRef.current
        void queueSave(typedIn.id, async () => {
          // More was typed in this version while waiting: a later save covers it.
          if (seq !== editSeqRef.current && dirtyRef.current === openId) return
          // Read now, not when typed: the status may have been changed since.
          const e = essayRef.current ?? typedIn
          setSaveState('saving')
          let essayErr: unknown = null
          if (openId) {
            const res = await writeDerived(e, openId, value, pmJson, uid)
            essayErr = res.essayErr
            if (!essayErr) {
              // Keep local essay state in sync so the "Latest" tag moves at once.
              setEssay((prev) =>
                prev
                  ? {
                      ...prev,
                      active_draft_id: openId,
                      content: value,
                      status: prev.status === 'not_started' ? 'drafting' : prev.status,
                    }
                  : prev,
              )
            }
            // Only what this save wrote is clean: newer words, or a refused save,
            // still need the leave-page save below.
            if (seq === editSeqRef.current && !essayErr && !res.draftErr) dirtyRef.current = null
          }
          setSaveState(essayErr ? 'dirty' : 'saved')

          const last = lastSnapshotRef.current
          if (uid && (!last || Date.now() - last.at > 8 * 60_000) && value.trim()) {
            if (!last || last.content !== value) {
              lastSnapshotRef.current = { at: Date.now(), content: value }
              snapshotVersion({
                essay: e,
                userId: uid,
                content: value,
                client,
                draftId: openId,
              })
            }
          }
        })
      }, 800),
    [client, writeDerived],
  )

  /* Coalesce week-old unlabeled autosnapshots (editors only, once per open). */
  useEffect(() => {
    if (access === 'edit' && essay) {
      void client.rpc('prune_essay_versions', { p_essay_id: essayId }).then(() => undefined, () => undefined)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [access, essay != null, client, essayId])

  /* Flush a pending derived-content write when leaving the page. */
  useEffect(() => {
    return () => {
      const e = essayRef.current
      const editor = editorRef.current
      const openId = openVersionRef.current?.id ?? null
      const unsaved = dirtyRef.current
      // Words typed in a version that is no longer open keep their own timer.
      if (unsaved === null || unsaved === openId) persistContent.cancel()
      if (!e || !editor || !openId || unsaved !== openId) return
      // Read the text now: the editor is gone by the time the queue gets here.
      const value = plainTextFromDoc(editor.state.doc)
      const pmJson = editor.getJSON()
      void queueSave(e.id, async () => {
        await writeDerived(e, openId, value, pmJson, userId)
      })
    }
  }, [userId, persistContent, writeDerived])

  /* ---------- anchor resolution: relative positions first, quote fallback ---------- */
  const resolveCommentRange = useCallback((editor: Editor, c: Comment): [number, number] | null => {
    const a = c.anchor as AnchorV2 | null
    if (!a) return null
    const rel = resolveRelPositions(editor.state, a)
    if (rel) {
      const covered = editor.state.doc.textBetween(rel[0], rel[1], '\n', '\n')
      if (covered.trim().length > 0) return rel
    }
    const loc = locateAnchor(plainTextFromDoc(editor.state.doc), a)
    if (!loc) return null
    return [textOffsetToPos(editor.state.doc, loc[0]), textOffsetToPos(editor.state.doc, loc[1])]
  }, [])

  /* ---------- highlights (+ tracked-change preview, + lazy anchor upgrades) ---------- */
  const recomputeHighlights = useCallback(() => {
    const editor = editorRef.current
    if (!editor || editor.isDestroyed) return
    const ranges: HighlightRange[] = []
    const widgets: HighlightWidget[] = []
    const openId = openVersionRef.current?.id
    for (const c of comments) {
      if (!c.anchor || c.status !== 'open' || c.parent_id) continue
      if (c.draft_id != null && openId != null && c.draft_id !== openId) continue
      if (c.visibility === 'private' && c.author_id !== userId) continue
      const range = resolveCommentRange(editor, c)
      if (!range) continue
      const active = c.id === activeComment
      const preview = c.kind === 'suggestion' && active && !!c.suggestion
      ranges.push({
        from: range[0],
        to: range[1],
        cls: cls(
          'hl',
          `hl-${c.kind}`,
          c.tag === 'praise' && 'hl-praise',
          c.tag === 'question' && 'hl-question',
          active && 'hl-active',
          preview && 'sug-del',
        ) as string,
      })
      if (preview && c.suggestion) {
        widgets.push({ pos: range[1], text: c.suggestion.replacement, cls: 'sug-ins' })
      }
      // Lazily promote v1 quote anchors to v2 relative positions once they
      // resolve unambiguously (authors and editors may write to the row).
      const a = c.anchor as AnchorV2
      if (
        !a.ys &&
        (access === 'edit' || c.author_id === userId) &&
        !upgradedAnchorsRef.current.has(c.id)
      ) {
        upgradedAnchorsRef.current.add(c.id)
        const rel = captureRelPositions(editor.state, range[0], range[1])
        if (rel) {
          void client
            .from('comments')
            .update({ anchor: { ...a, ...rel, v: 2 } })
            .eq('id', c.id)
        }
      }
    }
    setHighlights(editor.view, ranges, widgets)
  }, [comments, activeComment, userId, access, client, resolveCommentRange])

  useEffect(() => {
    recomputeHighlights()
  }, [recomputeHighlights, ydoc])

  const debouncedRecompute = useMemo(() => debounce(() => recomputeHighlightsRef.current(), 500), [])
  const recomputeHighlightsRef = useRef(recomputeHighlights)
  recomputeHighlightsRef.current = recomputeHighlights

  /* ---------- spell check ----------

     Three steps, deliberately separate: gather the vocabulary, compute findings
     off the derived plain text, then map those offsets to ProseMirror positions
     and paint. Keeping the middle step in plain-text space is what lets the
     whole rule set live in a pure module and run in node. */

  /* Members only. RLS refuses every table below to a share-link guest, so
     asking would be four certain-empty round trips; a guest still gets the
     Hunspell dictionary and the essay's own prompt. */
  useEffect(() => {
    if (!ctx.isWorkspaceMember) {
      setVocab(null)
      return
    }
    let live = true
    void fetchVocabulary(ctx.wsId, client).then((v) => {
      if (live) setVocab(v)
    })
    return () => {
      live = false
    }
  }, [ctx.isWorkspaceMember, ctx.wsId, client, ctx.refetchTick])

  const quadWords = useMemo(
    () =>
      buildQuadWords({
        schools: vocab?.schools,
        activities: vocab?.activities,
        courses: vocab?.courses,
        people: ctx.people,
        prompt: essay?.prompt,
        extra: vocab?.words,
      }),
    [vocab, ctx.people, essay?.prompt],
  )

  useEffect(() => {
    lookupRef.current = createLookup(quadWords, () => setDictTick((t) => t + 1))
  }, [quadWords])

  /* Only when the essay belongs to a school. A UC PIQ never does — one set of
     four serves all nine campuses — so PIQs skip this pass for free. */
  const schoolCheck = useMemo<SchoolCheck | null>(() => {
    const id = essay?.list_school_id
    if (!id || !vocab) return null
    const target = vocab.schools.find((s) => s.id === id)
    if (!target) return null
    return {
      target: { id: target.id, name: target.name },
      others: vocab.schools.filter((s) => s.id !== id).map((s) => ({ id: s.id, name: s.name })),
    }
  }, [essay?.list_school_id, vocab])

  const runCheck = useCallback(() => {
    const editor = editorRef.current
    const lookup = lookupRef.current
    if (!editor || editor.isDestroyed || !lookup || !spellOn) {
      setFindings({ text: '', list: [] })
      return
    }
    const text = plainTextFromDoc(editor.state.doc)
    setFindings({
      text,
      list: findAll(text, { has: lookup.has, ignored: ignoredRef.current, schools: schoolCheck }),
    })
  }, [spellOn, schoolCheck])

  const runCheckRef = useRef(runCheck)
  runCheckRef.current = runCheck

  /* 600ms. handleDocChanged fires for REMOTE transactions too — every
     collaborator keystroke and every 30s resync — so this runs far more often
     than the writer types. The debounce is what makes that free. */
  const debouncedCheck = useMemo(() => debounce(() => runCheckRef.current(), 600), [])

  useEffect(() => {
    runCheckRef.current()
  }, [dictTick, spellOn, schoolCheck, quadWords, editorTick])

  useEffect(() => {
    const editor = editorRef.current
    if (!editor || editor.isDestroyed) return
    if (!spellOn) {
      clearSpelling(editor.view)
      return
    }
    const doc = editor.state.doc
    // Computed against a snapshot; if the writer has typed since, these offsets
    // no longer describe this document. Skip rather than squiggle the wrong
    // word — the next tick is 600ms away, and the DecorationSet maps through
    // edits meanwhile, so the existing squiggles stay roughly right regardless.
    if (plainTextFromDoc(doc) !== findings.text) return
    findingsRef.current = findings.list
    setSpelling(
      editor.view,
      findings.list.map(
        (f, idx): SpellRange => ({
          from: textOffsetToPos(doc, f.start),
          to: textOffsetToPos(doc, f.end),
          cls: spellClass(f),
          idx,
        }),
      ),
    )
  }, [findings, spellOn, editorTick])

  /** Open the popover on one finding, optionally scrolling to it first. */
  const openFinding = useCallback((f: Finding, scroll = false) => {
    const editor = editorRef.current
    const wrap = docWrapRef.current?.getBoundingClientRect()
    if (!editor || editor.isDestroyed || !wrap) return
    const doc = editor.state.doc
    const from = textOffsetToPos(doc, f.start)
    const to = textOffsetToPos(doc, f.end)
    if (scroll) {
      // A COLLAPSED selection on purpose. Selecting the span would put the
      // "Comment / Suggest edit" bar on screen underneath this popover, since
      // .sel-bar shows for any selection of three characters or more.
      editor.chain().focus().setTextSelection(from).scrollIntoView().run()
    }
    const at = editor.view.coordsAtPos(from)
    setSpellTarget({
      finding: f,
      from,
      to,
      top: at.bottom - wrap.top + 6,
      left: Math.max(8, Math.min(at.left - wrap.left, wrap.width - 210)),
    })
    // Hunspell's suggester is the expensive call in the whole feature, which is
    // why it runs here — for one word the reader asked about — never the essay.
    setSpellSuggestions(f.kind === 'spelling' ? (lookupRef.current?.suggest(f.word) ?? []) : [])
  }, [])

  /* Clicking a squiggle. The index is read back off the rendered span, so it
     always refers to the findings array the live decorations were built from,
     however far the text has moved since. */
  useEffect(() => {
    const editor = editorRef.current
    if (!editor || editor.isDestroyed || !spellOn) return
    const dom = editor.view.dom
    const onClick = (e: MouseEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.('[data-spell]')
      if (!el) return
      const f = findingsRef.current[Number(el.getAttribute('data-spell'))]
      if (f) openFinding(f)
    }
    dom.addEventListener('click', onClick)
    return () => dom.removeEventListener('click', onClick)
  }, [spellOn, editorTick, openFinding])

  const replaceSpell = useCallback(
    (replacement: string) => {
      const editor = editorRef.current
      if (!editor || !spellTarget) return
      // The same path the suggestion-accept flow uses, so a spelling fix is an
      // ordinary edit: one undo step, autosaved, broadcast to collaborators.
      editor
        .chain()
        .focus()
        .insertContentAt({ from: spellTarget.from, to: spellTarget.to }, replacement)
        .run()
      setSpellTarget(null)
      debouncedCheck()
    },
    [spellTarget, debouncedCheck],
  )

  const teachSpell = useCallback(async () => {
    if (!spellTarget || !ctx.isWorkspaceMember) return
    const word = normalizeWord(spellTarget.finding.word)
    setSpellTarget(null)
    if (!(await addWorkspaceWord(ctx.wsId, word, userId, client))) {
      toast('Could not add that word', 'error')
      return
    }
    // Optimistic: it stops being a flag here immediately, and in every other
    // essay as soon as their vocabulary refetches.
    setVocab((v) => (v ? { ...v, words: [...v.words, word] } : v))
  }, [spellTarget, ctx.isWorkspaceMember, ctx.wsId, userId, client, toast])

  const ignoreSpell = useCallback(() => {
    if (!spellTarget) return
    ignoredRef.current.add(normalizeWord(spellTarget.finding.word))
    setSpellTarget(null)
    runCheckRef.current()
  }, [spellTarget])

  const toggleSpell = useCallback(() => {
    setSpellOn((on) => {
      writeSpellPref(!on)
      return !on
    })
    setSpellTarget(null)
  }, [])

  /* ---------- stable callbacks for TipTapDoc (captured once per ydoc) ---------- */
  const handleEditor = useCallback((editor: Editor | null) => {
    editorRef.current = editor
    setEditorTick((t) => t + 1)
    if (!editor) return
    /* Read the count off the editor the moment it mounts, rather than waiting
       for a transaction. A version switch rebuilds the editor on a fresh Y.Doc,
       but TipTap's `onUpdate` only fires when a transaction CHANGES the doc —
       so switching to an EMPTY version dispatches nothing, `plainText` keeps
       the text of the version you just left, and the header reports ITS word
       count against the empty one. (`plainText` also seeds from `essays.content`
       on load, which is the latest-edited version's text, not necessarily the
       one being opened — same staleness, same fix.) */
    setPlainText(plainTextFromDoc(editor.state.doc))
    recomputeHighlightsRef.current()
  }, [])

  const handleDocChanged = useCallback(
    (editor: Editor, transaction: Transaction) => {
      const value = plainTextFromDoc(editor.state.doc)
      setPlainText(value)
      debouncedRecompute()
      debouncedCheck()
      const e = essayRef.current
      if (!e) return
      // Remote transactions (tail fetches, future broadcasts) carry the
      // y-sync meta; only local edits drive the derived-content autosave.
      const isRemote = transaction.getMeta(ySyncPluginKey) != null
      if (!isRemote && access === 'edit' && userId) {
        const openId = openVersionRef.current?.id ?? null
        // Loading the text and other people's edits arrive as sync changes, and
        // are not this writer's to save on leaving. Their own undo and redo do
        // too, but are. (The key is the editor's own; the one above never matches.)
        const sync = transaction.getMeta(editorSyncKey)
        if (!sync?.isChangeOrigin || sync.isUndoRedoOperation) {
          dirtyRef.current = openId
          editSeqRef.current += 1
        }
        setSaveState('dirty')
        persistContent(e, value, editor.getJSON(), userId, openId)
      }
    },
    [access, userId, persistContent, debouncedRecompute, debouncedCheck],
  )

  const handleSelection = useCallback((sel: SelectionInfo | null) => {
    if (sel) setSelection(sel)
    else if (!composingRef.current) setSelection(null)
  }, [])

  /* ---------- read marker: unread badges + "seen by student" ---------- */
  const markRead = useCallback(() => {
    if (document.visibilityState !== 'visible') return
    void client.from('essay_reads').upsert(
      {
        essay_id: essayId,
        user_id: userId,
        workspace_id: ctx.wsId,
        last_viewed_at: new Date().toISOString(),
      },
      { onConflict: 'essay_id,user_id' },
    )
  }, [client, essayId, userId, ctx.wsId])

  useEffect(() => {
    if (!essay) return
    markRead()
    document.addEventListener('visibilitychange', markRead)
    return () => document.removeEventListener('visibilitychange', markRead)
  }, [essay != null, markRead])

  useEffect(() => {
    // Reading new feedback as it arrives counts as seeing it.
    if (comments.length > 0) markRead()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comments.length])

  /* ---------- seed an "Original" version on first open of an existing draft ---------- */
  useEffect(() => {
    if (
      essay &&
      userId &&
      editable &&
      !seededOriginalRef.current &&
      versions.length === 0 &&
      essay.content.trim()
    ) {
      seededOriginalRef.current = true
      lastSnapshotRef.current = { at: Date.now(), content: essay.content }
      snapshotVersion({
        essay,
        userId,
        label: 'Original',
        content: essay.content,
        client,
        draftId: openVersionRef.current?.id ?? null,
      })
    }
  }, [essay, userId, editable, versions.length, client])

  /** Full anchor captured at the moment the sel-bar button is clicked. */
  function captureAnchor(sel: SelectionInfo): AnchorV2 {
    const editor = editorRef.current
    const quoteAnchor = makeAnchor(plainText, sel.textStart, sel.textEnd)
    const rel = editor ? captureRelPositions(editor.state, sel.from, sel.to) : null
    return { ...quoteAnchor, ...(rel ?? {}), v: 2 }
  }

  /** Start the replacement box with the caret after the text and nothing
      selected, so typing edits the sentence and a stray key can't wipe it (#224). */
  const startReplacement = useCallback((el: HTMLTextAreaElement | null) => {
    if (!el) return
    el.setSelectionRange(el.value.length, el.value.length)
    el.focus()
  }, [])

  /* ---------- posting feedback ---------- */
  async function submitAnchored(body: string, isPrivate: boolean) {
    const anchor = pendingAnchorRef.current
    const e = essayRef.current
    if (!e || !userId || !anchor) return
    // Never store a suggestion that changes nothing (#224).
    if (composing === 'suggest' && suggestText === anchor.quote) return
    try {
      await postEssayComment({
        workspaceId: ctx.wsId,
        essay: e,
        authorId: userId,
        authorName: ctx.myName,
        body: composing === 'suggest' ? body || 'Suggested edit' : body,
        anchor,
        suggestion: composing === 'suggest' ? { original: anchor.quote, replacement: suggestText } : null,
        isPrivate: composing === 'suggest' ? false : isPrivate,
        tag: composing === 'comment' ? composeTag : null,
        draftId: openVersion?.id ?? null,
        ownerId: ctx.workspaceOwnerId ?? '',
        mentionIds: extractMentions(body, ctx.people),
        logToFeed: ctx.isWorkspaceMember,
        client,
      })
      setComposing(null)
      setSelection(null)
      setSuggestText('')
      setComposeTag(null)
      setTab('feedback')
      ping('comments')
    } catch {
      toast('Could not post — check your access')
    }
  }

  async function submitReply(parent: Comment, body: string, isPrivate: boolean) {
    const e = essayRef.current
    if (!e || !userId) return
    try {
      await postEssayComment({
        workspaceId: ctx.wsId,
        essay: e,
        authorId: userId,
        authorName: ctx.myName,
        body,
        isPrivate,
        parentId: parent.id,
        parentAuthorId: parent.author_id,
        draftId: parent.draft_id,
        ownerId: ctx.workspaceOwnerId ?? '',
        mentionIds: extractMentions(body, ctx.people),
        logToFeed: ctx.isWorkspaceMember,
        client,
      })
      setReplyTo(null)
      ping('comments')
    } catch {
      toast('Could not post — check your access')
    }
  }

  async function submitGeneral(body: string, isPrivate: boolean) {
    const e = essayRef.current
    if (!e || !userId) return
    try {
      await postEssayComment({
        workspaceId: ctx.wsId,
        essay: e,
        authorId: userId,
        authorName: ctx.myName,
        body,
        isPrivate,
        draftId: openVersion?.id ?? null,
        ownerId: ctx.workspaceOwnerId ?? '',
        mentionIds: extractMentions(body, ctx.people),
        logToFeed: ctx.isWorkspaceMember,
        client,
      })
      ping('comments')
    } catch {
      toast('Could not post — check your access')
    }
  }

  /* ---------- jump / accept / resolve ---------- */
  function jumpTo(c: Comment) {
    setActiveComment(c.id)
    const editor = editorRef.current
    if (!c.anchor || !editor) return
    const range = resolveCommentRange(editor, c)
    if (!range) return
    editor.chain().focus().setTextSelection({ from: range[0], to: range[1] }).scrollIntoView().run()
  }

  async function decide(c: Comment, accept: boolean) {
    const e = essayRef.current
    const editor = editorRef.current
    if (!e || !userId) return
    if (accept) {
      if (!editor || !c.anchor || !c.suggestion) return
      const range = resolveCommentRange(editor, c)
      if (!range) {
        toast('The text has changed too much to apply this automatically')
        return
      }
      const [from, to] = range
      const replacement = c.suggestion.replacement
      if (replacement.length === 0) {
        editor.chain().focus().deleteRange({ from, to }).run()
      } else {
        editor.chain().focus().insertContentAt({ from, to }, inlineSegments(replacement)).run()
      }
    }
    await client
      .from('comments')
      .update({ status: accept ? 'accepted' : 'rejected' })
      .eq('id', c.id)
    ping('comments')
    notifyUsers({
      client,
      workspaceId: ctx.wsId,
      actorId: userId,
      userIds: [c.author_id],
      kind: 'suggestion',
      title: `${ctx.myName} ${accept ? 'accepted' : 'passed on'} your suggestion`,
      link: essayFeedbackPath(essayId),
    })
  }

  async function resolveComment(c: Comment, resolved: boolean) {
    await client
      .from('comments')
      .update({ status: resolved ? 'resolved' : 'open' })
      .eq('id', c.id)
    ping('comments')
  }

  /* Delete feedback. RLS (comments_delete) permits the author OR an essay editor
     (the writer), so the trash only shows where one of those holds. Replies
     cascade with their parent via the parent_id FK. */
  async function deleteComment(c: Comment) {
    setComments((cs) => cs.filter((x) => x.id !== c.id && x.parent_id !== c.id))
    const { error } = await client.from('comments').delete().eq('id', c.id)
    if (error) {
      toast('Could not delete — check your access')
      load()
      return
    }
    ping('comments')
  }

  /** Wipe the open discussion (the non-anchored general comments) in one move —
      editors only. Inline comments and suggestions are left alone. */
  async function clearDiscussion(ids: string[]) {
    if (ids.length === 0) return
    setComments((cs) => cs.filter((x) => !ids.includes(x.id) && !ids.includes(x.parent_id ?? '')))
    const { error } = await client.from('comments').delete().in('id', ids)
    if (error) {
      toast('Could not clear the discussion')
      load()
      return
    }
    ping('comments')
  }

  /* ---------- reviews ---------- */
  const myReview = reviews.find((r) => r.user_id === userId)

  async function toggleReview() {
    const e = essayRef.current
    if (!e || !userId) return
    if (myReview) {
      await client.from('essay_reviews').delete().eq('essay_id', e.id).eq('user_id', userId)
      ping('essay_reviews')
    } else {
      await client.from('essay_reviews').insert({ essay_id: e.id, user_id: userId, workspace_id: ctx.wsId })
      // Signing off answers any outstanding ask, so it should leave the
      // reviewer's queue rather than sitting there looking undone.
      await client
        .from('essay_review_requests')
        .update({ status: 'done', resolved_at: new Date().toISOString() })
        .eq('essay_id', e.id)
        .eq('requested_of', userId)
        .eq('status', 'pending')
      ping('essay_reviews')
      if (ctx.workspaceOwnerId) {
        notifyUsers({
          client,
          workspaceId: ctx.wsId,
          actorId: userId,
          userIds: [ctx.workspaceOwnerId],
          kind: 'review',
          title: `${ctx.myName} marked “${e.title}” as reviewed`,
          link: essayFeedbackPath(e.id),
        })
      }
      if (ctx.isWorkspaceMember) {
        logActivity({
          workspaceId: ctx.wsId,
          actorId: userId,
          verb: 'essay_reviewed',
          entityType: 'essay',
          entityId: e.id,
          summary: `marked “${e.title}” as reviewed`,
        })
      }
    }
  }

  /* Withdraw an ask you raised. The row is kept (status → 'cancelled') rather
     than deleted, so the reviewer's queue clears and the ask stops re-surfacing,
     while the history of having asked survives. Only the requester can undo. */
  async function cancelAsk(r: EssayReviewRequest) {
    if (r.requested_by !== userId) return
    const { error } = await client
      .from('essay_review_requests')
      .update({ status: 'cancelled', resolved_at: new Date().toISOString() })
      .eq('id', r.id)
      .eq('status', 'pending')
    if (error) {
      toast('Could not withdraw that request.')
      return
    }
    ping('essay_review_requests')
    toast(`Withdrew your request to ${personName(r.requested_of) ?? 'them'}.`)
  }

  /* ---------- versions ---------- */
  async function manualSnapshot() {
    const e = essayRef.current
    if (!e || !userId) return
    lastSnapshotRef.current = { at: Date.now(), content: plainText }
    await snapshotVersion({
      essay: e,
      userId,
      content: plainText,
      label: 'Snapshot',
      client,
      draftId: openVersion?.id ?? null,
    })
    ping('essay_versions')
    toast('Version saved')
  }

  async function restore(v: EssayVersion) {
    const e = essayRef.current
    const editor = editorRef.current
    if (!e || !userId || !editor) return
    await snapshotVersion({
      essay: e,
      userId,
      content: plainText,
      label: 'Before restore',
      client,
      draftId: openVersion?.id ?? null,
    })
    editor.commands.setContent(plainTextToPMJson(v.content), { emitUpdate: true })
    setPreviewVersion(null)
    ping('essay_versions')
    toast('Draft restored — the previous text is saved in history')
  }

  /* ---------- versions (parallel visions) ---------- */
  /** Flush the open version's pending text, then open another version. */
  async function switchVersion(id: string) {
    if (!id || id === selectedDraftId) return
    persistContent.cancel()
    const e = essayRef.current
    const editor = editorRef.current
    const openId = openVersionRef.current?.id ?? null
    if (e && editor && openId && dirtyRef.current === openId) {
      const value = plainTextFromDoc(editor.state.doc)
      const pmJson = editor.getJSON()
      const seq = editSeqRef.current
      // Queued, so it can't pass an autosave or a leave-page save (#254).
      await queueSave(e.id, async () => {
        await client
          .from('essay_drafts')
          .update({ content: value, content_rich: pmJson })
          .eq('id', openId)
        // The version you just edited is now the essay's current one.
        await client
          .from('essays')
          .update({ content: value, active_draft_id: openId })
          .eq('id', e.id)
      })
      if (seq === editSeqRef.current) dirtyRef.current = null
    }
    setActiveComment(null)
    setSelection(null)
    setComposing(null)
    // The editor is destroyed and rebuilt on a fresh Y.Doc, so any open
    // squiggle popover points at positions in a document that no longer exists.
    setSpellTarget(null)
    setFindings({ text: '', list: [] })
    setSelectedDraftId(id)
  }

  /** Create a new version: fork the open one (seeded with its exact doc state)
      or start blank. */
  async function createVersion(mode: 'fork' | 'blank') {
    setNewMenuOpen(false)
    if (!userId) return
    const fromId = mode === 'fork' ? (openVersionRef.current?.id ?? null) : null
    const { data: nid, error } = await client.rpc('create_essay_version', {
      p_essay_id: essayId,
      p_name: null,
      p_from_draft_id: fromId,
    })
    if (error || !nid) {
      toast('Could not create a version')
      return
    }
    // For a fork from the open version, seed the new doc with the source's exact
    // Yjs state so formatting + structure carry over faithfully.
    if (mode === 'fork' && ydoc) {
      try {
        const state = Y.encodeStateAsUpdate(ydoc)
        await client.rpc('init_version_doc', {
          p_draft_id: nid as string,
          p_state: bytesToBase64(state),
        })
      } catch {
        /* falls back to the copied plain text on first open */
      }
    }
    ping('essay_drafts')
    await load()
    setSelectedDraftId(nid as string)
    toast(mode === 'fork' ? 'Forked into a new version' : 'Blank version created')
  }

  async function saveRename() {
    const d = renaming
    if (!d) return
    const name = renameText.trim()
    setDrafts((ds) => ds.map((x) => (x.id === d.id ? { ...x, name: name || null } : x)))
    setRenaming(null)
    await client.from('essay_drafts').update({ name: name || null }).eq('id', d.id)
    ping('essay_drafts')
  }

  async function removeVersion(d: EssayDraft) {
    const e = essayRef.current
    const remaining = draftsRef.current.filter((x) => !x.frozen && x.id !== d.id)
    if (remaining.length === 0) {
      setConfirmDeleteVersion(null)
      toast('An essay needs at least one version', 'error')
      return
    }
    // If we're deleting the current (latest-edited) version, move the essay's
    // pointer onto the newest remaining version first and mirror its text —
    // otherwise the delete RPC refuses to drop the current version.
    const fallback = remaining[remaining.length - 1]
    if (e && e.active_draft_id === d.id) {
      const status = draftStatusToEssayStatus(fallback.status)
      await client
        .from('essays')
        .update({ active_draft_id: fallback.id, content: fallback.content, status })
        .eq('id', e.id)
      setEssay({ ...e, active_draft_id: fallback.id, content: fallback.content, status })
    }
    const { error } = await client.rpc('delete_essay_version', { p_draft_id: d.id })
    setConfirmDeleteVersion(null)
    if (error) {
      const m = error.message ?? ''
      toast(m.includes('last') ? 'An essay needs at least one version' : 'Could not delete this version', 'error')
      return
    }
    if (selectedDraftId === d.id) {
      setSelectedDraftId(essayRef.current?.active_draft_id ?? fallback.id)
    }
    ping('essay_drafts')
    ping('essays')
    await load()
    toast('Version deleted')
  }

  /** Restore an archived draft as a fresh editable version. */
  async function forkArchived(d: EssayDraft) {
    const { data: nid, error } = await client.rpc('create_essay_version', {
      p_essay_id: essayId,
      p_name: `From ${versionLabel(d)}`,
      p_from_draft_id: d.id,
    })
    if (error || !nid) {
      toast('Could not create a version')
      return
    }
    setPreviewDraft(null)
    ping('essay_drafts')
    await load()
    setSelectedDraftId(nid as string)
    toast('Restored as a new version')
  }

  /** Set the OPEN version's feedback status; this makes it the essay's current
      version and mirrors the status onto the essay. */
  async function setVersionStatus(status: EssayDraft['status']) {
    const e = essayRef.current
    const v = openVersionRef.current
    if (!e || !v) return
    setDrafts((ds) => ds.map((d) => (d.id === v.id ? { ...d, status } : d)))
    await client.from('essay_drafts').update({ status }).eq('id', v.id)
    const essayStatus = draftStatusToEssayStatus(status)
    setEssay({ ...e, active_draft_id: v.id, status: essayStatus })
    await client.from('essays').update({ active_draft_id: v.id, status: essayStatus }).eq('id', e.id)
    ping('essay_drafts')
    ping('essays')
  }

  async function removeEssay() {
    const e = essayRef.current
    if (!e || !userId) return
    await client.from('essays').delete().eq('id', e.id)
    if (ctx.isWorkspaceMember) {
      logActivity({
        workspaceId: ctx.wsId,
        actorId: userId,
        verb: 'essay_removed',
        summary: `deleted the essay “${e.title}”`,
      })
    }
    ctx.onDeleted?.()
  }

  /* Today's people action and the comment notifications link here with
     #feedback (#135). On a phone the panel sits about a screen below the
     editor, so bring it into view and put focus on its tab. Once per arrival
     (a realtime refetch hands back a new `essay` and must not pull the reader
     back), only after the essay and its comments have loaded (the rail renders
     from the same load), and never without the hash. Pattern: SettingsPage #home-state. */
  const location = useLocation()
  const railRef = useRef<HTMLElement>(null)
  const feedbackTabRef = useRef<HTMLButtonElement>(null)
  const feedbackArrival = useRef<string | null>(null)
  const railReady = !!essay && !!ydoc
  useEffect(() => {
    if (!railReady || location.hash !== `#${FEEDBACK_HASH}`) return
    const arrival = `${essayId}|${location.key}`
    if (feedbackArrival.current === arrival) return
    feedbackArrival.current = arrival
    setTab('feedback')
    railRef.current?.scrollIntoView({ block: 'start', behavior: 'instant' })
    // focusVisible: arriving by a tap or click would otherwise hide the ring
    // (the :focus-visible heuristic), and the plan asks for visible focus.
    feedbackTabRef.current?.focus({ preventScroll: true, focusVisible: true } as FocusOptions)
  }, [railReady, location.hash, location.key, essayId])

  /* A comment card can leave the rail with keyboard focus inside it: its own
     Resolve, Pass, Delete or Reopen, or someone else settling it (#201). Note
     which card holds focus; once it has gone, and only if focus fell to the
     page body, move to a control nearby that is harmless to press twice.
     React fires no blur for a node it removes, so the note outlives the card. */
  const railFocus = useRef<{ key: string; el: Element; order: string[]; byKey: boolean } | null>(null)
  // Set while a click's focus move runs, so the tablist doesn't scroll to the tab.
  const quietTabFocus = useRef(false)
  const railCards = () => [...(railRef.current?.querySelectorAll<HTMLElement>('[data-rail-card]') ?? [])]
  const railKeys = () => railCards().map((el) => el.dataset.railCard!)
  function noteRailFocus(e: React.FocusEvent) {
    const key = e.target.closest<HTMLElement>('[data-rail-card]')?.dataset.railCard
    const was = railFocus.current
    railFocus.current = key
      ? { key, el: e.target, order: railKeys(), byKey: was?.key === key && was.byKey }
      : null
  }
  function noteRailPress(e: React.MouseEvent) {
    const button = (e.target as Element).closest<HTMLElement>('[data-rail-card] button')
    if (!button) return
    // Safari doesn't focus a clicked button.
    if (document.activeElement !== button) button.focus({ preventScroll: true })
    if (railFocus.current) railFocus.current.byKey = e.detail === 0
  }
  useLayoutEffect(() => {
    const was = railFocus.current
    if (!was) return
    const cards = railCards()
    const keys = railKeys()
    if (keys.includes(was.key)) {
      if (was.el.isConnected) was.order = keys
      else railFocus.current = null
      return
    }
    railFocus.current = null
    if (document.activeElement && document.activeElement !== document.body) return
    let target: HTMLElement | null | undefined
    if (was.key.startsWith('settled:')) {
      target = railRef.current?.querySelector<HTMLElement>('.resolved-fold > summary')
    } else {
      const at = was.order.indexOf(was.key)
      const near = [...was.order.slice(at + 1), ...was.order.slice(0, Math.max(at, 0)).reverse(), ...keys]
      target = near
        .map((k) => cards[keys.indexOf(k)]?.querySelector<HTMLElement>('.reply-btn'))
        .find(Boolean)
    }
    target ??= feedbackTabRef.current
    if (!target) return
    quietTabFocus.current = !was.byKey
    target.focus({ preventScroll: true, ...(was.byKey && { focusVisible: true }) } as FocusOptions)
    quietTabFocus.current = false
    if (!was.byKey) return
    // Off screen, or under the sticky tabs: bring it clear. A click never scrolls.
    const r = target.getBoundingClientRect()
    const clear = [r.top + 2, r.bottom - 2].every((y) =>
      target.contains(document.elementFromPoint(r.left + r.width / 2, y)),
    )
    if (!clear) target.scrollIntoView({ block: 'center', behavior: 'instant' })
  })

  /* ---------- render ---------- */
  if (missing) {
    return (
      <div className="page">
        <p className="u-muted">This essay no longer exists.</p>
        {ctx.backTo && (
          <Link className="btn btn-secondary" to={ctx.backTo} style={{ marginTop: 12 }}>
            <ArrowLeft /> Back to essays
          </Link>
        )}
      </div>
    )
  }

  if (docError) {
    return (
      <div className="page">
        <p className="u-muted">Could not open this draft. Check your connection and reload.</p>
      </div>
    )
  }

  if (!essay || !ydoc) {
    return (
      <div className="page">
        <Spinner />
      </div>
    )
  }

  /* Activity/honor drafts are measured in CHARACTERS — see charLimitFor(). The
     surface is the essay editor, but the field is a 150-character Common App
     box, and counting words against it told the writer nothing. */
  const charLimit = charLimitFor(essay)
  /* Who may correct the essay's own information — title, prompt, type, limit,
     school. Members only: an edit share is a grant to help WRITE, not to
     rename someone's essay or move it to another school (the DB agrees —
     `prevent_guest_desk_writes` pins list_school_id to members). Activity and
     honor drafts are excluded: their title, prompt and limit are derived from
     the entry by ensureActivityEssays(), so an edit here would be a lie.

     UC Personal Insight Questions are excluded for the same reason and one more:
     their title, prompt and 350-word limit come from UC_PIQ_PROMPTS, and a PIQ
     must keep `list_school_id` null because ONE set of four serves every UC
     campus — so an edit here would be a lie the app then repeats on four school
     pages, and `essays_uc_piq_shape_check` would refuse it anyway. */
  const canEditInfo =
    editable && ctx.isWorkspaceMember && !essay.activity_entry_id && essay.uc_piq_number == null
  const counted = charLimit != null ? plainText.trim().length : wordCount(plainText)
  const countLimit = charLimit ?? essay.word_limit
  const countUnit = charLimit != null ? 'characters' : 'words'
  const over = countLimit != null && counted > countLimit
  const watchers = watchersLive && watchersLive.length > 0 ? watchersLive : ctx.watchers

  const myRead = reads.find((r) => r.user_id === userId)
  const ownerRead = ctx.workspaceOwnerId ? reads.find((r) => r.user_id === ctx.workspaceOwnerId) : undefined
  const isUnread = (c: Comment) =>
    c.author_id !== userId && (!myRead || c.created_at > myRead.last_viewed_at)
  const seenByStudent = (c: Comment) =>
    !!ownerRead && c.author_id !== ctx.workspaceOwnerId && ownerRead.last_viewed_at >= c.created_at
  const childrenOf = (id: string) =>
    comments.filter((k) => k.parent_id === id && (k.visibility === 'shared' || k.author_id === userId))
  // #136: the Essays list's "New feedback" uses this same helper.
  const unreadCount = unreadFeedback(comments, { userId, lastViewed: myRead?.last_viewed_at }).length
  // #136: the tab's number is every open root thread on this version, any kind,
  // whatever chip is picked: the same count the Essays list and Today promise.
  const openFeedbackCount = openFeedback(comments, { draftId: selectedDraftId, userId }).length
  // Feedback is scoped to the open version; legacy null-draft comments show on all.
  const inScope = (c: Comment): boolean => c.draft_id == null || c.draft_id === selectedDraftId
  const matchesFilter = (c: Comment): boolean => {
    if (!inScope(c)) return false
    switch (filter) {
      case 'all':
        return true
      case 'comments':
        return c.kind === 'comment'
      case 'suggestions':
        return c.kind === 'suggestion'
      case 'praise':
        return c.tag === 'praise'
      case 'questions':
        return c.tag === 'question'
      case 'unread':
        return isUnread(c) || childrenOf(c.id).some(isUnread)
    }
  }

  const roots = comments.filter((c) => !c.parent_id)
  const openAnchored = roots.filter(
    (c) =>
      c.anchor &&
      c.kind === 'comment' &&
      c.status === 'open' &&
      (c.visibility === 'shared' || c.author_id === userId) &&
      matchesFilter(c),
  )
  const openSuggestions = roots.filter(
    (c) => c.kind === 'suggestion' && c.status === 'open' && matchesFilter(c),
  )
  // Open only: a settled one shows once, in the settled fold (#200).
  const general = roots.filter(
    (c) =>
      !c.anchor &&
      c.kind === 'comment' &&
      c.status === 'open' &&
      (c.visibility === 'shared' || c.author_id === userId) &&
      matchesFilter(c),
  )
  const settled = roots.filter((c) => c.status !== 'open' && inScope(c))
  // Snapshots belong to the open version (legacy null-draft ones show everywhere).
  const openSnapshots = versions.filter((v) => v.draft_id == null || v.draft_id === selectedDraftId)

  /* A render helper called as `{renderReplies(c)}`, not a component. Declared
     here as `<Replies />` it was a new component type on every render, so React
     remounted the reply composer and wiped a half-typed reply each time the
     workbench re-rendered (#40). */
  function renderReplies(c: Comment) {
    const kids = childrenOf(c.id)
    return (
      <>
        {kids.length > 0 && (
          <div className="reply-list">
            {kids.map((k) => (
              <div key={k.id} className="reply-item">
                <div className="u-row" style={{ gap: 6 }}>
                  <Avatar name={personName(k.author_id) ?? '?'} size="sm" />
                  <strong className="u-xs">{personName(k.author_id)}</strong>
                  <time className="u-xs u-faint" style={{ marginLeft: 'auto' }}>
                    {fmtAgo(k.created_at)}
                  </time>
                  {seenByStudent(k) && <CheckCheck className="seen-tick" aria-label="Seen by student" />}
                </div>
                <p className="u-sm" style={{ margin: '2px 0 0' }}>
                  {k.body}
                </p>
              </div>
            ))}
          </div>
        )}
        {commenter &&
          (replyTo === c.id ? (
            <div onClick={(e) => e.stopPropagation()}>
              <MentionComposer
                compact
                autoFocus
                placeholder="Reply…"
                people={ctx.people}
                onSubmit={(b, p) => submitReply(c, b, p)}
              />
            </div>
          ) : (
            <button
              className="btn btn-ghost btn-sm reply-btn"
              aria-label={COMMENT_ROW_NAMES.reply(personName(c.author_id), c.body)}
              onClick={(e) => {
                e.stopPropagation()
                setReplyTo(c.id)
              }}
            >
              <CornerDownRight /> Reply
            </button>
          ))}
      </>
    )
  }

  return (
    <div className={cls('editor-layout', expanded && 'is-expanded')}>
      <div className="editor-main">
        <div className="editor-head">
          {ctx.backTo && (
            <Link to={ctx.backTo} className="crumb" style={{ margin: 0 }}>
              <ArrowLeft /> Essays
            </Link>
          )}
          <div className="editor-title-wrap">
            <h1 className="editor-title display">
              {essay.title}
              {canEditInfo && (
                <button
                  className="btn-icon title-edit"
                  aria-label="Edit essay info"
                  data-tip="Edit title, prompt & limit"
                  onClick={() => setEditingInfo(true)}
                >
                  <Pencil />
                </button>
              )}
            </h1>
            {essay.prompt ? (
              <p className="editor-prompt">{essay.prompt}</p>
            ) : canEditInfo ? (
              <button className="linkish" style={{ marginTop: 4 }} onClick={() => setEditingInfo(true)}>
                Add the prompt
              </button>
            ) : null}
          </div>
          <div className="editor-tools">
            {watchers.length > 0 && (
              <span className="watchers" title={watchers.join(', ')}>
                <Eye />
                {watchers.length === 1 ? `${firstNameOf(watchers[0])} is here` : `${watchers.length} here`}
              </span>
            )}
            {editable && openVersion ? (
              <select
                className="select"
                style={{ width: 'auto', height: 32 }}
                value={openVersion.status}
                onChange={(e) => setVersionStatus(e.target.value as EssayDraft['status'])}
                aria-label="Version status"
              >
                {Object.entries(DRAFT_STATUS_LABELS).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            ) : editable ? (
              <select
                className="select"
                style={{ width: 'auto', height: 32 }}
                value={essay.status}
                onChange={async (e) => {
                  const status = e.target.value as Essay['status']
                  setEssay({ ...essay, status })
                  await client.from('essays').update({ status }).eq('id', essay.id)
                }}
                aria-label="Essay status"
              >
                {Object.entries(ESSAY_STATUS_LABELS).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            ) : null}
            {/* Optional, and gated on membership as well as edit access: the
                desk columns are members-only at the database (migration
                000035), so an edit-share guest would be refused by a trigger. */}
            {editable && ctx.isWorkspaceMember && (
              <button
                className={cls('btn btn-sm', essay.due_date ? 'btn-secondary' : 'btn-ghost')}
                onClick={() => setDating(true)}
                data-tip={
                  essay.due_date
                    ? 'Change or remove this date'
                    : 'Optional — puts this essay on the Planner'
                }
              >
                <CalendarPlus />{' '}
                {essay.due_date ? `Due ${fmtDate(essay.due_date, false)}` : 'Due date'}
              </button>
            )}
            {editable && ctx.isWorkspaceMember && (
              <button className="btn btn-secondary btn-sm" onClick={() => setSharing(true)} data-tip="Share just this essay">
                <Link2 /> Share
              </button>
            )}
            {editable && (
              <button className="btn btn-ghost btn-sm" onClick={manualSnapshot} data-tip="Save a named version">
                <Camera /> Snapshot
              </button>
            )}
            {editable && ctx.isWorkspaceMember && ctx.people.length > 1 && (
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => setAsking(true)}
                data-tip="Ask someone to read this"
              >
                <Stamp /> Ask for feedback
              </button>
            )}
            {commenter && !editable && (
              <button className={cls('btn btn-sm', myReview ? 'btn-primary' : 'btn-secondary')} onClick={toggleReview}>
                <Stamp /> {myReview ? 'Reviewed' : 'Mark reviewed'}
              </button>
            )}
          </div>
        </div>

        {(liveVersions.length > 1 || editable) && (
          <div className="version-bar">
            <div className="version-tabs" role="tablist" aria-label="Versions">
              {liveVersions.map((v) => (
                <button
                  key={v.id}
                  role="tab"
                  aria-selected={v.id === selectedDraftId}
                  className={cls(
                    'version-tab',
                    v.id === selectedDraftId && 'is-open',
                    v.id === latestDraftId && 'is-latest',
                  )}
                  onClick={() => switchVersion(v.id)}
                  title={
                    v.id === latestDraftId
                      ? 'Most recently edited — this version drives the word count and what reviewers see'
                      : undefined
                  }
                >
                  <span className="version-tab-name">{versionLabel(v)}</span>
                  {v.id === latestDraftId && <span className="version-tab-badge">Latest</span>}
                </button>
              ))}
              {editable && (
                <div className="version-add">
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => setNewMenuOpen((o) => !o)}
                    aria-haspopup="menu"
                    aria-expanded={newMenuOpen}
                  >
                    <FilePlus2 /> New version
                  </button>
                  {newMenuOpen && (
                    <>
                      <div className="version-menu-scrim" onClick={() => setNewMenuOpen(false)} />
                      <div className="version-menu" role="menu">
                        <button role="menuitem" onClick={() => createVersion('fork')}>
                          <GitFork /> Fork {openVersion ? versionLabel(openVersion) : 'current'}
                        </button>
                        <button role="menuitem" onClick={() => createVersion('blank')}>
                          <FileText /> Start blank
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
            {editable && openVersion && (
              <div className="version-actions">
                <button
                  className="btn-icon"
                  onClick={() => {
                    setRenameText(openVersion.name ?? '')
                    setRenaming(openVersion)
                  }}
                  aria-label="Rename version"
                  data-tip="Rename version"
                >
                  <Pencil />
                </button>
                {liveVersions.length > 1 && (
                  <button
                    className="btn-icon"
                    onClick={() => setConfirmDeleteVersion(openVersion)}
                    aria-label="Delete version"
                    data-tip="Delete this version"
                  >
                    <Trash2 />
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {reviewRequests.length > 0 && (
          <div className="review-asks">
            {reviewRequests.map((r) => {
              const askedMe = r.requested_of === userId
              const byMe = r.requested_by === userId
              const askee = personName(r.requested_of) ?? 'someone'
              const asker = personName(r.requested_by) ?? 'Someone'
              const line = byMe
                ? `You asked ${askee} to give feedback`
                : askedMe
                  ? `${asker} asked you to give feedback`
                  : `${asker} asked ${askee} to give feedback`
              // The version the ask names — clickable when it's a live version we
              // aren't already looking at, so the reviewer can jump straight to it.
              const askedVersion = r.draft_id ? liveVersions.find((d) => d.id === r.draft_id) : undefined
              const showVersion = askedVersion && liveVersions.length > 1
              return (
                <div className={cls('review-ask', askedMe && 'is-mine')} key={r.id}>
                  <Stamp className="review-ask-icon" />
                  <div className="review-ask-body">
                    <p className="review-ask-head">
                      {line}
                      {showVersion &&
                        (askedVersion.id === selectedDraftId ? (
                          <span className="review-ask-version"> · {versionLabel(askedVersion)}</span>
                        ) : (
                          <button
                            className="review-ask-version is-link"
                            onClick={() => switchVersion(askedVersion.id)}
                          >
                            {' · '}
                            {versionLabel(askedVersion)}
                          </button>
                        ))}
                      <span className="review-ask-time"> · {fmtAgo(r.created_at)}</span>
                    </p>
                    {r.note && <p className="review-ask-note">“{r.note}”</p>}
                  </div>
                  {byMe && (
                    <button
                      className="btn-icon review-ask-undo"
                      onClick={() => cancelAsk(r)}
                      aria-label="Withdraw this request"
                      data-tip="Withdraw request"
                    >
                      <X />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}

        <div className={cls('doc-wrap', editable && 'has-toolbar')} ref={docWrapRef}>
          {expanded && (
            <div className="doc-focus-bar">
              <span className="doc-focus-title">{essay.title}</span>
              {openVersion && liveVersions.length > 1 && (
                <span className="doc-focus-meta doc-focus-version">{versionLabel(openVersion)}</span>
              )}
              <span className={cls('doc-focus-meta u-tabular', over && 'req-overdue')}>
                {counted}
                {countLimit ? ` / ${countLimit}` : ''} {countUnit}
              </span>
              <span className="doc-focus-meta">
                {saveState === 'saved' ? 'Saved' : saveState === 'saving' ? 'Saving…' : 'Unsaved…'}
              </span>
            </div>
          )}
          <button
            className="btn-icon doc-expand"
            onClick={() => setExpanded((v) => !v)}
            aria-label={expanded ? 'Collapse the editor' : 'Expand the editor'}
            aria-pressed={expanded}
            data-tip={expanded ? 'Collapse (Esc)' : 'Expand — hide everything but the page'}
          >
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </button>
          <TipTapDoc
            ydoc={ydoc}
            provider={liveProvider}
            caretUser={{ name: ctx.myName, color: avatarColor(userId) }}
            editable={editable}
            placeholder={
              editable ? 'Start writing. Every save keeps the full history — nothing is ever lost.' : 'Nothing here yet.'
            }
            label={essayEditorName(essay.title)}
            spellOn={spellOn}
            onSpellToggle={toggleSpell}
            onEditor={handleEditor}
            onDocChanged={handleDocChanged}
            onSelection={handleSelection}
          />
          {spellTarget && (
            <SpellPopover
              target={spellTarget}
              suggestions={spellSuggestions}
              /* Members only: a share-link guest cannot write
                 workspace_dictionary, and RLS agrees. */
              canTeach={ctx.isWorkspaceMember && editable}
              onReplace={replaceSpell}
              onTeach={teachSpell}
              onIgnore={ignoreSpell}
              onClose={() => setSpellTarget(null)}
            />
          )}
          {commenter && selection && !composing && (
            <div className="sel-bar rise-in">
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  selectionSnapshotRef.current = selection
                  pendingAnchorRef.current = captureAnchor(selection)
                  setTab('feedback') // the box is on this tab
                  setComposing('comment')
                }}
              >
                <MessageSquarePlus /> Comment
              </button>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  selectionSnapshotRef.current = selection
                  pendingAnchorRef.current = captureAnchor(selection)
                  // The text stored as `original`, so an untouched box always equals it.
                  setSuggestText(pendingAnchorRef.current.quote)
                  setTab('feedback')
                  setComposing('suggest')
                }}
              >
                <Replace /> Suggest edit
              </button>
            </div>
          )}
        </div>

        <footer className="editor-foot">
          <span className={cls('u-sm u-tabular', over ? 'req-overdue' : 'u-muted')}>
            {counted}
            {countLimit ? ` / ${countLimit}` : ''} {countUnit}
            {over ? ' — over limit' : ''}
          </span>
          {/* Blank stays silent: at zero findings this renders nothing at all,
              rather than a reassuring "0 to look at". Same rule as the desk. */}
          {spellOn && findings.list.length > 0 && (
            <button
              type="button"
              className="spell-count u-xs"
              onClick={() => openFinding(findings.list[0], true)}
            >
              {findingsLabel(findings.list.length)}
            </button>
          )}
          <span className="u-xs u-faint">
            {saveState === 'saved' ? 'Saved' : saveState === 'saving' ? 'Saving…' : 'Unsaved changes…'}
          </span>
          {reviews.length > 0 && (
            <span className="u-row" style={{ gap: 6, marginLeft: 'auto' }}>
              {reviews.map((r) => (
                <span className="chip chip-safety" key={r.user_id}>
                  <Stamp /> {firstNameOf(personName(r.user_id) ?? '?')}
                </span>
              ))}
            </span>
          )}
        </footer>
      </div>

      {/* -------- rail -------- */}
      <aside
        className="editor-rail"
        ref={railRef}
        onFocus={noteRailFocus}
        onBlur={(e) => {
          // Leaving the window blurs too, but keeps the element active.
          if (document.activeElement !== e.target) railFocus.current = null
        }}
        onClickCapture={noteRailPress}
      >
        <div
          className="tabs"
          role="tablist"
          onFocus={(e) => {
            if (!quietTabFocus.current) revealFocusedTab(e)
          }}
        >
          <button
            ref={feedbackTabRef}
            className="tab"
            role="tab"
            aria-selected={tab === 'feedback'}
            onClick={() => setTab('feedback')}
          >
            <MessageCircle className="inline-icon" style={{ width: 13, height: 13, verticalAlign: '-2px' }} /> Feedback
            {openFeedbackCount > 0 && (
              <span className="side-count" style={{ marginLeft: 6 }}>
                {openFeedbackCount}
              </span>
            )}
          </button>
          <button className="tab" role="tab" aria-selected={tab === 'history'} onClick={() => setTab('history')}>
            <History className="inline-icon" style={{ width: 13, height: 13, verticalAlign: '-2px' }} /> History
          </button>
          <button className="tab" role="tab" aria-selected={tab === 'details'} onClick={() => setTab('details')}>
            <Info className="inline-icon" style={{ width: 13, height: 13, verticalAlign: '-2px' }} /> Details
          </button>
        </div>

        {tab === 'feedback' && (
          <div className="rail-body">
            {liveVersions.length > 1 && openVersion && (
              <p className="u-xs u-muted" style={{ margin: '0 0 2px' }}>
                Feedback on <strong>{versionLabel(openVersion)}</strong> — switch versions above to
                see the rest.
              </p>
            )}
            <div className="filter-row" role="group" aria-label="Filter feedback">
              {(['all', 'comments', 'suggestions', 'praise', 'questions', 'unread'] as FeedbackFilter[]).map(
                (f) => (
                  <button
                    key={f}
                    className={cls('chip filter-chip', filter === f && 'on')}
                    aria-pressed={filter === f}
                    onClick={() => setFilter(f)}
                  >
                    {f === 'unread'
                      ? `Unread${unreadCount > 0 ? ` · ${unreadCount}` : ''}`
                      : f[0].toUpperCase() + f.slice(1)}
                  </button>
                ),
              )}
            </div>
            {composing && (
              <div className="card card-pad compose-card">
                <div className="u-spread" style={{ marginBottom: 8 }}>
                  <strong className="u-sm">{composing === 'suggest' ? 'Suggest an edit' : 'Comment on selection'}</strong>
                  <button
                    className="btn-icon"
                    aria-label="Cancel"
                    onClick={() => {
                      setComposing(null)
                      setSuggestText('')
                      setComposeTag(null)
                    }}
                  >
                    <X />
                  </button>
                </div>
                <blockquote className="sel-quote">{selectionSnapshotRef.current?.quote}</blockquote>
                {composing === 'comment' && (
                  <div className="u-row" style={{ gap: 6, marginBottom: 8 }}>
                    {(['praise', 'question'] as const).map((t) => (
                      <button
                        key={t}
                        className={cls('chip filter-chip', composeTag === t && 'on')}
                        aria-pressed={composeTag === t}
                        onClick={() => setComposeTag(composeTag === t ? null : t)}
                      >
                        {t === 'praise' ? (
                          <Heart style={{ width: 11, height: 11 }} />
                        ) : (
                          <HelpCircle style={{ width: 11, height: 11 }} />
                        )}{' '}
                        {TAG_META[t].label}
                      </button>
                    ))}
                  </div>
                )}
                {composing === 'suggest' && (
                  <textarea
                    ref={startReplacement}
                    className="textarea"
                    style={{ marginBottom: 8 }}
                    value={suggestText}
                    onChange={(e) => setSuggestText(e.target.value)}
                    aria-label="Replacement text"
                  />
                )}
                <MentionComposer
                  compact
                  autoFocus={composing === 'comment'}
                  placeholder={composing === 'suggest' ? 'Why this change? (optional)' : 'Your comment — @ to mention'}
                  allowPrivate={composing === 'comment'}
                  allowEmpty={composing === 'suggest'}
                  blocked={composing === 'suggest' && suggestText === pendingAnchorRef.current?.quote}
                  people={ctx.people}
                  onSubmit={submitAnchored}
                />
              </div>
            )}

            {openSuggestions.length > 0 && (
              <>
                <div className="u-caps">Suggested edits</div>
                {openSuggestions.map((c) => {
                  const name = personName(c.author_id)
                  const lost = c.anchor ? locateAnchor(plainText, c.anchor) == null : true
                  // The card hides an empty or default body; the name then quotes the suggestion text it shows (#89).
                  const showBody = !!c.body && c.body !== 'Suggested edit'
                  const shownText = showBody ? c.body : c.suggestion ? c.suggestion.replacement || c.suggestion.original : ''
                  return (
                    <div
                      key={c.id}
                      data-rail-card={`open:${c.id}`}
                      className={cls('card card-pad sug-card', activeComment === c.id && 'active')}
                      onMouseEnter={() => setActiveComment(c.id)}
                      onMouseLeave={() => setActiveComment(null)}
                      onClick={() => jumpTo(c)}
                    >
                      <div className="u-row" style={{ gap: 7 }}>
                        <Avatar name={name ?? '?'} size="sm" />
                        <strong className="u-sm">{name}</strong>
                        <time className="u-xs u-faint" style={{ marginLeft: 'auto' }}>
                          {fmtAgo(c.created_at)}
                        </time>
                        {(editable || c.author_id === userId) && (
                          <button
                            className="btn-icon comment-del"
                            aria-label={COMMENT_ROW_NAMES.remove(name, shownText)}
                            data-tip="Delete"
                            onClick={(e) => {
                              e.stopPropagation()
                              deleteComment(c)
                            }}
                          >
                            <Trash2 />
                          </button>
                        )}
                      </div>
                      {c.suggestion && (
                        <p className="sug-diff">
                          <WordDiff a={c.suggestion.original} b={c.suggestion.replacement} />
                        </p>
                      )}
                      {showBody && <p className="u-sm u-muted">{c.body}</p>}
                      {lost && (
                        <p className="u-xs" style={{ color: 'var(--gold-deep)' }}>
                          The draft has changed — apply this by hand if it still applies.
                        </p>
                      )}
                      {editable && (
                        <div className="u-row" style={{ marginTop: 8 }}>
                          <button
                            className="btn btn-primary btn-sm"
                            disabled={lost}
                            aria-label={COMMENT_ROW_NAMES.accept(name, shownText)}
                            onClick={(e) => {
                              e.stopPropagation()
                              decide(c, true)
                            }}
                          >
                            <Check /> Accept
                          </button>
                          <button
                            className="btn btn-ghost btn-sm"
                            aria-label={COMMENT_ROW_NAMES.pass(name, shownText)}
                            onClick={(e) => {
                              e.stopPropagation()
                              decide(c, false)
                            }}
                          >
                            Pass
                          </button>
                        </div>
                      )}
                      {renderReplies(c)}
                    </div>
                  )
                })}
              </>
            )}

            {openAnchored.length > 0 && (
              <>
                <div className="u-caps">Inline comments</div>
                {openAnchored.map((c) => {
                  const name = personName(c.author_id)
                  return (
                    <div
                      key={c.id}
                      data-rail-card={`open:${c.id}`}
                      className={cls('card card-pad note-card', activeComment === c.id && 'active')}
                      onMouseEnter={() => setActiveComment(c.id)}
                      onMouseLeave={() => setActiveComment(null)}
                      onClick={() => jumpTo(c)}
                    >
                      <div className="u-row" style={{ gap: 7 }}>
                        <Avatar name={name ?? '?'} size="sm" />
                        <strong className="u-sm">{name}</strong>
                        {c.tag && <span className={cls('chip', TAG_META[c.tag].chip)}>{TAG_META[c.tag].label}</span>}
                        {c.visibility === 'private' && <span className="chip chip-plum">Private</span>}
                        <time className="u-xs u-faint" style={{ marginLeft: 'auto' }}>
                          {fmtAgo(c.created_at)}
                        </time>
                        {seenByStudent(c) && <CheckCheck className="seen-tick" aria-label="Seen by student" />}
                        {(editable || c.author_id === userId) && (
                          <button
                            className="btn-icon comment-del"
                            aria-label={COMMENT_ROW_NAMES.remove(name, c.body)}
                            data-tip="Delete"
                            onClick={(e) => {
                              e.stopPropagation()
                              deleteComment(c)
                            }}
                          >
                            <Trash2 />
                          </button>
                        )}
                      </div>
                      {c.anchor && <blockquote className="sel-quote">{c.anchor.quote}</blockquote>}
                      <p className="u-sm">{c.body}</p>
                      {(editable || c.author_id === userId) && (
                        <button
                          className="btn btn-ghost btn-sm"
                          style={{ marginTop: 6 }}
                          aria-label={COMMENT_ROW_NAMES.resolve(name, c.body)}
                          onClick={(e) => {
                            e.stopPropagation()
                            resolveComment(c, true)
                          }}
                        >
                          <Check /> Resolve
                        </button>
                      )}
                      {renderReplies(c)}
                    </div>
                  )
                })}
              </>
            )}

            <div className="u-spread" style={{ alignItems: 'center' }}>
              <div className="u-caps">Discussion</div>
              {editable && general.length > 0 && (
                <button
                  className="btn btn-ghost btn-sm rail-clear"
                  onClick={() => setClearDiscOpen(true)}
                  data-tip={DISCUSSION_COPY.clearTip}
                >
                  <Trash2 /> Clear
                </button>
              )}
            </div>
            {general.length === 0 && (
              <p className="u-sm u-muted">
                {commenter ? 'Select any passage to comment inline, or start the discussion below.' : DISCUSSION_COPY.empty}
              </p>
            )}
            {general.map((c) => {
              const name = personName(c.author_id)
              return (
                <div key={c.id} data-rail-card={`open:${c.id}`} className="note-card card card-pad">
                  <div className="u-row" style={{ gap: 7 }}>
                    <Avatar name={name ?? '?'} size="sm" />
                    <strong className="u-sm">{name}</strong>
                    {c.tag && <span className={cls('chip', TAG_META[c.tag].chip)}>{TAG_META[c.tag].label}</span>}
                    {c.visibility === 'private' && <span className="chip chip-plum">Private</span>}
                    <time className="u-xs u-faint" style={{ marginLeft: 'auto' }}>
                      {fmtAgo(c.created_at)}
                    </time>
                    {seenByStudent(c) && <CheckCheck className="seen-tick" aria-label="Seen by student" />}
                    {(editable || c.author_id === userId) && (
                      <button
                        className="btn-icon comment-del"
                        aria-label={COMMENT_ROW_NAMES.remove(name, c.body)}
                        data-tip="Delete"
                        onClick={() => deleteComment(c)}
                      >
                        <Trash2 />
                      </button>
                    )}
                  </div>
                  <p className="u-sm">{c.body}</p>
                  {(editable || c.author_id === userId) && (
                    <button
                      className="btn btn-ghost btn-sm"
                      style={{ marginTop: 6 }}
                      aria-label={COMMENT_ROW_NAMES.resolve(name, c.body)}
                      onClick={() => resolveComment(c, true)}
                    >
                      <Check /> Resolve
                    </button>
                  )}
                  {renderReplies(c)}
                </div>
              )
            })}
            {commenter && (
              <MentionComposer
                compact
                placeholder="Overall thoughts — @ to mention"
                allowPrivate
                people={ctx.people}
                onSubmit={submitGeneral}
              />
            )}

            {settled.length > 0 && (
              <details className="resolved-fold">
                <summary>{settled.length} settled</summary>
                {settled.map((c) => {
                  const name = personName(c.author_id)
                  // An empty-bodied suggestion is named by its text, as on the open card (#140).
                  const shownText = c.body || (c.suggestion ? c.suggestion.replacement || c.suggestion.original : '')
                  return (
                    <div key={c.id} data-rail-card={`settled:${c.id}`} className="note-card card card-pad settled">
                      <div className="u-row" style={{ gap: 7 }}>
                        <Avatar name={name ?? '?'} size="sm" />
                        <strong className="u-sm">{name}</strong>
                        <span className="chip chip-neutral">{c.status}</span>
                      </div>
                      <p className="u-sm u-muted">{c.body}</p>
                      {(editable || c.author_id === userId) && c.status === 'resolved' && (
                        <button
                          className="btn btn-ghost btn-sm"
                          aria-label={COMMENT_ROW_NAMES.reopen(name, shownText)}
                          onClick={() => resolveComment(c, false)}
                        >
                          <RotateCcw /> Reopen
                        </button>
                      )}
                    </div>
                  )
                })}
              </details>
            )}

            {ctx.isWorkspaceMember && (
              <EssayNotes
                client={client}
                wsId={ctx.wsId}
                essayId={essayId}
                userId={userId}
                people={ctx.people}
              />
            )}
          </div>
        )}

        {tab === 'history' && (
          <div className="rail-body">
            {frozenDrafts.length > 0 && (
              <>
                <div className="u-caps">Archived versions</div>
                <p className="u-xs u-faint" style={{ margin: '-2px 0 4px' }}>
                  Older drafts from before parallel versions — open one to read it or restore it as
                  a new version.
                </p>
                {frozenDrafts
                  .slice()
                  .reverse()
                  .map((d) => (
                    <button key={d.id} className="version-row card" onClick={() => setPreviewDraft(d)}>
                      <div className="u-spread">
                        <strong className="u-sm">{versionLabel(d)}</strong>
                        <time className="u-xs u-faint">{d.frozen_at ? fmtAgo(d.frozen_at) : ''}</time>
                      </div>
                      <span className="u-xs u-muted">
                        {DRAFT_STATUS_LABELS[d.status]} · {wordCount(d.content)} words ·{' '}
                        {comments.filter((c) => c.draft_id === d.id).length} notes
                      </span>
                    </button>
                  ))}
              </>
            )}

            {(drafts.length > 1 || versions.length > 1) && (
              <div className="u-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <select
                  className="select"
                  style={{ flex: 1, minWidth: 0 }}
                  value={compareA}
                  onChange={(e) => setCompareA(e.target.value)}
                  aria-label="Compare from"
                >
                  <option value="current">
                    {openVersion ? `${versionLabel(openVersion)} (open)` : 'Current'}
                  </option>
                  {drafts
                    .filter((d) => d.id !== selectedDraftId)
                    .map((d) => (
                      <option key={d.id} value={`draft:${d.id}`}>
                        {versionLabel(d)}
                        {d.frozen ? ' (archived)' : ''}
                      </option>
                    ))}
                  {versions.map((v) => (
                    <option key={v.id} value={`version:${v.id}`}>
                      {v.label ?? 'Autosave'} · {fmtAgo(v.created_at)}
                    </option>
                  ))}
                </select>
                <select
                  className="select"
                  style={{ flex: 1, minWidth: 0 }}
                  value={compareB}
                  onChange={(e) => setCompareB(e.target.value)}
                  aria-label="Compare to"
                >
                  <option value="">Compare to…</option>
                  <option value="current">
                    {openVersion ? `${versionLabel(openVersion)} (open)` : 'Current'}
                  </option>
                  {drafts
                    .filter((d) => d.id !== selectedDraftId)
                    .map((d) => (
                      <option key={d.id} value={`draft:${d.id}`}>
                        {versionLabel(d)}
                        {d.frozen ? ' (archived)' : ''}
                      </option>
                    ))}
                  {versions.map((v) => (
                    <option key={v.id} value={`version:${v.id}`}>
                      {v.label ?? 'Autosave'} · {fmtAgo(v.created_at)}
                    </option>
                  ))}
                </select>
                <button
                  className="btn btn-secondary btn-sm"
                  disabled={!compareB || compareA === compareB}
                  onClick={() => setCompareOpen(true)}
                >
                  <ArrowLeftRight /> Compare
                </button>
              </div>
            )}

            <div className="u-caps">
              Snapshots{openVersion ? ` · ${versionLabel(openVersion)}` : ''}
            </div>
            {openSnapshots.length === 0 && (
              <p className="u-sm u-muted">
                Snapshots of this version appear as it evolves — automatically while writing, or with
                the Snapshot button.
              </p>
            )}
            {openSnapshots.map((v) => (
              <button key={v.id} className="version-row card" onClick={() => setPreviewVersion(v)}>
                <div className="u-spread">
                  <strong className="u-sm">{v.label ?? 'While writing'}</strong>
                  <time className="u-xs u-faint">{fmtAgo(v.created_at)}</time>
                </div>
                <span className="u-xs u-muted">
                  {v.word_count} words · {personName(v.saved_by) ?? '—'}
                </span>
              </button>
            ))}
          </div>
        )}

        {tab === 'details' && (
          <div className="rail-body">
            <div className="card card-pad u-stack" style={{ gap: 10 }}>
              <div>
                <div className="u-caps">Type</div>
                <p className="u-sm" style={{ textTransform: 'capitalize' }}>
                  {essay.kind}
                </p>
              </div>
              {countLimit != null && (
                <div>
                  <div className="u-caps">{charLimit != null ? 'Character limit' : 'Word limit'}</div>
                  <p className="u-sm u-tabular">{countLimit}</p>
                </div>
              )}
              <div>
                <div className="u-caps">Prompt</div>
                {essay.prompt ? (
                  <p className="u-sm">{essay.prompt}</p>
                ) : (
                  <p className="u-sm u-faint">
                    {canEditInfo ? 'Not set — paste it exactly as the school words it.' : 'Not set.'}
                  </p>
                )}
              </div>
              <div>
                <div className="u-caps">Guidance</div>
                <p className="u-xs u-muted">
                  {ctx.userId === ctx.workspaceOwnerId
                    ? 'Quad organizes and reminds — the words are yours. Reviewers can comment and suggest, but nothing changes without your acceptance.'
                    : 'Quad organizes and reminds — the words stay the writer’s. Reviewers can comment and suggest, but nothing changes without the writer’s acceptance.'}
                </p>
              </div>
            </div>
            {canEditInfo && (
              <button className="btn btn-secondary" onClick={() => setEditingInfo(true)}>
                <Pencil /> Edit info
              </button>
            )}
            {editable && ctx.isWorkspaceMember && (
              <button className="btn btn-danger" onClick={() => setDeleting(true)}>
                <Trash2 /> Delete essay
              </button>
            )}
          </div>
        )}
      </aside>

      {previewVersion && (
        <Dialog
          title={
            <span>
              {previewVersion.label ?? 'Version'}{' '}
              <span className="u-faint u-sm">· {fmtAgo(previewVersion.created_at)}</span>
            </span>
          }
          onClose={() => setPreviewVersion(null)}
          wide
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setPreviewVersion(null)}>
                Close
              </button>
              {editable && (
                <button className="btn btn-primary" onClick={() => restore(previewVersion)}>
                  <RotateCcw /> Restore this version
                </button>
              )}
            </>
          }
        >
          <p className="u-xs u-faint">Changes compared to the current draft:</p>
          <div className="version-diff">
            <WordDiff a={plainText} b={previewVersion.content} />
          </div>
        </Dialog>
      )}

      {editingInfo && (
        <EssayInfoDialog
          essay={essay}
          onSaved={(next) => setEssay(next)}
          onClose={() => setEditingInfo(false)}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title={`Delete “${essay.title}”?`}
          message="The draft, all versions, and all feedback will be permanently removed."
          onConfirm={removeEssay}
          onClose={() => setDeleting(false)}
        />
      )}

      {clearDiscOpen && (
        <ConfirmDialog
          title="Clear the discussion?"
          message={DISCUSSION_COPY.clearMessage}
          confirmLabel="Clear discussion"
          onConfirm={() => clearDiscussion(general.map((c) => c.id))}
          onClose={() => setClearDiscOpen(false)}
        />
      )}

      {dating && (
        <DueDateDialog
          essayId={essayId}
          current={essay.due_date}
          client={client}
          onClose={() => setDating(false)}
          onSaved={(next) => setEssay({ ...essay, due_date: next })}
        />
      )}

      {sharing && (
        <ShareDialog
          essayId={essayId}
          workspaceId={ctx.wsId}
          userId={userId}
          essayTitle={essay.title}
          onClose={() => setSharing(false)}
        />
      )}

      {asking && (
        <RequestReviewDialog
          client={client}
          wsId={ctx.wsId}
          essayId={essayId}
          essayTitle={essay.title}
          draftId={openVersion?.id ?? null}
          versions={liveVersions}
          people={ctx.people}
          userId={userId}
          myName={ctx.myName}
          onClose={() => setAsking(false)}
          onSent={() => ping('essay_review_requests')}
        />
      )}

      {renaming && (
        <Dialog
          title="Rename version"
          onClose={() => setRenaming(null)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setRenaming(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={saveRename}>
                Save
              </button>
            </>
          }
        >
          <label className="field">
            <span className="field-label">Name this vision</span>
            <input
              className="input"
              value={renameText}
              autoFocus
              placeholder={`Version ${renaming.draft_number}`}
              maxLength={60}
              onChange={(e) => setRenameText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void saveRename()
              }}
            />
          </label>
          <p className="u-xs u-faint">Leave blank to fall back to “Version {renaming.draft_number}”.</p>
        </Dialog>
      )}

      {confirmDeleteVersion && (
        <ConfirmDialog
          title={`Delete ${versionLabel(confirmDeleteVersion)}?`}
          message="This version, its writing, and all feedback made on it will be permanently removed. Other versions of the essay are untouched."
          confirmLabel="Delete version"
          onConfirm={() => removeVersion(confirmDeleteVersion)}
          onClose={() => setConfirmDeleteVersion(null)}
        />
      )}

      {previewDraft && (
        <Dialog
          title={
            <span>
              {versionLabel(previewDraft)}{' '}
              <span className="u-faint u-sm">
                · {DRAFT_STATUS_LABELS[previewDraft.status]} ·{' '}
                {previewDraft.frozen_at ? fmtAgo(previewDraft.frozen_at) : ''}
              </span>
            </span>
          }
          onClose={() => setPreviewDraft(null)}
          wide
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setPreviewDraft(null)}>
                Close
              </button>
              {editable && (
                <button className="btn btn-primary" onClick={() => forkArchived(previewDraft)}>
                  <GitFork /> Restore as a new version
                </button>
              )}
            </>
          }
        >
          <p className="u-xs u-faint">
            {wordCount(previewDraft.content)} words · an archived draft. Restore it as a new version
            to keep working from here.
          </p>
          <div
            className="draft-render"
            // The manuscript schema only permits p/br/strong/em/u, so this is safe
            // today — but sanitize unconditionally so a future editor extension
            // (a Link or Image mark) can't silently turn this into an XSS sink.
            dangerouslySetInnerHTML={{
              __html: DOMPurify.sanitize(
                previewDraft.content_rich
                  ? generateHTML(previewDraft.content_rich as Record<string, unknown>, BASE_EXTENSIONS)
                  : previewDraft.content
                      .split('\n')
                      .map((l) => `<p>${l.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`)
                      .join(''),
                { ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'u'], ALLOWED_ATTR: [] },
              ),
            }}
          />
        </Dialog>
      )}

      {compareOpen && compareB && (
        <Dialog
          title="Compare versions"
          onClose={() => setCompareOpen(false)}
          wide
          footer={
            <button className="btn btn-ghost" onClick={() => setCompareOpen(false)}>
              Close
            </button>
          }
        >
          <p className="u-xs u-faint">
            {describeCompareOption(compareA, drafts, versions)} →{' '}
            {describeCompareOption(compareB, drafts, versions)}
          </p>
          <div className="version-diff">
            <WordDiff
              a={resolveCompareText(compareA, plainText, drafts, versions)}
              b={resolveCompareText(compareB, plainText, drafts, versions)}
            />
          </div>
        </Dialog>
      )}
    </div>
  )
}

function resolveCompareText(
  key: string,
  currentText: string,
  drafts: EssayDraft[],
  versions: EssayVersion[],
): string {
  if (key === 'current') return currentText
  if (key.startsWith('draft:')) return drafts.find((d) => d.id === key.slice(6))?.content ?? ''
  if (key.startsWith('version:')) return versions.find((v) => v.id === key.slice(8))?.content ?? ''
  return ''
}

function describeCompareOption(key: string, drafts: EssayDraft[], versions: EssayVersion[]): string {
  if (key === 'current') return 'Open version'
  if (key.startsWith('draft:')) {
    const d = drafts.find((x) => x.id === key.slice(6))
    return d ? versionLabel(d) : 'Version'
  }
  const v = versions.find((x) => x.id === key.slice(8))
  return v ? (v.label ?? 'Autosave') : 'Snapshot'
}
