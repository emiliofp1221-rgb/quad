/**
 * Item #256: who may save a "last viewed" marker, on the real database.
 *
 * A comment-only member and a share-link guest can each save and refresh their
 * own marker, with the same upsert the essay page sends. Nobody can save one
 * for someone else, and a stranger can't save one at all.
 *
 * The page's side is in essay-read-marker.spec.ts. Needs the local database.
 */
import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

test.skip(
  !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)

const PASSWORD = 'quadtest123'
const stamp = Date.now()
type Who = 'owner' | 'commenter' | 'guest' | 'stranger'

let admin: SupabaseClient
const ids = {} as Record<Who, string>
const clients = {} as Record<Who, SupabaseClient>
let wsId = ''
let essayId = ''

test.beforeAll(async () => {
  // Creating users and signing in can stall on the local auth server (bug #46).
  test.setTimeout(240_000)
  const fresh = (key: string) =>
    createClient(process.env.VITE_SUPABASE_URL!, key, { auth: { persistSession: false, autoRefreshToken: false } })
  admin = fresh(process.env.SUPABASE_SERVICE_ROLE_KEY!)
  const must = <T,>(r: { data: T; error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message)
    return r.data
  }
  for (const who of ['owner', 'commenter', 'guest', 'stranger'] as const) {
    const email = `marker-${who}-${stamp}@quadtest.dev`
    const made = await admin.auth.admin.createUser({
      email, password: PASSWORD, email_confirm: true, user_metadata: { name: `Marker ${who}`, age_attested: true },
    })
    if (made.error) throw new Error(made.error.message)
    ids[who] = made.data.user!.id
    clients[who] = fresh(process.env.VITE_SUPABASE_ANON_KEY!)
    const signedIn = await clients[who].auth.signInWithPassword({ email, password: PASSWORD })
    if (signedIn.error) throw new Error(signedIn.error.message)
  }
  const ws = must(await admin.from('workspaces').insert({ name: 'Read markers', owner_id: ids.owner, grad_year: 2027 }).select().single()) as { id: string }
  wsId = ws.id
  must(await admin.from('workspace_members').insert([
    { workspace_id: wsId, user_id: ids.owner, role: 'owner', perms: {} },
    { workspace_id: wsId, user_id: ids.commenter, role: 'advisor', perms: { essays: 'comment' } },
  ]))
  const essay = must(await admin.from('essays').insert({ workspace_id: wsId, title: 'Marked', kind: 'other', content: 'Words.' }).select().single()) as { id: string }
  essayId = essay.id
  const share = must(await admin.from('essay_shares').insert({ essay_id: essayId, workspace_id: wsId, access: 'comment', created_by: ids.owner }).select().single()) as { token: string }
  must(await clients.guest.rpc('claim_essay_share', { share_token: share.token }))
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  if (!admin) return
  for (const id of Object.values(ids)) await admin.auth.admin.deleteUser(id).catch(() => {})
})

/** The essay page's own request. */
const save = (as: Who, forWhom: Who, at: string) =>
  clients[as].from('essay_reads').upsert(
    { essay_id: essayId, user_id: ids[forWhom], workspace_id: wsId, last_viewed_at: at },
    { onConflict: 'essay_id,user_id' },
  )

const saved = async (who: Who) => {
  const { data, error } = await admin.from('essay_reads').select('last_viewed_at').eq('essay_id', essayId).eq('user_id', ids[who])
  if (error) throw new Error(error.message)
  return data.map((r) => Date.parse(r.last_viewed_at as string))
}

for (const who of ['commenter', 'guest'] as const) {
  test(`a ${who} can save their own marker, and save it again`, async () => {
    for (const at of ['2026-02-01T10:00:00.000Z', '2026-02-02T10:00:00.000Z']) {
      expect((await save(who, who, at)).error).toBeNull()
      expect(await saved(who)).toEqual([Date.parse(at)])
    }
  })
}

test('nobody can save a marker for someone else, new or existing', async () => {
  const at = '2026-03-01T10:00:00.000Z'
  for (const who of ['commenter', 'guest'] as const) {
    expect((await save(who, 'owner', at)).error).not.toBeNull()
  }
  expect(await saved('owner')).toEqual([])

  const own = '2026-02-10T10:00:00.000Z'
  expect((await save('owner', 'owner', own)).error).toBeNull()
  for (const who of ['commenter', 'guest'] as const) {
    expect((await save(who, 'owner', at)).error).not.toBeNull()
  }
  expect(await saved('owner')).toEqual([Date.parse(own)])
})

test('someone with no access to the essay cannot save a marker on it', async () => {
  expect((await save('stranger', 'stranger', '2026-03-01T10:00:00.000Z')).error).not.toBeNull()
  expect(await saved('stranger')).toEqual([])
})
