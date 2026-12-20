import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, CheckCircle2, Download, Send, Sparkles } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useWorkspace } from '../lib/workspace-context'
import { logActivity } from '../lib/activity'
import { debounce } from '../lib/utils'
import { EmptyState, Spinner, useToast } from '../components/ui'
import { bragProgress, generateBragSheetPdf } from '../lib/bragsheets'
import type { BragSheet } from '../lib/types'
import { BRAG_SUBMITTED_BANNER, bragBannerEnding } from './materials-copy'

function slugify(s: string): string {
  return (
    s
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase() || 'brag-sheet'
  )
}

export default function BragSheetPage() {
  const { id } = useParams<{ id: string }>()
  const { wsId, session, members, ownerName, canEdit, canView } = useWorkspace()
  const toast = useToast()
  const [sheet, setSheet] = useState<BragSheet | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [savedAt, setSavedAt] = useState<number>(0)

  const studentName = useMemo(() => {
    const owner = members.find((m) => m.role === 'owner')
    return owner?.profile?.name?.trim() || ownerName || ''
  }, [members, ownerName])

  const load = useCallback(async () => {
    if (!id) return
    const { data } = await supabase.from('brag_sheets').select('*').eq('id', id).maybeSingle()
    setSheet((data as BragSheet) ?? null)
    setLoading(false)
  }, [id])

  useEffect(() => {
    load()
  }, [load])

  // Debounced autosave. A ref holds the latest patch so a submit can flush it.
  const persist = useMemo(
    () =>
      debounce((sheetId: string, patch: Partial<BragSheet>) => {
        supabase
          .from('brag_sheets')
          .update(patch)
          .eq('id', sheetId)
          .then(({ error }) => {
            if (error) toast('Could not save — check your connection')
            else setSavedAt(Date.now())
          })
      }, 600),
    [toast],
  )
  const pending = useRef<Partial<BragSheet>>({})

  const editable = !!sheet && sheet.status === 'draft' && canEdit('planning')

  function patch(fields: Partial<BragSheet>) {
    if (!sheet) return
    const next = { ...sheet, ...fields }
    setSheet(next)
    pending.current = { ...pending.current, ...fields }
    persist(sheet.id, pending.current)
  }

  function setAnswer(fieldId: string, value: string) {
    if (!sheet) return
    patch({ answers: { ...sheet.answers, [fieldId]: value } })
  }

  async function flush() {
    if (!sheet || Object.keys(pending.current).length === 0) return
    persist.cancel()
    await supabase.from('brag_sheets').update(pending.current).eq('id', sheet.id)
    pending.current = {}
  }

  function downloadBlob(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = name
    document.body.appendChild(a)
    a.click()
    a.remove()
    // Revoke after the download has a chance to start — revoking synchronously
    // can cancel it in some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  async function download() {
    if (!sheet) return
    setBusy(true)
    try {
      const blob = await generateBragSheetPdf(sheet, studentName)
      downloadBlob(blob, `${slugify(sheet.title)}.pdf`)
    } catch {
      toast('Could not build the PDF')
    } finally {
      setBusy(false)
    }
  }

  async function submit() {
    if (!sheet || !wsId || !session) return
    setBusy(true)
    try {
      await flush()
      const blob = await generateBragSheetPdf(sheet, studentName)
      const path = `${wsId}/${crypto.randomUUID()}-${slugify(sheet.title)}.pdf`
      const up = await supabase.storage
        .from('vault')
        .upload(path, blob, { contentType: 'application/pdf' })
      if (up.error) throw up.error
      const { data: docRow, error: docErr } = await supabase
        .from('documents')
        .insert({
          workspace_id: wsId,
          name: `${sheet.title} (brag sheet)`,
          storage_path: path,
          uploaded_by: session.user.id,
        })
        .select('id')
        .single()
      if (docErr) {
        // Don't leave the uploaded PDF orphaned in the bucket.
        await supabase.storage.from('vault').remove([path])
        throw docErr
      }

      const submittedAt = new Date().toISOString()
      const { error: updErr } = await supabase
        .from('brag_sheets')
        .update({ status: 'submitted', submitted_at: submittedAt, document_id: docRow.id })
        .eq('id', sheet.id)
      if (updErr) throw updErr

      /* Drop the previous export so the vault keeps one PDF per sheet.
         This used to skip the object removal entirely when the `documents`
         lookup came back null — leaving the earlier brag sheet, a student's
         own written answers about themselves, live in the bucket with no row
         pointing at it and nothing in the UI able to show or remove it. The
         row is only an index; `vault_read` authorises on the path prefix, so
         an unindexed object is still readable by everyone with docs=view. */
      const oldDocId = sheet.document_id
      if (oldDocId) {
        const { data: old } = await supabase
          .from('documents')
          .select('storage_path')
          .eq('id', oldDocId)
          .maybeSingle()
        if (old?.storage_path) {
          const { error: rmErr } = await supabase.storage.from('vault').remove([old.storage_path])
          if (rmErr) toast('The previous export could not be removed from your files', 'error')
        }
        await supabase.from('documents').delete().eq('id', oldDocId)
      }

      setSheet({ ...sheet, status: 'submitted', submitted_at: submittedAt, document_id: docRow.id })
      logActivity({
        workspaceId: wsId,
        actorId: session.user.id,
        verb: 'brag_submitted',
        entityType: 'brag_sheet',
        entityId: sheet.id,
        summary: `completed the “${sheet.title}” brag sheet`,
      })
      toast('Submitted — saved to your document vault as a PDF.')
    } catch {
      toast('Could not submit — please try again.')
    } finally {
      setBusy(false)
    }
  }

  async function reopen() {
    if (!sheet) return
    await supabase.from('brag_sheets').update({ status: 'draft' }).eq('id', sheet.id)
    setSheet({ ...sheet, status: 'draft' })
  }

  if (loading) {
    return (
      <div className="psheet page rise-in">
        <Spinner label="Opening your brag sheet…" />
      </div>
    )
  }

  if (!sheet) {
    return (
      <div className="psheet page rise-in">
        <EmptyState icon={<Sparkles />} title="Brag sheet not found">
          It may have been removed. <Link to="/app/materials">Back to Materials</Link>.
        </EmptyState>
      </div>
    )
  }

  const { answered, total } = bragProgress(sheet)
  const submitted = sheet.status === 'submitted'

  return (
    <div className="page rise-in brag-page">
      <Link to="/app/materials" className="crumb">
        <ArrowLeft /> Materials
      </Link>

      <div className="ph">
        <div>
          <h1 className="page-title">{sheet.title}</h1>
          <p className="ph-sub">
            {sheet.target || 'Brag sheet'} · a reflection your recommender can turn into a
            specific, vivid letter.
          </p>
        </div>
      </div>

      {submitted && (
        <div className="brag-done-banner">
          <CheckCircle2 />
          <div style={{ flex: 1 }}>
            <strong>Submitted</strong>
            <p className="u-sm" style={{ opacity: 0.85 }}>
              {BRAG_SUBMITTED_BANNER.before}
              {canView('docs') ? (
                <Link to="/app/materials" style={{ color: 'inherit', textDecoration: 'underline' }}>
                  {BRAG_SUBMITTED_BANNER.vault}
                </Link>
              ) : (
                BRAG_SUBMITTED_BANNER.vault
              )}
              {BRAG_SUBMITTED_BANNER.after}
              {bragBannerEnding(canEdit('planning'))}
            </p>
          </div>
        </div>
      )}

      <div className="card card-pad u-stack" style={{ gap: 18 }}>
        <label className="field">
          <span className="field-label">Who is this brag sheet for? (optional)</span>
          <input
            className="input"
            value={sheet.recommender}
            disabled={!editable}
            placeholder="e.g. Ms. Chen, AP English"
            onChange={(e) => patch({ recommender: e.target.value })}
          />
        </label>

        {sheet.fields.map((f) => (
          <label className="field" key={f.id}>
            <span className="field-label">{f.label}</span>
            {f.help && <span className="field-hint">{f.help}</span>}
            {f.type === 'short' ? (
              <input
                className="input"
                value={sheet.answers[f.id] ?? ''}
                disabled={!editable}
                onChange={(e) => setAnswer(f.id, e.target.value)}
              />
            ) : (
              <textarea
                className="textarea"
                style={{ minHeight: f.type === 'list' ? 90 : 120 }}
                value={sheet.answers[f.id] ?? ''}
                disabled={!editable}
                placeholder={f.type === 'list' ? 'One per line…' : ''}
                onChange={(e) => setAnswer(f.id, e.target.value)}
              />
            )}
          </label>
        ))}
      </div>

      <div className="brag-actions">
        <span className="u-sm u-muted">
          {answered} of {total} answered
          {editable && (savedAt ? ' · saved' : ' · saves automatically')}
        </span>
        <span className="u-row" style={{ gap: 8 }}>
          <button className="btn btn-ghost btn-sm" onClick={download} disabled={busy}>
            <Download /> Download PDF
          </button>
          {submitted ? (
            canEdit('planning') && (
              <button className="btn btn-secondary btn-sm" onClick={reopen} disabled={busy}>
                Reopen to edit
              </button>
            )
          ) : (
            editable && (
              <button className="btn btn-primary btn-sm" onClick={submit} disabled={busy}>
                <Send /> {busy ? 'Submitting…' : 'Submit & save to vault'}
              </button>
            )
          )}
        </span>
      </div>
    </div>
  )
}
