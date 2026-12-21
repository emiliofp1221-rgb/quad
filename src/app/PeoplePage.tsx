import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Briefcase,
  Copy,
  Crown,
  GraduationCap,
  HeartHandshake,
  KeyRound,
  Link2,
  LogOut,
  Plus,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useWorkspace, useTableVersion } from '../lib/workspace-context'
import { INVITE_OWNER_ONLY } from './people-copy'
import {
  MODULES,
  MODULE_LABELS,
  ROLE_LABELS,
  defaultPerm,
  effectivePerm,
} from '../lib/permissions'
import { createInvite, createInviteCode, inviteLink } from '../lib/invites'
import { logActivity } from '../lib/activity'
import { cls, fmtAgo } from '../lib/utils'
import { Avatar, ConfirmDialog, Dialog, EmptyState, useToast } from '../components/ui'
import type { Invite, PermLevel, Role, WorkspaceMember } from '../lib/types'

const LEVELS: Array<{ value: PermLevel; label: string }> = [
  { value: 'none', label: 'Hidden' },
  { value: 'view', label: 'View' },
  { value: 'comment', label: 'Comment' },
  { value: 'edit', label: 'Edit' },
]

const ROLE_ICONS: Record<Role, React.ReactNode> = {
  owner: <Crown />,
  supporter: <HeartHandshake />,
  advisor: <Briefcase />,
  teacher: <GraduationCap />,
  viewer: <Users />,
}

