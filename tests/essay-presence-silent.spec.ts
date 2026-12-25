/**
 * Who is "here" on an essay, without a browser or a database (#221).
 *
 * The first group feeds the real realtime-js presence code the messages the
 * server sends. The second runs two of Quad's live providers against each other
 * on a fake clock.
 */
import { test, expect } from '@playwright/test'
import { mock } from 'node:test'
import { createRequire } from 'node:module'
import { PresenceRoster, withoutSilent } from '../src/lib/presence-roster'
import type { SupabaseYjsProvider } from '../src/lib/collab/provider'

type Tracked = { path: string }
const require = createRequire(import.meta.url)

/** realtime-js's own presence handling, wired to a roster as workspace-context does. */
function presenceChannel() {
  const PresenceAdapter = require('../node_modules/@supabase/realtime-js/dist/main/phoenix/presenceAdapter.js').default
  const handlers: Record<string, (msg: unknown) => void> = {}
  const roster = new PresenceRoster<Tracked>()
  const channel = {
    on: (event: string, fn: (msg: unknown) => void) => (handlers[event] = fn),
    joinRef: () => 1,
    trigger: (_type: string, p: { event: string; key: string; currentPresences: Tracked[]; newPresences: Tracked[]; leftPresences: Tracked[] }) => {
      if (p.event === 'join') roster.join(p.key, [...p.currentPresences, ...p.newPresences])
      if (p.event === 'leave') {
        roster.join(p.key, p.currentPresences)
        roster.leave(p.key, p.leftPresences)
      }
    },
  }
  const lib = new PresenceAdapter({ getChannel: () => channel })
  const entry = (ref: string, path: string) => ({ metas: [{ phx_ref: ref, path }] })
  return {
    entry,
    state: (s: object) => handlers.presence_state(s),
    diff: (joins: object, leaves: object) => handlers.presence_diff({ joins, leaves }),
    rejoin: () => roster.reset(),
    paths: () => roster.list(lib.state).map((p) => p.path),
  }
}

test.describe('workspace presence list', () => {
  test('someone who changed page and then closed the tab is gone', () => {
    const c = presenceChannel()
    c.state({})
    c.diff({ ana: c.entry('1', '/app') }, {})
    c.diff({ ana: c.entry('2', '/essay') }, { ana: c.entry('1', '/app') })
    expect(c.paths()).toEqual(['/essay'])
    c.diff({}, { ana: c.entry('2', '/essay') })
    expect(c.paths()).toEqual([])
  })

  test('closing one of two tabs keeps the person, on the tab still open', () => {
    const c = presenceChannel()
    c.state({})
    c.diff({ ana: c.entry('1', '/essay') }, {})
    c.diff({ ana: c.entry('2', '/planner') }, {})
    c.diff({}, { ana: c.entry('2', '/planner') })
    expect(c.paths()).toEqual(['/essay'])
  })

  test('after a rejoin: who stayed is kept, who left meanwhile is gone', () => {
    const c = presenceChannel()
    c.state({ still: c.entry('1', '/still') })
    c.diff({ moved: c.entry('2', '/app') }, {})
    c.diff({ moved: c.entry('3', '/moved') }, { moved: c.entry('2', '/app') })
    c.diff({ left: c.entry('4', '/app') }, {})
    c.diff({ left: c.entry('5', '/left') }, { left: c.entry('4', '/app') })
    expect(c.paths().sort()).toEqual(['/left', '/moved', '/still'])
    c.rejoin()
    c.state({ still: c.entry('1', '/still'), moved: c.entry('3', '/moved') })
    expect(c.paths().sort()).toEqual(['/moved', '/still'])
  })

  test('after a rejoin: a second tab closed meanwhile does not hide the one still open', () => {
    const c = presenceChannel()
    const both = { metas: [...c.entry('1', '/essay').metas, ...c.entry('2', '/planner').metas] }
    c.state({ ana: both })
    c.rejoin()
    c.state({ ana: c.entry('1', '/essay') })
    expect(c.paths()).toEqual(['/essay'])
    c.diff({}, { ana: c.entry('1', '/essay') })
    expect(c.paths()).toEqual([])
  })

  test('after a rejoin: a second tab opened meanwhile, then closed, leaves the first', () => {
    const c = presenceChannel()
    c.state({ ana: c.entry('1', '/essay') })
    c.rejoin()
    c.state({ ana: { metas: [...c.entry('1', '/essay').metas, ...c.entry('2', '/planner').metas] } })
    c.diff({}, { ana: c.entry('2', '/planner') })
    expect(c.paths()).toEqual(['/essay'])
  })

  test('after a rejoin: a page changed meanwhile leaves no old entry behind', () => {
    const c = presenceChannel()
    c.state({ ana: c.entry('1', '/app') })
    c.rejoin()
    c.state({ ana: c.entry('2', '/essay') })
    expect(c.paths()).toEqual(['/essay'])
    c.diff({}, { ana: c.entry('2', '/essay') })
    expect(c.paths()).toEqual([])
  })
})

