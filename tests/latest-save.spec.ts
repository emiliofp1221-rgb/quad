/**
 * Work item #160: latestSaver, the per-figure saver behind Decisions' offer
 * figures. Pure logic, no browser and no database. A fake `send` whose
 * requests the test resolves by hand stands in for the network.
 */
import { test, expect } from '@playwright/test'
import { latestSaver } from '../src/app/latest-save'

const DELAY = 30
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A send that records each call and stays pending until released. */
function fakeSend() {
  const calls: Array<{ key: string; value: number | null; release: () => void }> = []
  const send = (key: string, value: number | null) =>
    new Promise<void>((release) => calls.push({ key, value, release }))
  return { calls, send }
}

test('a burst of values sends one save, with the last value', async () => {
  const { calls, send } = fakeSend()
  const s = latestSaver(send, DELAY)
  for (const v of [8, 84, 840, 8400, 84000]) s.set('a:coa', v)
  expect(calls).toHaveLength(0)
  await wait(DELAY * 3)
  expect(calls.map((c) => c.value)).toEqual([84000])
})

test('a value typed while a save is in flight is sent only after it lands, and stale values are never sent', async () => {
  const { calls, send } = fakeSend()
  const s = latestSaver(send, DELAY)
  s.set('a:coa', 84)
  await wait(DELAY * 3)
  expect(calls.map((c) => c.value)).toEqual([84])
  for (const v of [840, 8400, 84000]) s.set('a:coa', v)
  await wait(DELAY * 3)
  // The first is still in flight: nothing else leaves.
  expect(calls).toHaveLength(1)
  calls[0].release()
  await wait(DELAY * 3)
  expect(calls.map((c) => c.value)).toEqual([84, 84000])
  calls[1].release()
  await s.flush('a:coa')
  expect(calls).toHaveLength(2)
})

test('flush saves now, and a later value still saves after a flush that had nothing to send', async () => {
  const { calls, send } = fakeSend()
  const s = latestSaver(send, 10_000)
  s.set('a:coa', 57000)
  const done = s.flush('a:coa')
  expect(calls.map((c) => c.value)).toEqual([57000])
  calls[0].release()
  await done
  // A flush with nothing unsaved (a blur after the save) must not wedge the slot.
  await s.flush('a:coa')
  s.set('a:coa', 82730)
  const done2 = s.flush('a:coa')
  expect(calls.map((c) => c.value)).toEqual([57000, 82730])
  calls[1].release()
  await done2
})

test('clearing last wins: null after a figure sends null', async () => {
  const { calls, send } = fakeSend()
  const s = latestSaver(send, DELAY)
  s.set('a:coa', 9)
  s.set('a:coa', 95)
  s.set('a:coa', null)
  await wait(DELAY * 3)
  expect(calls.map((c) => c.value)).toEqual([null])
})

test('figures are independent: one in flight does not hold another; flushAll picks by key', async () => {
  const { calls, send } = fakeSend()
  const s = latestSaver(send, 10_000)
  s.set('a:coa', 1)
  s.set('a:aid_grants', 2)
  s.set('b:coa', 3)
  void s.flush('a:coa')
  const a = s.flushAll((k) => k.startsWith('a:'))
  expect(calls.map((c) => `${c.key}=${c.value}`)).toEqual(['a:coa=1', 'a:aid_grants=2'])
  for (const c of calls) c.release()
  await a
  // b's figure was not flushed: still waiting on its timer.
  expect(calls).toHaveLength(2)
})

test('a failed send does not stop the next value', async () => {
  const sent: Array<number | null> = []
  const s = latestSaver(async (_k, v: number | null) => {
    sent.push(v)
    if (v === 1) throw new Error('network')
  }, 10_000)
  s.set('a:coa', 1)
  await s.flush('a:coa')
  s.set('a:coa', 2)
  await s.flush('a:coa')
  expect(sent).toEqual([1, 2])
})
