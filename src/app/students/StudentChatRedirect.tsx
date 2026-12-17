import { useEffect } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router-dom'
import { useWorkspace } from '../../lib/workspace-context'
import { Spinner } from '../../components/ui'

/* The chat twin of StudentEssayRedirect (#91): Messages reads wsId from
   context, so a "Message Ana" link adopts :wsId and only then forwards to
   /app/chat. The membership guard comes first: a wsId the user is not a member
   of never reaches setWsId, so it can't become the current workspace (or
   survive a reload), and the user lands on the roster instead. */

export default function StudentChatRedirect() {
  const { wsId: routeWs } = useParams<{ wsId: string }>()
  const { wsId, setWsId, memberships, membershipsReady } = useWorkspace()
  const navigate = useNavigate()

  const isMember = memberships.some((m) => m.workspace_id === routeWs)

  useEffect(() => {
    if (!routeWs || !isMember) return
    if (wsId !== routeWs) {
      setWsId(routeWs)
      return
    }
    navigate('/app/chat', { replace: true })
  }, [routeWs, isMember, wsId, setWsId, navigate])

  if (membershipsReady && !isMember) return <Navigate to="/app/students" replace />
  return <Spinner label="Opening…" />
}
