// #15: a workspace owner could write any user id into invites.created_by, so
// the join page named someone else as the inviter. The same open grant let an
// owner rewrite an invite's code, expiry and use count directly. These tests
// talk to the database with each person's own session, the way the browser does.
import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

const URL = process.env.VITE_SUPABASE_URL!
const ANON = process.env.VITE_SUPABASE_ANON_KEY!
const admin = createClient(URL, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
})

const stamp = Date.now()
const PASSWORD = 'quadtest123'
const people = {
  owner: { email: `forge-owner-${stamp}@quadtest.dev`, name: 'Otto Owner' },
  victim: { email: `forge-victim-${stamp}@quadtest.dev`, name: 'Vera Counselor' },
  joiner: { email: `forge-joiner-${stamp}@quadtest.dev`, name: 'Jo Joiner' },
  late: { email: `forge-late-${stamp}@quadtest.dev`, name: 'Lee Late' },
}
type Who = keyof typeof people

const ids = {} as Record<Who, string>
const clients = {} as Record<Who, SupabaseClient>
let wsId = ''
let otherWsId = ''

async function signedIn(who: Who): Promise<SupabaseClient> {
  const c = createClient(URL, ANON, { auth: { persistSession: false } })
  const { error } = await c.auth.signInWithPassword({ email: people[who].email, password: PASSWORD })
  if (error) throw new Error(error.message)
  return c
}

async function makeWorkspace(name: string): Promise<string> {
  const { data: ws, error } = await admin
    .from('workspaces')
    .insert({ name, owner_id: ids.owner })
    .select()
    .single()
  if (error) throw new Error(error.message)
  const { error: memErr } = await admin
    .from('workspace_members')
    .insert({ workspace_id: ws.id, user_id: ids.owner, role: 'owner', perms: {} })
  if (memErr) throw new Error(memErr.message)
  return ws.id
}

/** The owner's own, honest invite, made the way src/lib/invites.ts makes it. */
async function ownInvite() {
  const { data, error } = await clients.owner
    .from('invites')
    .insert({ workspace_id: wsId, created_by: ids.owner, role: 'supporter', label: 'Mom', max_uses: 2 })
    .select()
    .single()
  if (error) throw new Error(error.message)
  return data as { id: string; token: string }
}

test.beforeAll(async () => {
  for (const who of Object.keys(people) as Who[]) {
    const { data, error } = await admin.auth.admin.createUser({
      email: people[who].email,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { name: people[who].name },
    })
    if (error) throw new Error(error.message)
    ids[who] = data.user!.id
  }
  wsId = await makeWorkspace('Lincoln High Counseling')
  otherWsId = await makeWorkspace('Second workspace')
  for (const who of Object.keys(people) as Who[]) clients[who] = await signedIn(who)
})

test.afterAll(async () => {
  for (const id of Object.values(ids)) await admin.auth.admin.deleteUser(id).catch(() => {})
})

test('an owner cannot create an invite that names someone else as the inviter', async () => {
  const { data, error } = await clients.owner
    .from('invites')
    .insert({ workspace_id: wsId, created_by: ids.victim, role: 'supporter', max_uses: 1 })
    .select()
  expect(error, 'forged created_by must be refused').not.toBeNull()
  expect(data).toBeNull()

  const { count } = await admin
    .from('invites')
    .select('id', { count: 'exact', head: true })
    .eq('created_by', ids.victim)
  expect(count).toBe(0)
})

test('an owner cannot set code, expiry or use count when creating an invite', async () => {
  const forged = [
    { code: 'ABCDEF', code_expires_at: '2099-01-01T00:00:00Z' },
    { use_count: 0, expires_at: '2099-01-01T00:00:00Z' },
    { token: 'a'.repeat(32) },
  ]
  for (const extra of forged) {
    const { error } = await clients.owner
      .from('invites')
      .insert({ workspace_id: wsId, created_by: ids.owner, role: 'supporter', ...extra })
    expect(error, `insert with ${Object.keys(extra).join(', ')} must be refused`).not.toBeNull()
  }
})

