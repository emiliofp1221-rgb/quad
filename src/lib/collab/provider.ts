import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'
import * as Y from 'yjs'
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness'
import { REMOTE_ORIGIN, base64ToBytes, bytesToBase64 } from './ydoc'
import type { EssayDocStore } from './persistence'
import { peerName } from '../peer-name'

export interface ProviderUser {
  id: string
  name: string
  color: string
  canEdit: boolean
}

export type ProviderStatus = 'connecting' | 'connected' | 'offline'

/**
 * Live sync for one essay VERSION over a private Supabase Realtime channel
 * (`version:{draftId}`, authorized by RLS on realtime.messages). Each parallel
 * version has its own channel, so peers only sync/see carets on the same
 * version — two people can edit two visions of one essay without cross-talk.
 *
 * Events: `yjs` (doc updates, 300 ms merge-batched), `awareness` (carets,
 * ~150 ms), `refetch` (table pings for surfaces without the workspace
 * channel). Broadcast is at-most-once — the DB tail is the source of truth,
 * healed by resync() every 30 s, on tab focus, and on channel rejoin.
 *
 * Join order matters: connect() first (incoming updates buffer), then
 * EssayDocStore.load(), then markLoaded() to flush the buffer — Yjs updates
 * are idempotent, so overlap between buffer and tail is safe.
 */
export class SupabaseYjsProvider {
  awareness: Awareness
  status: ProviderStatus = 'connecting'
  onStatus?: (s: ProviderStatus) => void
  onPeersChange?: (peers: Array<{ clientID: number; user: ProviderUser }>) => void
  /** People whose connection went quiet with no goodbye, and when each was last heard. */
  onPeersSilent?: (silent: Record<string, number>) => void
  onRefetchPing?: (table: string) => void

  private channel: RealtimeChannel | null = null
  private buffered: Uint8Array[] = []
  private loaded = false
  private sendQueue: Uint8Array[] = []
  private sendTimer: ReturnType<typeof setTimeout> | undefined
  private awarenessTimer: ReturnType<typeof setTimeout> | undefined
  private resyncTimer: ReturnType<typeof setInterval> | undefined
  private destroyed = false
  /** When our own channel last joined; Infinity while it is down. */
  private joinedAt = Infinity
  /** Everyone seen live, so a dropped client can still be named. */
  private seen = new Map<number, string>()

  constructor(
    private client: SupabaseClient,
    private draftId: string,
    private ydoc: Y.Doc,
    private store: EssayDocStore,
    private user: ProviderUser,
  ) {
    this.awareness = new Awareness(ydoc)
    // Registered first, so names are clean before the editor's cursor plugin
    // (which reads the states itself, also on `change`) and emitPeers see them.
    this.awareness.on('change', this.cleanPeerNames)
    this.awareness.setLocalStateField('user', {
      id: user.id,
      name: user.name,
      color: user.color,
      canEdit: user.canEdit,
    })
    this.awareness.on('update', this.awarenessHandler)
    ydoc.on('update', this.docUpdateHandler)
    document.addEventListener('visibilitychange', this.visibilityHandler)
    this.resyncTimer = setInterval(() => void this.resync(), 30_000)
  }

  /** Join the channel. Resolves false on refusal/timeout — callers degrade gracefully. */
  async connect(): Promise<boolean> {
    await this.client.realtime.setAuth()
    return new Promise((resolve) => {
      let settled = false
      const ch = this.client.channel(`version:${this.draftId}`, {
        config: { private: true, broadcast: { self: false } },
      })
      this.channel = ch
      ch.on('broadcast', { event: 'yjs' }, ({ payload }) => {
        try {
          const bytes = base64ToBytes(String(payload?.u ?? ''))
          if (!this.loaded) this.buffered.push(bytes)
          else Y.applyUpdate(this.ydoc, bytes, REMOTE_ORIGIN)
        } catch {
          /* malformed payload — the DB resync will heal */
        }
      })
      ch.on('broadcast', { event: 'awareness' }, ({ payload }) => {
        try {
          applyAwarenessUpdate(this.awareness, base64ToBytes(String(payload?.u ?? '')), 'remote')
        } catch {
          /* ignore */
        }
      })
      ch.on('broadcast', { event: 'refetch' }, ({ payload }) => {
        this.onRefetchPing?.(String(payload?.table ?? ''))
      })
      ch.subscribe((status) => {
        if (this.destroyed) return
        if (status === 'SUBSCRIBED') {
          const rejoin = settled
          this.joinedAt = Date.now()
          this.setStatus('connected')
          this.flushAwareness()
          if (rejoin) void this.resync()
          if (!settled) {
            settled = true
            resolve(true)
          }
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          this.joinedAt = Infinity
          this.setStatus('offline')
          if (!settled) {
            settled = true
            resolve(false)
          }
        }
      })
    })
  }

  /** Call after EssayDocStore.load(): applies broadcasts buffered during load. */
  markLoaded(): void {
    this.loaded = true
    for (const b of this.buffered) {
      try {
        Y.applyUpdate(this.ydoc, b, REMOTE_ORIGIN)
      } catch {
        /* resync heals */
      }
    }
    this.buffered = []
  }

