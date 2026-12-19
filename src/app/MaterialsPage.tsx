import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  ChevronRight,
  Download,
  FileText,
  FolderOpen,
  Link2,
  Mail,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  UserRoundCheck,
} from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useWorkspace, useTableVersion } from '../lib/workspace-context'
import { logActivity } from '../lib/activity'
import { cls, fmtAgo, safeExternalUrl } from '../lib/utils'
import { ConfirmDialog, Dialog, EmptyState, useToast } from '../components/ui'
import {
  BRAG_CATEGORY_LABELS,
  BUILTIN_BRAG_TEMPLATES,
  bragProgress,
  newFieldId,
  type BuiltinBragTemplate,
} from '../lib/bragsheets'
import { DOCUMENT_ROW_NAMES, RECOMMENDER_ROW_NAMES } from './row-actions-copy'
import { BRAG_CONTROL_NAMES, RECOMMENDER_UC_NO_LETTERS } from './materials-copy'
import { isUCSchool, ucSchools } from '../lib/uc'
import { recSubmittedSummary } from '../lib/activity-actor'
import type {
  BragField,
  BragSheet,
  BragTemplate,
  DocumentRow,
  ListSchool,
  Recommender,
} from '../lib/types'

/* File types the document vault accepts (transcripts, essays, aid docs, images).
   Scriptable/executable types are intentionally excluded — notably .svg and
   .html, which can carry script. Keep VAULT_ACCEPT in sync for the picker UX. */
const VAULT_ALLOWED_EXT = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'rtf', 'csv',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'pages', 'numbers', 'key',
])
const VAULT_ACCEPT =
  '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.rtf,.csv,.png,.jpg,.jpeg,.gif,.webp,.heic,.heif,.pages,.numbers,.key'

const REC_STEPS: Array<Recommender['status']> = ['planned', 'asked', 'agreed', 'submitted']
const REC_LABELS: Record<Recommender['status'], string> = {
  planned: 'Planned',
  asked: 'Asked',
  agreed: 'Agreed',
  submitted: 'Submitted',
}

function RecommenderDialog({
  rec,
  schools,
  onClose,
}: {
  rec: Recommender | null
  schools: ListSchool[]
  onClose: () => void
}) {
  const { wsId } = useWorkspace()
  const toast = useToast()
  const [name, setName] = useState(rec?.name ?? '')
  const [relationship, setRelationship] = useState(rec?.relationship ?? '')
  const [email, setEmail] = useState(rec?.email ?? '')
  const [notes, setNotes] = useState(rec?.notes ?? '')
  const [schoolIds, setSchoolIds] = useState<string[]>(rec?.school_ids ?? [])
  /* UC takes no letters (uc-facts.ts), so UC campuses get no chip, except one
     this recommender was already saved with: it stays, pressed, so the student
     can untick it and nothing is dropped behind their back (#102). */
  const [savedIds] = useState(() => new Set(rec?.school_ids ?? []))
  const chipSchools = schools.filter((s) => !isUCSchool(s) || savedIds.has(s.id))
  const hasUC = ucSchools(schools).length > 0

  async function save() {
    if (!wsId || !name.trim()) return
    const fields = {
      name: name.trim(),
      relationship,
      email: email || null,
      notes,
      school_ids: schoolIds,
    }
    const res = rec
      ? await supabase.from('recommenders').update(fields).eq('id', rec.id)
      : await supabase.from('recommenders').insert({ workspace_id: wsId, ...fields })
    if (res.error) toast('Could not save')
    else onClose()
  }

  return (
    <Dialog
      title={rec ? 'Edit recommender' : 'Add recommender'}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={!name.trim()}>
            Save
          </button>
        </>
      }
    >
      <div className="u-row" style={{ gap: 12 }}>
        <label className="field" style={{ flex: 1 }}>
          <span className="field-label">Name</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ms. Chen" autoFocus />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span className="field-label">Relationship</span>
          <input className="input" value={relationship} onChange={(e) => setRelationship(e.target.value)} placeholder="AP English teacher" />
        </label>
      </div>
      <label className="field">
        <span className="field-label">Email (optional)</span>
        <input className="input" type="email" value={email ?? ''} onChange={(e) => setEmail(e.target.value)} />
      </label>
      {schools.length > 0 && (
        <div className="field">
          <span className="field-label">Writing for</span>
          {chipSchools.length > 0 && (
            <div className="u-row" style={{ flexWrap: 'wrap', gap: 6 }}>
              {chipSchools.map((s) => {
                const on = schoolIds.includes(s.id)
                return (
                  <button
                    key={s.id}
                    type="button"
                    className={cls('chip', on ? 'chip-safety' : 'chip-outline')}
                    aria-pressed={on}
                    onClick={() =>
                      setSchoolIds((ids) => (on ? ids.filter((i) => i !== s.id) : [...ids, s.id]))
                    }
                  >
                    {s.name}
                  </button>
                )
              })}
            </div>
          )}
          {hasUC && <span className="field-hint">{RECOMMENDER_UC_NO_LETTERS}</span>}
        </div>
      )}
      <label className="field">
        <span className="field-label">Notes</span>
        <textarea className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Asked after class on 10/2; brag sheet shared…" />
      </label>
    </Dialog>
  )
}

