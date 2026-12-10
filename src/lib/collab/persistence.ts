import type { SupabaseClient } from '@supabase/supabase-js'
import * as Y from 'yjs'
import {
  REMOTE_ORIGIN,
  base64ToBytes,
  bytesToBase64,
  bytesToHexLiteral,
  encodeBootstrapState,
  hexToBytes,
} from './ydoc'

/**
 * Durability layer for one essay VERSION's Yjs doc: snapshot + append-only
 * update tail in Postgres (essay_docs / essay_doc_updates), both keyed by
 * draft_id. Each parallel version of an essay has its own doc, so the store is
 * constructed per version, not per essay.
 *
 * - load(): apply snapshot then tail; bootstrap a never-opened version via the
 *   advisory-locked init_version_doc RPC (loser adopts the winner's state).
 * - Local edits are batched ~300 ms (Y.mergeUpdates) and appended as one row.
 *   lastSeenId only advances through fetchTail()/load(), so a peer row with a
 *   lower id than our own insert is never skipped; re-applying our own rows
 *   is a CRDT no-op.
 * - compact() merges the FETCHED snapshot + tail rows (never the live doc)
 *   and hands the result to save_version_snapshot, which is advisory-locked and
 *   monotonic — a concurrent compaction simply wins and ours is rejected.
 */
export class EssayDocStore {
  private queue: Uint8Array[] = []
  private flushTimer: ReturnType<typeof setTimeout> | undefined
  private flushing = false
  private lastSeenId = 0
  private tailCount = 0
  private oldestTailAt: number | null = null
  private destroyed = false

  onDirty?: () => void
  onSaved?: (ok: boolean) => void
  /** Compaction gate — the realtime provider narrows this to the elected leader. */
  shouldCompact: () => boolean = () => true

  constructor(
    private client: SupabaseClient,
    private draftId: string,
    private essayId: string,
    private userId: string | null,
    private ydoc: Y.Doc,
    private canPersist: boolean,
  ) {}

  private updateHandler = (update: Uint8Array, origin: unknown) => {
    if (origin === REMOTE_ORIGIN || !this.canPersist || this.destroyed) return
    this.queue.push(update)
    this.onDirty?.()
    clearTimeout(this.flushTimer)
    this.flushTimer = setTimeout(() => void this.flush(), 300)
  }

  /** Load snapshot + tail into the doc (bootstrapping if needed), then begin persisting local edits. */
  async load(fallbackContent: string): Promise<void> {
    const { data: snap, error } = await this.client
      .from('essay_docs')
      .select('state, upto_id')
      .eq('draft_id', this.draftId)
      .maybeSingle()
    if (error) throw error

    if (!snap) {
      if (this.canPersist) {
        await this.bootstrap(fallbackContent)
      } else {
        // Viewer/commenter on a never-opened essay: render the plain text
        // locally; nothing is persisted until an editor opens it.
        Y.applyUpdate(this.ydoc, encodeBootstrapState(fallbackContent), REMOTE_ORIGIN)
      }
    } else {
      Y.applyUpdate(this.ydoc, hexToBytes(snap.state as unknown as string), REMOTE_ORIGIN)
      this.lastSeenId = Number(snap.upto_id) || 0
      await this.fetchTail()
    }
    this.ydoc.on('update', this.updateHandler)
  }

  private async bootstrap(content: string): Promise<void> {
    const candidate = encodeBootstrapState(content)
    const { data, error } = await this.client.rpc('init_version_doc', {
      p_draft_id: this.draftId,
      p_state: bytesToBase64(candidate),
    })
    if (error) throw error
    const res = data as { won: boolean; state?: string; upto?: number }
    if (res.won) {
      Y.applyUpdate(this.ydoc, candidate, REMOTE_ORIGIN)
    } else {
      Y.applyUpdate(this.ydoc, base64ToBytes(res.state ?? ''), REMOTE_ORIGIN)
      this.lastSeenId = Number(res.upto) || 0
      await this.fetchTail()
    }
  }

  /** Pull rows newer than the last seen id and apply them. Returns row count. */
  async fetchTail(): Promise<number> {
    if (this.destroyed) return 0
    const { data, error } = await this.client
      .from('essay_doc_updates')
      .select('id, update')
      .eq('draft_id', this.draftId)
      .gt('id', this.lastSeenId)
      .order('id')
    if (error || !data || data.length === 0) return 0
    for (const row of data) {
      Y.applyUpdate(this.ydoc, hexToBytes(row.update as unknown as string), REMOTE_ORIGIN)
      this.lastSeenId = Math.max(this.lastSeenId, Number(row.id))
    }
    this.tailCount += data.length
    if (this.oldestTailAt == null) this.oldestTailAt = Date.now()
    return data.length
  }

  /** Flush pending local updates as one merged row. Safe to call anytime. */
  async flush(): Promise<void> {
    if (this.flushing || this.queue.length === 0 || !this.userId || !this.canPersist) return
    this.flushing = true
    const pending = this.queue
    this.queue = []
    const merged = pending.length === 1 ? pending[0] : Y.mergeUpdates(pending)
    const { error } = await this.client.from('essay_doc_updates').insert({
      essay_id: this.essayId,
      draft_id: this.draftId,
      update: bytesToHexLiteral(merged),
      author_id: this.userId,
    })
    this.flushing = false
    if (error) {
      // Keep the merged blob; it retries on the next edit or on destroy().
      this.queue.unshift(merged)
      this.onSaved?.(false)
    } else {
      this.tailCount += 1
      if (this.oldestTailAt == null) this.oldestTailAt = Date.now()
      this.onSaved?.(true)
      if (this.queue.length === 0) void this.maybeCompact()
    }
  }

  private async maybeCompact(): Promise<void> {
    if (!this.shouldCompact()) return
    if (
      this.tailCount > 300 ||
      (this.oldestTailAt != null && Date.now() - this.oldestTailAt > 10 * 60_000)
    ) {
      await this.compact()
    }
  }

  /** Merge snapshot + tail rows (from the DB, never the live doc) into a new snapshot. */
  async compact(): Promise<void> {
    if (!this.canPersist || this.destroyed) return
    const { data: snap } = await this.client
      .from('essay_docs')
      .select('state, upto_id')
      .eq('draft_id', this.draftId)
      .maybeSingle()
    if (!snap) return
    const { data: rows } = await this.client
      .from('essay_doc_updates')
      .select('id, update')
      .eq('draft_id', this.draftId)
      .gt('id', Number(snap.upto_id) || 0)
      .order('id')
    if (!rows || rows.length === 0) {
      this.tailCount = 0
      this.oldestTailAt = null
      return
    }
    const merged = Y.mergeUpdates([
      hexToBytes(snap.state as unknown as string),
      ...rows.map((r) => hexToBytes(r.update as unknown as string)),
    ])
    const upto = Number(rows[rows.length - 1].id)
    const { error } = await this.client.rpc('save_version_snapshot', {
      p_draft_id: this.draftId,
      p_state: bytesToBase64(merged),
      p_upto: upto,
    })
    if (!error) {
      this.tailCount = 0
      this.oldestTailAt = null
    }
    // stale_snapshot => a peer compacted first; nothing to do.
  }

  /** Detach from the doc, flushing what's pending and compacting if worthwhile. */
  async destroy(): Promise<void> {
    if (this.destroyed) return
    this.ydoc.off('update', this.updateHandler)
    clearTimeout(this.flushTimer)
    await this.flush()
    if (this.tailCount > 40 && this.shouldCompact()) await this.compact()
    this.destroyed = true
  }
}
