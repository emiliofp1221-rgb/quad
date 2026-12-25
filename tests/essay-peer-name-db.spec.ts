/**
 * #222: a live name that is missing, blank or not text must never blank the
 * essay page for the people who receive it.
 *
 * The other person here is a second real client: signed in, joined to the
 * essay version's private channel, broadcasting encoded awareness updates. So
 * every bad name takes the same way in as one sent by somebody's browser.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as Y from 'yjs'
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { FALLBACK_PEER_NAME } from '../src/lib/peer-name'
import { login } from './support/login'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })
const ENV = process.env

test.skip(
  !ENV.SUPABASE_SERVICE_ROLE_KEY,
  'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set (needs the local test database)',
)

const stamp = Date.now()
const readerEmail = `peer-name-reader-${stamp}@quadtest.dev`
const peerEmail = `peer-name-peer-${stamp}@quadtest.dev`
const PASSWORD = 'quadtest123'
const GOOD_NAME = 'Ben Whitfield'
const COLOR = '#2f6f4f'

let admin: SupabaseClient
let peer: SupabaseClient
let peerId = ''
let wsId = ''
let essayId = ''
const userIds: string[] = []

test.beforeAll(async () => {
  test.setTimeout(120_000) // creating users can stall on the local auth server (#46)
  const open = (key: string) => createClient(ENV.VITE_SUPABASE_URL!, key, { auth: { persistSession: false } })
  admin = open(ENV.SUPABASE_SERVICE_ROLE_KEY!)
  for (const [email, name] of [
    [readerEmail, 'Sana Student'],
    [peerEmail, GOOD_NAME],
  ]) {
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { name, age_attested: true },
    })
    if (error) throw new Error(error.message)
    userIds.push(data.user.id)
  }
  peerId = userIds[1]
  const ws = await admin
    .from('workspaces')
    .insert({ name: 'Peer names', owner_id: userIds[0], grad_year: 2027 })
    .select()
    .single()
  if (ws.error) throw new Error(ws.error.message)
  wsId = ws.data.id
  const members = await admin.from('workspace_members').insert([
    { workspace_id: wsId, user_id: userIds[0], role: 'owner', perms: {} },
    { workspace_id: wsId, user_id: peerId, role: 'advisor', perms: { essays: 'edit' } },
  ])
  if (members.error) throw new Error(members.error.message)
  const essay = await admin
    .from('essays')
    .insert({ workspace_id: wsId, title: 'Peer name test', kind: 'personal', content: 'Seed line from the past.' })
    .select()
    .single()
  if (essay.error) throw new Error(essay.error.message)
  essayId = essay.data.id

  peer = open(ENV.VITE_SUPABASE_ANON_KEY!)
  const signIn = await peer.auth.signInWithPassword({ email: peerEmail, password: PASSWORD })
  if (signIn.error) throw new Error(signIn.error.message)
  await peer.realtime.setAuth()
})

test.afterEach(async () => {
  await peer?.removeAllChannels()
})

test.afterAll(async () => {
  test.setTimeout(120_000)
  await peer?.realtime.disconnect()
  for (const id of userIds) await admin.auth.admin.deleteUser(id).catch(() => {})
})

/** The reader opens the essay. Any error React or the page throws is collected. */
async function openEssay(page: Page) {
  const thrown: string[] = []
  page.on('pageerror', (e) => thrown.push(e.message))
  await login(page, { email: readerEmail, password: PASSWORD, role: 'student' })
  await page.goto(`/app/essays/${essayId}`)
  await expect(page.locator('.ProseMirror')).toContainText('Seed line', { timeout: 15_000 })
  return thrown
}

function joined(channel: RealtimeChannel) {
  return new Promise<void>((ok, fail) => {
    channel.subscribe((status, err) => {
      if (status === 'SUBSCRIBED') ok()
      else if (status !== 'CLOSED') fail(new Error(`${status} ${err?.message ?? ''}`))
    })
  })
}

/** Where the caret sits: the end of the document's one text field. */
const END = { type: null, tname: 'default', item: null, assoc: 0 }

/**
 * Join the essay version as one or more people and keep sending their state,
 * as a browser does. Returns a stop function.
 */