/** The counselor/owner-facing builder for a custom brag-sheet format. */
function BragTemplateDialog({
  template,
  onClose,
}: {
  template: BragTemplate | null
  onClose: () => void
}) {
  const { wsId, session } = useWorkspace()
  const toast = useToast()
  const [name, setName] = useState(template?.name ?? '')
  const [target, setTarget] = useState(template?.target ?? '')
  const [description, setDescription] = useState(template?.description ?? '')
  const [fields, setFields] = useState<BragField[]>(
    template?.fields?.length ? template.fields : [{ id: newFieldId(), label: '', type: 'long' }],
  )
  const [saving, setSaving] = useState(false)

  function setField(i: number, p: Partial<BragField>) {
    setFields((fs) => fs.map((f, idx) => (idx === i ? { ...f, ...p } : f)))
  }

  const cleanFields = fields
    .map((f) => ({ id: f.id, label: f.label.trim(), help: f.help?.trim() || undefined, type: f.type }))
    .filter((f) => f.label)
  const valid = !!name.trim() && cleanFields.length > 0

  async function save() {
    if (!wsId || !session || !valid) return
    setSaving(true)
    const payload = {
      name: name.trim(),
      target: target.trim(),
      description: description.trim(),
      fields: cleanFields,
    }
    const res = template
      ? await supabase.from('brag_sheet_templates').update(payload).eq('id', template.id)
      : await supabase
          .from('brag_sheet_templates')
          .insert({ workspace_id: wsId, created_by: session.user.id, ...payload })
    setSaving(false)
    if (res.error) toast('Could not save the format')
    else {
      toast(template ? 'Format updated' : 'Format created')
      onClose()
    }
  }

  return (
    <Dialog
      title={template ? 'Edit brag-sheet format' : 'Create a brag-sheet format'}
      wide
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={!valid || saving}>
            {saving ? 'Saving…' : 'Save format'}
          </button>
        </>
      }
    >
      <div className="u-row" style={{ gap: 12 }}>
        <label className="field" style={{ flex: 2 }}>
          <span className="field-label">Format name</span>
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Our school's brag sheet"
            autoFocus
          />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span className="field-label">Who it's for</span>
          <input
            className="input"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder="Any teacher"
          />
        </label>
      </div>
      <label className="field">
        <span className="field-label">Description (optional)</span>
        <input
          className="input"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="A line telling students when to reach for this one"
        />
      </label>

      <div className="field">
        <span className="field-label">Questions</span>
        <div className="u-stack" style={{ gap: 10 }}>
          {fields.map((f, i) => (
            <div className="brag-q-row" key={f.id}>
              <span className="brag-q-num">{i + 1}</span>
              <div className="u-stack" style={{ gap: 6, flex: 1, minWidth: 0 }}>
                <input
                  className="input"
                  value={f.label}
                  placeholder="Question…"
                  onChange={(e) => setField(i, { label: e.target.value })}
                />
                <div className="u-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <input
                    className="input"
                    style={{ flex: 1, minWidth: 150 }}
                    value={f.help ?? ''}
                    placeholder="Hint (optional)"
                    onChange={(e) => setField(i, { help: e.target.value })}
                  />
                  <select
                    className="select"
                    value={f.type}
                    onChange={(e) => setField(i, { type: e.target.value as BragField['type'] })}
                  >
                    <option value="long">Long answer</option>
                    <option value="short">Short answer</option>
                    <option value="list">List</option>
                  </select>
                  <button
                    className="btn-icon"
                    aria-label="Remove question"
                    disabled={fields.length === 1}
                    onClick={() => setFields((fs) => fs.filter((_, idx) => idx !== i))}
                  >
                    <Trash2 />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
        <button
          className="btn btn-ghost btn-sm"
          style={{ marginTop: 10, alignSelf: 'flex-start' }}
          onClick={() => setFields((fs) => [...fs, { id: newFieldId(), label: '', type: 'long' }])}
        >
          <Plus /> Add question
        </button>
      </div>
    </Dialog>
  )
}

function BragTemplateCard({
  name,
  target,
  description,
  badge,
  custom,
  onStart,
  onEdit,
  onDelete,
}: {
  name: string
  target: string
  description: string
  badge: string
  custom?: boolean
  onStart?: () => void
  onEdit?: () => void
  onDelete?: () => void
}) {
  return (
    <div className="card card-pad brag-template">
      <div className="u-spread" style={{ gap: 8, alignItems: 'flex-start' }}>
        <span className={cls('chip', custom ? 'chip-neutral' : 'chip-outline')}>{badge}</span>
        {(onEdit || onDelete) && (
          <span className="u-row" style={{ gap: 2 }}>
            {onEdit && (
              <button className="btn-icon" aria-label={BRAG_CONTROL_NAMES.editFormat(name)} onClick={onEdit}>
                <Pencil />
              </button>
            )}
            {onDelete && (
              <button className="btn-icon" aria-label={BRAG_CONTROL_NAMES.deleteFormat(name)} onClick={onDelete}>
                <Trash2 />
              </button>
            )}
          </span>
        )}
      </div>
      <strong style={{ display: 'block', marginTop: 8 }}>{name}</strong>
      <div className="u-xs u-muted" style={{ marginTop: 2 }}>
        {target}
      </div>
      {description && (
        <p className="u-sm u-muted" style={{ marginTop: 6, flex: 1 }}>
          {description}
        </p>
      )}
      {onStart && (
        <button
          className="btn btn-primary btn-sm"
          style={{ marginTop: 12, alignSelf: 'flex-start' }}
          aria-label={BRAG_CONTROL_NAMES.start(name)}
          onClick={onStart}
        >
          Start
        </button>
      )}
    </div>
  )
}

export default function MaterialsPage() {
  const { wsId, session, canEdit, canComment, canView, isSupportingAdult } = useWorkspace()
  const toast = useToast()
  const navigate = useNavigate()
  const version = useTableVersion(
    'recommenders',
    'documents',
    'list_schools',
    'brag_sheets',
    'brag_sheet_templates',
  )
  const [recs, setRecs] = useState<Recommender[]>([])
  const [docs, setDocs] = useState<DocumentRow[]>([])
  const [schools, setSchools] = useState<ListSchool[]>([])
  const [bragSheets, setBragSheets] = useState<BragSheet[]>([])
  const [bragTemplates, setBragTemplates] = useState<BragTemplate[]>([])
  const [dialog, setDialog] = useState<{ rec: Recommender | null } | null>(null)
  const [templateDialog, setTemplateDialog] = useState<{ t: BragTemplate | null } | null>(null)
  const [confirm, setConfirm] = useState<
    { kind: 'sheet'; sheet: BragSheet } | { kind: 'template'; template: BragTemplate } | null
  >(null)
  const [linkDialog, setLinkDialog] = useState(false)
  const [linkName, setLinkName] = useState('')
  const [linkUrl, setLinkUrl] = useState('')
  const [uploading, setUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const recEditable = canEdit('planning')
  const docEditable = canEdit('docs')
  const bragFiller = canEdit('planning') // the student fills brag sheets
  const bragAuthor = canComment('planning') // owner/supporter/counselor author formats
  // Mirror the RLS on brag_sheet_templates: a format can only be changed by its
  // author or someone with planning edit. Don't show controls that would fail.
  const canManageTemplate = (t: BragTemplate) =>
    t.created_by === session?.user.id || canEdit('planning')

  const load = useCallback(async () => {
    if (!wsId) return
    const [r, d, s, bs, bt] = await Promise.all([
      supabase.from('recommenders').select('*').eq('workspace_id', wsId).order('created_at'),
      canView('docs')
        ? supabase.from('documents').select('*').eq('workspace_id', wsId).order('created_at', { ascending: false })
        : Promise.resolve({ data: [] }),
      supabase.from('list_schools').select('*').eq('workspace_id', wsId).order('position'),
      supabase
        .from('brag_sheets')
        .select('*')
        .eq('workspace_id', wsId)
        .order('created_at', { ascending: false }),
      supabase
        .from('brag_sheet_templates')
        .select('*')
        .eq('workspace_id', wsId)
        .order('created_at', { ascending: false }),
    ])
    setRecs((r.data as Recommender[]) ?? [])
    setDocs((d.data as DocumentRow[]) ?? [])
    setSchools((s.data as ListSchool[]) ?? [])
    setBragSheets((bs.data as BragSheet[]) ?? [])
    setBragTemplates((bt.data as BragTemplate[]) ?? [])
  }, [wsId, canView])

  async function startBrag(tpl: BuiltinBragTemplate | BragTemplate) {
    if (!wsId || !session) return
    const isBuiltin = 'key' in tpl
    const { data, error } = await supabase
      .from('brag_sheets')
      .insert({
        workspace_id: wsId,
        template_key: isBuiltin ? tpl.key : null,
        template_id: isBuiltin ? null : tpl.id,
        title: tpl.name,
        target: tpl.target,
        fields: tpl.fields,
        answers: {},
        created_by: session.user.id,
      })
      .select('id')
      .single()
    if (error || !data) {
      toast('Could not start the brag sheet')
      return
    }
    navigate(`/app/brag-sheets/${data.id}`)
  }

  async function deleteBragSheet(sheet: BragSheet) {
    await supabase.from('brag_sheets').delete().eq('id', sheet.id)
  }

  async function deleteBragTemplate(t: BragTemplate) {
    await supabase.from('brag_sheet_templates').delete().eq('id', t.id)
  }

  useEffect(() => {
    load()
  }, [load, version])

  async function setRecStatus(rec: Recommender, status: Recommender['status']) {
    await supabase.from('recommenders').update({ status }).eq('id', rec.id)
    if (status === 'submitted' && wsId && session) {
      logActivity({
        workspaceId: wsId,
        actorId: session.user.id,
        verb: 'rec_submitted',
        summary: recSubmittedSummary(rec.name),
        // docs module — so the feed row is hidden from docs-denied roles (LOW-1).
        entityType: 'document',
        entityId: rec.id,
      })
    }
  }

  async function removeRec(rec: Recommender) {
    await supabase.from('recommenders').delete().eq('id', rec.id)
  }

  async function uploadFile(file: File) {
    if (!wsId || !session) return
    // First-line file-type guard: transcripts, essays and aid docs live here —
    // never executables or scriptable files (e.g. .svg, .html). This is a client
    // convenience/UX gate, not a security boundary; server-side MIME enforcement
    // on the bucket is the follow-up. Extension-based (MIME can be empty/spoofed).
    const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : ''
    if (!VAULT_ALLOWED_EXT.has(ext)) {
      toast('That file type can’t be added to the vault')
      return
    }
    setUploading(true)
    const path = `${wsId}/${crypto.randomUUID()}-${file.name}`
    const { error } = await supabase.storage.from('vault').upload(path, file)
    if (error) {
      toast('Upload failed')
      setUploading(false)
      return
    }
    await supabase.from('documents').insert({
      workspace_id: wsId,
      name: file.name,
      storage_path: path,
      uploaded_by: session.user.id,
    })
    logActivity({
      workspaceId: wsId,
      actorId: session.user.id,
      verb: 'doc_added',
      summary: `added ${file.name} to the vault`,
      // docs module — hidden from docs-denied roles in the feed (LOW-1).
      entityType: 'document',
    })
    setUploading(false)
    toast('Uploaded')
  }

  async function openDoc(doc: DocumentRow) {
    if (doc.url) {
      const safe = safeExternalUrl(doc.url)
      if (!safe) {
        toast('That link can’t be opened')
        return
      }
      window.open(safe, '_blank', 'noopener,noreferrer')
      return
    }
    if (doc.storage_path) {
      // `download` forces Content-Disposition: attachment. The bucket's MIME
      // allow-list is otherwise the ONLY thing standing between a mislabelled
      // upload and script running on the Supabase origin — and the app's CSP
      // cannot reach a tab opened on someone else's origin.
      const { data, error } = await supabase.storage
        .from('vault')
        .createSignedUrl(doc.storage_path, 300, { download: doc.name })
      if (error || !data) {
        toast('Could not open the file', 'error')
        return
      }
      window.open(data.signedUrl, '_blank', 'noopener')
    }
  }

  async function removeDoc(doc: DocumentRow) {
    /* Object first, row second, and check the object. The old order deleted the
       row and ignored the storage result, so a failed remove left a file the
       student sees as gone and their parent and counselor can still list and
       download — `vault_read` authorises on the path prefix, not on the
       existence of a `documents` row. A dead link is a recoverable state; an
       invisible live file is not. */
    if (doc.storage_path) {
      const { error } = await supabase.storage.from('vault').remove([doc.storage_path])
      if (error) {
        toast('Could not delete that file — nothing was removed', 'error')
        return
      }
    }
    const { error: rowErr } = await supabase.from('documents').delete().eq('id', doc.id)
    if (rowErr) toast('The file was deleted but its entry remains', 'error')
  }

  async function saveLink() {
    if (!wsId || !session || !linkName.trim() || !linkUrl.trim()) return
    await supabase.from('documents').insert({
      workspace_id: wsId,
      name: linkName.trim(),
      url: linkUrl.trim(),
      uploaded_by: session.user.id,
    })
    setLinkDialog(false)
    setLinkName('')
    setLinkUrl('')
  }

  const schoolName = (id: string) => schools.find((s) => s.id === id)?.name

  return (
    <div className="psheet page rise-in">
      <div className="ph">
        <div>
          <h1 className="page-title">Materials</h1>
          <p className="ph-sub">Recommenders and the document vault — the reusable pieces.</p>
        </div>
      </div>

      <div className="u-spread" style={{ marginBottom: 12 }}>
        <h2 className="section-title rule-head-h" style={{ margin: 0 }}>
          <UserRoundCheck className="inline-icon" style={{ width: 16, height: 16, verticalAlign: '-2px', color: 'var(--moss)' }} /> Recommenders
        </h2>
        {recEditable && (
          <button className="btn btn-secondary btn-sm" onClick={() => setDialog({ rec: null })}>
            <Plus /> Add recommender
          </button>
        )}
      </div>

      {recs.length === 0 ? (
        <EmptyState icon={<Mail />} title="No recommenders tracked">
          Track {isSupportingAdult ? 'who’s been asked' : 'who you’ve asked'}, who agreed,
          and who has submitted — with gentle nudges when a follow-up is due.
        </EmptyState>
      ) : (
        <div className="u-stack" style={{ gap: 10 }}>
          {recs.map((r) => {
            const stepIdx = REC_STEPS.indexOf(r.status)
            return (
              <div className="card card-pad rec-card" key={r.id}>
                <div className="u-spread" style={{ flexWrap: 'wrap', gap: 10 }}>
                  <div>
                    <strong>{r.name}</strong>
                    <span className="u-sm u-muted"> · {r.relationship}</span>
                    {r.email && (
                      <a className="u-xs" style={{ marginLeft: 8 }} href={`mailto:${r.email}`}>
                        {r.email}
                      </a>
                    )}
                  </div>
                  {recEditable && (
                    <span className="u-row" style={{ gap: 2 }}>
                      <button className="btn-icon" aria-label={RECOMMENDER_ROW_NAMES.edit(r.name)} onClick={() => setDialog({ rec: r })}>
                        <Pencil />
                      </button>
                      <button className="btn-icon" aria-label={RECOMMENDER_ROW_NAMES.remove(r.name)} onClick={() => removeRec(r)}>
                        <Trash2 />
                      </button>
                    </span>
                  )}
                </div>
                <div className="rec-steps" role="group" aria-label="Status">
                  {REC_STEPS.map((s, i) => (
                    <button
                      key={s}
                      className={cls('rec-step', i <= stepIdx && 'on', s === r.status && 'current')}
                      disabled={!recEditable}
                      onClick={() => setRecStatus(r, s)}
                    >
                      {REC_LABELS[s]}
                    </button>
                  ))}
                </div>
                {r.school_ids.length > 0 && (
                  <div className="u-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                    {r.school_ids.map(
                      (id) =>
                        schoolName(id) && (
                          <span className="chip chip-neutral" key={id}>
                            {schoolName(id)}
                          </span>
                        ),
                    )}
                  </div>
                )}
                {r.status === 'asked' && (
                  <p className="u-xs" style={{ color: 'var(--gold-deep)' }}>
                    Waiting on a reply — a polite nudge after a week keeps things moving.
                  </p>
                )}
                {r.notes && <p className="u-sm u-muted">{r.notes}</p>}
              </div>
            )
          })}
        </div>
      )}

      {canView('docs') && (
        <>
          <div className="u-spread" style={{ margin: '30px 0 12px' }}>
            <h2 className="section-title rule-head-h" style={{ margin: 0 }}>
              <FolderOpen className="inline-icon" style={{ width: 16, height: 16, verticalAlign: '-2px', color: 'var(--gold-deep)' }} /> Document vault
            </h2>
            {docEditable && (
              <span className="u-row">
                {/* A real button opens the hidden picker, so the control is in the
                    tab order and Enter/Space work (#134). aria-disabled, not
                    disabled, while busy: focus stays put and a second press is a no-op. */}
                <button
                  type="button"
                  className={cls('btn btn-secondary btn-sm', uploading && 'is-busy')}
                  aria-disabled={uploading || undefined}
                  onClick={() => {
                    if (uploading) return
                    fileInputRef.current?.click()
                  }}
                >
                  <Upload /> {uploading ? 'Uploading…' : 'Upload file'}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  hidden
                  tabIndex={-1}
                  accept={VAULT_ACCEPT}
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) uploadFile(f)
                    e.target.value = ''
                  }}
                />
                <button className="btn btn-ghost btn-sm" onClick={() => setLinkDialog(true)}>
                  <Link2 /> Add link
                </button>
              </span>
            )}
          </div>

          {docs.length === 0 ? (
            <EmptyState icon={<FileText />} title="The vault is empty">
              Transcripts, résumé, brag sheet, test reports — stored once, shared with
              exactly who needs them.
            </EmptyState>
          ) : (
            <div className="card table-scroll">
              <table className="table table-hover">
                <thead>
                  <tr>
                    <th>Document</th>
                    <th>Added</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {docs.map((d) => (
                    <tr key={d.id} onClick={() => openDoc(d)}>
                      <td>
                        <span className="u-row" style={{ gap: 8 }}>
                          {d.url ? <Link2 style={{ width: 14, height: 14, color: 'var(--ink-3)' }} /> : <FileText style={{ width: 14, height: 14, color: 'var(--ink-3)' }} />}
                          <strong>{d.name}</strong>
                        </span>
                      </td>
                      <td className="u-sm u-muted">{fmtAgo(d.created_at)}</td>
                      <td style={{ textAlign: 'right' }}>
                        <span className="u-row" style={{ justifyContent: 'flex-end', gap: 2 }}>
                          <button
                            className="btn-icon"
                            aria-label={DOCUMENT_ROW_NAMES.open(d.name)}
                            onClick={(e) => {
                              e.stopPropagation()
                              openDoc(d)
                            }}
                          >
                            <Download />
                          </button>
                          {docEditable && (
                            <button
                              className="btn-icon"
                              aria-label={DOCUMENT_ROW_NAMES.remove(d.name)}
                              onClick={(e) => {
                                e.stopPropagation()
                                removeDoc(d)
                              }}
                            >
                              <Trash2 />
                            </button>
                          )}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      <div className="u-spread" style={{ margin: '30px 0 4px' }}>
        <h2 className="section-title rule-head-h" style={{ margin: 0 }}>
          <Sparkles className="inline-icon" style={{ width: 16, height: 16, verticalAlign: '-2px', color: 'var(--moss)' }} /> Brag sheets
        </h2>
        {bragAuthor && (
          <button className="btn btn-ghost btn-sm" onClick={() => setTemplateDialog({ t: null })}>
            <Plus /> Create a format
          </button>
        )}
      </div>
      <p className="u-sm u-muted" style={{ marginBottom: 14 }}>
        A short reflection your recommender turns into a specific letter. Fill one out, come back to
        it anytime, then submit to save a PDF in your vault.
      </p>

      {bragSheets.length > 0 && (
        <div className="u-stack" style={{ gap: 10, marginBottom: 18 }}>
          {bragSheets.map((bs) => {
            const { answered, total } = bragProgress(bs)
            const done = bs.status === 'submitted'
            const openVerb = done || !bragFiller ? 'View' : 'Continue'
            return (
              <div className="card card-pad" key={bs.id}>
                <div className="u-spread" style={{ gap: 10, flexWrap: 'wrap' }}>
                  <div className="u-row" style={{ gap: 10, minWidth: 0 }}>
                    <FileText
                      style={{ width: 16, height: 16, flexShrink: 0, color: done ? 'var(--moss)' : 'var(--ink-3)' }}
                    />
                    <div style={{ minWidth: 0 }}>
                      <strong>{bs.title}</strong>
                      {bs.recommender && <span className="u-sm u-muted"> · for {bs.recommender}</span>}
                      <div className="u-xs u-muted">
                        {done
                          ? `Submitted ${fmtAgo(bs.submitted_at ?? bs.updated_at)}`
                          : `Draft · ${answered}/${total} answered · edited ${fmtAgo(bs.updated_at)}`}
                      </div>
                    </div>
                  </div>
                  <div className="u-row" style={{ gap: 4 }}>
                    {done && <span className="chip chip-safety">Submitted</span>}
                    <Link
                      className="btn btn-secondary btn-sm"
                      to={`/app/brag-sheets/${bs.id}`}
                      aria-label={BRAG_CONTROL_NAMES.open(openVerb, bs.title, bs.recommender)}
                    >
                      {openVerb} <ChevronRight />
                    </Link>
                    {bragFiller && (
                      <button
                        className="btn-icon"
                        aria-label={BRAG_CONTROL_NAMES.deleteSheet(bs.title, bs.recommender)}
                        onClick={() => setConfirm({ kind: 'sheet', sheet: bs })}
                      >
                        <Trash2 />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {bragFiller ? (
        <>
          <div className="u-sm u-muted" style={{ marginBottom: 8 }}>
            {bragSheets.length > 0 ? 'Start another' : 'Start one'}
          </div>
          <div className="brag-templates">
            {BUILTIN_BRAG_TEMPLATES.map((t) => (
              <BragTemplateCard
                key={t.key}
                name={t.name}
                target={t.target}
                description={t.description}
                badge={BRAG_CATEGORY_LABELS[t.category]}
                onStart={() => startBrag(t)}
              />
            ))}
            {bragTemplates.map((t) => (
              <BragTemplateCard
                key={t.id}
                name={t.name}
                target={t.target || 'Custom format'}
                description={t.description}
                badge="Custom"
                custom
                onStart={() => startBrag(t)}
                onEdit={canManageTemplate(t) ? () => setTemplateDialog({ t }) : undefined}
                onDelete={canManageTemplate(t) ? () => setConfirm({ kind: 'template', template: t }) : undefined}
              />
            ))}
          </div>
        </>
      ) : (
        bragAuthor &&
        bragTemplates.length > 0 && (
          <>
            <div className="u-sm u-muted" style={{ marginBottom: 8 }}>
              Your formats
            </div>
            <div className="brag-templates">
              {bragTemplates.map((t) => (
                <BragTemplateCard
                  key={t.id}
                  name={t.name}
                  target={t.target || 'Custom format'}
                  description={t.description}
                  badge="Custom"
                  custom
                  onEdit={canManageTemplate(t) ? () => setTemplateDialog({ t }) : undefined}
                  onDelete={canManageTemplate(t) ? () => setConfirm({ kind: 'template', template: t }) : undefined}
                />
              ))}
            </div>
          </>
        )
      )}

      {dialog && <RecommenderDialog rec={dialog.rec} schools={schools} onClose={() => setDialog(null)} />}

      {templateDialog && (
        <BragTemplateDialog template={templateDialog.t} onClose={() => setTemplateDialog(null)} />
      )}

      {confirm && (
        <ConfirmDialog
          title={confirm.kind === 'sheet' ? 'Delete this brag sheet?' : 'Delete this format?'}
          message={
            confirm.kind === 'sheet'
              ? 'This removes the brag sheet and its answers. Any PDF already saved in your vault stays.'
              : 'This removes the custom format. Brag sheets already started from it keep their own copy of the questions.'
          }
          confirmLabel="Delete"
          onConfirm={() =>
            confirm.kind === 'sheet'
              ? deleteBragSheet(confirm.sheet)
              : deleteBragTemplate(confirm.template)
          }
          onClose={() => setConfirm(null)}
        />
      )}

      {linkDialog && (
        <Dialog
          title="Add a link"
          onClose={() => setLinkDialog(false)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setLinkDialog(false)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={saveLink} disabled={!linkName.trim() || !linkUrl.trim()}>
                Add
              </button>
            </>
          }
        >
          <label className="field">
            <span className="field-label">Name</span>
            <input className="input" value={linkName} onChange={(e) => setLinkName(e.target.value)} placeholder="Résumé (Google Doc)" autoFocus />
          </label>
          <label className="field">
            <span className="field-label">URL</span>
            <input className="input" type="url" value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="https://…" />
          </label>
        </Dialog>
      )}
    </div>
  )
}
