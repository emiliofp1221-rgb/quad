import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { BookOpen } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useWorkspace } from '../../lib/workspace-context'
import { COMMON_APP_PROMPTS } from '../../lib/essays'
import { ESSAY_KIND_LABELS } from '../../lib/essay-copy'
import { logActivity } from '../../lib/activity'
import { Dialog, useToast } from '../../components/ui'
import type { Essay, ListSchool } from '../../lib/types'

/**
 * The essay's own information — title, prompt, type, word limit, school.
 *
 * ONE dialog for all three modes, because the fields are the same and they
 * drifted apart the moment they weren't: this was create-only until v0.28.1,
 * so a prompt pasted with a typo, a title picked before the school had a name,
 * or a word limit read off the wrong page was permanent for the life of the
 * essay. Passing `essay` puts it in edit mode.
 *
 * NOT for activity/honor drafts (`activity_entry_id` set): their title, prompt
 * and limit are derived from the entry by `ensureActivityEssays()`, so editing
 * them here would be overwritten and would lie about the Common App's real
 * character budget. Call sites gate on that.
 */
export function EssayInfoDialog({
  essay,
  copyFrom,
  defaultKind,
  defaultTitle,
  defaultSchoolId,
  onSaved,
  onClose,
}: {
  /** Edit this essay's info in place. Omit to create a new one. */
  essay?: Essay
  copyFrom?: Essay
  defaultKind?: Essay['kind']
  /** Prefill Title on a new, blank essay (never derived from defaultKind, #168). */
  defaultTitle?: string
  /** Pre-select a school (e.g. opened from that school's page). */
  defaultSchoolId?: string
  /** Edit mode only — hands back the saved row so the caller can update. */
  onSaved?: (essay: Essay) => void
  onClose: () => void
}) {
  const { wsId, session } = useWorkspace()
  const toast = useToast()
  const navigate = useNavigate()
  const src = essay ?? copyFrom
  // Only a new, blank essay takes the caller's default; edit and Adapt keep theirs.
  const seeded = !essay && !copyFrom && !!defaultTitle
  const [title, setTitle] = useState(
    essay ? essay.title : copyFrom ? `${copyFrom.title} (adapted)` : seeded ? defaultTitle! : '',
  )
  const titleRef = useRef<HTMLInputElement>(null)
  // A prefilled Title opens fully selected, so the first keystroke replaces it
  // and Tab or Create keeps it (#168). autoFocus alone leaves the caret at the end.
  useEffect(() => {
    if (seeded) titleRef.current?.select()
    // Mount only: a Type change or a re-render never re-selects or rewrites Title.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [kind, setKind] = useState<Essay['kind']>(src?.kind ?? defaultKind ?? 'supplement')
  const [prompt, setPrompt] = useState(src?.prompt ?? '')
  const [wordLimit, setWordLimit] = useState<string>(src?.word_limit?.toString() ?? '')
  const [schoolId, setSchoolId] = useState(essay?.list_school_id ?? defaultSchoolId ?? '')
  const [schools, setSchools] = useState<ListSchool[]>([])
  const [showPrompts, setShowPrompts] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!wsId) return
    supabase
      .from('list_schools')
      .select('*')
      .eq('workspace_id', wsId)
      .order('position')
      .then(({ data }) => setSchools((data as ListSchool[]) ?? []))
  }, [wsId])

  const fields = () => ({
    title: title.trim(),
    kind,
    prompt,
    word_limit: wordLimit ? Number(wordLimit) : null,
    list_school_id: schoolId || null,
  })

  async function update() {
    if (!essay || !wsId || !session) return
    setSaving(true)
    // .select() and check the row: an RLS-refused UPDATE is filtered to zero
    // rows and comes back `error: null`, so `if (error)` alone reports success.
    const { data, error } = await supabase
      .from('essays')
      .update(fields())
      .eq('id', essay.id)
      .select()
      .maybeSingle()
    setSaving(false)
    if (error || !data) {
      toast('Could not save the essay')
      return
    }
    const next = data as Essay
    // Only a rename is worth the feed — a corrected word limit is housekeeping.
    if (next.title !== essay.title) {
      logActivity({
        workspaceId: wsId,
        actorId: session.user.id,
        verb: 'essay_renamed',
        entityType: 'essay',
        entityId: essay.id,
        summary: `renamed “${essay.title}” to “${next.title}”`,
      })
    }
    onSaved?.(next)
    onClose()
  }

  async function create() {
    if (!wsId || !session) return
    setSaving(true)
    const { data, error } = await supabase
      .from('essays')
      .insert({
        workspace_id: wsId,
        ...fields(),
        content: copyFrom?.content ?? '',
        status: copyFrom ? 'drafting' : 'not_started',
      })
      .select()
      .single()
    setSaving(false)
    if (error || !data) {
      toast('Could not create the essay')
      return
    }
    logActivity({
      workspaceId: wsId,
      actorId: session.user.id,
      verb: 'essay_added',
      entityType: 'essay',
      entityId: data.id,
      summary: copyFrom
        ? `adapted “${copyFrom.title}” into “${title.trim()}”`
        : `added the essay “${title.trim()}”`,
    })
    navigate(`/app/essays/${data.id}`)
  }

  return (
    <Dialog
      title={essay ? 'Essay info' : copyFrom ? 'Adapt essay' : 'New essay'}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={essay ? update : create}
            disabled={!title.trim() || saving}
          >
            {essay ? 'Save' : copyFrom ? 'Create copy' : 'Create'}
          </button>
        </>
      }
    >
      {copyFrom && !essay && (
        <p className="u-muted" style={{ marginTop: -6 }}>
          Starts with the full text of “{copyFrom.title}” so it can be tailored for another
          school.
        </p>
      )}
      <label className="field">
        <span className="field-label">Title</span>
        <input
          className="input"
          value={title}
          ref={titleRef}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Common App personal statement, Why Cornell?…"
          autoFocus
        />
      </label>
      <div className="u-row" style={{ gap: 12, alignItems: 'stretch', flexWrap: 'wrap' }}>
        <label className="field" style={{ flex: 1, minWidth: 130 }}>
          <span className="field-label">Type</span>
          <select className="select" value={kind} onChange={(e) => setKind(e.target.value as Essay['kind'])}>
            {(Object.keys(ESSAY_KIND_LABELS) as (keyof typeof ESSAY_KIND_LABELS)[]).map((k) => (
              <option key={k} value={k}>
                {ESSAY_KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
        <label className="field" style={{ flex: 1, minWidth: 130 }}>
          <span className="field-label">School</span>
          <select className="select" value={schoolId} onChange={(e) => setSchoolId(e.target.value)}>
            <option value="">Shared / none</option>
            {schools.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field" style={{ width: 120 }}>
          <span className="field-label">Word limit</span>
          <input
            className="input"
            type="number"
            min={10}
            value={wordLimit}
            onChange={(e) => setWordLimit(e.target.value)}
            placeholder="650"
          />
        </label>
      </div>
      <label className="field">
        <span className="field-label u-spread">
          Prompt
          {kind === 'personal' && (
            <button
              type="button"
              className="u-xs"
              style={{ color: 'var(--moss)', fontWeight: 650 }}
              aria-label="Browse Common App prompts"
              onClick={() => setShowPrompts((s) => !s)}
            >
              <BookOpen className="inline-icon" style={{ width: 12, height: 12, verticalAlign: '-2px' }} /> Common App
              prompts
            </button>
          )}
        </span>
        {showPrompts && (
          <div className="prompt-library">
            {COMMON_APP_PROMPTS.map((p, i) => (
              <button
                key={i}
                type="button"
                className="prompt-option"
                onClick={() => {
                  setPrompt(p)
                  setWordLimit('650')
                  setShowPrompts(false)
                }}
              >
                <strong>{i + 1}.</strong> {p}
              </button>
            ))}
          </div>
        )}
        <textarea
          className="textarea"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Paste the prompt exactly as the school words it…"
        />
      </label>
    </Dialog>
  )
}

export default EssayInfoDialog
