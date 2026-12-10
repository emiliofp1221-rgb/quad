import { useEffect } from 'react'
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useWorkspace } from '../../lib/workspace-context'
import { Spinner } from '../../components/ui'

/* A review queue spans workspaces; the essay editor does not.

   This is the seam. It adopts :wsId as the active workspace and only then
   forwards to /app/essays/:essayId — the editor reads wsId from context, so
   navigating straight there from another student's queue would load the essay
   against the wrong workspace and fail its access check. */

export default function StudentEssayRedirect() {
  const { wsId: routeWs, essayId } = useParams<{ wsId: string; essayId: string }>()
  const { wsId, setWsId, memberships, membershipsReady } = useWorkspace()
  const navigate = useNavigate()
  const location = useLocation()

  const isMember = memberships.some((m) => m.workspace_id === routeWs)

  useEffect(() => {
    if (!routeWs || !isMember) return
    if (wsId !== routeWs) {
      setWsId(routeWs)
      return
    }
    // Preserve `?v=` so a version-specific review link opens the right version.
    navigate(`/app/essays/${essayId}${location.search}`, { replace: true })
  }, [routeWs, isMember, wsId, setWsId, navigate, essayId, location.search])

  if (membershipsReady && !isMember) return <Navigate to="/app/students" replace />
  return <Spinner label="Opening…" />
}
