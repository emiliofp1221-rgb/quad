import { useEffect } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router-dom'
import { useWorkspace } from '../../lib/workspace-context'
import { PLANNER_LINKS } from '../../lib/deadlines-shape'
import { Spinner } from '../../components/ui'

/* The Planner twin of StudentDecisionsRedirect (#152): the Planner reads wsId
   from context, so the counselor's Today "Planner · N tasks on you" row adopts
   :wsId (the student holding the tasks) and only then forwards to the To-dos
   view. The membership guard comes first: a wsId the user is not a member of
   never reaches setWsId, so it can't become the current workspace (or survive
   a reload), and the user lands on the roster instead. */

export default function StudentPlannerRedirect() {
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
    navigate(PLANNER_LINKS.todos, { replace: true })
  }, [routeWs, isMember, wsId, setWsId, navigate])

  if (membershipsReady && !isMember) return <Navigate to="/app/students" replace />
  return <Spinner label="Opening…" />
}
