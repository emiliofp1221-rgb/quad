/**
 * #222: the live provider cleans other people's names as they arrive, before
 * anything reads them, and touches nothing else. No database: the provider runs
 * in the page with a stand-in channel, and gets real encoded awareness updates.
 */
import { test, expect } from '@playwright/test'
import * as Y from 'yjs'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { FALLBACK_PEER_NAME, peerName } from '../src/lib/peer-name'

test('peerName: text passes through as sent, anything else becomes the fallback', () => {
  for (const good of ['Ben Whitfield', ' Ben ', '0', 'User: 7']) expect(peerName(good)).toBe(good)
  for (const bad of [undefined, null, '', '  ', '\t\n', 0, 42, true, false, ['Ben'], { first: 'Ben' }]) {
    expect(peerName(bad)).toBe(FALLBACK_PEER_NAME)
  }
})

const encode = (state: Record<string, unknown> | null, clientID?: number, clock = 1) => {
  const doc = new Y.Doc()
  if (clientID !== undefined) doc.clientID = clientID
  const a = new Awareness(doc)
  for (let i = 0; i < clock; i++) a.setLocalState(state)
  const u = Buffer.from(encodeAwarenessUpdate(a, [a.clientID])).toString('base64')
  const id = a.clientID
  a.destroy()
  return { u, id }
}

const OWN_ID = 4242

/** Feed updates to a provider in the page. Reports what each reader saw, and what was sent out. */
async function receive(page: import('@playwright/test').Page, updates: string[]) {
  await page.goto('/')
  return page.evaluate(
    async ({ updates, ownId }) => {
      const { SupabaseYjsProvider } = await import(/* @vite-ignore */ '/src/lib/collab/provider.ts' as string)
      const handlers: Record<string, (m: { payload: unknown }) => void> = {}
      const sent: string[] = []
      const channel = {
        on: (_t: string, f: { event: string }, cb: (m: { payload: unknown }) => void) => {
          handlers[f.event] = cb
          return channel
        },
        subscribe: (cb: (s: string) => void) => {
          cb('SUBSCRIBED')
          return channel
        },
        send: (m: { event: string; payload: { u: string } }) => {
          if (m.event === 'awareness') sent.push(m.payload.u)
        },
      }
      const client = { realtime: { setAuth: async () => {} }, channel: () => channel, removeChannel: () => {} }
      const doc = { clientID: ownId, on: () => {}, off: () => {} }
      const provider = new SupabaseYjsProvider(client, 'd', doc, { fetchTail: async () => {} }, {
        id: 'me',
        name: '',
        color: '#111111',
        canEdit: false,
      })
      let peers: unknown[] = []
      provider.onPeersChange = (p: unknown[]) => (peers = p)
      // What the editor's cursor plugin sees: it reads the states on `change`.
      const onChange: unknown[] = []
      provider.awareness.on('change', () => {
        onChange.push(JSON.parse(JSON.stringify([...provider.awareness.getStates().entries()])))
      })
      await provider.connect()
      for (const u of updates) handlers.awareness({ payload: { u } })
      await new Promise((r) => setTimeout(r, 400))
      const result = JSON.parse(JSON.stringify({ peers, onChange, sent }))
      provider.destroy()
      return result as {
        peers: Array<{ clientID: number; user: unknown }>
        onChange: Array<Array<[number, Record<string, unknown>]>>
        sent: string[]
      }
    },
    { updates, ownId: OWN_ID },
  )
}

test('the name is already clean when the cursor plugin reads it, and the rest arrives as sent', async ({ page }) => {
  const cursor = { anchor: { item: null }, head: { item: null } }
  const { u, id } = encode({ user: { id: 'b', name: 42, color: '#2f6f4f', canEdit: true }, cursor })
  const seen = await receive(page, [u])
  const user = { id: 'b', name: FALLBACK_PEER_NAME, color: '#2f6f4f', canEdit: true }
  expect(seen.peers).toEqual([{ clientID: id, user }])
  expect(new Map(seen.onChange[0]).get(id)).toEqual({ user, cursor })
})

test('a good entry is not changed at all', async ({ page }) => {
  const user = { id: 'b', name: ' Ben Whitfield', color: '#2f6f4f', canEdit: true }
  const { u, id } = encode({ user })
  expect((await receive(page, [u])).peers).toEqual([{ clientID: id, user }])
})

test('a name that turns bad later is cleaned too', async ({ page }) => {
  const id = 777
  const good = encode({ user: { name: 'Ben' } }, id, 1)
  const bad = encode({ user: { name: null } }, id, 2)
  expect((await receive(page, [good.u, bad.u])).peers).toEqual([{ clientID: id, user: { name: FALLBACK_PEER_NAME } }])
})

test('someone with no user entry and no cursor is still not listed', async ({ page }) => {
  expect((await receive(page, [encode({}).u])).peers).toEqual([])
})

test('our own entry is neither cleaned nor replaced, and nobody else is sent back out', async ({ page }) => {
  const { u } = encode({ user: { name: 42 } })
  const { sent } = await receive(page, [u])
  expect(sent.length).toBeGreaterThan(0)
  const out = new Awareness(new Y.Doc())
  out.setLocalState(null)
  for (const s of sent) applyAwarenessUpdate(out, Buffer.from(s, 'base64'), 'test')
  expect([...out.getStates().keys()]).toEqual([OWN_ID])
  expect((out.getStates().get(OWN_ID) as { user: { name: unknown } }).user.name).toBe('')
  out.destroy()
})
