import { useEffect, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useWorkspace, useTableVersion } from '../../lib/workspace-context'
import { Spinner } from '../../components/ui'
import EssayWorkbench, { type EssayAccess } from './workbench/EssayWorkbench'

/**
 * Member-context wrapper around the essay workbench: builds a WorkbenchCtx
 * from workspace state. The workbench itself is context-free so the guest
 * share-link surface can reuse it wholesale.
 *
 * The `?legacy=1` textarea editor was removed in v0.10.0, as CLAUDE.md
 * scheduled — the Yjs workbench is the only editor now.
 */
export default function EssayEditorPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  // `?v=` deep link: open the version a reviewer was asked to read.
  const [params] = useSearchParams()
  const initialDraftId = params.get('v')
  const { wsId, session, members, workspace, peers, canEdit, canComment } = useWorkspace()
  const refetchTick = useTableVersion(
    'comments',
    'essay_reviews',
    'essay_review_requests',
    'essay_versions',
    'essay_reads',
    'essay_drafts',
  )
  const essayTick = useTableVersion('essays')

  // A drafting essay linked to an activity/honor returns to that entry's hub, a
  // UC Personal Insight Question returns to the PIQ hub, and everything else
  // returns to the writing list.
  const [backTo, setBackTo] = useState('/app/essays')
  useEffect(() => {
    if (!id) return
    let live = true
    supabase
      .from('essays')
      .select('activity_entry_id, uc_piq_number')
      .eq('id', id)
      .maybeSingle()
      .then(({ data }) => {
        const row = data as { activity_entry_id: string | null; uc_piq_number: number | null } | null
        const aeid = row?.activity_entry_id
        if (!live) return
        setBackTo(
          aeid
            ? `/app/essays/activity/${aeid}`
            : row?.uc_piq_number != null
              ? '/app/essays/uc'
              : '/app/essays',
        )
      })
    return () => {
      live = false
    }
  }, [id])

  const userId = session?.user.id
  if (!id || !wsId || !userId) {
    return (
      <div className="page">
        <Spinner />
      </div>
    )
  }

  const me = members.find((m) => m.user_id === userId)
  const access: EssayAccess = canEdit('essays') ? 'edit' : canComment('essays') ? 'comment' : 'view'

  return (
    <EssayWorkbench
      key={id}
      ctx={{
        client: supabase,
        wsId,
        essayId: id,
        userId,
        myName: me?.profile?.name ?? 'Someone',
        access,
        isWorkspaceMember: true,
        workspaceOwnerId: workspace?.owner_id ?? null,
        people: members.map((m) => ({ user_id: m.user_id, name: m.profile?.name ?? 'Member' })),
        watchers: peers
          .filter((p) => p.user_id !== userId && p.path === `/app/essays/${id}`)
          .map((p) => p.name),
        refetchTick,
        essayTick,
        backTo,
        initialDraftId,
        onDeleted: () => navigate(backTo),
      }}
    />
  )
}
