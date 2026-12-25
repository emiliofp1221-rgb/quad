/** One presence entry as realtime-js hands it over: what was tracked, plus its ref. */
export type PresenceEntry<T> = T & { presence_ref?: string }

/** This device's clock when the server last reported a change for the person. */
export interface Heard {
  heard_at: number
}

/**
 * Who is in a presence channel, kept from its join and leave messages (#221).
 *
 * `channel.presenceState()` can't be trusted on its own. When someone who is
 * already present tracks again (every page change does), realtime-js 2.110.7
 * strips the ref from the entries it still holds, so their later "leave"
 * matches nothing and they stay listed for good. The join and leave payloads
 * do carry the right refs, so the list is built from those.
 */
export class PresenceRoster<T extends object> {
  private byKey = new Map<string, Map<string, T>>()
  private heardAt = new Map<string, number>()

  /** Call on every (re)join: the server is about to send the whole list again. */
  reset(): void {
    this.byKey.clear()
    this.heardAt.clear()
  }

  join(key: string, entries: PresenceEntry<T>[]): void {
    for (const e of entries) {
      if (!e.presence_ref) continue
      const held = this.byKey.get(key) ?? new Map<string, T>()
      held.set(e.presence_ref, e)
      this.byKey.set(key, held)
      this.heardAt.set(key, Date.now())
    }
  }

  leave(key: string, entries: PresenceEntry<T>[]): void {
    const held = this.byKey.get(key)
    if (!held) return
    for (const e of entries) if (e.presence_ref) held.delete(e.presence_ref)
    // One of their tabs going still tells us about the others: the server has
    // just accounted for this person, so what is left is current.
    this.heardAt.set(key, Date.now())
    if (held.size === 0) this.byKey.delete(key)
  }

  /**
   * The newest entry for each person. After a rejoin the library announces no
   * join for entries it already held intact, so those are taken from its state;
   * an entry there with no ref is one it has lost track of, and is ignored.
   */
  list(state: Record<string, PresenceEntry<T>[]>): Array<T & Heard> {
    for (const [key, entries] of Object.entries(state)) {
      this.join(key, entries.filter((e) => e.presence_ref && !this.byKey.get(key)?.has(e.presence_ref)))
    }
    return [...this.byKey].map(([key, held]) => ({
      ...[...held.values()][held.size - 1],
      heard_at: this.heardAt.get(key) ?? 0,
    }))
  }
}

/** When each person's live connection was last heard from, once it has gone silent. */
export type SilentSince = Record<string, number>

/**
 * The presence list without people whose live connection has gone silent since
 * the server last said anything about them (#221). A connection that just stops
 * drops out of the live list after 30 seconds, but the server goes on listing
 * it for longer (49s measured). Anyone never seen live here, such as a reader
 * of another version of the essay, is kept.
 */
export function withoutSilent<T extends Heard & { user_id: string }>(list: T[], silent: SilentSince): T[] {
  return list.filter((p) => !(p.heard_at <= (silent[p.user_id] ?? -1)))
}
