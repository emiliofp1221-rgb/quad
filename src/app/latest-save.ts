/**
 * Saves the latest value typed per key, in order (#160).
 *
 * A field that saves on every keystroke sends one request per keystroke, and
 * separate requests can land in any order, so an earlier, shorter figure could
 * land last and stay. This keeps one slot per key (school + figure):
 *
 * - set() records the newest value and waits `delayMs` after the last
 *   keystroke before saving (a burst sends one save, not one per keystroke);
 * - flush() saves now (on blur, before Commit, when the page goes away);
 * - one save per key is in flight at a time, and each save sends the value
 *   newest when it leaves, so a stale value is never sent after a newer one.
 *
 * No imports, so a spec can load it without a browser.
 */
export type LatestSaver<V> = {
  /** Record the newest value for `key` and save it once typing pauses. */
  set(key: string, value: V): void
  /** Save `key` now if it has an unsaved value; resolves once its saves settle. */
  flush(key: string): Promise<void>
  /** flush() every key that matches (all keys when no test is given). */
  flushAll(test?: (key: string) => boolean): Promise<void>
}

export const AID_SAVE_DELAY_MS = 400

export function latestSaver<V>(send: (key: string, value: V) => Promise<void>, delayMs: number): LatestSaver<V> {
  type Slot = { value: V; dirty: boolean; timer?: ReturnType<typeof setTimeout>; running?: Promise<void> }
  const slots = new Map<string, Slot>()

  function flush(key: string): Promise<void> {
    const s = slots.get(key)
    if (!s) return Promise.resolve()
    if (s.timer !== undefined) {
      clearTimeout(s.timer)
      s.timer = undefined
    }
    if (s.running) return s.running
    const slot = s
    const run = (async () => {
      // A value typed during a save waits for that save, then goes on its
      // own timer (or now, if flushed meanwhile).
      while (slot.dirty && slot.timer === undefined) {
        slot.dirty = false
        try {
          await send(key, slot.value)
        } catch {
          // send reports its own failure; keep later values flowing.
        }
      }
    })()
    // Cleared after it settles. Not inside the loop: with nothing to send it
    // finishes before `running` is assigned, and would stay "running" forever.
    slot.running = run
    void run.then(() => {
      if (slot.running === run) slot.running = undefined
    })
    return run
  }

  return {
    set(key, value) {
      let s = slots.get(key)
      if (!s) {
        s = { value, dirty: true }
        slots.set(key, s)
      }
      s.value = value
      s.dirty = true
      if (s.timer !== undefined) clearTimeout(s.timer)
      const slot = s
      slot.timer = setTimeout(() => {
        slot.timer = undefined
        void flush(key)
      }, delayMs)
    },
    flush,
    async flushAll(test) {
      await Promise.all([...slots.keys()].filter((k) => !test || test(k)).map(flush))
    },
  }
}