async function sendLive(users: unknown[]) {
  const draft = await admin.from('essay_drafts').select('id').eq('essay_id', essayId).single()
  if (draft.error) throw new Error(draft.error.message)
  const channel = peer.channel(`version:${draft.data.id}`, { config: { private: true } })
  await joined(channel)
  const people = users.map((user) => {
    const awareness = new Awareness(new Y.Doc())
    return { awareness, state: { ...(user === undefined ? {} : { user }), cursor: { anchor: END, head: END } } }
  })
  const send = () => {
    for (const { awareness, state } of people) {
      awareness.setLocalState(state)
      const u = Buffer.from(encodeAwarenessUpdate(awareness, [awareness.clientID])).toString('base64')
      void channel.send({ type: 'broadcast', event: 'awareness', payload: { u } })
    }
  }
  send()
  const timer = setInterval(send, 400)
  return () => {
    clearInterval(timer)
    for (const { awareness } of people) awareness.destroy()
  }
}

const withName = (name?: unknown) => ({
  id: peerId,
  color: COLOR,
  canEdit: true,
  ...(name === undefined ? {} : { name }),
})

const BAD_USERS: Array<[string, unknown]> = [
  ['a missing name', withName()],
  ['a null name', withName(null)],
  ['an empty name', withName('')],
  ['a name of spaces only', withName('   ')],
  ['a numeric name', withName(42)],
  ['a true name', withName(true)],
  ['a list for a name', withName(['Ben'])],
  ['an object for a name', withName({ first: 'Ben' })],
  ['a user entry that is true', true],
  ['a user entry that is text', 'Ben'],
]

for (const [what, user] of BAD_USERS) {
  test(`live: ${what} reads as the fallback name, in the line and on the cursor`, async ({ page }) => {
    const thrown = await openEssay(page)
    const stop = await sendLive([user])
    try {
      await expect(page.locator('.watchers')).toHaveText(`${FALLBACK_PEER_NAME} is here`)
      await expect(page.locator('.yjs-caret-label')).toHaveText(FALLBACK_PEER_NAME)
      await expect(page.locator('.ProseMirror')).toContainText('Seed line')
      expect(thrown).toEqual([])
    } finally {
      stop()
    }
  })
}

test('live: a cursor sent with no user entry at all never reads as a number', async ({ page }) => {
  const thrown = await openEssay(page)
  const stop = await sendLive([undefined])
  try {
    await expect(page.locator('.yjs-caret-label')).toHaveText(FALLBACK_PEER_NAME)
    expect(thrown).toEqual([])
  } finally {
    stop()
  }
})

test('live: one bad name beside a good one still counts two, and hovering lists both', async ({ page }) => {
  const thrown = await openEssay(page)
  const stop = await sendLive([withName(42), withName(GOOD_NAME)])
  try {
    const line = page.locator('.watchers')
    await expect(line).toHaveText('2 here')
    const listed = (await line.getAttribute('title'))!.split(', ').sort()
    expect(listed).toEqual([GOOD_NAME, FALLBACK_PEER_NAME].sort())
    await expect(page.locator('.yjs-caret-label')).toHaveCount(2)
    expect((await page.locator('.yjs-caret-label').allTextContents()).sort()).toEqual(listed)
    expect(thrown).toEqual([])
  } finally {
    stop()
  }
})

test('live: a good name and its colour are left alone', async ({ page }) => {
  const thrown = await openEssay(page)
  const stop = await sendLive([withName(GOOD_NAME)])
  try {
    await expect(page.locator('.watchers')).toHaveText('Ben is here')
    await expect(page.locator('.watchers')).toHaveAttribute('title', GOOD_NAME)
    const label = page.locator('.yjs-caret-label')
    await expect(label).toHaveText(GOOD_NAME)
    await expect(label).toHaveCSS('background-color', 'rgb(47, 111, 79)')
    expect(thrown).toEqual([])
  } finally {
    stop()
  }
})

const BAD_WORKSPACE_NAMES: Array<[string, unknown]> = [
  ['a numeric name', 42],
  ['an object for a name', { first: 'Ben' }],
  ['a missing name', undefined],
]

for (const [what, name] of BAD_WORKSPACE_NAMES) {
  test(`workspace list: ${what} reads as the fallback name, in the line and the masthead`, async ({ page }) => {
    const thrown = await openEssay(page)
    const channel = peer.channel(`presence:${wsId}`, { config: { private: true, presence: { key: peerId } } })
    await joined(channel)
    await channel.track({ user_id: peerId, name, path: `/app/essays/${essayId}`, online_at: new Date().toISOString() })
    await expect(page.locator('.watchers')).toHaveText(`${FALLBACK_PEER_NAME} is here`)
    await expect(page.locator('.mast-presence')).toHaveText(`${FALLBACK_PEER_NAME} is here`)
    await expect(page.locator('.ProseMirror')).toContainText('Seed line')
    expect(thrown).toEqual([])
  })
}
