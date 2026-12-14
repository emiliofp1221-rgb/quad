/**
 * Account deletion must not run while uploaded files are left behind (#16).
 *
 * deleteAccount() sweeps every owned workspace's files out of the `vault`
 * bucket BEFORE the delete_account RPC, because once the workspace rows are
 * gone nobody can reach or erase those files. These specs pin the rule: if the
 * sweep is not clean (a remove fails, a list errors, a remove silently removes
 * nothing, or the sweep throws), the RPC is NOT called, the user stays signed
 * in with the dialog open, and the dialog says so. A retry re-runs the sweep.
 *
 * Supabase is stubbed in the browser with page.route. The storage stub is a
 * small fake bucket (list by prefix with folders and paging, remove by path),
 * so the specs check what is really left in the bucket, not just which calls
 * were made. No backend is needed.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { FILES_NOT_DELETED_MESSAGE } from '../src/lib/account-copy'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// The app's own Supabase URL, loaded the same way Vite loads it for the app.
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`

const USER_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ID = '22222222-2222-4222-8222-222222222222'
const OWNED_WS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const JOINED_WS = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const NOW = '2026-12-11T00:00:00.000Z'

type Fake = {
  /** Every object name in the bucket, e.g. `<ws>/<uuid>-file.pdf`. */
  objects: Set<string>
  /** How many upcoming remove calls fail with a 500. */
  failRemoves: number
  /** How many upcoming remove calls "succeed" but remove nothing (RLS denial). */
  silentRemoves: number
  /** How many upcoming list calls fail with a 400. */
  failLists: number
  /** Remove calls answer OK for every path but delete nothing, forever (#25: no-progress guard). */
  stickyRemoves: boolean
  rpcCalls: number
  signOuts: number
}

function workspace(id: string, owner: string, name: string) {
  return { id, name, owner_id: owner, grad_year: 2027, home_state: null, created_at: NOW }
}

function membership(wsId: string, owner: string, name: string) {
  return {
    workspace_id: wsId,
    user_id: USER_ID,
    role: owner === USER_ID ? 'owner' : 'advisor',
    perms: {},
    created_at: NOW,
    workspace: workspace(wsId, owner, name),
  }
}

/** Direct children of `prefix`, as storage list() returns them: folders have id null. */
function listChildren(objects: Set<string>, prefix: string) {
  const files = new Map<string, boolean>() // name -> isFolder
  for (const o of objects) {
    if (!o.startsWith(`${prefix}/`)) continue
    const rest = o.slice(prefix.length + 1)
    const slash = rest.indexOf('/')
    if (slash === -1) files.set(rest, false)
    else files.set(rest.slice(0, slash), true)
  }
  return [...files.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, folder]) =>
      folder
        ? { name, id: null, updated_at: null, created_at: null, last_accessed_at: null, metadata: null }
        : { name, id: `id-${name}`, updated_at: NOW, created_at: NOW, last_accessed_at: NOW, metadata: { size: 1 } },
    )
}

