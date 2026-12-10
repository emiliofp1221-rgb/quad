import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { LogIn } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useWorkspace } from '../lib/workspace-context'
import { roleWithArticle } from '../lib/permissions'
import {
  acceptInviteCode,
  getInviteCodeInfo,
  normalizeInviteCode,
  parseInviteToken,
  type InviteInfo,
} from '../lib/invites'
import { Dialog, useToast } from '../components/ui'

const REASONS: Record<string, string> = {
  not_found: 'We couldn’t find that. Double-check the code or link you were sent.',
  revoked: 'That invite was revoked by the workspace owner.',
  expired: 'That code or link has expired. Ask for a fresh one — codes last 15 minutes.',
  used: 'That invite has already been used. Ask for a fresh one.',
}

type Source = { kind: 'link'; value: string } | { kind: 'code'; value: string }

export default function JoinWorkspaceDialog({ onClose }: { onClose: () => void }) {
  const { setWsId, refreshMemberships } = useWorkspace()
  const navigate = useNavigate()
  const toast = useToast()
  const [input, setInput] = useState('')
  const [info, setInfo] = useState<InviteInfo | null>(null)
  const [source, setSource] = useState<Source | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function check() {
    const raw = input.trim()
    if (!raw) return
    setError(null)
    setBusy(true)
    try {
      const token = parseInviteToken(raw)
      if (token) {
        const { data, error: e } = await supabase.rpc('get_invite_info', { invite_token: token })
        const i = (e ? { valid: false, reason: 'not_found' } : data) as InviteInfo
        if (!i.valid) {
          setError(REASONS[i.reason ?? ''] ?? 'That link won’t work.')
        } else {
          setSource({ kind: 'link', value: token })
          setInfo(i)
        }
        return
      }
      const code = normalizeInviteCode(raw)
      if (code) {
        const i = await getInviteCodeInfo(code)
        if (!i.valid) {
          setError(REASONS[i.reason ?? ''] ?? 'That code won’t work.')
        } else {
          setSource({ kind: 'code', value: code })
          setInfo(i)
        }
        return
      }
      setError('That doesn’t look like a join code or an invite link.')
    } finally {
      setBusy(false)
    }
  }

  async function join() {
    if (!source) return
    setBusy(true)
    setError(null)
    try {
      const wsId =
        source.kind === 'link'
          ? ((await supabase.rpc('accept_invite', { invite_token: source.value })).data as string)
          : await acceptInviteCode(source.value)
      if (!wsId) throw new Error('failed')
      await refreshMemberships()
      setWsId(wsId)
      toast(`Joined ${info?.workspace_name ?? 'workspace'}`)
      onClose()
      navigate('/app')
    } catch {
      setError('Could not join — this invite may have just expired. Ask for a fresh one.')
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="Join a workspace"
      onClose={onClose}
      footer={
        info ? (
          <>
            <button
              className="btn btn-ghost"
              onClick={() => {
                setInfo(null)
                setSource(null)
              }}
            >
              Back
            </button>
            <button className="btn btn-primary" onClick={join} disabled={busy}>
              {busy ? 'Joining…' : 'Join'}
            </button>
          </>
        ) : (
          <>
            <button className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button className="btn btn-primary" onClick={check} disabled={busy || !input.trim()}>
              <LogIn /> Continue
            </button>
          </>
        )
      }
    >
      {info ? (
        <>
          <p className="u-muted">
            <strong>{info.inviter_name}</strong> invited you to join{' '}
            <strong>{info.workspace_name}</strong> as{' '}
            <strong>{roleWithArticle(info.role ?? 'viewer')}</strong>.
          </p>
          {error && (
            <div className="auth-error" style={{ marginTop: 12 }}>
              {error}
            </div>
          )}
        </>
      ) : (
        <>
          <p className="u-muted">
            Enter a join code or paste an invite link from a friend to join their college
            application workspace.
          </p>
          <label className="field">
            <span className="field-label">Join code or invite link</span>
            <input
              className="input"
              value={input}
              autoFocus
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') check()
              }}
              placeholder="e.g. K7P2QX or a /join/… link"
            />
          </label>
          {error && <div className="auth-error">{error}</div>}
        </>
      )}
    </Dialog>
  )
}
