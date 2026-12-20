import { useEffect, useRef, useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import {
  Bell,
  CalendarDays,
  Check,
  ChevronsUpDown,
  CircleDollarSign,
  ClipboardList,
  FolderOpen,
  LayoutDashboard,
  LogIn,
  LogOut,
  MessageSquare,
  Milestone,
  PenLine,
  School,
  Settings,
  StickyNote,
  Users,
} from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useWorkspace, useTableVersion } from '../lib/workspace-context'
import { chatUnreadTotal } from '../lib/chat'
import { ChatUnreadContext } from './chat-unread'
import { ROLE_LABELS } from '../lib/permissions'
import { fmtAgo, safeNextPath } from '../lib/utils'
import { A11Y_COPY } from '../lib/a11y-copy'
import { Avatar, Menu, useClickOutside } from '../components/ui'
import { QuadMark } from '../components/QuadMark'
import JoinWorkspaceDialog from './JoinWorkspaceDialog'
import type { Notification } from '../lib/types'

function NotificationsBell() {
  const { session, wsId, setWsId, memberships } = useWorkspace()
  const navigate = useNavigate()
  const version = useTableVersion('notifications')
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<Notification[]>([])
  const ref = useClickOutside(() => setOpen(false))
  const userId = session?.user.id

  useEffect(() => {
    if (!userId) return
    supabase
      .from('notifications')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(25)
      .then(({ data }) => setItems((data as Notification[]) ?? []))
  }, [userId, version, wsId])

  const unread = items.filter((n) => !n.read).length

  async function markAllRead() {
    if (!userId) return
    setItems((l) => l.map((n) => ({ ...n, read: true })))
    await supabase.from('notifications').update({ read: true }).eq('user_id', userId).eq('read', false)
  }

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button
        className="btn-icon bell-btn"
        aria-label={`Notifications${unread ? ` (${unread} unread)` : ''}`}
        onClick={() => setOpen((o) => !o)}
      >
        <Bell />
        {unread > 0 && <span className="bell-dot">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="notif-panel">
          <div className="notif-head">
            <strong>Notifications</strong>
            {unread > 0 && (
              <button className="btn btn-ghost btn-sm" onClick={markAllRead}>
                <Check /> Mark all read
              </button>
            )}
          </div>
          {items.length === 0 && (
            <p className="u-muted" style={{ padding: '28px 16px', textAlign: 'center' }}>
              Nothing yet. When collaborators comment, assign, or join, it shows up here.
            </p>
          )}
          {items.map((n) => (
            <button
              key={n.id}
              className={`notif-item ${n.read ? '' : 'unread'}`}
              onClick={async () => {
                setOpen(false)
                if (!n.read) {
                  await supabase.from('notifications').update({ read: true }).eq('id', n.id)
                }
                // Open it in its own workspace (#100): the link is workspace-less
                // ('/app/chat'), so on another student's workspace it would show
                // theirs. Membership guard first, like StudentChatRedirect: a
                // workspace the user isn't in never reaches setWsId, and the
                // stored link isn't followed into it.
                if (n.workspace_id && n.workspace_id !== wsId) {
                  if (!memberships.some((m) => m.workspace_id === n.workspace_id)) {
                    navigate('/app')
                    return
                  }
                  setWsId(n.workspace_id)
                }
                // Confine to same-origin app paths: a notification's link is
                // actor-influenced, so never navigate to a raw stored value (audit L-8).
                if (n.link) navigate(safeNextPath(n.link, '/app'))
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="t">{n.title}</div>
                {n.body && <div className="b u-truncate">{n.body}</div>}
              </div>
              <time>{fmtAgo(n.created_at)}</time>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Unread chat count for the active workspace, refetched on realtime changes
    and on every navigation (reading a conversation writes chat_reads, which
    has no realtime, so coming back from Messages must refetch: #162).
    null until the first count for this workspace lands. */
function useChatUnread(): number | null {
  const { wsId } = useWorkspace()
  const { pathname } = useLocation()
  const version = useTableVersion('chat_messages')
  const [count, setCount] = useState<{ ws: string; n: number } | null>(null)
  useEffect(() => {
    if (!wsId) return
    let alive = true
    chatUnreadTotal(wsId).then((n) => {
      if (alive) setCount({ ws: wsId, n })
    })
    return () => {
      alive = false
    }
  }, [wsId, version, pathname])
  if (!wsId) return 0
  return count && count.ws === wsId ? count.n : null
}

/**
 * How many essays in the active workspace are waiting on feedback from me —
 * the count of pending review requests where I'm the person asked. This is the
 * only in-app nudge a non-counselor reviewer gets (they have no review queue),
 * so it badges the Essays tab. RLS lets the asked person read their own rows.
 */
function useReviewAsks(): number {
  const { wsId, session } = useWorkspace()
  const version = useTableVersion('essay_review_requests')
  const [count, setCount] = useState(0)
  const uid = session?.user.id
  useEffect(() => {
    if (!wsId || !uid) {
      setCount(0)
      return
    }
    let alive = true
    supabase
      .from('essay_review_requests')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', wsId)
      .eq('requested_of', uid)
      .eq('status', 'pending')
      .then(({ count: n }) => {
        if (alive) setCount(n ?? 0)
      })
    return () => {
      alive = false
    }
  }, [wsId, uid, version])
  return count
}

/**
 * Navigation, in the order the work actually happens.
 *
 * Every destination a person can reach rides the section rail — there is no
 * overflow menu and no phone "More" sheet (both removed 2026-07-30). A nav
 * that hides half of itself makes the hidden half unfindable, and on phones
 * the highlighted tab for seven of the twelve destinations was the word
 * "More". The rail scrolls horizontally when it cannot fit; nothing is behind
 * a disclosure. Calendar and Tasks are presented as one "Planner" destination
 * — they were always the same `planning` module. The old /app/calendar and
 * /app/tasks routes still resolve (see RETIRED.md) because stored
 * notification links point at them.
 */
const NAV = [
  { to: '/app', end: true, icon: <LayoutDashboard />, label: 'Today' },
  // Adults only — a student has no caseload.
  { to: '/app/students', icon: <Users />, label: 'Students', adultOnly: true },
  { to: '/app/essays', icon: <PenLine />, label: 'Essays', module: 'essays' as const },
  { to: '/app/schools', icon: <School />, label: 'Schools', module: 'schools' as const },
  { to: '/app/planner', icon: <CalendarDays />, label: 'Planner', module: 'planning' as const },
  { to: '/app/people', icon: <Users />, label: 'People' },
  { to: '/app/notes', icon: <StickyNote />, label: 'Notes', module: 'notes' as const },
  { to: '/app/profile', icon: <ClipboardList />, label: 'Profile', module: 'profile' as const },
  { to: '/app/materials', icon: <FolderOpen />, label: 'Materials', module: 'planning' as const },
  { to: '/app/aid', icon: <CircleDollarSign />, label: 'Aid & costs', module: 'finance' as const },
  { to: '/app/decisions', icon: <Milestone />, label: 'Decisions', module: 'decisions' as const },
  { to: '/app/chat', icon: <MessageSquare />, label: 'Messages' },
  { to: '/app/settings', icon: <Settings />, label: 'Settings' },
]

/**
 * The rail is one row at every width, so on a phone it is a scroller. Two
 * pieces of polish keep that honest: the active section is scrolled into view
 * (you always see where you are), and the ends fade only when there is
 * actually more rail in that direction.
 */
function useRailScroll(pathname: string, count: number) {
  const ref = useRef<HTMLElement | null>(null)
  const [edges, setEdges] = useState({ start: false, end: false })

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => {
      const max = el.scrollWidth - el.clientWidth
      setEdges({ start: el.scrollLeft > 2, end: el.scrollLeft < max - 2 })
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      ro.disconnect()
    }
  }, [count])

  useEffect(() => {
    const el = ref.current
    const active = el?.querySelector<HTMLElement>('.mast-link.active')
    if (!el || !active) return
    // Scroll the rail itself, never scrollIntoView: in Chrome scrollIntoView
    // moves the sequential-focus starting point to the active link, so the
    // first Tab would skip the "Skip to content" link (#138). Scrolling only
    // the rail also never moves the page vertically.
    const a = active.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    const left = el.scrollLeft + (a.left - r.left) - (r.width - a.width) / 2
    el.scrollTo({ left: Math.max(0, left), behavior: 'smooth' })
  }, [pathname, count])

  return { ref, edges }
}

export default function AppShell() {
  const {
    profile,
    workspace,
    memberships,
    wsId,
    setWsId,
    me,
    peers,
    canView,
    session,
    trackPath,
    // From context, and answered off memberships — the nav was the ONLY thing
    // gating /app/students, so this predicate now has to agree with the route
    // guard and the page. See `hasCaseload` in workspace-context.
    hasCaseload,
  } = useWorkspace()
  const location = useLocation()
  const navigate = useNavigate()
  const chatUnread = useChatUnread()
  const reviewAsks = useReviewAsks()
  const [wsQuery, setWsQuery] = useState('')
  const [showJoin, setShowJoin] = useState(false)

  useEffect(() => {
    trackPath(location.pathname)
  }, [location.pathname, trackPath])

  // A new /app page opens at the top, as marketing pages do (#146). Not when
  // the URL names a section (#feedback): the page jumps there itself. Not on
  // Back/Forward: the browser keeps the old position. Query or hash changes on
  // the same page (filters, tabs) don't move it.
  const navType = useNavigationType()
  useEffect(() => {
    if (location.hash || navType === 'POP') return
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new page resets the scroll
  }, [location.pathname])

  const others = peers.filter((p) => p.user_id !== session?.user.id)
  const visibleNav = NAV.filter(
    (n) => (!n.module || canView(n.module)) && (!n.adultOnly || hasCaseload),
  )
  const rail = useRailScroll(location.pathname, visibleNav.length)

  async function signOut() {
    await supabase.auth.signOut()
    navigate('/')
  }

  return (
    <div className="shell shell-masthead">
      <div className="main">
        {/* First stop for the keyboard on every /app page (WCAG 2.4.1, #138).
            A plain fragment link would go through the router as a POP with a
            hash, so move focus by hand; the href keeps it a real link. */}
        <a
          href="#app-content"
          className="skip-link"
          onClick={(e) => {
            e.preventDefault()
            const main = document.getElementById('app-content')
            main?.focus({ preventScroll: true })
            main?.scrollIntoView({ block: 'start', behavior: 'instant' })
          }}
        >
          {A11Y_COPY.skipToContent}
        </a>
        <header className="masthead">
          <div className="mast-top">
            <span className="mast-brand">
              <QuadMark size={22} />
              Quad
            </span>

            <Menu
              align="left"
              trigger={(open, toggle) => (
                <button className="mast-ws" onClick={toggle} aria-label="Switch workspace" aria-expanded={open}>
                  <span className="name">{workspace?.name ?? 'Workspace'}</span>
                  <ChevronsUpDown />
                </button>
              )}
            >
              {(close) => {
                // A counselor's list outgrows a flat menu fast; filter once it does.
                const filtered = memberships.filter((m) =>
                  m.workspace.name.toLowerCase().includes(wsQuery.trim().toLowerCase()),
                )
                return (
                  <>
                    {memberships.length > 6 && (
                      <div className="menu-head">
                        <input
                          className="input"
                          placeholder="Find a student…"
                          value={wsQuery}
                          onChange={(e) => setWsQuery(e.target.value)}
                          aria-label="Find a workspace"
                          autoFocus
                        />
                      </div>
                    )}
                    {filtered.map((m) => (
                      <button
                        key={m.workspace_id}
                        className="menu-item"
                        onClick={() => {
                          setWsId(m.workspace_id)
                          setWsQuery('')
                          close()
                        }}
                      >
                        {m.workspace_id === wsId ? <Check /> : <span style={{ width: 14 }} />}
                        <span className="u-truncate" style={{ flex: 1 }}>
                          {m.workspace.name}
                        </span>
                        <span className="u-faint u-xs">{ROLE_LABELS[m.role]}</span>
                      </button>
                    ))}
                    {filtered.length === 0 && (
                      <p className="u-sm u-muted" style={{ padding: '10px 12px' }}>
                        No match.
                      </p>
                    )}
                    <div className="menu-sep" />
                    {hasCaseload && (
                      <button
                        className="menu-item"
                        onClick={() => {
                          close()
                          navigate('/app/students')
                        }}
                      >
                        <Users /> All students
                      </button>
                    )}
                    <button
                      className="menu-item"
                      onClick={() => {
                        close()
                        setShowJoin(true)
                      }}
                    >
                      <LogIn /> Join workspace
                    </button>
                  </>
                )
              }}
            </Menu>

            <div className="mast-side">
              {others.length > 0 && (
                <span className="mast-presence">
                  <span className="pdot" aria-hidden />
                  {others.length === 1
                    ? `${others[0].name} is here`
                    : `${others.slice(0, 2).map((p) => p.name).join(' and ')}${others.length > 2 ? ` +${others.length - 2}` : ''} are here`}
                </span>
              )}
              <NotificationsBell />
              <Menu
                align="right"
                trigger={(open, toggle) => (
                  <button
                    onClick={toggle}
                    aria-label="Account"
                    aria-expanded={open}
                    style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer' }}
                  >
                    <Avatar name={profile?.name ?? '?'} />
                  </button>
                )}
              >
                {(close) => (
                  <>
                    <div className="menu-head">
                      {profile?.name}
                      {me ? ` · ${ROLE_LABELS[me.role]}` : ''}
                    </div>
                    <NavLink to="/app/settings" className="menu-item" onClick={close}>
                      <Settings /> Settings
                    </NavLink>
                    <div className="menu-sep" />
                    <button className="menu-item" onClick={signOut}>
                      <LogOut /> Sign out
                    </button>
                    <div className="menu-foot u-xs u-faint">Quad v{__APP_VERSION__}</div>
                  </>
                )}
              </Menu>
            </div>
          </div>

          {/* The section rail: every destination, always. */}
          <nav
            className={`mast-rail ${rail.edges.start ? 'fade-start' : ''} ${rail.edges.end ? 'fade-end' : ''}`}
            ref={rail.ref}
            aria-label="Sections"
          >
            {visibleNav.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                end={n.end}
                className={({ isActive }) => `mast-link ${isActive ? 'active' : ''}`}
              >
                {n.label}
                {n.to === '/app/essays' && reviewAsks > 0 && (
                  <span className="mast-count">{reviewAsks > 9 ? '9+' : reviewAsks}</span>
                )}
                {n.to === '/app/chat' && chatUnread !== null && chatUnread > 0 && (
                  <span className="mast-count">{chatUnread > 9 ? '9+' : chatUnread}</span>
                )}
              </NavLink>
            ))}
          </nav>
        </header>

        {/* The one main landmark for every /app page (#138). Pages render a
            div or section, never their own <main>. tabIndex -1 lets the skip
            link put focus here, so the next Tab starts in the page. */}
        <main id="app-content" className="app-content" tabIndex={-1}>
          <ChatUnreadContext.Provider value={chatUnread}>
            <Outlet />
          </ChatUnreadContext.Provider>
        </main>
      </div>

      {showJoin && <JoinWorkspaceDialog onClose={() => setShowJoin(false)} />}
    </div>
  )
}
