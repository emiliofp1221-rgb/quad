import { useCallback, useEffect, useRef, useState } from 'react'
import { Ban, Check, Copy as CopyIcon, Link2, UserX } from 'lucide-react'
import {
  createEssayShare,
  kickShareGuest,
  listEssayShares,
  revokeEssayShare,
  shareLink,
} from '../../../lib/shares'
import { cls, fmtAgo } from '../../../lib/utils'
import { Avatar, Dialog, Spinner, useToast } from '../../../components/ui'
import type { EssayShare, EssayShareMember } from '../../../lib/types'

const ACCESS_LABELS: Record<EssayShare['access'], string> = {
  view: 'View only',
  comment: 'Comment & suggest',
  edit: 'Full edit',
}

/**
 * Create and manage share-just-this-essay links. Links are multi-use — one
 * link can be dropped in a groupchat and each person redeems it themselves.
 */
export default function ShareDialog({
  essayId,
  workspaceId,
  userId,
  essayTitle,
  onClose,
}: {
  essayId: string
  workspaceId: string
  userId: string
  essayTitle: string
  onClose: () => void
}) {
  const toast = useToast()
  const [shares, setShares] = useState<EssayShare[]>([])
  const [members, setMembers] = useState<
    Array<EssayShareMember & { profile?: { name: string; email: string } }>
  >([])
  const [loaded, setLoaded] = useState(false)
  const [access, setAccess] = useState<EssayShare['access']>('comment')
  const [label, setLabel] = useState('')
  const [creating, setCreating] = useState(false)
  // Guards create() against a second press while one is in flight; the
  // button stays focusable (aria-disabled), so Enter still reaches it.
  const creatingRef = useRef(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  // After a create, focus moves to the new link's copy button (#193).
  const [focusShareId, setFocusShareId] = useState<string | null>(null)
  const newCopyRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!focusShareId) return
    newCopyRef.current?.focus()
    setFocusShareId(null)
  }, [focusShareId])

  const load = useCallback(async () => {
    const { shares, members } = await listEssayShares(essayId)
    setShares(shares)
    setMembers(members)
    setLoaded(true)
  }, [essayId])

  useEffect(() => {
    load()
  }, [load])

  async function create() {
    if (creatingRef.current) return
    creatingRef.current = true
    setCreating(true)
    try {
      const share = await createEssayShare({
        essayId,
        workspaceId,
        createdBy: userId,
        access,
        label: label.trim() || undefined,
      })
      setLabel('')
      await load()
      setFocusShareId(share.id)
      await copy(share)
    } catch {
      toast('Could not create the link')
    } finally {
      creatingRef.current = false
      setCreating(false)
    }
  }

  async function copy(share: EssayShare) {
    try {
      await navigator.clipboard.writeText(shareLink(share.token))
      setCopiedId(share.id)
      setTimeout(() => setCopiedId((c) => (c === share.id ? null : c)), 2000)
    } catch {
      toast('Copy failed — the link is shown below')
    }
  }

  async function revoke(share: EssayShare) {
    await revokeEssayShare(share.id)
    toast('Link revoked — everyone who used it loses access')
    load()
  }

  async function kick(m: EssayShareMember & { profile?: { name: string } }) {
    await kickShareGuest(m.share_id, m.user_id)
    toast(`${m.profile?.name ?? 'Guest'} removed`)
    load()
  }

  const liveShares = shares.filter((s) => !s.revoked)
  const deadShares = shares.filter((s) => s.revoked)

  return (
    <Dialog
      title={
        <span>
          <Link2 className="inline-icon" style={{ width: 15, height: 15, verticalAlign: '-2px' }} /> Share “{essayTitle}”
        </span>
      }
      onClose={onClose}
      wide
      footer={
        <button className="btn btn-ghost" onClick={onClose}>
          Done
        </button>
      }
    >
      <p className="u-sm u-muted" style={{ marginTop: -4 }}>
        Anyone with a link sees <strong>only this essay</strong> — never the workspace's schools,
        deadlines, or anything else. Links work for any number of people; each person signs in with
        just their name and email.
      </p>

      <div className="u-row" style={{ gap: 8, margin: '12px 0', flexWrap: 'wrap' }}>
        <select
          className="select"
          style={{ width: 'auto' }}
          value={access}
          onChange={(e) => setAccess(e.target.value as EssayShare['access'])}
          aria-label="Link access level"
        >
          {Object.entries(ACCESS_LABELS).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <input
          className="input"
          style={{ flex: 1, minWidth: 140 }}
          placeholder="Label (optional) — “Friends groupchat”, “Ms. Rivera”…"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
        {/* aria-disabled while busy, not disabled: a disabled button drops
            keyboard focus to <body> (#26, #193). create() returns early. */}
        <button className="btn btn-primary" onClick={create} aria-disabled={creating || undefined}>
          <Link2 /> Create link
        </button>
      </div>

      {!loaded ? (
        <Spinner />
      ) : liveShares.length === 0 && deadShares.length === 0 ? (
        <p className="u-sm u-muted">No links yet — create one above and send it to anyone.</p>
      ) : (
        <div className="u-stack" style={{ gap: 10 }}>
          {liveShares.map((s) => {
            const guests = members.filter((m) => m.share_id === s.id)
            return (
              <div key={s.id} className="card card-pad share-row">
                <div className="u-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <span className="chip chip-neutral">{ACCESS_LABELS[s.access]}</span>
                  {s.label && <strong className="u-sm">{s.label}</strong>}
                  <time className="u-xs u-faint">{fmtAgo(s.created_at)}</time>
                  <span className="u-row" style={{ gap: 6, marginLeft: 'auto' }}>
                    <button
                      ref={s.id === focusShareId ? newCopyRef : undefined}
                      className={cls('btn btn-sm', copiedId === s.id ? 'btn-primary' : 'btn-secondary')}
                      onClick={() => copy(s)}
                    >
                      {copiedId === s.id ? <Check /> : <CopyIcon />} {copiedId === s.id ? 'Copied' : 'Copy link'}
                    </button>
                    <button className="btn btn-ghost btn-sm" onClick={() => revoke(s)} data-tip="Everyone loses access">
                      <Ban /> Revoke
                    </button>
                  </span>
                </div>
                <code className="share-url u-xs">{shareLink(s.token)}</code>
                {guests.length > 0 && (
                  <div className="u-stack" style={{ gap: 6, marginTop: 8 }}>
                    <div className="u-caps">Joined ({guests.length})</div>
                    {guests.map((m) => (
                      <div key={m.user_id} className="u-row" style={{ gap: 7 }}>
                        <Avatar name={m.profile?.name ?? '?'} size="sm" />
                        <span className="u-sm">{m.profile?.name ?? 'Guest'}</span>
                        <span className="u-xs u-faint">{m.profile?.email}</span>
                        <button
                          className="btn-icon"
                          style={{ marginLeft: 'auto' }}
                          aria-label={`Remove ${m.profile?.name ?? 'guest'}`}
                          data-tip="Remove"
                          onClick={() => kick(m)}
                        >
                          <UserX />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
          {deadShares.length > 0 && (
            <details className="resolved-fold">
              <summary>{deadShares.length} revoked</summary>
              {deadShares.map((s) => (
                <div key={s.id} className="u-row u-sm u-muted" style={{ gap: 8, padding: '4px 0' }}>
                  <Ban style={{ width: 12, height: 12 }} />
                  {s.label || ACCESS_LABELS[s.access]} · {fmtAgo(s.created_at)}
                </div>
              ))}
            </details>
          )}
        </div>
      )}
    </Dialog>
  )
}
