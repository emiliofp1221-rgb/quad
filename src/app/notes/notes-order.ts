/**
 * Stacking order on the Notes board (#120). Pure, with no Supabase import, so
 * specs can load it directly.
 *
 * The board draws notes by `z`. Notes with equal `z` (every row created before
 * #120 has z = 0) paint in DOM order, the later sibling on top. So the board
 * renders notes back to front: lowest z first, and within one z, the least
 * recently updated first. The note touched last is then on top.
 */
type Stackable = { z: number; updated_at: string }

/** The z for a new note: above every note on the board (highest z + 1). */
export function nextNoteZ(notes: readonly Stackable[]): number {
  return notes.reduce((m, n) => Math.max(m, n.z), 0) + 1
}

/** Notes in paint order, back to front. Returns a new array; ties keep input order. */
export function boardDrawOrder<T extends Stackable>(notes: readonly T[]): T[] {
  return notes
    .map((n, i) => ({ n, i, t: Date.parse(n.updated_at) || 0 }))
    .sort((a, b) => a.n.z - b.n.z || a.t - b.t || a.i - b.i)
    .map((e) => e.n)
}