test.describe('live silence', () => {
  test.afterEach(() => {
    mock.timers.reset()
    delete (globalThis as { document?: unknown }).document
  })

  /** Two providers on one fake channel. `cut()` stops everything Bea sends or receives. */
  async function twoReaders() {
    mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_800_000_000_000 })
    // Loaded after the clock is faked: the awareness library keeps its own Date.now.
    const Y = await import('yjs')
    const { SupabaseYjsProvider } = await import('../src/lib/collab/provider')
    // Set after the import: the editor library takes a document at load as a browser.
    Object.assign(globalThis, { document: { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' } })
    const links: Array<{ who: string; on: Record<string, (m: unknown) => void>; status: (s: string) => void }> = []
    let isCut = false
    let anaDown = false
    const make = async (who: string): Promise<SupabaseYjsProvider> => {
      const link = { who, on: {} as Record<string, (m: unknown) => void>, status: (_s: string) => {} }
      links.push(link)
      const ch = {
        on: (_t: string, f: { event: string }, fn: (m: unknown) => void) => ((link.on[f.event] = fn), ch),
        subscribe: (cb: (s: string) => void) => ((link.status = cb), cb('SUBSCRIBED'), ch),
        send: ({ event, payload }: { event: string; payload: unknown }) => {
          for (const l of links) if (l !== link && !anaDown && !(isCut && (who === 'bea' || l.who === 'bea'))) l.on[event]?.({ payload })
        },
      }
      const client = { realtime: { setAuth: async () => {} }, channel: () => ch, removeChannel: () => {} }
      const p = new SupabaseYjsProvider(client as never, 'draft', new Y.Doc(), { fetchTail: async () => {} } as never, {
        id: who, name: who, color: '#000000', canEdit: true,
      })
      return p
    }
    const ana = await make('ana')
    const bea = await make('bea')
    let live: string[] = []
    let silent: Record<string, number> = {}
    ana.onPeersChange = (peers) => (live = peers.map((p) => p.user.id))
    ana.onPeersSilent = (s) => (silent = { ...silent, ...s })
    // Bea's workspace entry, as the server would still list it.
    const listed = [{ user_id: 'bea', heard_at: Date.now() }, { user_id: 'cy', heard_at: Date.now() }]
    await ana.connect()
    await bea.connect()
    return {
      cut: () => (isCut = true),
      /** Ana's own live channel fails, then comes back. */
      anaDrops: () => { anaDown = true; links[0].status('CHANNEL_ERROR') },
      anaReturns: () => { anaDown = false; links[0].status('SUBSCRIBED') },
      leave: () => bea.destroy(),
      /** What the caret plugin of a tab from before #221 does: it drops the id. */
      beaLosesId: () => bea.awareness.setLocalStateField('user', { name: 'bea', color: '#000000' }),
      live: () => live,
      silent: () => silent,
      fallback: () => withoutSilent(listed, silent).map((p) => p.user_id),
      pass: (secs: number) => { for (let i = 0; i < secs; i++) mock.timers.tick(1000) },
      close: () => { ana.destroy(); bea.destroy() },
    }
  }

  test('a connection that just stops leaves both lists within 45 seconds', async () => {
    const r = await twoReaders()
    r.pass(20)
    expect(r.live()).toEqual(['bea'])
    r.cut()
    r.pass(45)
    expect(r.live()).toEqual([])
    // Cy was never on this live channel (another version, say), so is kept.
    expect(r.fallback()).toEqual(['cy'])
    r.close()
  })

  test('someone whose later messages carry no id is still known when they go silent', async () => {
    const r = await twoReaders()
    r.pass(5)
    r.beaLosesId()
    r.pass(15)
    r.cut()
    r.pass(45)
    expect(r.fallback()).toEqual(['cy'])
    r.close()
  })

  test('our own live channel failing is not everyone else going silent', async () => {
    const r = await twoReaders()
    r.pass(20)
    r.anaDrops()
    r.pass(45)
    expect(r.live()).toEqual([])
    expect(r.fallback()).toEqual(['bea', 'cy'])
    r.close()
  })

  test('a short failure of our own channel names nobody silent when it returns', async () => {
    const r = await twoReaders()
    r.pass(20)
    r.anaDrops()
    // Long enough to miss two of Bea's messages, and back just before her 30 seconds are up.
    r.pass(26)
    r.anaReturns()
    r.pass(45)
    expect(r.silent()).toEqual({})
    expect(r.live()).toEqual(['bea'])
    r.close()
  })

  test('someone reading without typing is still listed after more than two minutes', async () => {
    const r = await twoReaders()
    r.pass(20)
    for (let i = 0; i < 150; i++) {
      r.pass(1)
      expect(r.live()).toEqual(['bea'])
    }
    expect(r.silent()).toEqual({})
    r.close()
  })

  test('a goodbye is not silence: switching version keeps the workspace entry', async () => {
    const r = await twoReaders()
    r.pass(20)
    r.leave()
    r.pass(45)
    expect(r.live()).toEqual([])
    expect(r.fallback()).toEqual(['bea', 'cy'])
    r.close()
  })

  test('news from the server after the silence began counts again', () => {
    const silent = { bea: 1000 }
    expect(withoutSilent([{ user_id: 'bea', heard_at: 1000 }], silent)).toEqual([])
    expect(withoutSilent([{ user_id: 'bea', heard_at: 1001 }], silent)).toHaveLength(1)
  })
})
