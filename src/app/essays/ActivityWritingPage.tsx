import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, MessageCircle, PenLine, SquarePen, Stamp } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useWorkspace, useTableVersion } from '../../lib/workspace-context'
import { DRAFT_STATUS_LABELS, ESSAY_STATUS_LABELS } from '../../lib/essays'
import {
  ACTIVITY_CHAR_LIMITS,
  ACTIVITY_SECTIONS,
  ensureActivityEssays,
  sectionLabel,
} from '../../lib/profile'
import { cls } from '../../lib/utils'
import { Spinner, useToast } from '../../components/ui'
import type { ActivityEntry, Comment, Essay, EssayDraft, EssayReview } from '../../lib/types'

export default function ActivityWritingPage() {
  const { entryId } = useParams<{ entryId: string }>()
  const { wsId, canEdit } = useWorkspace()
  const toast = useToast()
  /* The DRAFT is an essay; the ENTRY it feeds is profile-module. Writing back
     to `activities_entries` is gated by `can_edit(workspace_id, 'profile')` in
     RLS, so the affordance has to ask about profile — `editable` below is essay
     access and only coincides today because both happen to be owner-only. A
     per-member override granting essays=edit would otherwise show a parent a
     button the database refuses. */
  const canWriteEntry = canEdit('profile')
  const version = useTableVersion('essays', 'activities_entries', 'comments', 'essay_reviews', 'essay_drafts')
  const editable = canEdit('essays')
  const [entry, setEntry] = useState<ActivityEntry | null>(null)
  const [essays, setEssays] = useState<Essay[]>([])
  const [comments, setComments] = useState<Comment[]>([])
  const [reviews, setReviews] = useState<EssayReview[]>([])
  const [drafts, setDrafts] = useState<Map<string, EssayDraft>>(new Map())
  const [loaded, setLoaded] = useState(false)
  const [missing, setMissing] = useState(false)

  const load = useCallback(async () => {
    if (!wsId || !entryId) return
    const { data: ent } = await supabase
      .from('activities_entries')
      .select('*')
      .eq('id', entryId)
      .maybeSingle()
    if (!ent) {
      setMissing(true)
      setLoaded(true)
      return
    }
    const entryRow = ent as ActivityEntry
    setEntry(entryRow)

    // Create the two drafting essays on first visit (best-effort; a viewer just
    // sees whatever already exists).
    let list = editable
      ? await ensureActivityEssays({ wsId, entry: entryRow })
      : (((await supabase.from('essays').select('*').eq('activity_entry_id', entryId)).data as Essay[]) ?? [])
    list = list.slice().sort(
      (a, b) => ACTIVITY_SECTIONS.indexOf(a.activity_section ?? 'position') - ACTIVITY_SECTIONS.indexOf(b.activity_section ?? 'position'),
    )
    setEssays(list)

    const ids = list.map((e) => e.id)
    if (ids.length > 0) {
      const [cm, rv, dr] = await Promise.all([
        supabase
          .from('comments')
          .select('id, entity_id, status, author_id, visibility')
          .eq('entity_type', 'essay')
          .in('entity_id', ids),
        supabase.from('essay_reviews').select('*').in('essay_id', ids),
        supabase.from('essay_drafts').select('*').in('essay_id', ids),
      ])
      setComments((cm.data as Comment[]) ?? [])
      setReviews((rv.data as EssayReview[]) ?? [])
      // Keyed by draft id — resolve each essay's active version below.
      setDrafts(new Map(((dr.data as EssayDraft[]) ?? []).map((d) => [d.id, d])))
    }
    setLoaded(true)
  }, [wsId, entryId, editable])

  useEffect(() => {
    load()
  }, [load, version])

  const bySection = useMemo(() => {
    const m = new Map<string, Essay>()
    for (const e of essays) if (e.activity_section) m.set(e.activity_section, e)
    return m
  }, [essays])

  if (!loaded) {
    return (
      <div className="page">
        <Spinner />
      </div>
    )
  }

  async function useDraft(section: 'position' | 'description', text: string) {
    if (!entryId) return
    const field = section === 'position' ? 'title' : 'description'
    const { data, error } = await supabase
      .from('activities_entries')
      .update({ [field]: text })
      .eq('id', entryId)
      .select('id')
    // An RLS-refused UPDATE comes back with no error and zero rows — check the
    // count, not just `error` (the SchoolsPage lesson).
    if (error || (data ?? []).length === 0) {
      toast('Could not update the entry — check your access')
      return
    }
    toast('Profile entry updated from this draft')
    load()
  }

  if (missing || !entry) {
    return (
      <div className="page">
        <p className="u-muted">This activity no longer exists.</p>
        <Link className="btn btn-secondary" to="/app/essays" style={{ marginTop: 12 }}>
          <ArrowLeft /> Back to writing
        </Link>
      </div>
    )
  }

  function Box({ section }: { section: 'position' | 'description' }) {
    const essay = bySection.get(section)
    const label = sectionLabel(entry!.kind, section)
    if (!essay) {
      return (
        <div className="aw-box card card-pad">
          <div className="aw-box-head">
            <strong>{label}</strong>
          </div>
          <p className="u-sm u-muted">
            {editable ? 'Setting up this drafting space…' : 'Nothing drafted yet.'}
          </p>
        </div>
      )
    }
    const draft = essay.active_draft_id ? drafts.get(essay.active_draft_id) : undefined
    const ids = essay.id
    const open = comments.filter((c) => c.entity_id === ids && c.status === 'open').length
    const revs = reviews.filter((r) => r.essay_id === ids).length
    const limit = ACTIVITY_CHAR_LIMITS[section]
    const chars = essay.content.trim().length
    const preview = essay.content.trim()
    /* THE TWO COPIES DIVERGE SILENTLY. The draft lives on the essay; the value
       that actually goes on the application lives on `activities_entries`, and
       nothing ever moved one to the other — so a student could polish a
       description here and submit the old one from Profile, with no indication
       which was real. Quad does not overwrite the entry behind them (this is
       drafting, and versions exist precisely because a draft is not a
       decision); it says the two differ, and offers one button. */
    const live = section === 'position' ? entry!.title : entry!.description
    const diverged = preview.length > 0 && preview !== (live ?? '').trim()
    return (
      <Link to={`/app/essays/${essay.id}`} className="aw-box card card-hover">
        <div className="aw-box-head">
          <strong>{label}</strong>
          <span className={`chip st-chip st-${essay.status}`}>
            {draft ? DRAFT_STATUS_LABELS[draft.status] : ESSAY_STATUS_LABELS[essay.status]}
          </span>
        </div>
        {preview ? (
          <p className="aw-box-preview">{preview}</p>
        ) : (
          <p className="u-sm u-faint" style={{ flex: 1 }}>
            {editable ? 'Nothing here yet — open to start drafting.' : 'Nothing drafted yet.'}
          </p>
        )}
        <div className="aw-box-foot">
          {/* Common App counts CHARACTERS in these boxes — see charLimitFor(). */}
          <span className={cls('u-xs u-tabular', chars > limit ? 'req-overdue' : 'u-muted')}>
            {chars} / {limit} characters
          </span>
          {open > 0 && (
            <span className="u-xs u-muted u-row" style={{ gap: 4 }}>
              <MessageCircle style={{ width: 12, height: 12 }} /> {open}
            </span>
          )}
          {revs > 0 && (
            <span className="u-xs u-row" style={{ gap: 4, color: 'var(--moss-deep)' }}>
              <Stamp style={{ width: 12, height: 12 }} /> {revs}
            </span>
          )}
          <span className={cls('u-xs u-row', 'aw-open')} style={{ gap: 4, marginLeft: 'auto' }}>
            <SquarePen style={{ width: 12, height: 12 }} /> Open editor
          </span>
        </div>
        {diverged && (
          <div className="aw-box-sync">
            <span className="u-xs">
              This draft differs from what’s on the Profile entry — the Profile version is
              what goes on the application.
            </span>
            {canWriteEntry && (
              <button
                className="linkish u-xs"
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  useDraft(section, preview)
                }}
              >
                Use this draft on the entry
              </button>
            )}
          </div>
        )}
      </Link>
    )
  }

  return (
    <div className="psheet page rise-in">
      <div className="ph">
        <div>
          <Link to="/app/essays" className="crumb">
            <ArrowLeft /> Writing
          </Link>
          <h1 className="page-title" style={{ marginTop: 6 }}>
            {entry.title || (entry.kind === 'honor' ? 'Honor' : 'Activity')}
          </h1>
          <p className="ph-sub">
            <PenLine className="inline-icon" style={{ width: 14, height: 14, verticalAlign: '-2px' }} /> Draft the{' '}
            {entry.kind === 'honor' ? 'recognition' : 'position'} and description with your reviewers
            — same inline comments, suggestions, drafts, and sign-offs as any essay.{' '}
            <Link to="/app/profile">Back to the Profile entry →</Link>
          </p>
        </div>
      </div>

      <div className="aw-boxes">
        <Box section="position" />
        <Box section="description" />
      </div>
    </div>
  )
}
