import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { RealtimeChannel, Session } from '@supabase/supabase-js'
import { supabase } from './supabase'
import { peerName } from './peer-name'
import { effectivePerm, atLeast } from './permissions'
import { personaFor, type Persona } from './personas'
import { PresenceRoster, type Heard } from './presence-roster'
import type {
  Module,
  PermLevel,
  Profile,
  Workspace,
  WorkspaceEntitlement,
  WorkspaceMember,
} from './types'

interface TrackedPresence {
  user_id: string
  name: string
  path: string
  online_at: string
}

export type PresencePeer = TrackedPresence & Heard

interface Membership extends WorkspaceMember {
  workspace: Workspace
}

interface Ctx {
  authReady: boolean
  session: Session | null
  profile: Profile | null
  refreshProfile: () => Promise<void>
  memberships: Membership[]
  membershipsReady: boolean
  /** The last memberships fetch failed after every retry (memberships may be
      stale or empty). Screens that state what deletion removes must not guess. */
  membershipsFailed: boolean
  refreshMemberships: () => Promise<void>
  /** Has this account confirmed it is 13 or older (#13)? 'loading' until the
      signed-in user's answer is known; a failed read counts as 'unconfirmed',
      so nobody is let through on an error. */
  ageStatus: AgeStatus
  refreshAgeStatus: () => Promise<void>
  wsId: string | null
  workspace: Workspace | null
  setWsId: (id: string) => void
  members: WorkspaceMember[]
  refreshMembers: () => Promise<void>
  me: WorkspaceMember | null
  /** Who `me` is in product terms (Student/Parent/Counselor/Other). Null until
      the active workspace's members land — render a spinner, don't guess, or the
      student dashboard flashes before an adult's. */
  persona: Persona | null
  /** True for every role but `owner` — i.e. someone supporting a student rather
      than living in their own application. */
  isSupportingAdult: boolean
  /** May this account see ACROSS students — the roster at `/app/students`, and
      the counselor surfaces that mint invites and spend seats?

      Read this, never `isSupportingAdult && memberships.length > 1`. That test
      was wrong in both directions: it hid the counselor product from a
      counselor with exactly one student (so the buying decision had to precede
      the trial), and it counted a read-only `viewer` the moment they belonged
      to two workspaces. Answered from MEMBERSHIPS, not the active workspace,
      because that is the question — an advisor is an advisor on the page where
      they happen to be looking at one student. */
  hasCaseload: boolean
  /** The student's (workspace owner's) first name, for copy a supporting adult
      reads about them ("Maya's academic snapshot"). Null until members land or
      if the owner has no name. Use with `isSupportingAdult` — the owner still
      reads second-person ("your"). */
  ownerName: string | null
  perm: (module: Module) => PermLevel
  canView: (module: Module) => boolean
  canComment: (module: Module) => boolean
  canEdit: (module: Module) => boolean
  isOwner: boolean
  /** Quad Plus status for the ACTIVE workspace. 'free' until an entitlement
      lands. Gating is plumbing-only for now — read via src/lib/entitlements. */
  plan: 'free' | 'plus'
  isPlus: boolean
  /** Who covers Plus on the active workspace, when it's Plus. */
  plusSource: 'student_self' | 'counselor' | null
  entitlement: WorkspaceEntitlement | null
  refreshEntitlement: () => Promise<void>
  /** Per-table change counters bumped by realtime events — depend on these to refetch. */
  versions: Record<string, number>
  peers: PresencePeer[]
  trackPath: (path: string) => void
}

export type AgeStatus = 'loading' | 'confirmed' | 'unconfirmed'

