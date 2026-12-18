import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  ArrowLeft,
  CalendarDays,
  ListChecks,
  MessageSquare,
  PenLine,
  School as SchoolIcon,
} from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useWorkspace, useTableVersion } from '../../lib/workspace-context'
import { fetchDatedItems, PLANNER_LINKS, type DatedItem } from '../../lib/deadlines'
import { groupActivityFeed } from '../../lib/activity'
import { activityActorLabel } from '../../lib/activity-actor'
import { DRAFT_STATUS_LABELS, ESSAY_STATUS_LABELS } from '../../lib/essays'
import { cls, fmtAgo, fmtDate, fmtDaysUntil, toDateOnly } from '../../lib/utils'
import { Avatar, EmptyState, Spinner } from '../../components/ui'
import { SectionHead } from '../dash/parts'
import { firstNameOf } from '../../lib/brief'
import { studentChatPath, studentDecisionsPath } from '../../lib/caseload-signals'
import { DECISION_COPY, countOutcomes } from '../decisions-copy'
import { countApplicationsIn } from '../../lib/app-status'
import { CHAT_COPY } from '../../lib/chat-copy'
import { studentDisplayName } from './student-name'
import type {
  ActivityRow,
  Decision,
  Essay,
  EssayDraft,
  ListSchool,
  Requirement,
  Task,
} from '../../lib/types'

/* One student, in depth — the drill-in from the roster.

   The mechanic that makes this cheap: mounting this page makes :wsId the active
   workspace. Every other page in the product is single-workspace, so from here
   Essays, Schools, Calendar and Tasks all just work, unchanged, on this
   student. Without that, each of them would have had to learn to be
   multi-workspace. */