test('the join page names the person who really created the invite', async () => {
  const inv = await ownInvite()
  const anon = createClient(URL, ANON, { auth: { persistSession: false } })
  const { data, error } = await anon.rpc('get_invite_info', { invite_token: inv.token })
  expect(error).toBeNull()
  expect(data).toMatchObject({
    valid: true,
    inviter_name: people.owner.name,
    workspace_name: 'Lincoln High Counseling',
  })
})

test('an owner cannot rewrite an existing invite, but can still revoke it', async () => {
  const inv = await ownInvite()
  const { data: before } = await admin.from('invites').select('*').eq('id', inv.id).single()

  const edits: Record<string, unknown>[] = [
    { created_by: ids.victim },
    { workspace_id: otherWsId },
    { code: 'ABCDEF' },
    { code_expires_at: '2099-01-01T00:00:00Z' },
    { use_count: 0 },
    { max_uses: 1000 },
    { expires_at: '2099-01-01T00:00:00Z' },
    { token: 'b'.repeat(32) },
  ]
  for (const edit of edits) {
    const { error } = await clients.owner.from('invites').update(edit).eq('id', inv.id)
    expect(error, `update of ${Object.keys(edit)[0]} must be refused`).not.toBeNull()
  }
  const { data: after } = await admin.from('invites').select('*').eq('id', inv.id).single()
  expect(after).toEqual(before)

  // What the People page does: the Revoke button.
  const { error: revokeErr } = await clients.owner
    .from('invites')
    .update({ revoked: true })
    .eq('id', inv.id)
  expect(revokeErr).toBeNull()
  const { data: revoked } = await admin.from('invites').select('revoked').eq('id', inv.id).single()
  expect(revoked!.revoked).toBe(true)
})

test('the People page can still create and list a link invite', async () => {
  const inv = await ownInvite()
  const { data, error } = await clients.owner
    .from('invites')
    .select('*')
    .eq('workspace_id', wsId)
    .eq('revoked', false)
  expect(error).toBeNull()
  expect((data ?? []).map((r) => r.id)).toContain(inv.id)
  const row = data!.find((r) => r.id === inv.id)!
  expect(row).toMatchObject({ role: 'supporter', label: 'Mom', max_uses: 2, created_by: ids.owner })
})

test('a student can join with a real invite link', async () => {
  const inv = await ownInvite()
  const { data, error } = await clients.joiner.rpc('accept_invite', { invite_token: inv.token })
  expect(error).toBeNull()
  expect(data).toBe(wsId)
})

test('a join code stays short-lived and single-use, and the owner cannot extend it', async () => {
  const { data: made, error } = await clients.owner.rpc('create_invite_code', {
    p_workspace: wsId,
    p_role: 'viewer',
  })
  expect(error).toBeNull()
  const { code, expires_at } = made as { code: string; expires_at: string }
  const minutesLeft = (new Date(expires_at).getTime() - Date.now()) / 60_000
  expect(minutesLeft).toBeGreaterThan(14)
  expect(minutesLeft).toBeLessThanOrEqual(15.1)

  const { data: row } = await admin.from('invites').select('*').eq('code', code).single()
  expect(row).toMatchObject({ created_by: ids.owner, max_uses: 1, use_count: 0 })

  for (const edit of [
    { code_expires_at: '2099-01-01T00:00:00Z' },
    { max_uses: 1000 },
    { code: 'ZZZZZZ' },
  ]) {
    const { error: editErr } = await clients.owner.from('invites').update(edit).eq('id', row!.id)
    expect(editErr, `update of ${Object.keys(edit)[0]} must be refused`).not.toBeNull()
  }

  const { data: info } = await clients.joiner.rpc('get_invite_code_info', { p_code: code })
  expect(info).toMatchObject({ valid: true, inviter_name: people.owner.name })

  const { data: joined, error: joinErr } = await clients.victim.rpc('accept_invite_code', {
    p_code: code,
  })
  expect(joinErr).toBeNull()
  expect(joined).toBe(wsId)

  const { error: secondErr } = await clients.late.rpc('accept_invite_code', { p_code: code })
  expect(secondErr?.message).toContain('invite_invalid')
})
