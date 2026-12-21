import { useEffect } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router-dom'
import { useWorkspace } from '../../lib/workspace-context'
import { Spinner } from '../../components/ui'

/* The chat twin of StudentEssayRedirect (#91): Messages reads wsId from
   context, so a "Message Ana" link adopts :wsId and only then forwards to
   /app/chat. The membership guard comes first: a wsId the user is not a member
   of never reaches setWsId, so it can't become the current workspace (or
   survive a reload), and the user lands on the roster instead.

   #190: every door here names one student, so the link carries who to open
   (?with=<the workspace owner>) and ChatPage selects the direct thread with
   them, never the family group. The student following their own link gets
   plain /app/chat (the team chat). */

export default function StudentChatRedirect() {
  const { wsId: routeWs } = useParams<{ wsId: string }>()
  const { wsId, setWsId, memberships, membershipsReady, session } = useWorkspace()
  const navigate = useNavigate()

  const membership = memberships.find((m) => m.workspace_id === routeWs)
  const isMember = !!membership
  const studentId = membership?.workspace?.owner_id ?? null
  const me = session?.user.id ?? null
  const target = studentId && studentId !== me ? `/app/chat?with=${encodeURIComponent(studentId)}` : '/app/chat'

  useEffect(() => {
    if (!routeWs || !isMember) return
    if (wsId !== routeWs) {
      setWsId(routeWs)
      return
    }
    navigate(target, { replace: true })
  }, [routeWs, isMember, wsId, setWsId, navigate, target])

  if (membershipsReady && !isMember) return <Navigate to="/app/students" replace />
  return <Spinner label="Opening…" />
}