const WorkspaceContext = createContext<Ctx | null>(null)

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [authReady, setAuthReady] = useState(false)
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [memberships, setMemberships] = useState<Membership[]>([])
  const [membershipsReady, setMembershipsReady] = useState(false)
  const [membershipsFailed, setMembershipsFailed] = useState(false)
  // Keyed by user, so a status read for one account never answers for the next.
  const [age, setAge] = useState<{ uid: string; status: AgeStatus } | null>(null)
  const [wsId, setWsIdState] = useState<string | null>(
    () => localStorage.getItem('quad:ws') || null,
  )
  const [members, setMembers] = useState<WorkspaceMember[]>([])
  const [entitlement, setEntitlement] = useState<WorkspaceEntitlement | null>(null)
  const [versions, setVersions] = useState<Record<string, number>>({})
  const [peers, setPeers] = useState<PresencePeer[]>([])
  const presenceRef = useRef<RealtimeChannel | null>(null)
  const pathRef = useRef('/')
  // Read inside the realtime handler to tell "a student I support" from "not
  // mine at all". A ref, not a dep — memberships changing must not tear down
  // and re-establish the subscription.
  const wsIdsRef = useRef<Set<string>>(new Set())

  const userId = session?.user.id ?? null

  /* ---------- auth ---------- */
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setAuthReady(true)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => {
      setSession(s)
      setAuthReady(true)
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  // These two fetches gate the whole app shell (RequireAuth/WorkspaceGate show
  // a spinner until they land), so one transient failure must not strand the
  // session on "Loading…" — retry with backoff before giving up.
  const refreshProfile = useCallback(async () => {
    if (!userId) {
      setProfile(null)
      return
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle()
      if (!error) {
        setProfile((data as Profile) ?? null)
        if (data) return
      }
      if (attempt < 3) await new Promise((r) => setTimeout(r, 400 * (attempt + 1)))
    }
  }, [userId])

  const refreshMemberships = useCallback(async () => {
    if (!userId) {
      setMemberships([])
      setMembershipsReady(false)
      return
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      const { data, error } = await supabase
        .from('workspace_members')
        .select('*, workspace:workspaces(*)')
        .eq('user_id', userId)
        .order('created_at', { ascending: true })
      if (!error) {
        setMemberships((data as Membership[]) ?? [])
        setMembershipsFailed(false)
        setMembershipsReady(true)
        return
      }
      if (attempt < 3) await new Promise((r) => setTimeout(r, 400 * (attempt + 1)))
    }
    setMembershipsFailed(true)
    setMembershipsReady(true)
  }, [userId])

  const refreshAgeStatus = useCallback(async () => {
    if (!userId) return
    for (let attempt = 0; attempt < 4; attempt++) {
      const { data, error } = await supabase.rpc('age_confirmed')
      if (!error) {
        setAge({ uid: userId, status: data === true ? 'confirmed' : 'unconfirmed' })
        return
      }
      if (attempt < 3) await new Promise((r) => setTimeout(r, 400 * (attempt + 1)))
    }
    setAge({ uid: userId, status: 'unconfirmed' })
  }, [userId])

  const ageStatus: AgeStatus = userId && age?.uid === userId ? age.status : 'loading'

  useEffect(() => {
    refreshProfile()
    refreshMemberships()
    refreshAgeStatus()
  }, [refreshProfile, refreshMemberships, refreshAgeStatus])

  useEffect(() => {
    wsIdsRef.current = new Set(memberships.map((m) => m.workspace_id))
  }, [memberships])

  /* ---------- active workspace ---------- */
  const validWsId = useMemo(() => {
    if (memberships.length === 0) return null
    if (wsId && memberships.some((m) => m.workspace_id === wsId)) return wsId
    return memberships[0].workspace_id
  }, [memberships, wsId])

  const setWsId = useCallback((id: string) => {
    localStorage.setItem('quad:ws', id)
    setWsIdState(id)
  }, [])

  const workspace = useMemo(
    () => memberships.find((m) => m.workspace_id === validWsId)?.workspace ?? null,
    [memberships, validWsId],
  )

  const refreshMembers = useCallback(async () => {
    if (!validWsId) {
      setMembers([])
      return
    }
    const { data } = await supabase
      .from('workspace_members')
      .select('*, profile:profiles(*)')
      .eq('workspace_id', validWsId)
      .order('created_at', { ascending: true })
    setMembers((data as WorkspaceMember[]) ?? [])
  }, [validWsId])

  useEffect(() => {
    refreshMembers()
  }, [refreshMembers])

  /* ---------- Quad Plus entitlement for the active workspace ---------- */
  const refreshEntitlement = useCallback(async () => {
    if (!validWsId) {
      setEntitlement(null)
      return
    }
    const { data } = await supabase
      .from('workspace_entitlements')
      .select('*')
      .eq('workspace_id', validWsId)
      .maybeSingle()
    setEntitlement((data as WorkspaceEntitlement) ?? null)
  }, [validWsId])

  useEffect(() => {
    refreshEntitlement()
    // Refetch when a realtime change touches the entitlement row.
  }, [refreshEntitlement, versions.workspace_entitlements])

  /* ---------- realtime: one schema-wide subscription ---------- */
  useEffect(() => {
    if (!userId || !validWsId) return
    // Guarantee the realtime socket carries the user's JWT (RLS-authorized changes).
    supabase.realtime.setAuth()
    const channel = supabase
      .channel(`db:${validWsId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public' },
        (payload) => {
          const row = (payload.new ?? payload.old) as Record<string, unknown> | null
          const rowWs = row?.workspace_id as string | undefined
          const rowUser = row?.user_id as string | undefined
          // Keep events for the active workspace, plus personal notifications.
          if (payload.table === 'notifications' && rowUser !== userId) return
          if (payload.table !== 'notifications' && rowWs && rowWs !== validWsId) {
            // Not the active workspace — but it may still be one of the students
            // this user supports, and the caseload views span all of them. Bump
            // a separate counter so a roster refetches without dragging every
            // single-workspace page along with it.
            if (rowWs && wsIdsRef.current.has(rowWs)) {
              setVersions((v) => ({ ...v, roster: (v.roster ?? 0) + 1 }))
            }
            return
          }
          setVersions((v) => ({
            ...v,
            [payload.table]: (v[payload.table] ?? 0) + 1,
            all: (v.all ?? 0) + 1,
            roster: (v.roster ?? 0) + 1,
          }))
          if (payload.table === 'workspace_members') refreshMembers()
        },
      )
      .subscribe()
    return () => {
      supabase.removeChannel(channel)
    }
  }, [userId, validWsId, refreshMembers])

  /* ---------- presence ---------- */
  useEffect(() => {
    if (!userId || !validWsId || !profile) {
      setPeers([])
      return
    }
    // PRIVATE channel: authorized by RLS on `realtime.messages` (migration
    // 000041), so joining requires membership of this workspace. Without
    // `private: true` the policies are bypassed entirely and the channel name —
    // a workspace uuid that `get_essay_share_info` hands to any share-link
    // holder pre-auth — is the only thing gating it.
    //
    // setAuth() must RESOLVE before subscribing, the way the collab provider
    // does it: the socket has to carry the JWT when the policy is evaluated at
    // join, or every member is refused too.
    let channel: RealtimeChannel | null = null
    let cancelled = false
    const roster = new PresenceRoster<TrackedPresence>()
    ;(async () => {
      await supabase.realtime.setAuth()
      if (cancelled) return
      channel = supabase.channel(`presence:${validWsId}`, {
        config: { private: true, presence: { key: userId } },
      })
      presenceRef.current = channel
      channel
        .on<TrackedPresence>('presence', { event: 'join' }, ({ key, currentPresences, newPresences }) => {
          // The library is about to lose the refs of the entries it already held.
          roster.join(key, [...currentPresences, ...newPresences])
        })
        .on<TrackedPresence>('presence', { event: 'leave' }, ({ key, currentPresences, leftPresences }) => {
          roster.join(key, currentPresences)
          roster.leave(key, leftPresences)
        })
        .on('presence', { event: 'sync' }, () => {
          // Sent by someone else's browser: the name may not be text (#222).
          const list = roster.list(channel!.presenceState<TrackedPresence>())
          setPeers(list.map((p) => ({ ...p, name: peerName(p.name) })))
        })
        .subscribe(async (status) => {
          if (status === 'SUBSCRIBED') {
            roster.reset()
            await channel!.track({
              user_id: userId,
              name: profile.name,
              path: pathRef.current,
              online_at: new Date().toISOString(),
            })
          }
        })
    })()
    return () => {
      cancelled = true
      presenceRef.current = null
      if (channel) supabase.removeChannel(channel)
      setPeers([])
    }
  }, [userId, validWsId, profile])

  const trackPath = useCallback(
    (path: string) => {
      pathRef.current = path
      const ch = presenceRef.current
      if (ch && userId && profile) {
        ch.track({
          user_id: userId,
          name: profile.name,
          path,
          online_at: new Date().toISOString(),
        })
      }
    },
    [userId, profile],
  )

  /* ---------- permissions ---------- */
  const me = useMemo(
    () => members.find((m) => m.user_id === userId) ?? null,
    [members, userId],
  )

  const perm = useCallback(
    (module: Module): PermLevel => (me ? effectivePerm(me, module) : 'none'),
    [me],
  )

  /* Stable on purpose (#124): they hang off `perm`, so they change only when `me`
     does. Built inline in the context memo below, they took a new identity on
     every realtime event (that memo depends on `versions`), and every loader
     with canView in its deps refetched everything, whatever its
     useTableVersion list said. */
  const canView = useCallback((m: Module) => atLeast(perm(m), 'view'), [perm])
  const canComment = useCallback((m: Module) => atLeast(perm(m), 'comment'), [perm])
  const canEdit = useCallback((m: Module) => atLeast(perm(m), 'edit'), [perm])

  /* Only the active workspace's owner (#191). After a switch, `members` still
     holds the previous student's rows until the new fetch lands (#150), and an
     unguarded find named the previous student. While this is non-null,
     `members` is the active workspace's list, so `me` is current too. */
  const ownerName = useMemo(() => {
    const owner = members.find((m) => m.role === 'owner' && m.workspace_id === validWsId)
    const full = owner?.profile?.name?.trim()
    return full ? full.split(/\s+/)[0] : null
  }, [members, validWsId])

  /* An advisor holds a caseload from the first student — the roster IS the
     counselor product, and hiding it until student #2 meant a counselor had to
     buy before they could try. A parent or a recommender holds one once they
     carry more than one student; below that a roster of one is not a roster.

     `viewer` is excluded outright and deliberately. CLAUDE.md: it is the only
     role that cannot write anything anywhere, "and that is its whole
     definition". `/app/students` mints counselor invites and spends seats — and
     shows the triage signals (Needs attention, Gone quiet, Least ready) that
     ParentDashboard withholds from a supporter on purpose, so leaving a viewer
     in gave the MOST restricted role the MOST surveillance. */
  const hasCaseload = useMemo(() => {
    if (memberships.some((m) => m.role === 'advisor')) return true
    const carried = memberships.filter((m) => m.role === 'supporter' || m.role === 'teacher')
    return carried.length > 1
  }, [memberships])

  const value: Ctx = useMemo(
    () => ({
      authReady,
      session,
      profile,
      refreshProfile,
      memberships,
      membershipsReady,
      membershipsFailed,
      refreshMemberships,
      ageStatus,
      refreshAgeStatus,
      wsId: validWsId,
      workspace,
      setWsId,
      members,
      refreshMembers,
      me,
      persona: me ? personaFor(me.role) : null,
      isSupportingAdult: !!me && me.role !== 'owner',
      hasCaseload,
      ownerName,
      perm,
      canView,
      canComment,
      canEdit,
      isOwner: me?.role === 'owner',
      plan: entitlement?.plan ?? 'free',
      isPlus: entitlement?.plan === 'plus',
      plusSource: entitlement?.source ?? null,
      entitlement,
      refreshEntitlement,
      versions,
      peers,
      trackPath,
    }),
    [
      authReady, session, profile, refreshProfile, memberships, membershipsReady,
      membershipsFailed, refreshMemberships, ageStatus, refreshAgeStatus, validWsId, workspace, setWsId, members, refreshMembers,
      me, perm, canView, canComment, canEdit, versions, peers, trackPath, ownerName, hasCaseload, entitlement,
      refreshEntitlement,
    ],
  )

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>
}

export function useWorkspace(): Ctx {
  const ctx = useContext(WorkspaceContext)
  if (!ctx) throw new Error('useWorkspace outside WorkspaceProvider')
  return ctx
}

/** Version counter for a table — put in a useEffect dep list to refetch on live changes. */
export function useTableVersion(...tables: string[]): number {
  const { versions } = useWorkspace()
  return tables.reduce((sum, t) => sum + (versions[t] ?? 0), 0)
}