export default function StudentDetailPage() {
  const { wsId: routeWs } = useParams<{ wsId: string }>()
  const navigate = useNavigate()
  const { wsId, setWsId, memberships, membershipsReady, canView, perm, members, session } = useWorkspace()
  const viewerId = session?.user.id ?? null
  const version = useTableVersion(
    'essays', 'list_schools', 'requirements', 'tasks', 'activity', 'essay_drafts', 'decisions',
    // fetchDatedItems reads these two as well (#124).
    'events', 'scholarships',
  )

  const membership = useMemo(
    () => memberships.find((m) => m.workspace_id === routeWs) ?? null,
    [memberships, routeWs],
  )

  // Adopt the route's workspace as the active one. Everything below — and every
  // page this one links into — reads from context, so this has to land before
  // any child query fires.
  useEffect(() => {
    if (routeWs && membership && wsId !== routeWs) setWsId(routeWs)
  }, [routeWs, membership, wsId, setWsId])

  const [essays, setEssays] = useState<Essay[]>([])
  const [drafts, setDrafts] = useState<EssayDraft[]>([])
  const [schools, setSchools] = useState<ListSchool[]>([])
  const [reqs, setReqs] = useState<Requirement[]>([])
  const [tasks, setTasks] = useState<Task[]>([])
  const [feed, setFeed] = useState<ActivityRow[]>([])
  const [dated, setDated] = useState<DatedItem[]>([])
  const [outcomes, setOutcomes] = useState<Array<Pick<Decision, 'outcome'>>>([])
  const [loading, setLoading] = useState(true)

  const synced = !!routeWs && wsId === routeWs

  const load = useCallback(async () => {
    if (!synced || !routeWs) return
    const [es, dr, ls, rq, tk, ac, dt, dc] = await Promise.all([
      canView('essays')
        ? supabase.from('essays').select('*').eq('workspace_id', routeWs)
        : Promise.resolve({ data: [] }),
      canView('essays')
        ? supabase.from('essay_drafts').select('*').eq('workspace_id', routeWs)
        : Promise.resolve({ data: [] }),
      supabase.from('list_schools').select('*').eq('workspace_id', routeWs).order('position'),
      supabase.from('requirements').select('*').eq('workspace_id', routeWs),
      supabase.from('tasks').select('*').eq('workspace_id', routeWs),
      supabase
        .from('activity')
        .select('*')
        .eq('workspace_id', routeWs)
        .order('created_at', { ascending: false })
        .limit(20),
      fetchDatedItems(routeWs, canView('finance'), canView('essays')),
      // #121: outcomes for the decisions line. RLS returns nothing to a member
      // who can't view Decisions, which reads the same as no outcomes.
      canView('decisions')
        ? supabase.from('decisions').select('list_school_id, outcome').eq('workspace_id', routeWs)
        : Promise.resolve({ data: [] }),
    ])
    setEssays((es.data as Essay[]) ?? [])
    setDrafts((dr.data as EssayDraft[]) ?? [])
    setSchools((ls.data as ListSchool[]) ?? [])
    setReqs((rq.data as Requirement[]) ?? [])
    setTasks((tk.data as Task[]) ?? [])
    setFeed((ac.data as ActivityRow[]) ?? [])
    setDated(dt)
    setOutcomes((dc.data as Array<Pick<Decision, 'outcome'>>) ?? [])
    setLoading(false)
  }, [synced, routeWs, canView])

  useEffect(() => {
    load()
  }, [load, version])

  const today = toDateOnly(new Date())

  const readiness = useMemo(() => {
    const done = reqs.filter((r) => r.status === 'done' || r.status === 'na').length
    return { done, total: reqs.length, pct: reqs.length ? Math.round((done / reqs.length) * 100) : 0 }
  }, [reqs])

  /* Requirements are opt-in, so most students track none — and `pct` is then 0,
     which renders as a judgement about the student rather than the absence of a
     checklist. Same guard as tracksRequirements() on the roster; this page is
     one tap from the roster card that already got it. */
  const tracked = readiness.total > 0

  /* What is true whether or not anyone opted into a checklist. */
  const started = useMemo(
    () => ({
      essays: essays.filter((e) => e.content.trim().length > 0).length,
      submitted: countApplicationsIn(schools),
    }),
    [essays, schools],
  )

  const upNext = useMemo(() => {
    const overdue = dated.filter((i) => !i.done && i.date < today)
    const ahead = dated.filter((i) => !i.done && i.date >= today).slice(0, 6)
    return [...overdue.slice(-3), ...ahead].slice(0, 8)
  }, [dated, today])

  const outcomeParts = useMemo(() => countOutcomes(outcomes), [outcomes])

  const groupedFeed = useMemo(() => groupActivityFeed(feed), [feed])

  const activeVersion = useCallback(
    (e: Essay) => (e.active_draft_id ? (drafts.find((d) => d.id === e.active_draft_id) ?? null) : null),
    [drafts],
  )

  if (!membershipsReady) return <Spinner label="Loading…" />

  if (!membership) {
    return (
      <div className="psheet page rise-in">
        <EmptyState
          icon={<SchoolIcon />}
          title="Student not found"
          action={
            <Link to="/app/students" className="btn btn-primary">
              Back to your students
            </Link>
          }
        >
          You're not part of this student's application, or the link is out of date.
        </EmptyState>
      </div>
    )
  }

  if (!synced || loading) return <Spinner label="Loading this student…" />

  const name = membership.workspace.name
  // #91: the student's first name. `members` can still hold the previous
  // workspace's people for a moment, so match the owner by this workspace.
  const ownerRawName = members.find((m) => m.role === 'owner' && m.workspace_id === routeWs)?.profile?.name
  const ownerProfileName = ownerRawName?.trim()
  const messageWho = ownerProfileName ? firstNameOf(ownerProfileName) : name
  // #111: the avatar is the student, drawn as the roster draws them, never the workspace name.
  const avatarName = studentDisplayName(ownerRawName)
  const openTasks = tasks.filter((t) => t.status !== 'done').length

  return (
    <div className="psheet page rise-in">
      <div className="ph">
        <div className="detail-head">
          <button className="btn-icon" onClick={() => navigate('/app/students')} aria-label="Back">
            <ArrowLeft />
          </button>
          <Avatar name={avatarName} size="lg" />
          <div>
            <h1 className="page-title">{name}</h1>
            <p className="ph-sub">
              {membership.workspace.grad_year ? `Class of ${membership.workspace.grad_year} · ` : ''}
              {schools.length} school{schools.length === 1 ? '' : 's'} · {openTasks} open task
              {openTasks === 1 ? '' : 's'}
            </p>
          </div>
        </div>
        <div className="detail-actions">
          <Link to={studentChatPath(membership.workspace_id)} className="btn btn-secondary">
            <MessageSquare aria-hidden /> {CHAT_COPY.message(messageWho)}
          </Link>
          {canView('essays') && (
            <Link to="/app/essays" className="btn btn-secondary">
              <PenLine /> Essays
            </Link>
          )}
          <Link to="/app/schools" className="btn btn-secondary">
            <SchoolIcon /> Schools
          </Link>
          <Link to={PLANNER_LINKS.month} className="btn btn-secondary">
            <CalendarDays /> Calendar
          </Link>
        </div>
      </div>

      <div className="dash-grid">
        <div className="u-stack">
          <section className="card card-pad">
            <div className="u-spread">
              <h2 className="card-title">Where they are</h2>
              {tracked && <span className="dash-pct display u-tabular">{readiness.pct}%</span>}
            </div>
            {tracked ? (
              <>
                <div className="meter" style={{ margin: '10px 0 4px' }}>
                  <span style={{ width: `${readiness.pct}%` }} />
                </div>
                <p className="u-xs u-faint">
                  {readiness.done} of {readiness.total} requirements done across {schools.length}{' '}
                  school{schools.length === 1 ? '' : 's'}
                </p>
              </>
            ) : (
              <>
                <p className="u-sm" style={{ marginTop: 10 }}>
                  {schools.length === 0 && essays.length === 0
                    ? 'Nothing on the list yet.'
                    : [
                        `${schools.length} school${schools.length === 1 ? '' : 's'} on the list`,
                        started.submitted > 0 ? `${started.submitted} submitted` : null,
                        started.essays > 0
                          ? `${started.essays} essay${started.essays === 1 ? '' : 's'} with words in ${started.essays === 1 ? 'it' : 'them'}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                </p>
                <p className="u-xs u-faint" style={{ marginTop: 6 }}>
                  No requirement checklist is being tracked, so there is no percentage to show.
                </p>
              </>
            )}
            {outcomeParts.length > 0 && (
              <p className="u-sm" style={{ marginTop: 10 }}>
                <Link to={studentDecisionsPath(membership.workspace_id)} className="inline-link">
                  {DECISION_COPY.fileLine(outcomeParts)}
                </Link>
              </p>
            )}
          </section>

          {canView('essays') && (
            <section className="card card-pad">
              <SectionHead
                title="Essays"
                action={
                  <Link to="/app/essays" className="u-sm">
                    All essays
                  </Link>
                }
              />
              {essays.length === 0 ? (
                <p className="u-sm u-muted" style={{ marginTop: 10 }}>
                  No essays yet.
                </p>
              ) : (
                <div className="u-stack" style={{ gap: 4, marginTop: 10 }}>
                  {essays.map((e) => {
                    const d = activeVersion(e)
                    const words = e.content.trim() ? e.content.trim().split(/\s+/).length : 0
                    const over = e.word_limit !== null && words > e.word_limit
                    return (
                      <Link key={e.id} to={`/app/essays/${e.id}`} className="detail-essay">
                        <span className={`chip st-${e.status}`}>
                          {d ? DRAFT_STATUS_LABELS[d.status] : ESSAY_STATUS_LABELS[e.status]}
                        </span>
                        <span className="u-truncate" style={{ flex: 1 }}>
                          {e.title}
                        </span>
                        <span className={cls('u-xs u-tabular', over ? 'req-overdue' : 'u-faint')}>
                          {words}
                          {e.word_limit ? `/${e.word_limit}` : ''}
                        </span>
                        {e.last_edited_at && (
                          <span className="u-xs u-faint">{fmtAgo(e.last_edited_at)}</span>
                        )}
                      </Link>
                    )
                  })}
                </div>
              )}
            </section>
          )}

          <section className="card card-pad">
            <SectionHead
              title="Schools"
              action={
                <Link to="/app/schools" className="u-sm">
                  Full list
                </Link>
              }
            />
            {schools.length === 0 ? (
              <p className="u-sm u-muted" style={{ marginTop: 10 }}>
                No schools on the list yet.
              </p>
            ) : (
              <div className="dash-schools" style={{ marginTop: 10 }}>
                {schools.map((s) => {
                  const list = reqs.filter((r) => r.list_school_id === s.id)
                  const done = list.filter((r) => r.status === 'done' || r.status === 'na').length
                  return (
                    <Link key={s.id} to={`/app/schools/${s.id}`} className="dash-school">
                      <span className="u-truncate">{s.name}</span>
                      <span className="meter">
                        <span style={{ width: list.length ? `${(done / list.length) * 100}%` : '0%' }} />
                      </span>
                      <span className="u-xs u-faint u-tabular">
                        {done}/{list.length}
                      </span>
                    </Link>
                  )
                })}
              </div>
            )}
          </section>
        </div>

        <aside className="u-stack">
          <section className="card card-pad">
            <SectionHead
              title="Up next"
              action={
                <Link to={PLANNER_LINKS.month} className="u-sm">
                  Calendar
                </Link>
              }
            />
            {upNext.length === 0 ? (
              <p className="u-sm u-muted" style={{ marginTop: 10 }}>
                Nothing dated yet.
              </p>
            ) : (
              <div className="u-stack" style={{ gap: 4, marginTop: 10 }}>
                {upNext.map((it) => {
                  const late = it.date < today
                  return (
                    <Link key={it.id} to={it.link} className="next-row">
                      <span className={cls('next-date u-tabular', late && 'late')}>
                        {fmtDate(it.date, false)}
                      </span>
                      {/* Not `u-truncate`: on a phone the ellipsis always ate
                          the identifying half — "Rutgers University — Ea…"
                          hides "Early Action", which is the only thing that
                          distinguishes it from the school's other round. The
                          same rows wrap in full on the Planner at the same
                          width. */}
                      <span className="next-title">{it.title}</span>
                      <span className={cls('u-xs', late ? 'req-overdue' : 'u-faint')}>
                        {fmtDaysUntil(it.date)}
                      </span>
                    </Link>
                  )
                })}
              </div>
            )}
          </section>

          {perm('planning') !== 'none' && (
            <section className="card card-pad">
              <SectionHead
                title="Tasks"
                action={
                  <Link to={PLANNER_LINKS.todos} className="u-sm">
                    Board
                  </Link>
                }
              />
              <p className="u-sm u-muted" style={{ marginTop: 10 }}>
                <ListChecks className="inline-icon" style={{ width: 13, height: 13, verticalAlign: '-2px' }} /> {openTasks}{' '}
                open, {tasks.length - openTasks} done
              </p>
            </section>
          )}

          <section className="card dash-feed">
            <div className="dash-feed-head">
              <h2 className="card-title">Recent activity</h2>
            </div>
            <div className="dash-feed-list">
              {feed.length === 0 && (
                <p className="u-sm u-muted" style={{ padding: 18 }}>
                  Nothing yet.
                </p>
              )}
              {groupedFeed.map((a) => (
                <div className="feed-row" key={a.key}>
                  <p>
                    <strong>{activityActorLabel(a.actorId, viewerId, members, routeWs)}</strong> {a.summary}
                    <time>{fmtAgo(a.createdAt)}</time>
                  </p>
                </div>
              ))}
            </div>
          </section>
        </aside>
      </div>
    </div>
  )
}
