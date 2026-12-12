import { useCallback, useEffect, useState } from 'react'
import {
  DndContext,
  PointerSensor,
  TouchSensor,
  useDroppable,
  useDraggable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { CSS } from '@dnd-kit/utilities'
import { CalendarClock, ListChecks, Plus, School as SchoolIcon, Trash2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useWorkspace, useTableVersion } from '../lib/workspace-context'
import { logActivity, notifyUsers } from '../lib/activity'
import { cls, fmtDate, fmtDaysUntil } from '../lib/utils'
import { PLANNER_LINKS } from '../lib/deadlines-shape'
import { Avatar, Dialog, EmptyState, useToast } from '../components/ui'
import { CommentThread } from '../components/CommentThread'
import type { ListSchool, Task } from '../lib/types'

const COLS: Array<{ id: Task['status']; label: string }> = [
  { id: 'todo', label: 'To do' },
  { id: 'doing', label: 'In progress' },
  { id: 'done', label: 'Done' },
]

function TaskDialog({
  task,
  onClose,
}: {
  task: Task | null
  onClose: () => void
}) {
  const { wsId, session, members, canEdit } = useWorkspace()
  const toast = useToast()
  const [title, setTitle] = useState(task?.title ?? '')
  const [notes, setNotes] = useState(task?.notes ?? '')
  const [assignee, setAssignee] = useState(task?.assigned_to ?? '')
  const [due, setDue] = useState(task?.due_date ?? '')
  const [schoolId, setSchoolId] = useState(task?.list_school_id ?? '')
  const [schools, setSchools] = useState<ListSchool[]>([])
  const mine = task?.created_by === session?.user.id || task?.assigned_to === session?.user.id
  const mayEdit = canEdit('planning') || mine || task == null

  useEffect(() => {
    if (!wsId) return
    supabase
      .from('list_schools')
      .select('*')
      .eq('workspace_id', wsId)
      .order('position')
      .then(({ data }) => setSchools((data as ListSchool[]) ?? []))
  }, [wsId])

  async function save() {
    if (!wsId || !session || !title.trim()) return
    const fields = {
      title: title.trim(),
      notes,
      assigned_to: assignee || null,
      due_date: due || null,
      list_school_id: schoolId || null,
    }
    if (task) {
      const { error } = await supabase.from('tasks').update(fields).eq('id', task.id)
      if (error) {
        toast('Could not save the task')
        return
      }
      if (assignee && assignee !== task.assigned_to && assignee !== session.user.id) {
        notifyUsers({
          workspaceId: wsId,
          actorId: session.user.id,
          userIds: [assignee],
          kind: 'assigned',
          title: `You were assigned “${title.trim()}”`,
          link: PLANNER_LINKS.todos,
        })
      }
    } else {
      const { error } = await supabase.from('tasks').insert({
        workspace_id: wsId,
        ...fields,
        created_by: session.user.id,
      })
      if (error) {
        toast('Could not create the task')
        return
      }
      logActivity({
        workspaceId: wsId,
        actorId: session.user.id,
        verb: 'task_added',
        summary: `added the task “${title.trim()}”`,
      })
      if (assignee && assignee !== session.user.id) {
        notifyUsers({
          workspaceId: wsId,
          actorId: session.user.id,
          userIds: [assignee],
          kind: 'assigned',
          title: `You were assigned “${title.trim()}”`,
          link: PLANNER_LINKS.todos,
        })
      }
    }
    onClose()
  }

  async function remove() {
    if (!task) return
    await supabase.from('tasks').delete().eq('id', task.id)
    onClose()
  }

  return (
    <Dialog
      title={task ? 'Task' : 'New task'}
      onClose={onClose}
      wide={!!task}
      footer={
        <>
          {task && mayEdit && (
            <button className="btn btn-danger" style={{ marginRight: 'auto' }} onClick={remove}>
              <Trash2 /> Delete
            </button>
          )}
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          {mayEdit && (
            <button className="btn btn-primary" onClick={save} disabled={!title.trim()}>
              {task ? 'Save' : 'Create'}
            </button>
          )}
        </>
      }
    >
      <label className="field">
        <span className="field-label">Task</span>
        <input
          className="input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="File the FAFSA, email Coach Taylor…"
          disabled={!mayEdit}
          autoFocus={!task}
        />
      </label>
      <div className="u-row" style={{ gap: 12, alignItems: 'stretch', flexWrap: 'wrap' }}>
        <label className="field" style={{ flex: 1, minWidth: 140 }}>
          <span className="field-label">Owner</span>
          <select className="select" value={assignee} onChange={(e) => setAssignee(e.target.value)} disabled={!mayEdit}>
            <option value="">Unassigned</option>
            {members.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {m.profile?.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field" style={{ flex: 1, minWidth: 140 }}>
          <span className="field-label">Due</span>
          <input type="date" className="input" value={due} onChange={(e) => setDue(e.target.value)} disabled={!mayEdit} />
        </label>
        <label className="field" style={{ flex: 1, minWidth: 140 }}>
          <span className="field-label">School</span>
          <select className="select" value={schoolId} onChange={(e) => setSchoolId(e.target.value)} disabled={!mayEdit}>
            <option value="">None</option>
            {schools.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="field">
        <span className="field-label">Notes</span>
        <textarea
          className="textarea"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Anything the owner should know…"
          disabled={!mayEdit}
        />
      </label>
      {task && (
        <CommentThread
          entityType="task"
          entityId={task.id}
          entityLabel={`“${task.title}”`}
          link={PLANNER_LINKS.todos}
        />
      )}
    </Dialog>
  )
}

function TaskCard({
  task,
  schools,
  draggable,
  onOpen,
}: {
  task: Task
  schools: Map<string, string>
  draggable: boolean
  onOpen: () => void
}) {
  const { members } = useWorkspace()
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: task.id,
    disabled: !draggable,
  })
  const who = members.find((m) => m.user_id === task.assigned_to)
  const overdue = task.due_date && task.status !== 'done' && task.due_date < new Date().toISOString().slice(0, 10)

  return (
    <div
      ref={setNodeRef}
      className={cls('task-card card', isDragging && 'dragging')}
      style={{ transform: CSS.Translate.toString(transform) }}
      {...attributes}
      {...listeners}
      onClick={() => {
        if (!isDragging) onOpen()
      }}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen()
      }}
    >
      <span className={cls('task-title', task.status === 'done' && 'done')}>{task.title}</span>
      <div className="task-meta">
        {task.list_school_id && schools.get(task.list_school_id) && (
          <span className="u-xs u-muted u-row" style={{ gap: 4 }}>
            <SchoolIcon style={{ width: 11, height: 11 }} />
            {schools.get(task.list_school_id)}
          </span>
        )}
        {task.due_date && (
          <span className={cls('u-xs u-row', overdue ? 'req-overdue' : 'u-muted')} style={{ gap: 4 }}>
            <CalendarClock style={{ width: 11, height: 11 }} />
            {fmtDate(task.due_date, false)} · {fmtDaysUntil(task.due_date)}
          </span>
        )}
        {who?.profile && <Avatar name={who.profile.name} size="sm" />}
      </div>
    </div>
  )
}

