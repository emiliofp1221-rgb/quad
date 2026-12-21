import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ArrowLeft, MessageSquare, MoreVertical, Plus, Send, Trash2, Users } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useWorkspace, useTableVersion } from '../lib/workspace-context'
import {
  openGroupConversation,
  openDirectConversation,
  markConversationRead,
} from '../lib/chat'
import { notifyUsers } from '../lib/activity'
import { fmtAgo, fmtDate } from '../lib/utils'
import { CHAT_COPY } from '../lib/chat-copy'
import { Avatar, ConfirmDialog, EmptyState, Menu, Spinner, useToast } from '../components/ui'
import type { ChatMessage, Conversation, ConversationParticipant, ChatRead } from '../lib/types'

/** Day label for the divider between messages sent on different days. */
function dayLabel(iso: string): string {
  const d = new Date(iso)
  const today = new Date()
  const y = new Date()
  y.setDate(today.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return 'Today'
  if (d.toDateString() === y.toDateString()) return 'Yesterday'
  return fmtDate(iso)
}

function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

export default function ChatPage() {
  const { wsId, workspace, members, memberships, session, ownerName, isOwner } = useWorkspace()
  const toast = useToast()
  const userId = session?.user.id ?? null
  const version = useTableVersion('chat_messages', 'conversations', 'conversation_participants')

  const [convos, setConvos] = useState<Conversation[]>([])
  const [participants, setParticipants] = useState<ConversationParticipant[]>([])
  const [recent, setRecent] = useState<ChatMessage[]>([])
  const [reads, setReads] = useState<ChatRead[]>([])
  const [ready, setReady] = useState(false)

  const [activeId, setActiveId] = useState<string | null>(null)
  const [thread, setThread] = useState<ChatMessage[]>([])
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [picking, setPicking] = useState(false)
  const [mobilePane, setMobilePane] = useState<'list' | 'thread'>('list')
  const [confirmDel, setConfirmDel] = useState<ChatMessage | null>(null)
  const [clearing, setClearing] = useState(false)

  const scrollRef = useRef<HTMLDivElement>(null)

  /* #190: ?with=<userId> names the one person this visit is for (set by
     StudentChatRedirect for every "Message {Name}" door). While it is being
     resolved the team chat is NOT selected, so a reply can't go to the family
     group by accident. It is resolved once per workspace + person: after that
     the list works as usual, and a reload resolves it again (same thread). */
  const [searchParams] = useSearchParams()
  const withUser = searchParams.get('with')
  const targetKey = wsId && withUser ? `${wsId}:${withUser}` : null
  const [targetDone, setTargetDone] = useState<string | null>(null)
  const targetPending = targetKey !== null && targetDone !== targetKey
  const targetStarted = useRef<string | null>(null)
  const currentTarget = useRef<string | null>(targetKey)
  currentTarget.current = targetKey

  /* ---------- load the workspace's chat state ---------- */
  const load = useCallback(async () => {
    if (!wsId) return
    // Make sure the team chat exists so it can be selected and posted to.
    await openGroupConversation(wsId).catch(() => {})
    const [c, p, m, r] = await Promise.all([
      supabase.from('conversations').select('*').eq('workspace_id', wsId),
      supabase.from('conversation_participants').select('*').eq('workspace_id', wsId),
      supabase
        .from('chat_messages')
        .select('*')
        .eq('workspace_id', wsId)
        .order('created_at', { ascending: false })
        .limit(400),
      supabase.from('chat_reads').select('*').eq('workspace_id', wsId),
    ])
    setConvos((c.data as Conversation[]) ?? [])
    setParticipants((p.data as ConversationParticipant[]) ?? [])
    setRecent((m.data as ChatMessage[]) ?? [])
    setReads((r.data as ChatRead[]) ?? [])
    setReady(true)
  }, [wsId])

  useEffect(() => {
    setReady(false)
    setActiveId(null)
    load()
  }, [load])

  // Refetch previews/unread when realtime fires.
  useEffect(() => {
    if (ready) load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version])

  const group = useMemo(() => convos.find((c) => c.kind === 'group') ?? null, [convos])

  /* ---------- default selection: the team chat ----------
     Not while a ?with= target is still being resolved (#190). */
  useEffect(() => {
    if (!activeId && group && !targetPending) setActiveId(group.id)
  }, [group, activeId, targetPending])

  /* ---------- load the active thread's full history ---------- */
  const loadThread = useCallback(async () => {
    if (!activeId) {
      setThread([])
      return
    }
    const { data } = await supabase
      .from('chat_messages')
      .select('*')
      .eq('conversation_id', activeId)
      .order('created_at', { ascending: true })
      .limit(1000)
    setThread((data as ChatMessage[]) ?? [])
  }, [activeId])

  useEffect(() => {
    loadThread()
  }, [loadThread, version])

  // Mark the open conversation read whenever it or its messages change.
  useEffect(() => {
    if (activeId && wsId && userId && thread.length > 0) {
      markConversationRead(activeId, wsId, userId)
    }
  }, [activeId, wsId, userId, thread.length])

  // Keep the transcript pinned to the latest message.
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [thread, activeId])

  /* ---------- helpers ---------- */
  const nameOf = useCallback(
    (uid: string | null) => {
      if (!uid) return 'Former member'
      const m = members.find((x) => x.user_id === uid)
      return m?.profile?.name ?? 'Member'
    },
    [members],
  )

  const otherOf = useCallback(
    (convo: Conversation): string | null => {
      if (convo.kind !== 'direct') return null
      const ps = participants.filter((p) => p.conversation_id === convo.id)
      return ps.find((p) => p.user_id !== userId)?.user_id ?? null
    },
    [participants, userId],
  )

  const titleOf = useCallback(
    (convo: Conversation): string => {
      if (convo.kind === 'group') {
        return ownerName ? `${ownerName}'s team` : workspace?.name ?? 'Team chat'
      }
      return nameOf(otherOf(convo))
    },
    [ownerName, workspace, nameOf, otherOf],
  )

  const lastMessageOf = useCallback(
    (convId: string): ChatMessage | null =>
      recent.find((m) => m.conversation_id === convId) ?? null,
    [recent],
  )

  const unreadOf = useCallback(
    (convId: string): number => {
      const readAt = reads.find((r) => r.conversation_id === convId)?.last_read_at
      const since = readAt ? new Date(readAt).getTime() : 0
      return recent.filter(
        (m) =>
          m.conversation_id === convId &&
          m.author_id !== userId &&
          new Date(m.created_at).getTime() > since,
      ).length
    },
    [recent, reads, userId],
  )

  // Direct threads, newest-active first.
  const dms = useMemo(() => {
    return convos
      .filter((c) => c.kind === 'direct')
      .sort((a, b) => {
        const la = lastMessageOf(a.id)?.created_at ?? a.created_at
        const lb = lastMessageOf(b.id)?.created_at ?? b.created_at
        return lb.localeCompare(la)
      })
  }, [convos, lastMessageOf])

  // Members you don't yet have a direct thread with (excluding yourself).
  const messageable = useMemo(() => {
    const withDm = new Set(dms.map((c) => otherOf(c)).filter(Boolean) as string[])
    return members.filter((m) => m.user_id !== userId && !withDm.has(m.user_id))
  }, [members, dms, otherOf, userId])

  const active = convos.find((c) => c.id === activeId) ?? null

  /* ---------- #190: open the direct thread with ?with= ----------
     Falls back to the team chat when the person is not a member of this
     workspace, is the viewer, or the get-or-create RPC fails (with the usual
     toast). Nothing is sent: this only chooses which thread is selected. */
  useEffect(() => {
    if (!targetPending || !targetKey || !withUser || !ready || !wsId || !userId) return
    if (targetStarted.current === targetKey) return
    // Wait for this workspace's members (they always include the viewer).
    const here = members.filter((m) => m.workspace_id === wsId)
    if (!here.some((m) => m.user_id === userId)) return
    const key = targetKey
    targetStarted.current = key
    const finish = (id: string | null) => {
      if (currentTarget.current !== key) return
      if (id) {
        setActiveId(id)
        setMobilePane('thread')
      }
      setTargetDone(key)
    }
    if (withUser === userId || !here.some((m) => m.user_id === withUser)) {
      finish(null)
      return
    }
    const existing = convos.find((c) => c.kind === 'direct' && otherOf(c) === withUser)
    if (existing) {
      finish(existing.id)
      return
    }
    openDirectConversation(wsId, withUser)
      .then(async (id) => {
        if (!id) throw new Error('no conversation id')
        await load()
        finish(id)
      })
      .catch(() => {
        if (currentTarget.current !== key) return
        toast('Could not start conversation')
        finish(null)
      })
  }, [targetPending, targetKey, withUser, ready, wsId, userId, members, convos, otherOf, load, toast])

  /* ---------- actions ---------- */
  function selectConvo(id: string) {
    setActiveId(id)
    setMobilePane('thread')
    setPicking(false)
  }

  async function startDm(otherUserId: string) {
    if (!wsId) return
    try {
      const id = await openDirectConversation(wsId, otherUserId)
      await load()
      selectConvo(id)
    } catch {
      toast('Could not start conversation')
    }
  }

  async function send() {
    const body = text.trim()
    if (!body || !active || !wsId || !userId || sending) return
    setSending(true)
    const { error } = await supabase.from('chat_messages').insert({
      conversation_id: active.id,
      workspace_id: wsId,
      author_id: userId,
      body,
    })
    setSending(false)
    if (error) {
      toast('Message not sent')
      return
    }
    setText('')
    await markConversationRead(active.id, wsId, userId)
    // Notify — the other person in a DM, or everyone else in the team chat.
    const myName = members.find((m) => m.user_id === userId)?.profile?.name ?? 'Someone'
    const targets: Array<string | null> =
      active.kind === 'direct'
        ? [otherOf(active)]
        : members.filter((m) => m.user_id !== userId).map((m) => m.user_id)
    notifyUsers({
      workspaceId: wsId,
      actorId: userId,
      userIds: targets,
      kind: 'chat',
      title:
        active.kind === 'direct'
          ? `${myName} messaged you`
          : `${myName} posted in ${titleOf(active)}`,
      body: body.length > 90 ? body.slice(0, 90) + '…' : body,
      link: '/app/chat',
    })
    loadThread()
  }

  /* ---------- deleting messages ----------
     RLS lets you delete your own messages; the workspace owner can additionally
     delete any message (migration 000033), which is what powers "Clear
     conversation" on the shared team chat. */
  async function deleteMessage(m: ChatMessage) {
    // Optimistic: drop it from the open thread and the previews at once.
    setThread((t) => t.filter((x) => x.id !== m.id))
    setRecent((r) => r.filter((x) => x.id !== m.id))
    const { error } = await supabase.from('chat_messages').delete().eq('id', m.id)
    if (error) {
      toast('Could not delete the message')
      loadThread()
      load()
    }
  }

  async function clearConversation() {
    if (!active) return
    setThread([])
    setRecent((r) => r.filter((x) => x.conversation_id !== active.id))
    const { error } = await supabase.from('chat_messages').delete().eq('conversation_id', active.id)
    if (error) toast('Could not clear the conversation')
    await Promise.all([loadThread(), load()])
  }

  if (!ready) {
    return (
      <div className="page" style={{ display: 'grid', placeItems: 'center', minHeight: 320 }}>
        <Spinner label="Loading messages…" />
      </div>
    )
  }

  return (
    <div className={`psheet wide page chat-page rise-in ${mobilePane === 'thread' ? 'show-thread' : ''}`}>
      {/* ---------- conversation list ---------- */}
      <aside className="chat-list">
        <div className="chat-list-head">
          <h1 className="page-title" style={{ fontSize: 20 }}>
            {CHAT_COPY.heading}
            {/* #91: with 2+ workspaces, say which student this covers. Derived
                from context: the owner's full name, else the masthead's name. */}
            {memberships.length >= 2 &&
              (() => {
                const who =
                  members
                    .find((m) => m.role === 'owner' && m.workspace_id === wsId)
                    ?.profile?.name?.trim() || workspace?.name?.trim()
                return who ? (
                  <span className="chat-list-who">
                    <span className="visually-hidden">{CHAT_COPY.forWho}</span>
                    {who}
                  </span>
                ) : null
              })()}
          </h1>
          <button
            className="btn-icon"
            aria-label="New message"
            data-tip="New message"
            onClick={() => setPicking((p) => !p)}
          >
            <Plus />
          </button>
        </div>

        {picking && (
          <div className="chat-picker">
            <div className="chat-picker-label">Start a conversation</div>
            {messageable.length === 0 ? (
              <p className="u-sm u-muted" style={{ padding: '4px 12px 10px' }}>
                You already have a thread with everyone here.
              </p>
            ) : (
              messageable.map((m) => (
                <button
                  key={m.user_id}
                  className="chat-picker-item"
                  onClick={() => startDm(m.user_id)}
                >
                  <Avatar name={m.profile?.name ?? 'Member'} size="sm" />
                  <span className="u-truncate">{m.profile?.name ?? 'Member'}</span>
                </button>
              ))
            )}
          </div>
        )}

        <div className="chat-convos">
          {group && (
            <ConvoRow
              icon={<Users />}
              title={titleOf(group)}
              subtitle={
                lastMessageOf(group.id)
                  ? `${nameOf(lastMessageOf(group.id)!.author_id).split(' ')[0]}: ${lastMessageOf(group.id)!.body}`
                  : 'Everyone in this workspace'
              }
              time={lastMessageOf(group.id)?.created_at ?? null}
              unread={unreadOf(group.id)}
              active={activeId === group.id}
              onClick={() => selectConvo(group.id)}
            />
          )}

          {dms.length > 0 && <div className="chat-section">Direct messages</div>}
          {dms.map((c) => {
            const last = lastMessageOf(c.id)
            return (
              <ConvoRow
                key={c.id}
                avatarName={titleOf(c)}
                title={titleOf(c)}
                subtitle={last ? last.body : 'No messages yet'}
                time={last?.created_at ?? null}
                unread={unreadOf(c.id)}
                active={activeId === c.id}
                onClick={() => selectConvo(c.id)}
              />
            )
          })}
        </div>
      </aside>

      {/* ---------- active thread ---------- */}
      <section className="chat-thread">
        {!active ? (
          <div className="chat-empty">
            <EmptyState icon={<MessageSquare />} title="Your conversations">
              Pick the team chat or a person to start talking.
            </EmptyState>
          </div>
        ) : (
          <>
            <header className="chat-thread-head">
              <button
                className="btn-icon chat-back"
                aria-label="Back"
                onClick={() => setMobilePane('list')}
              >
                <ArrowLeft />
              </button>
              {active.kind === 'group' ? (
                <span className="chat-thread-avatar group">
                  <Users />
                </span>
              ) : (
                <Avatar name={titleOf(active)} />
              )}
              <div className="chat-thread-id">
                <strong>{titleOf(active)}</strong>
                <span className="u-xs u-faint">
                  {active.kind === 'group'
                    ? `${members.length} ${members.length === 1 ? 'person' : 'people'}`
                    : 'Direct message'}
                </span>
              </div>
              {isOwner && thread.length > 0 && (
                <Menu
                  align="right"
                  trigger={(open, toggle) => (
                    <button
                      className="btn-icon chat-thread-menu"
                      onClick={toggle}
                      aria-expanded={open}
                      aria-label="Conversation options"
                      data-tip="Conversation options"
                    >
                      <MoreVertical />
                    </button>
                  )}
                >
                  {(close) => (
                    <button
                      className="menu-item danger"
                      onClick={() => {
                        close()
                        setClearing(true)
                      }}
                    >
                      <Trash2 /> Clear conversation
                    </button>
                  )}
                </Menu>
              )}
            </header>

            <div className="chat-scroll" ref={scrollRef}>
              {thread.length === 0 && (
                <p className="u-sm u-muted" style={{ textAlign: 'center', margin: 'auto' }}>
                  No messages yet. Say hello 👋
                </p>
              )}
              {thread.map((m, i) => {
                const prev = thread[i - 1]
                const showDay = !prev || dayLabel(prev.created_at) !== dayLabel(m.created_at)
                const mine = m.author_id === userId
                // Group consecutive messages from the same author.
                const grouped =
                  prev &&
                  prev.author_id === m.author_id &&
                  !showDay &&
                  new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() < 5 * 60_000
                return (
                  <div key={m.id}>
                    {showDay && <div className="chat-day">{dayLabel(m.created_at)}</div>}
                    <div className={`chat-msg ${mine ? 'mine' : ''} ${grouped ? 'grouped' : ''}`}>
                      {!mine && !grouped && active.kind === 'group' && (
                        <Avatar name={nameOf(m.author_id)} size="sm" />
                      )}
                      {!mine && grouped && active.kind === 'group' && (
                        <span className="chat-avatar-gap" />
                      )}
                      <div className="chat-bubble-wrap">
                        {!mine && !grouped && active.kind === 'group' && (
                          <span className="chat-msg-author">{nameOf(m.author_id)}</span>
                        )}
                        <div className="chat-bubble" title={clockTime(m.created_at)}>
                          {m.body}
                        </div>
                      </div>
                      {(mine || isOwner) && (
                        <button
                          className="chat-msg-del"
                          aria-label="Delete message"
                          data-tip="Delete"
                          onClick={() => setConfirmDel(m)}
                        >
                          <Trash2 />
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>

            <div className="chat-composer">
              <textarea
                className="textarea"
                placeholder={`Message ${titleOf(active)}…`}
                value={text}
                rows={1}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    send()
                  }
                }}
              />
              <button
                className="btn btn-primary"
                aria-label="Send"
                onClick={send}
                disabled={sending || !text.trim()}
              >
                <Send />
              </button>
            </div>
          </>
        )}
      </section>

      {confirmDel && (
        <ConfirmDialog
          title="Delete this message?"
          message="It will be removed for everyone in this conversation."
          confirmLabel="Delete"
          onConfirm={() => deleteMessage(confirmDel)}
          onClose={() => setConfirmDel(null)}
        />
      )}
      {clearing && active && (
        <ConfirmDialog
          title="Clear this conversation?"
          message={`Every message in ${titleOf(active)} will be permanently deleted for everyone. This can't be undone.`}
          confirmLabel="Clear all messages"
          onConfirm={clearConversation}
          onClose={() => setClearing(false)}
        />
      )}
    </div>
  )
}

function ConvoRow({
  icon,
  avatarName,
  title,
  subtitle,
  time,
  unread,
  active,
  onClick,
}: {
  icon?: React.ReactNode
  avatarName?: string
  title: string
  subtitle: string
  time: string | null
  unread: number
  active: boolean
  onClick: () => void
}) {
  return (
    <button className={`chat-convo ${active ? 'active' : ''}`} onClick={onClick}>
      {icon ? (
        <span className="chat-thread-avatar group sm">{icon}</span>
      ) : (
        <Avatar name={avatarName ?? title} />
      )}
      <div className="chat-convo-main">
        <div className="chat-convo-top">
          <strong className="u-truncate">{title}</strong>
          {time && <time className="u-xs u-faint">{fmtAgo(time)}</time>}
        </div>
        <div className="chat-convo-sub">
          <span className="u-truncate">{subtitle}</span>
          {unread > 0 && <span className="chat-unread">{unread > 9 ? '9+' : unread}</span>}
        </div>
      </div>
    </button>
  )
}
