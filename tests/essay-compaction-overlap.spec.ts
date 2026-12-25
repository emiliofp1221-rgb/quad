/**
 * #236: two tabs working on one essay version must never lose saved text.
 *
 * Real EssayDocStore objects over an in-memory stand-in for the two tables and
 * two RPCs. The stand-in copies the rules of init_version_doc and
 * save_version_snapshot, and can run "the other tab's work" between any two
 * calls our tab makes, which is where the text used to go missing.
 * The real RPC is covered by essay-compaction-db.spec.ts.
 */
import { test, expect } from '@playwright/test'
import type { SupabaseClient } from '@supabase/supabase-js'
import * as Y from 'yjs'
import { EssayDocStore } from '../src/lib/collab/persistence'
import { DOC_FIELD, base64ToBytes, bytesToHexLiteral, encodeBootstrapState, hexToBytes } from '../src/lib/collab/ydoc'

const FULL = 'one two three '

class FakeDb {
  doc: { state: string; upto_id: number } | null = null
  rows: Array<{ id: number; update: string }> = []
  nextId = 1
  /** Errors save_version_snapshot raised. */
  refused: string[] = []
  /** The person typing: one doc, so every new row builds on the ones before. */
  private typist = new Y.Doc()
  private typed: Uint8Array[] = []

  constructor() {
    this.typist.on('update', (u: Uint8Array) => this.typed.push(u))
  }

  /** The version has been opened once: an empty snapshot that covers no rows. */
  opened(): this {
    const state = encodeBootstrapState('')
    this.doc = { state: bytesToHexLiteral(state), upto_id: 0 }
    Y.applyUpdate(this.typist, state)
    this.typed = []
    return this
  }

  type(text: string): void {
    const para = this.typist.getXmlFragment(DOC_FIELD).get(0) as Y.XmlElement
    if (para.length === 0) para.insert(0, [new Y.XmlText()])
    const node = para.get(0) as Y.XmlText
    node.insert(node.length, text)
    const update = Y.mergeUpdates(this.typed)
    this.typed = []
    this.rows.push({ id: this.nextId++, update: bytesToHexLiteral(update) })
  }

  rpc(name: string, args: Record<string, unknown>) {
    if (name === 'init_version_doc') {
      if (this.doc) {
        const state = Buffer.from(hexToBytes(this.doc.state)).toString('base64')
        return { data: { won: false, state, upto: this.doc.upto_id }, error: null }
      }
      this.doc = { state: bytesToHexLiteral(base64ToBytes(String(args.p_state))), upto_id: 0 }
      return { data: { won: true }, error: null }
    }
    if (name !== 'save_version_snapshot') throw new Error(`unexpected rpc ${name}`)
    const upto = Number(args.p_upto)
    const maxId = Math.max(0, ...this.rows.map((r) => r.id))
    const why = !this.doc ? 'no_doc' : upto <= this.doc.upto_id || upto > maxId ? 'stale_snapshot' : null
    if (why) {
      this.refused.push(why)
      return { data: null, error: { message: why } }
    }
    this.doc = { state: bytesToHexLiteral(base64ToBytes(String(args.p_state))), upto_id: upto }
    this.rows = this.rows.filter((r) => r.id > upto)
    return { data: null, error: null }
  }

  /**
   * A client for one tab. `between(n, call)` runs after the tab's nth call (to a
   * table or RPC named `call`) has been answered, and once before the first
   * (n = 0), so whatever it does lands between two calls.
   */
  client(between: (n: number, call: string) => Promise<void> | void = () => {}): SupabaseClient {
    let calls = 0
    const answer = async <T>(call: string, read: () => T): Promise<T> => {
      if (calls === 0) await between(0, '')
      const result = structuredClone(read())
      calls += 1
      await between(calls, call)
      return result
    }
    const from = (table: string) => {
      let after = -Infinity
      const query = {
        select: () => query,
        eq: () => query,
        gt: (_col: string, id: number) => {
          after = id
          return query
        },
        maybeSingle: () => answer(table, () => ({ data: this.doc, error: null })),
        order: () => answer(table, () => ({ data: this.rows.filter((r) => r.id > after), error: null })),
      }
      if (table !== 'essay_docs' && table !== 'essay_doc_updates') throw new Error(`unexpected table ${table}`)
      return query
    }
    const rpc = (name: string, args: Record<string, unknown>) => answer(name, () => this.rpc(name, args))
    return { from, rpc } as unknown as SupabaseClient
  }

  /** What someone opening the essay now would get: snapshot plus remaining rows. */
  savedText(): string {
    const doc = new Y.Doc()
    if (this.doc) Y.applyUpdate(doc, hexToBytes(this.doc.state))
    for (const r of this.rows) Y.applyUpdate(doc, hexToBytes(r.update))
    return textOf(doc)
  }

