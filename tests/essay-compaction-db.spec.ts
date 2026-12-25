/**
 * #236 on the real database: another tab's compaction and a new row land
 * between the two reads our tab makes. Real EssayDocStore objects, signed in as
 * a student, through the real tables, access rules and save_version_snapshot.
 * Every gap and the first-open race are covered, without a database, in
 * essay-compaction-overlap.spec.ts.
 */
import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as Y from 'yjs'
import { EssayDocStore } from '../src/lib/collab/persistence'
import { DOC_FIELD } from '../src/lib/collab/ydoc'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })
const ENV = process.env

test.skip(
  !ENV.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)

const PASSWORD = 'quadtest123'
let admin: SupabaseClient
let student: SupabaseClient
let userId = ''
let wsId = ''
/** Runs after each answered read of the two doc tables by the watched tab. */
let afterRead: (() => Promise<void>) | null = null

test.beforeAll(async () => {
  test.setTimeout(120_000) // creating users can stall on the local auth server (#46)
  const open = (key: string) => createClient(ENV.VITE_SUPABASE_URL!, key, { auth: { persistSession: false } })
  admin = open(ENV.SUPABASE_SERVICE_ROLE_KEY!)
  const email = `compaction-${Date.now()}@quadtest.dev`
  const created = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: 'Sana Student', age_attested: true },
  })
  if (created.error) throw new Error(created.error.message)
  userId = created.data.user.id
  const ws = await admin
    .from('workspaces')
    .insert({ name: 'Compaction', owner_id: userId, grad_year: 2027 })
    .select()
    .single()
  if (ws.error) throw new Error(ws.error.message)
  wsId = ws.data.id
  const member = await admin
    .from('workspace_members')
    .insert({ workspace_id: wsId, user_id: userId, role: 'owner', perms: {} })
  if (member.error) throw new Error(member.error.message)
  student = open(ENV.VITE_SUPABASE_ANON_KEY!)
  const signIn = await student.auth.signInWithPassword({ email, password: PASSWORD })
  if (signIn.error) throw new Error(signIn.error.message)
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (userId) await admin.auth.admin.deleteUser(userId).catch(() => {})
})

/** The same signed-in student in a second tab, whose doc reads we can hold open. */
async function watchedTab(): Promise<SupabaseClient> {
  const { data } = await student.auth.getSession()
  return createClient(ENV.VITE_SUPABASE_URL!, ENV.VITE_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false },
    global: {
      headers: { Authorization: `Bearer ${data.session!.access_token}` },
      fetch: async (input, init) => {
        const answer = await fetch(input, init)
        if (/\/rest\/v1\/essay_doc(s|_updates)\?/.test(String(input))) await afterRead?.()
        return answer
      },
    },
  })
}

async function newVersion() {
  const essay = await admin
    .from('essays')
    .insert({ workspace_id: wsId, title: 'Compaction test', kind: 'personal', content: '' })
    .select()
    .single()
  if (essay.error) throw new Error(essay.error.message)
  const draft = await admin.from('essay_drafts').select('id').eq('essay_id', essay.data.id).single()
  if (draft.error) throw new Error(draft.error.message)
  const open = (client: SupabaseClient) => {
    const doc = new Y.Doc()
    return { doc, store: new EssayDocStore(client, draft.data.id, essay.data.id, userId, doc, true) }
  }
  const rows = async () => {
    const r = await admin.from('essay_doc_updates').select('id').eq('draft_id', draft.data.id)
    if (r.error) throw new Error(r.error.message)
    return r.data.length
  }
  return { open, rows }
}

function textOf(doc: Y.Doc): string {
  return doc.getXmlFragment(DOC_FIELD).toString().replace(/<[^>]+>/g, '')
}

/** Type a word and save it as one row. */
async function type({ doc, store }: { doc: Y.Doc; store: EssayDocStore }, word: string) {
  const para = doc.getXmlFragment(DOC_FIELD).get(0) as Y.XmlElement
  doc.transact(() => {
    if (para.length === 0) para.insert(0, [new Y.XmlText()])
    const node = para.get(0) as Y.XmlText
    node.insert(node.length, word)
  })
  await store.flush()
}

for (const action of ['compact', 'load'] as const) {
  test(`${action}: a real compaction and a new row between its two reads lose no text`, async () => {
    const version = await newVersion()
    const writer = version.open(student)
    await writer.store.load('')
    await type(writer, 'one ')
    await type(writer, 'two ')
    expect(await version.rows()).toBe(2)

    const ours = version.open(await watchedTab())
    let overlapped = false
    afterRead = async () => {
      afterRead = null
      await writer.store.compact()
      expect(await version.rows()).toBe(0) // the real RPC accepted it and removed the rows
      await type(writer, 'three ')
      overlapped = true
    }
    if (action === 'compact') await ours.store.compact()
    else await ours.store.load('')
    expect(overlapped).toBe(true)
    if (action === 'load') expect(textOf(ours.doc)).toBe('one two three ')

    const fresh = version.open(student)
    await fresh.store.load('')
    expect(textOf(fresh.doc)).toBe('one two three ')

    // With nobody else working, compaction folds in whatever is left.
    await fresh.store.compact()
    expect(await version.rows()).toBe(0)
    const again = version.open(student)
    await again.store.load('')
    expect(textOf(again.doc)).toBe('one two three ')
  })
}