function InviteDialog({ onClose }: { onClose: () => void }) {
  const { wsId, session, workspace } = useWorkspace()
  const toast = useToast()
  const [kind, setKind] = useState<'link' | 'code'>('link')
  const [role, setRole] = useState<'supporter' | 'advisor' | 'teacher' | 'viewer'>('supporter')
  const [label, setLabel] = useState('')
  const [url, setUrl] = useState<string | null>(null)
  const [code, setCode] = useState<string | null>(null)
  const [codeExpires, setCodeExpires] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Guards make/makeCode against a second press while one is in flight; the
  // Create button stays focusable (aria-disabled), so Enter still reaches it.
  const busyRef = useRef(false)
  // The result view replaces the focused Create button, so focus moves to
  // its copy control once it mounts (#193).
  const resultCopyRef = useRef<HTMLButtonElement | null>(null)
  const [now, setNow] = useState(() => Date.now())

  // Tick a countdown while a fresh code is on screen.
  useEffect(() => {
    if (!code) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [code])

  async function make() {
    if (!wsId || !session) return
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      const invite = await createInvite({
        workspaceId: wsId,
        createdBy: session.user.id,
        role,
        label: label.trim() || undefined,
      })
      const link = inviteLink(invite.token)
      setUrl(link)
      await navigator.clipboard.writeText(link).catch(() => {})
      logActivity({
        workspaceId: wsId,
        actorId: session.user.id,
        verb: 'invite_created',
        summary: `created a ${ROLE_LABELS[role].toLowerCase()} invite${label.trim() ? ` for ${label.trim()}` : ''}`,
      })
    } catch {
      toast('Could not create invite')
    }
    busyRef.current = false
    setBusy(false)
  }

  async function makeCode() {
    if (!wsId || !session) return
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      const res = await createInviteCode(wsId, role)
      setCode(res.code)
      setCodeExpires(res.expires_at)
      setNow(Date.now())
      await navigator.clipboard.writeText(res.code).catch(() => {})
      logActivity({
        workspaceId: wsId,
        actorId: session.user.id,
        verb: 'invite_created',
        summary: `created a ${ROLE_LABELS[role].toLowerCase()} join code`,
      })
    } catch {
      toast('Could not create code')
    }
    busyRef.current = false
    setBusy(false)
  }

  const done = url || code
  useEffect(() => {
    if (done) resultCopyRef.current?.focus()
  }, [done])
  const remainingMs = codeExpires ? new Date(codeExpires).getTime() - now : 0
  const mm = Math.max(0, Math.floor(remainingMs / 60000))
  const ss = Math.max(0, Math.floor((remainingMs % 60000) / 1000))

  return (
    <Dialog
      title="Invite someone"
      onClose={onClose}
      footer={
        done ? (
          <button className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        ) : (
          <>
            <button className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
            {/* aria-disabled while busy, not disabled: a disabled button drops
                keyboard focus to <body> (#26, #193). make/makeCode return early. */}
            {kind === 'link' ? (
              <button className="btn btn-primary" onClick={make} aria-disabled={busy || undefined}>
                <Link2 /> Create link
              </button>
            ) : (
              <button className="btn btn-primary" onClick={makeCode} aria-disabled={busy || undefined}>
                <KeyRound /> Create code
              </button>
            )}
          </>
        )
      }
    >
      {url ? (
        <>
          <p className="u-muted">
            Send this link to your invitee. It's single-use and expires in 30 days.
          </p>
          <div className="invite-link-row">
            <span className="chip chip-neutral">{ROLE_LABELS[role]}</span>
            <code>{url}</code>
            <button
              ref={resultCopyRef}
              className="btn-icon"
              aria-label="Copy link"
              onClick={() => {
                navigator.clipboard.writeText(url)
                toast('Copied')
              }}
            >
              <Copy />
            </button>
          </div>
        </>
      ) : code ? (
        <>
          <p className="u-muted">
            Read this code to your invitee — they enter it under “Join workspace”. It's
            single-use and expires in 15 minutes.
          </p>
          <div className="invite-link-row">
            <span className="chip chip-neutral">{ROLE_LABELS[role]}</span>
            <code className="join-code">{code}</code>
            <button
              ref={resultCopyRef}
              className="btn-icon"
              aria-label="Copy code"
              onClick={() => {
                navigator.clipboard.writeText(code)
                toast('Copied')
              }}
            >
              <Copy />
            </button>
          </div>
          <p className="u-sm u-muted" style={{ marginTop: 8 }}>
            {remainingMs > 0
              ? `Expires in ${mm}:${String(ss).padStart(2, '0')}`
              : 'Expired — create a new code.'}
          </p>
        </>
      ) : (
        <>
          <p className="u-muted">
            Invites join <strong>{workspace?.name}</strong>. Pick the role — you can tune
            exactly what they see afterward.
          </p>
          <div className="seg" role="tablist" aria-label="Invite type" style={{ marginBottom: 14 }}>
            <button
              role="tab"
              aria-pressed={kind === 'link'}
              onClick={() => setKind('link')}
            >
              Link
            </button>
            <button
              role="tab"
              aria-pressed={kind === 'code'}
              onClick={() => setKind('code')}
            >
              Code
            </button>
          </div>
          <label className="field">
            <span className="field-label">Role</span>
            <select
              className="select"
              value={role}
              onChange={(e) => setRole(e.target.value as typeof role)}
            >
              <option value="supporter">{ROLE_LABELS.supporter} — or other family; can comment</option>
              <option value="advisor">{ROLE_LABELS.advisor} — or mentor; can comment, can’t see Aid &amp; costs</option>
              <option value="teacher">{ROLE_LABELS.teacher} — like a teacher; can comment on essays</option>
              <option value="viewer">{ROLE_LABELS.viewer} — read-only</option>
            </select>
          </label>
          {kind === 'link' ? (
            <label className="field">
              <span className="field-label">Who is it for? (optional)</span>
              <input
                className="input"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Mom, Coach Taylor, Ms. Chen…"
              />
            </label>
          ) : (
            <p className="u-sm u-muted">
              A 6-character code that works for 15 minutes — best when you're together or on a
              call.
            </p>
          )}
        </>
      )}
    </Dialog>
  )
}