  /** Lowest edit-capable awareness client compacts; everyone else defers. */
  isLeaderForCompaction(): boolean {
    if (!this.user.canEdit) return false
    let min = this.awareness.clientID
    this.awareness.getStates().forEach((state, clientID) => {
      if ((state as { user?: ProviderUser })?.user?.canEdit && clientID < min) min = clientID
    })
    return min === this.awareness.clientID
  }

  sendRefetchPing(table: string): void {
    if (this.channel && this.status === 'connected') {
      void this.channel.send({ type: 'broadcast', event: 'refetch', payload: { table } })
    }
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    clearInterval(this.resyncTimer)
    clearTimeout(this.sendTimer)
    clearTimeout(this.awarenessTimer)
    document.removeEventListener('visibilitychange', this.visibilityHandler)
    this.flushSendQueue()
    // Announce departure so peers drop the caret promptly.
    removeAwarenessStates(this.awareness, [this.awareness.clientID], 'destroy')
    try {
      const u = encodeAwarenessUpdate(this.awareness, [this.awareness.clientID])
      void this.channel?.send({ type: 'broadcast', event: 'awareness', payload: { u: bytesToBase64(u) } })
    } catch {
      /* best effort */
    }
    this.ydoc.off('update', this.docUpdateHandler)
    this.awareness.off('change', this.cleanPeerNames)
    this.awareness.off('update', this.awarenessHandler)
    if (this.channel) void this.client.removeChannel(this.channel)
    this.awareness.destroy()
  }

  /* ---------- internals ---------- */

  private docUpdateHandler = (update: Uint8Array, origin: unknown) => {
    if (origin === REMOTE_ORIGIN || this.destroyed) return
    this.sendQueue.push(update)
    clearTimeout(this.sendTimer)
    this.sendTimer = setTimeout(() => this.flushSendQueue(), 300)
  }

  private flushSendQueue(): void {
    if (!this.channel || this.status !== 'connected' || this.sendQueue.length === 0) return
    const merged = this.sendQueue.length === 1 ? this.sendQueue[0] : Y.mergeUpdates(this.sendQueue)
    this.sendQueue = []
    void this.channel.send({ type: 'broadcast', event: 'yjs', payload: { u: bytesToBase64(merged) } })
  }

  /** Other browsers can send any JSON as `user` (#222). Give every reader a text
      name; leave our own entry, and everything else they sent, as it is. */
  private cleanPeerNames = ({ added, updated }: { added: number[]; updated: number[] }) => {
    for (const clientID of [...added, ...updated]) {
      if (clientID === this.awareness.clientID) continue
      const state = this.awareness.states.get(clientID)
      // No user and no cursor: nothing on screen would name them.
      if (!state || (!state.user && state.cursor == null)) continue
      const sent: unknown = state.user
      const user = sent && typeof sent === 'object' && !Array.isArray(sent) ? (sent as Partial<ProviderUser>) : {}
      const name = peerName(user.name)
      if (user !== sent || name !== user.name) {
        this.awareness.states.set(clientID, { ...state, user: { ...user, name } })
      }
    }
  }

  private awarenessHandler = ({ removed }: { removed: number[] }, origin: unknown) => {
    this.emitPeers()
    if (origin === 'timeout') this.emitSilent(removed)
    if (origin === 'remote' || this.destroyed) return
    clearTimeout(this.awarenessTimer)
    this.awarenessTimer = setTimeout(() => this.flushAwareness(), 150)
  }

  private flushAwareness(): void {
    if (!this.channel || this.status !== 'connected') return
    const u = encodeAwarenessUpdate(this.awareness, [this.awareness.clientID])
    void this.channel.send({ type: 'broadcast', event: 'awareness', payload: { u: bytesToBase64(u) } })
  }

  private emitPeers(): void {
    const peers: Array<{ clientID: number; user: ProviderUser }> = []
    this.awareness.getStates().forEach((state, clientID) => {
      const user = (state as { user?: ProviderUser })?.user
      if (clientID !== this.awareness.clientID && user) {
        peers.push({ clientID, user })
        // An older tab's editor replaces its user entry with one that has no id.
        if (user.id) this.seen.set(clientID, user.id)
      }
    })
    this.onPeersChange?.(peers)
  }

  /** Only silence we were there for counts: while our own channel is down, or
      just back, everyone sounds silent (#221). */
  private emitSilent(clientIDs: number[]): void {
    const silent: Record<string, number> = {}
    for (const clientID of clientIDs) {
      const id = this.seen.get(clientID)
      const last = this.awareness.meta.get(clientID)?.lastUpdated
      if (id && last && last >= this.joinedAt) silent[id] = Math.max(silent[id] ?? 0, last)
    }
    this.onPeersSilent?.(silent)
  }

  private visibilityHandler = () => {
    if (document.visibilityState === 'visible') void this.resync()
  }

  private async resync(): Promise<void> {
    if (!this.destroyed) await this.store.fetchTail()
  }

  private setStatus(s: ProviderStatus): void {
    if (this.status !== s) {
      this.status = s
      this.onStatus?.(s)
    }
  }
}
