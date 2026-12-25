import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, CornerDownRight, Lock, MessageCircle, RotateCcw, Send, Trash2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useWorkspace, useTableVersion } from '../lib/workspace-context'
import { extractMentions, logActivity, notifyUsers } from '../lib/activity'
import { fmtAgo } from '../lib/utils'
import { Avatar, ConfirmDialog, useToast } from './ui'
import type { Comment, CommentEntity, Module } from '../lib/types'
import { COMMENT_ROW_NAMES } from '../app/row-actions-copy'
import { A11Y_COPY } from '../lib/a11y-copy'

const ENTITY_MODULE: Record<CommentEntity, Module> = {
  essay: 'essays',
  school: 'schools',
  task: 'planning',
  requirement: 'planning',
  event: 'planning',
  document: 'docs',
  scholarship: 'finance',
  decision: 'decisions',
}

export function MentionComposer({
  placeholder,
  onSubmit,
  busy,
  allowPrivate,
  compact,
  autoFocus,
  allowEmpty,
  blocked,
  people,
}: {
  placeholder: string
  /** Resolve true only when the comment was saved. On false the box keeps the
      text and the private switch, so it can be sent again (#227). */
  onSubmit: (body: string, isPrivate: boolean) => Promise<boolean>
  busy?: boolean
  allowPrivate?: boolean
  compact?: boolean
  autoFocus?: boolean
  /** Permit sending with an empty body (e.g. suggestion rationale is optional). */
  allowEmpty?: boolean
  /** Refuse to send for a reason outside this box, by button or shortcut; what was typed stays. */
  blocked?: boolean
  /** Mention pool override — the guest surface has no workspace members. */
  people?: Array<{ user_id: string; name: string }>
}) {
  const { members } = useWorkspace()
  const [body, setBody] = useState('')
  const [isPrivate, setIsPrivate] = useState(false)
  const [mentionQuery, setMentionQuery] = useState<string | null>(null)
  const areaRef = useRef<HTMLTextAreaElement>(null)

  const pool = useMemo(
    () =>
      people ??
      members
        .filter((m) => m.profile)
        .map((m) => ({ user_id: m.user_id, name: m.profile!.name })),
    [people, members],
  )

  const matches = useMemo(() => {
    if (mentionQuery == null) return []
    const q = mentionQuery.toLowerCase()
    return pool.filter((p) => p.name.toLowerCase().startsWith(q)).slice(0, 4)
  }, [pool, mentionQuery])

  function handleChange(v: string) {
    setBody(v)
    const caret = areaRef.current?.selectionStart ?? v.length
    const before = v.slice(0, caret)
    const m = before.match(/@([\w ]{0,24})$/)
    setMentionQuery(m ? m[1] : null)
  }

  function insertMention(name: string) {
    const el = areaRef.current
    const caret = el?.selectionStart ?? body.length
    const before = body.slice(0, caret).replace(/@([\w ]{0,24})$/, `@${name} `)
    setBody(before + body.slice(caret))
    setMentionQuery(null)
    el?.focus()
  }

  async function submit() {
    const text = body.trim()
    if (blocked || (!text && !allowEmpty)) return
    if (!(await onSubmit(text, isPrivate))) return
    setBody('')
    setIsPrivate(false)
  }

  return (
    <div className="composer">
      <div style={{ position: 'relative', flex: 1 }}>
        <textarea
          ref={areaRef}
          className="textarea composer-input"
          style={compact ? { minHeight: 42 } : undefined}
          placeholder={placeholder}
          value={body}
          autoFocus={autoFocus}
          onChange={(e) => handleChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              submit()
            }
          }}
        />
        {matches.length > 0 && (
          <div className="menu mention-menu">
            {matches.map((m) => (
              <button key={m.user_id} className="menu-item" onClick={() => insertMention(m.name)}>
                <Avatar name={m.name} size="sm" />
                {m.name}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="composer-actions">
        {allowPrivate && (
          <button
            className={`btn btn-ghost btn-sm ${isPrivate ? 'private-on' : ''}`}
            aria-label={A11Y_COPY.privateNote}
            aria-pressed={isPrivate}
            data-tip={isPrivate ? 'Only you will see this' : 'Make private note'}
            onClick={() => setIsPrivate((p) => !p)}
          >
            <Lock /> {A11Y_COPY.privateNote}
          </button>
        )}
        <button
          className="btn btn-primary btn-sm"
          onClick={submit}
          disabled={busy || blocked || (!body.trim() && !allowEmpty)}
          aria-label="Send"
        >
          <Send /> Send
        </button>
      </div>
    </div>
  )
}

export function CommentThread({
  entityType,
  entityId,
  entityLabel,
  link,
}: {
  entityType: CommentEntity
  entityId: string
  /** Human name of the thing, used in notifications ("commented on Cornell"). */
  entityLabel: string
  /** App path used in notification links. */
  link: string
}) {
  const { wsId, session, members, canComment, canEdit, isOwner, workspace } = useWorkspace()
  const toast = useToast()
  const version = useTableVersion('comments')
  const [comments, setComments] = useState<Comment[]>([])
  const [replyTo, setReplyTo] = useState<string | null>(null)
  const [clearing, setClearing] = useState(false)
  const module = ENTITY_MODULE[entityType]
  const userId = session?.user.id

  const load = useCallback(async () => {
    if (!wsId) return
    const { data } = await supabase
      .from('comments')
      .select('*')
      .eq('entity_type', entityType)
      .eq('entity_id', entityId)
      .is('anchor', null)
      .order('created_at', { ascending: true })
    setComments((data as Comment[]) ?? [])
  }, [wsId, entityType, entityId])

  useEffect(() => {
    load()
  }, [load, version])

  const roots = comments.filter((c) => !c.parent_id)
  const childrenOf = (id: string) => comments.filter((c) => c.parent_id === id)

  /** True once the comment is saved; the notification and feed entry don't count. */
  async function post(body: string, isPrivate: boolean, parentId?: string): Promise<boolean> {
    if (!wsId || !userId) return false
    const { error } = await supabase.from('comments').insert({
      workspace_id: wsId,
      entity_type: entityType,
      entity_id: entityId,
      parent_id: parentId ?? null,
      author_id: userId,
      body,
      visibility: isPrivate ? 'private' : 'shared',
    })
    if (error) {
      toast('Could not post comment')
      return false
    }
    setReplyTo(null)
    if (!isPrivate) {
      const mentioned = extractMentions(body, members.map((m) => ({ user_id: m.user_id, name: m.profile?.name ?? '' })))
      const parentAuthor = parentId ? comments.find((c) => c.id === parentId)?.author_id : null
      const targets = new Set<string>(mentioned)
      if (workspace) targets.add(workspace.owner_id)
      if (parentAuthor) targets.add(parentAuthor)
      const myName = members.find((m) => m.user_id === userId)?.profile?.name ?? 'Someone'
      notifyUsers({
        workspaceId: wsId,
        actorId: userId,
        userIds: [...targets],
        kind: 'comment',
        title: `${myName} commented on ${entityLabel}`,
        body: body.length > 90 ? body.slice(0, 90) + '…' : body,
        link,
      })
      logActivity({
        workspaceId: wsId,
        actorId: userId,
        verb: 'commented',
        entityType,
        entityId,
        summary: `commented on ${entityLabel}`,
      })
    }
    return true
  }

  async function setStatus(c: Comment, status: 'open' | 'resolved') {
    await supabase.from('comments').update({ status }).eq('id', c.id)
  }

  async function remove(c: Comment) {
    await supabase.from('comments').delete().eq('id', c.id)
  }

  /** Wipe the whole thread. Editors only (RLS lets a module editor delete any
      comment); authors still delete their own one at a time above. */
  async function clearAll() {
    const ids = comments.map((c) => c.id)
    if (ids.length === 0) return
    setComments([])
    const { error } = await supabase.from('comments').delete().in('id', ids)
    if (error) {
      toast('Could not clear the comments')
      load()
    }
  }

  function CommentItem({ c, depth }: { c: Comment; depth: number }) {
    const author = members.find((m) => m.user_id === c.author_id)
    const name = author?.profile?.name ?? 'Former member'
    const mine = c.author_id === userId
    const resolved = c.status === 'resolved'
    return (
      <div className={`comment ${resolved ? 'resolved' : ''}`} style={{ marginLeft: depth * 26 }}>
        <Avatar name={name} size="sm" />
        <div className="comment-main">
          <div className="comment-head">
            <strong>{name}</strong>
            {c.visibility === 'private' && (
              <span className="chip chip-plum">
                <Lock /> Private
              </span>
            )}
            <time className="u-faint u-xs">{fmtAgo(c.created_at)}</time>
            <span className="comment-tools">
              {depth === 0 && canComment(module) && !resolved && (
                <button className="btn-icon" data-tip="Reply" aria-label={COMMENT_ROW_NAMES.reply(name, c.body)} onClick={() => setReplyTo(replyTo === c.id ? null : c.id)}>
                  <CornerDownRight />
                </button>
              )}
              {(mine || canEdit(module)) && depth === 0 && (
                <button
                  className="btn-icon"
                  data-tip={resolved ? 'Reopen' : 'Resolve'}
                  aria-label={resolved ? COMMENT_ROW_NAMES.reopen(name, c.body) : COMMENT_ROW_NAMES.resolve(name, c.body)}
                  onClick={() => setStatus(c, resolved ? 'open' : 'resolved')}
                >
                  {resolved ? <RotateCcw /> : <Check />}
                </button>
              )}
              {(mine || isOwner) && (
                <button className="btn-icon" data-tip="Delete" aria-label={COMMENT_ROW_NAMES.remove(name, c.body)} onClick={() => remove(c)}>
                  <Trash2 />
                </button>
              )}
            </span>
          </div>
          <p className="comment-body">{c.body}</p>
          {childrenOf(c.id).map((r) => (
            <CommentItem key={r.id} c={r} depth={depth + 1} />
          ))}
          {replyTo === c.id && (
            <MentionComposer
              compact
              autoFocus
              placeholder={`Reply to ${name}…`}
              onSubmit={(body, priv) => post(body, priv, c.id)}
            />
          )}
        </div>
      </div>
    )
  }

  const open = roots.filter((c) => c.status !== 'resolved')
  const resolved = roots.filter((c) => c.status === 'resolved')

  return (
    <div className="thread">
      <div className="u-spread" style={{ alignItems: 'center' }}>
        <h3 className="thread-title" style={{ margin: 0 }}>
          <MessageCircle /> Comments
          {open.length > 0 && <span className="side-count">{open.length}</span>}
        </h3>
        {canEdit(module) && comments.length > 0 && (
          <button
            className="btn btn-ghost btn-sm rail-clear"
            onClick={() => setClearing(true)}
            data-tip="Delete every comment here"
          >
            <Trash2 /> Clear all
          </button>
        )}
      </div>
      {open.length === 0 && resolved.length === 0 && (
        <p className="u-sm u-muted">No comments yet.</p>
      )}
      {open.map((c) => (
        <CommentItem key={c.id} c={c} depth={0} />
      ))}
      {resolved.length > 0 && (
        <details className="resolved-fold">
          <summary>{resolved.length} resolved</summary>
          {resolved.map((c) => (
            <CommentItem key={c.id} c={c} depth={0} />
          ))}
        </details>
      )}
      {canComment(module) && (
        <MentionComposer
          placeholder="Add a comment — @ to mention"
          allowPrivate
          onSubmit={(body, priv) => post(body, priv)}
        />
      )}
      {clearing && (
        <ConfirmDialog
          title="Clear all comments?"
          message={`Every comment on ${entityLabel} will be permanently deleted for everyone.`}
          confirmLabel="Clear all"
          onConfirm={clearAll}
          onClose={() => setClearing(false)}
        />
      )}
    </div>
  )
}