function MemberCard({ member }: { member: WorkspaceMember }) {
  const { session, wsId, isOwner, peers, refreshMembers } = useWorkspace()
  const toast = useToast()
  const navigate = useNavigate()
  const [expanded, setExpanded] = useState(false)
  const [removing, setRemoving] = useState(false)
  const isSelf = member.user_id === session?.user.id
  const online = peers.some((p) => p.user_id === member.user_id)
  const name = member.profile?.name ?? 'Member'

  async function setPerm(module: (typeof MODULES)[number], level: PermLevel) {
    const next = { ...member.perms }
    if (level === defaultPerm(member.role, module)) delete next[module]
    else next[module] = level
    const { error } = await supabase
      .from('workspace_members')
      .update({ perms: next })
      .eq('workspace_id', member.workspace_id)
      .eq('user_id', member.user_id)
    if (error) toast('Could not update permissions')
    else {
      refreshMembers()
      if (wsId && session) {
        logActivity({
          workspaceId: wsId,
          actorId: session.user.id,
          verb: 'perms_changed',
          summary: `set ${name}'s ${MODULE_LABELS[module].toLowerCase()} access to ${level}`,
        })
      }
    }
  }

  async function remove() {
    const { error } = await supabase
      .from('workspace_members')
      .delete()
      .eq('workspace_id', member.workspace_id)
      .eq('user_id', member.user_id)
    if (error) {
      toast('Could not remove member')
      return
    }
    if (isSelf) {
      navigate('/app')
      window.location.reload()
    } else {
      refreshMembers()
      toast(`${name} removed`)
    }
  }

  return (
    <div className="card member-card">
      <div className="member-row">
        <div style={{ position: 'relative' }}>
          <Avatar name={name} size="lg" />
          {online && <span className="online-dot" title="Online now" />}
        </div>
        <div className="member-id">
          <strong>
            {name}
            {isSelf && <span className="u-faint u-xs"> (you)</span>}
          </strong>
          {/* Optional label the owner sets in Settings → Workspace. */}
          {member.title && <span className="u-xs u-faint">{member.title}</span>}
          <span className="u-sm u-muted">{member.profile?.email}</span>
        </div>
        <span className={`chip ${member.role === 'owner' ? 'chip-safety' : member.role === 'advisor' ? 'chip-sky' : member.role === 'supporter' ? 'chip-target' : member.role === 'teacher' ? 'chip-plum' : 'chip-neutral'}`}>
          {ROLE_ICONS[member.role]}
          {ROLE_LABELS[member.role]}
        </span>
        {/* The owner can open anyone's grid; everyone else can open their OWN,
            read-only. This page promises "exactly what each person can see and
            do" and showed a non-owner four names against four bare words — so a
            collaborator could not learn which modules were hidden from them,
            that an override existed, or what to ask for. One consultant spent
            thirty minutes concluding "Quad doesn't do money" and hand-rebuilt a
            feature that already existed, because denied nav items are dropped
            silently. */}
        {member.role !== 'owner' && (isOwner || isSelf) && (
          <button className="btn btn-ghost btn-sm" onClick={() => setExpanded((e) => !e)}>
            <ShieldCheck /> {expanded ? 'Hide access' : isOwner ? 'Access' : 'Your access'}
          </button>
        )}
        {(isOwner || isSelf) && member.role !== 'owner' && (
          <button
            className="btn-icon"
            aria-label={isSelf ? 'Leave workspace' : 'Remove member'}
            data-tip={isSelf ? 'Leave workspace' : 'Remove'}
            onClick={() => setRemoving(true)}
          >
            {isSelf ? <LogOut /> : <Trash2 />}
          </button>
        )}
      </div>

      {expanded && member.role !== 'owner' && (
        <>
          <div className="perm-grid">
            {MODULES.map((m) => {
              const level = effectivePerm(member, m)
              const isDefault = member.perms?.[m] == null
              return (
                <label className="perm-row" key={m}>
                  <span>
                    {MODULE_LABELS[m]}
                    {!isDefault && <em className="u-faint"> · custom</em>}
                  </span>
                  {isOwner ? (
                    <select
                      className="select"
                      value={level}
                      onChange={(e) => setPerm(m, e.target.value as PermLevel)}
                    >
                      {LEVELS.map((l) => (
                        <option key={l.value} value={l.value}>
                          {l.label}
                          {defaultPerm(member.role, m) === l.value ? ' (default)' : ''}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className={cls('tag', level === 'none' && 'quiet')}>
                      {LEVELS.find((l) => l.value === level)?.label ?? level}
                    </span>
                  )}
                </label>
              )
            })}
            {/* Not a module, and that is exactly why it needed saying: chat and
                presence are gated by MEMBERSHIP, not by perm_level(), so no row
                above governs them and nobody could tell whether a DM was private
                from the counselor who set the workspace up. */}
            <div className="perm-row">
              <span>
                Messages &amp; presence
                <em className="u-faint"> · not a module</em>
              </span>
              <span className="tag">Everyone here</span>
            </div>
          </div>
          <p className="u-xs u-faint" style={{ padding: '0 4px 4px' }}>
            {isOwner
              ? 'Defaults come from the role; anything you change is tagged “custom”. Messages and presence are open to every member and are not per-module.'
              : 'Only the student can change these. Direct messages are private to the people in them, but everyone here can see who is online and which page they are on.'}
          </p>
        </>
      )}

      {removing && (
        <ConfirmDialog
          title={isSelf ? 'Leave workspace?' : `Remove ${name}?`}
          message={
            isSelf
              ? 'You will lose access to this workspace until you are invited again.'
              : `${name} will immediately lose access to this workspace.`
          }
          confirmLabel={isSelf ? 'Leave' : 'Remove'}
          onConfirm={remove}
          onClose={() => setRemoving(false)}
        />
      )}
    </div>
  )
}

export default function PeoplePage() {
  const { wsId, members, isOwner, ownerName } = useWorkspace()
  const toast = useToast()
  const [invites, setInvites] = useState<Invite[]>([])
  const [showInvite, setShowInvite] = useState(false)
  const inviteVersion = useTableVersion('invites', 'workspace_members')

  const loadInvites = useCallback(async () => {
    if (!wsId || !isOwner) return
    const { data } = await supabase
      .from('invites')
      .select('*')
      .eq('workspace_id', wsId)
      .eq('revoked', false)
      .is('code', null) // short-lived join codes are shown only in the invite dialog
      .order('created_at', { ascending: false })
    setInvites(((data as Invite[]) ?? []).filter((i) => i.use_count < i.max_uses))
  }, [wsId, isOwner])

  useEffect(() => {
    loadInvites()
  }, [loadInvites, inviteVersion, showInvite])

  const sorted = useMemo(() => {
    const order: Role[] = ['owner', 'supporter', 'advisor', 'teacher', 'viewer']
    return [...members].sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role))
  }, [members])

  const membersAreCurrent = !!wsId && members.length > 0 && members.every((m) => m.workspace_id === wsId)

  async function revoke(id: string) {
    await supabase.from('invites').update({ revoked: true }).eq('id', id)
    loadInvites()
    toast('Invite revoked')
  }

  return (
    <div className="psheet page rise-in">
      <div className="ph">
        <div>
          <h1 className="page-title">People</h1>
          <p className="ph-sub">
            Who's on {isOwner ? 'your' : 'the'} team — and exactly what each person can see and do.
          </p>
        </div>
        {isOwner && (
          <button className="btn btn-accent" onClick={() => setShowInvite(true)}>
            <Plus /> Invite
          </button>
        )}
        {/* members isn't cleared on a workspace switch, so isOwner and
            ownerName can still describe the previous workspace until the new
            fetch lands. Say nothing until every row is this workspace's (#150). */}
        {membersAreCurrent && !isOwner && (
          <p className="ph-note">
            {ownerName ? INVITE_OWNER_ONLY.named(ownerName) : INVITE_OWNER_ONLY.nameless}
          </p>
        )}
      </div>

      <div className="u-stack">
        {sorted.map((m) => (
          <MemberCard key={m.user_id} member={m} />
        ))}
      </div>

      {isOwner && (
        <>
          <h2 className="section-title rule-head-h">Open invites</h2>
          {invites.length === 0 ? (
            <EmptyState icon={<Link2 />} title="No open invites">
              Create an invite link to bring a parent, counselor, or mentor into this
              workspace.
            </EmptyState>
          ) : (
            <div className="u-stack">
              {invites.map((i) => (
                <div className="invite-link-row" key={i.id}>
                  <span className="chip chip-neutral">{ROLE_LABELS[i.role]}</span>
                  {i.label && <span className="u-sm u-strong">{i.label}</span>}
                  <code>{inviteLink(i.token)}</code>
                  <span className="u-faint u-xs">{fmtAgo(i.created_at)}</span>
                  <button
                    className="btn-icon"
                    aria-label="Copy"
                    data-tip="Copy link"
                    onClick={() => {
                      navigator.clipboard.writeText(inviteLink(i.token))
                      toast('Copied')
                    }}
                  >
                    <Copy />
                  </button>
                  <button
                    className="btn-icon"
                    aria-label="Revoke"
                    data-tip="Revoke"
                    onClick={() => revoke(i.id)}
                  >
                    <X />
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {showInvite && <InviteDialog onClose={() => setShowInvite(false)} />}
    </div>
  )
}