async function setup(page: Page, opts: { owned: boolean; joined?: boolean; objects?: string[] }) {
  const fake: Fake = {
    objects: new Set(opts.objects ?? []),
    failRemoves: 0,
    silentRemoves: 0,
    failLists: 0,
    stickyRemoves: false,
    rpcCalls: 0,
    signOuts: 0,
  }
  const memberships = [
    ...(opts.owned ? [membership(OWNED_WS, USER_ID, 'My applications')] : []),
    ...(opts.joined ? [membership(JOINED_WS, OTHER_ID, 'A student I help')] : []),
  ]
  const user = {
    id: USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    email: 'student@quadtest.dev',
    app_metadata: { provider: 'email' },
    user_metadata: {},
    created_at: NOW,
  }
  const profile = {
    id: USER_ID,
    name: 'Test Student',
    email: user.email,
    role_hint: 'student',
    onboarded: true,
    created_at: NOW,
  }
  const session = {
    access_token: 'stub-access-token',
    refresh_token: 'stub-refresh-token',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600 * 24,
    user,
  }
  await page.addInitScript(
    ([key, value]) => {
      if (!sessionStorage.getItem('stub-seeded')) {
        localStorage.setItem(key, value)
        sessionStorage.setItem('stub-seeded', '1')
      }
    },
    [STORAGE_KEY, JSON.stringify(session)] as const,
  )

  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

  await page.route(`${SUPABASE_URL}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const method = req.method()

    if (method === 'OPTIONS') return route.fulfill({ status: 204 })

    // ---- auth ----
    if (path.startsWith('/auth/v1/logout')) {
      fake.signOuts++
      return route.fulfill({ status: 204 })
    }
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})

    // ---- storage: a fake `vault` bucket ----
    if (path === '/storage/v1/object/list/vault' && method === 'POST') {
      if (fake.failLists > 0) {
        fake.failLists--
        return json(route, 400, { statusCode: '400', error: 'Bad Request', message: 'stub list failure' })
      }
      const body = req.postDataJSON() as { prefix: string; limit: number; offset: number }
      const prefix = body.prefix.replace(/\/+$/, '')
      const all = listChildren(fake.objects, prefix)
      return json(route, 200, all.slice(body.offset ?? 0, (body.offset ?? 0) + (body.limit ?? 100)))
    }
    if (path === '/storage/v1/object/vault' && method === 'DELETE') {
      if (fake.failRemoves > 0) {
        fake.failRemoves--
        return json(route, 500, { statusCode: '500', error: 'Internal', message: 'stub remove failure' })
      }
      const { prefixes } = req.postDataJSON() as { prefixes: string[] }
      if (fake.silentRemoves > 0) {
        // What storage does when RLS denies the delete: 200, nothing removed.
        fake.silentRemoves--
        return json(route, 200, [])
      }
      const removed = fake.stickyRemoves
        ? prefixes.filter((p) => fake.objects.has(p))
        : prefixes.filter((p) => fake.objects.delete(p))
      return json(route, 200, removed.map((name) => ({ name, bucket_id: 'vault', id: `id-${name}` })))
    }

    // ---- PostgREST ----
    // An email account confirmed 13+ at sign-up (#13).
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path === '/rest/v1/rpc/delete_account') {
      fake.rpcCalls++
      return json(route, 200, { deleted_workspaces: opts.owned ? 1 : 0 })
    }
    if (path.startsWith('/rest/v1/')) {
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      const table = path.slice('/rest/v1/'.length)
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') {
        rows = url.searchParams.has('user_id')
          ? memberships
          : memberships.map((m) => ({ ...m, profile }))
      }
      const accept = req.headers()['accept'] ?? ''
      if (accept.includes('vnd.pgrst.object')) {
        if (rows.length === 0) {
          return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        }
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }

    return json(route, 404, {})
  })

  return fake
}

async function openDeleteDialog(page: Page) {
  await page.goto('/app/settings')
  await page.getByRole('tab', { name: 'Your data' }).click()
  await page.getByRole('button', { name: 'Delete account…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('textbox').fill('delete')
  return dialog
}

const files = (n: number, prefix = OWNED_WS) =>
  Array.from({ length: n }, (_, i) => `${prefix}/${String(i).padStart(4, '0')}-file.pdf`)

test.describe('account deletion: file sweep', () => {
  test('a failed remove stops deletion, says so, and a retry finishes it', async ({ page }) => {
    const fake = await setup(page, { owned: true, objects: files(3) })
    fake.failRemoves = 1
    const dialog = await openDeleteDialog(page)
    await dialog.getByRole('button', { name: 'Delete my account' }).click()

    const alert = dialog.getByRole('alert')
    await expect(alert).toHaveText(FILES_NOT_DELETED_MESSAGE)
    expect(fake.rpcCalls).toBe(0)
    expect(fake.signOuts).toBe(0)
    await expect(page).toHaveURL(/\/app\/settings$/)
    await expect(dialog).toBeVisible()
    expect(fake.objects.size).toBe(3)

    // Retry: the whole sweep runs again, this time cleanly.
    await dialog.getByRole('button', { name: 'Delete my account' }).click()
    await expect(page).toHaveURL(/\/$/)
    expect(fake.objects.size).toBe(0)
    expect(fake.rpcCalls).toBe(1)
    expect(fake.signOuts).toBe(1)
  })

  test('a list error stops deletion', async ({ page }) => {
    const fake = await setup(page, { owned: true, objects: files(2) })
    fake.failLists = 1
    const dialog = await openDeleteDialog(page)
    await dialog.getByRole('button', { name: 'Delete my account' }).click()
    await expect(dialog.getByRole('alert')).toHaveText(FILES_NOT_DELETED_MESSAGE)
    expect(fake.rpcCalls).toBe(0)
    expect(fake.signOuts).toBe(0)
  })

  test('a remove that returns OK but removed nothing stops deletion', async ({ page }) => {
    const fake = await setup(page, { owned: true, objects: files(2) })
    fake.silentRemoves = 1
    const dialog = await openDeleteDialog(page)
    await dialog.getByRole('button', { name: 'Delete my account' }).click()
    await expect(dialog.getByRole('alert')).toHaveText(FILES_NOT_DELETED_MESSAGE)
    expect(fake.rpcCalls).toBe(0)
    expect(fake.objects.size).toBe(2)
  })

  test('the sweep empties more than one page of files before deleting', async ({ page }) => {
    const fake = await setup(page, { owned: true, objects: files(250) })
    const dialog = await openDeleteDialog(page)
    await dialog.getByRole('button', { name: 'Delete my account' }).click()
    await expect(page).toHaveURL(/\/$/)
    expect(fake.objects.size).toBe(0)
    expect(fake.rpcCalls).toBe(1)
  })

  test('files in subfolders under the workspace are swept too', async ({ page }) => {
    const fake = await setup(page, {
      owned: true,
      objects: [`${OWNED_WS}/top.pdf`, `${OWNED_WS}/sub/inner.pdf`, `${OWNED_WS}/sub/deeper/x.pdf`],
    })
    const dialog = await openDeleteDialog(page)
    await dialog.getByRole('button', { name: 'Delete my account' }).click()
    await expect(page).toHaveURL(/\/$/)
    expect([...fake.objects]).toEqual([])
    expect(fake.rpcCalls).toBe(1)
  })

  // #25: a docs editor can write a key of any depth under the owner's prefix
  // (vault_write pins only the first segment). A depth cap made such a file
  // block the owner's account deletion for good.
  test('a file 40 folders deep is swept and the account is deleted', async ({ page }) => {
    const deep = `${OWNED_WS}/${Array.from({ length: 40 }, (_, i) => `f${i}`).join('/')}/x.pdf`
    const fake = await setup(page, { owned: true, objects: [`${OWNED_WS}/top.pdf`, deep] })
    const dialog = await openDeleteDialog(page)
    await dialog.getByRole('button', { name: 'Delete my account' }).click()
    await expect(page).toHaveURL(/\/$/)
    expect([...fake.objects]).toEqual([])
    expect(fake.rpcCalls).toBe(1)
  })

  test('a sweep that makes no progress stops with the try-again error, not a loop', async ({ page }) => {
    const fake = await setup(page, {
      owned: true,
      objects: [`${OWNED_WS}/a.pdf`, `${OWNED_WS}/sub/b.pdf`],
    })
    fake.stickyRemoves = true
    const dialog = await openDeleteDialog(page)
    await dialog.getByRole('button', { name: 'Delete my account' }).click()
    await expect(dialog.getByRole('alert')).toHaveText(FILES_NOT_DELETED_MESSAGE)
    expect(fake.rpcCalls).toBe(0)
    expect(fake.signOuts).toBe(0)
    expect(fake.objects.size).toBe(2)
  })

  test('an owned but empty workspace still deletes', async ({ page }) => {
    const fake = await setup(page, { owned: true, objects: [] })
    const dialog = await openDeleteDialog(page)
    await dialog.getByRole('button', { name: 'Delete my account' }).click()
    await expect(page).toHaveURL(/\/$/)
    expect(fake.rpcCalls).toBe(1)
  })

  test('an account that owns no workspace still deletes, and joined files are never touched', async ({ page }) => {
    const fake = await setup(page, { owned: false, joined: true, objects: files(2, JOINED_WS) })
    const dialog = await openDeleteDialog(page)
    await dialog.getByRole('button', { name: 'Delete my account' }).click()
    await expect(page).toHaveURL(/\/$/)
    expect(fake.rpcCalls).toBe(1)
    expect(fake.objects.size).toBe(2)
  })
})