function Column({
  col,
  tasks,
  schools,
  draggable,
  onOpen,
}: {
  col: (typeof COLS)[number]
  tasks: Task[]
  schools: Map<string, string>
  draggable: boolean
  onOpen: (t: Task) => void
}) {
  const { setNodeRef, isOver } = useDroppable({ id: col.id })
  return (
    <section ref={setNodeRef} className={cls('task-col', isOver && 'over')}>
      <header className="cat-col-head">
        {col.label}
        <span>{tasks.length}</span>
      </header>
      {tasks.map((t) => (
        <TaskCard key={t.id} task={t} schools={schools} draggable={draggable} onOpen={() => onOpen(t)} />
      ))}
    </section>
  )
}

export default function TasksPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { wsId, session, canComment, canEdit } = useWorkspace()
  const toast = useToast()
  const version = useTableVersion('tasks', 'list_schools')
  const [tasks, setTasks] = useState<Task[]>([])
  const [schoolNames, setSchoolNames] = useState<Map<string, string>>(new Map())
  const [dialog, setDialog] = useState<Task | null | 'new'>(null)
  const [mineOnly, setMineOnly] = useState(false)
  const [loaded, setLoaded] = useState(false)

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 7 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 160, tolerance: 6 } }),
  )

  const load = useCallback(async () => {
    if (!wsId) return
    const [t, s] = await Promise.all([
      supabase.from('tasks').select('*').eq('workspace_id', wsId).order('position').order('created_at'),
      supabase.from('list_schools').select('id, name').eq('workspace_id', wsId),
    ])
    setTasks((t.data as Task[]) ?? [])
    setSchoolNames(new Map(((s.data as Array<{ id: string; name: string }>) ?? []).map((r) => [r.id, r.name])))
    setLoaded(true)
  }, [wsId])

  useEffect(() => {
    load()
  }, [load, version])

  const visible = mineOnly ? tasks.filter((t) => t.assigned_to === session?.user.id) : tasks

  async function onDragEnd(e: DragEndEvent) {
    const { active, over } = e
    if (!over) return
    const task = tasks.find((t) => t.id === active.id)
    const status = over.id as Task['status']
    if (!task || task.status === status) return
    const mayMove = canEdit('planning') || task.assigned_to === session?.user.id || task.created_by === session?.user.id
    if (!mayMove) {
      toast('Only the task owner can move this')
      return
    }
    setTasks((list) => list.map((t) => (t.id === task.id ? { ...t, status } : t)))
    const { error } = await supabase.from('tasks').update({ status }).eq('id', task.id)
    if (error) toast('Could not move the task')
    else if (status === 'done' && wsId && session) {
      logActivity({
        workspaceId: wsId,
        actorId: session.user.id,
        verb: 'task_done',
        summary: `finished “${task.title}”`,
      })
    }
  }

  return (
    <div className={embedded ? 'planner-embed' : 'page rise-in'}>
      {/* `hidden={embedded}` used to wrap the heading, the Everyone/Mine filter
          AND "New task" together, so inside the Planner there was no way to add
          a to-do once one already existed — the empty state has its own button,
          which is why it only bit after the first task. The Planner supplies the
          page title; the CONTROLS belong to the board either way. */}
      <div className="page-head">
        <div hidden={embedded}>
          <h1 className="page-title">Tasks</h1>
          <p className="page-sub">One board for the whole team — assign the FAFSA to Dad.</p>
        </div>
        <div className="u-row">
          <div className="seg">
            <button aria-pressed={!mineOnly} onClick={() => setMineOnly(false)}>
              Everyone
            </button>
            <button aria-pressed={mineOnly} onClick={() => setMineOnly(true)}>
              Mine
            </button>
          </div>
          {canComment('planning') && (
            <button className="btn btn-primary" onClick={() => setDialog('new')}>
              <Plus /> New task
            </button>
          )}
        </div>
      </div>

      {loaded && tasks.length === 0 ? (
        <EmptyState
          icon={<ListChecks />}
          title="No tasks yet"
          action={
            canComment('planning') ? (
              <button className="btn btn-primary" onClick={() => setDialog('new')}>
                <Plus /> Create the first task
              </button>
            ) : undefined
          }
        >
          Split the work: essays stay with the student, financial forms go to a parent,
          and everyone sees the same board.
        </EmptyState>
      ) : (
        <DndContext sensors={sensors} onDragEnd={onDragEnd}>
          <div className="task-board">
            {COLS.map((c) => (
              <Column
                key={c.id}
                col={c}
                tasks={visible.filter((t) => t.status === c.id)}
                schools={schoolNames}
                draggable
                onOpen={(t) => setDialog(t)}
              />
            ))}
          </div>
        </DndContext>
      )}

      {dialog && (
        <TaskDialog task={dialog === 'new' ? null : dialog} onClose={() => setDialog(null)} />
      )}
    </div>
  )
}
