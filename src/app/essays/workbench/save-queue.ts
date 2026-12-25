/* One line of plain-copy saves per essay (#254). Each save sends two requests,
   so two saves at once could finish out of order and leave older words behind.
   Kept outside the component: the save sent on leaving must also stay ahead of
   any save made after reopening the same essay. */
const tails = new Map<string, Promise<void>>()

/** Run `job` once every earlier save of this essay has finished. Never rejects. */
export function queueSave(essayId: string, job: () => Promise<void>): Promise<void> {
  const tail = (tails.get(essayId) ?? Promise.resolve()).then(job).catch(() => undefined)
  tails.set(essayId, tail)
  void tail.then(() => {
    if (tails.get(essayId) === tail) tails.delete(essayId)
  })
  return tail
}