  compactInOtherTab(): Promise<void> {
    return tab(this.client()).store.compact()
  }
}

function tab(client: SupabaseClient) {
  const doc = new Y.Doc()
  return { doc, store: new EssayDocStore(client, 'draft', 'essay', 'user', doc, true) }
}

function textOf(doc: Y.Doc): string {
  return doc.getXmlFragment(DOC_FIELD).toString().replace(/<[^>]+>/g, '')
}

function twoRows(): FakeDb {
  const db = new FakeDb().opened()
  db.type('one ')
  db.type('two ')
  return db
}

/** The other tab compacts everything saved so far, then someone types a new row. */
const overlap = (db: FakeDb) => async () => {
  await db.compactInOtherTab()
  db.type('three ')
}

/** After a load: the whole text is there, and a row typed later is still picked up. */
async function expectCaughtUp(db: FakeDb, doc: Y.Doc, store: EssayDocStore) {
  expect(textOf(doc)).toBe(FULL)
  db.type('four ')
  expect(await store.fetchTail()).toBe(1)
  expect(textOf(doc)).toBe(`${FULL}four `)
}

for (const gap of [0, 1, 2, 3]) {
  test(`compact: another compaction and a new row after our call ${gap} lose no saved text`, async () => {
    const db = twoRows()
    const other = overlap(db)
    await tab(db.client((n) => (n === gap ? other() : undefined))).store.compact()
    expect(db.savedText()).toBe(FULL)
  })

  test(`load: the same overlap after our call ${gap} hides no text and skips no later row`, async () => {
    const db = twoRows()
    const other = overlap(db)
    let calls = 0
    let loading = true
    const client = db.client((n) => {
      calls = n
      return loading && n === gap ? other() : undefined
    })
    const { doc, store } = tab(client)
    await store.load('')
    loading = false
    // Only work landing after load()'s very last read may still be waiting.
    if (calls < gap) await other()
    if (calls <= gap) await store.fetchTail()
    await expectCaughtUp(db, doc, store)
  })
}

test('load: overlaps in every gap still end with the whole text', async () => {
  const db = twoRows()
  const words = ['three ', 'four ', 'five ']
  const { doc, store } = tab(
    db.client(async () => {
      const word = words.shift()
      if (!word) return
      await db.compactInOtherTab()
      db.type(word)
    }),
  )
  await store.load('')
  await store.fetchTail()
  expect(textOf(doc)).toBe(`${FULL}four five `)
})

for (const later of [1, 2, 3]) {
  test(`first open lost to another tab: an overlap ${later} call(s) later hides no text`, async () => {
    const db = new FakeDb()
    let wonAt = -1
    let calls = 0
    let loading = true
    const client = db.client((n, call) => {
      if (!loading) return
      calls = n
      if (wonAt < 0 && call === 'essay_docs') {
        // We saw a never-opened essay; another tab opens it before we can.
        wonAt = n
        db.opened()
        db.type('one ')
        db.type('two ')
      } else if (wonAt >= 0 && n === wonAt + later) return overlap(db)()
    })
    const { doc, store } = tab(client)
    await store.load('')
    loading = false
    if (calls < wonAt + later) await overlap(db)()
    if (calls <= wonAt + later) await store.fetchTail()
    await expectCaughtUp(db, doc, store)
  })
}

test('no overlap: opening shows the text and compaction empties the rows it folded in', async () => {
  const db = twoRows()
  const { doc, store } = tab(db.client())
  await store.load('')
  expect(textOf(doc)).toBe('one two ')

  await store.compact()
  expect(db.rows).toHaveLength(0)
  expect(db.doc!.upto_id).toBe(2)
  expect(db.savedText()).toBe('one two ')
  expect(db.refused).toEqual([])
})

test('a refused save changes nothing and throws nothing', async () => {
  const db = twoRows()
  let atSave = ''
  // After both reads: the other tab saves the same rows first, so ours is stale.
  const client = db.client(async (n) => {
    if (n !== 2) return
    await db.compactInOtherTab()
    atSave = JSON.stringify([db.doc, db.rows])
  })
  await tab(client).store.compact()
  expect(db.refused).toEqual(['stale_snapshot'])
  expect(JSON.stringify([db.doc, db.rows])).toBe(atSave)
})

test('a failed row read saves nothing', async () => {
  const db = twoRows()
  const before = JSON.stringify([db.doc, db.rows])
  const good = db.client()
  const failing = {
    ...good,
    from: (table: string) => {
      const query = good.from(table) as unknown as Record<string, unknown>
      if (table === 'essay_doc_updates') query.order = async () => ({ data: null, error: { message: 'offline' } })
      return query
    },
  } as unknown as SupabaseClient
  await tab(failing).store.compact()
  expect(JSON.stringify([db.doc, db.rows])).toBe(before)
})
