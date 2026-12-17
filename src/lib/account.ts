import { ACCOUNT_TABLES, EXPORT_TABLES, OWN_ROWS_EXPORTS } from './exportTables'
import { supabase } from './supabase'
import { FILES_NOT_DELETED_MESSAGE } from './account-copy'

export { EXPORT_TABLES }

export interface AccountExport {
  exported_at: string
  app_version: string
  note: string
  account: Record<string, unknown> | null
  workspaces: Array<{
    id: string
    name: string
    role: string
    owned: boolean
    data: Record<string, unknown[]>
  }>
}

/**
 * Gathers everything this account can read into one JSON blob.
 *
 * Deliberately client-side: it runs under the caller's own anon-key session, so
 * it inherits RLS rather than re-implementing it. `essay_docs` / `essay_doc_updates`
 * are skipped — they hold the Yjs CRDT as opaque bytea; the readable draft text
 * lives in `essays.content` and `essay_drafts.content_rich`, which are included.
 */
export async function buildAccountExport(userId: string): Promise<AccountExport> {
  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .maybeSingle()

  // The caller's own user_id-keyed rows, listed next to the profile fields.
  const accountData: Record<string, unknown[] | Record<string, unknown[]>> = {}
  for (const table of ACCOUNT_TABLES) {
    const { data: rows, error } = await supabase.from(table).select('*').eq('user_id', userId)
    if (!error && rows?.length) accountData[table] = rows
  }

  // #21: read markers and billing records, filtered on the caller's own id.
  // Never by workspace and never trusting RLS alone: essay_reads' select
  // policy returns every viewer's marker on an essay you can view.
  for (const { table, column, section, group } of OWN_ROWS_EXPORTS) {
    const { data: rows, error } = await supabase.from(table).select('*').eq(column, userId)
    if (error || !rows?.length) continue
    if (group) {
      const g = (accountData[group] ??= {}) as Record<string, unknown[]>
      g[section] = rows
    } else {
      accountData[section] = rows
    }
  }

  const { data: memberships } = await supabase
    .from('workspace_members')
    .select('role, workspace:workspaces(*)')
    .eq('user_id', userId)

  const workspaces: AccountExport['workspaces'] = []

  for (const m of memberships ?? []) {
    const ws = m.workspace as unknown as { id: string; name: string; owner_id: string } | null
    if (!ws) continue

    const data: Record<string, unknown[]> = {}
    // Sequential rather than parallel: an export is a background chore, and
    // thirty-odd concurrent selects per workspace is a rude way to treat the API.
    for (const table of EXPORT_TABLES) {
      const { data: rows, error } = await supabase.from(table).select('*').eq('workspace_id', ws.id)
      if (!error && rows?.length) data[table] = rows
    }

    workspaces.push({
      id: ws.id,
      name: ws.name,
      role: m.role as string,
      owned: ws.owner_id === userId,
      data,
    })
  }

  return {
    exported_at: new Date().toISOString(),
    app_version: __APP_VERSION__,
    note:
      'Uploaded files are listed as metadata only — the documents table records each ' +
      'file’s storage path, not its contents. Download those from the app’s Materials page.',
    account: profile ? { ...profile, ...accountData } : null,
    workspaces,
  }
}

/** Triggers a browser download of `data` as pretty-printed JSON. */
export function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export interface DeleteAccountResult {
  workspaces_deleted: number
  workspaces_left: number
}

/**
 * Every uploaded file in a workspace, removed from the storage bucket.
 *
 * This has to run BEFORE `delete_account()`, and it has to run from the
 * *owner's own session*. Storage is a separate schema with no foreign key to
 * `workspaces`, so nothing cascades an object — and the moment the workspace
 * and its `workspace_members` rows are gone, `perm_level(<dead ws>, 'docs')` is
 * `'none'` for every caller on earth, which makes `vault_read` and
 * `vault_delete` both false. The file becomes permanently retained AND
 * unreachable: the student cannot get it back and cannot erase it. That is a
 * failed erasure request over a minor's transcripts and brag sheets, and there
 * was a real orphan of exactly this shape in the bucket when pass 5 found it.
 *
 * `seed-demo.mjs` has swept objects by hand since 2026-07-28 for the same
 * reason, with a comment explaining it. Production never got the same sweep.
 *
 * Swept by PREFIX, never by `documents.storage_path`: a `documents` row could
 * name a path outside its own workspace (fixed in 000059, but rows written
 * before that migration are still in the table), and a path-driven sweep would
 * turn a planted row into a cross-tenant delete.
 *
 * All-or-nothing (#16): the sweep either empties every owned workspace's
 * prefix, or it throws and `deleteAccount` stops BEFORE the RPC. Never make
 * this best-effort again — a file left behind here can never be erased later,
 * and Settings promises "every file uploaded to them" goes.
 *
 * Each round lists from offset 0, because removing a page shifts the rest of
 * the listing up (paging by offset while deleting skipped every other page).
 * Folder entries (`id === null`) are swept recursively: `vault_write` only pins
 * the first path segment, so objects can sit in subfolders.
 *
 * No depth cap (#25): any docs editor can write a key of any depth under the
 * owner's prefix, so a cap let a member block the owner's erasure for good.
 * Depth is already bounded by storage's maximum key length, every recursive
 * call awaits a network list before going deeper (so the JS stack stays
 * shallow), and the no-progress check below stops any loop.
 */
async function sweepPrefix(prefix: string): Promise<void> {
  let previous = ''
  for (;;) {
    const { data, error } = await supabase.storage.from('vault').list(prefix, { limit: 100, offset: 0 })
    if (error) throw new Error(`vault sweep: list ${prefix} failed: ${error.message}`)
    if (!data || data.length === 0) return
    // A round that sees exactly what the last one saw made no progress.
    const seen = data.map((f) => f.name).join('\n')
    if (seen === previous) throw new Error(`vault sweep: no progress under ${prefix}`)
    previous = seen

    for (const f of data) {
      if (f.id === null) await sweepPrefix(`${prefix}/${f.name}`)
    }
    const paths = data.filter((f) => f.id !== null).map((f) => `${prefix}/${f.name}`)
    if (paths.length === 0) continue
    const { data: removed, error: rmErr } = await supabase.storage.from('vault').remove(paths)
    if (rmErr) throw new Error(`vault sweep: remove under ${prefix} failed: ${rmErr.message}`)
    // Storage answers 200 with fewer rows when RLS denies some deletes.
    if ((removed?.length ?? 0) !== paths.length) {
      throw new Error(`vault sweep: removed ${removed?.length ?? 0} of ${paths.length} under ${prefix}`)
    }
  }
}

/** The sweep was not clean, so the account was NOT deleted. Safe to retry. */
export class FileSweepError extends Error {
  constructor() {
    super(FILES_NOT_DELETED_MESSAGE)
    this.name = 'FileSweepError'
  }
}

/**
 * Irreversible. Workspaces this account OWNS are deleted with everything in
 * them — including their uploaded files; workspaces it merely joined keep all
 * their data and just lose this member. See migration 000010 for the rule, and
 * `sweepPrefix` for why the files go first.
 *
 * If any owned workspace's files can't all be removed, this throws
 * `FileSweepError` and the account is left untouched (files already removed
 * stay removed). Calling it again re-runs the whole sweep.
 */
export async function deleteAccount(ownedWorkspaceIds: string[] = []): Promise<DeleteAccountResult> {
  try {
    for (const wsId of ownedWorkspaceIds) await sweepPrefix(wsId)
  } catch (e) {
    console.warn('deleteAccount: stopped before deleting, uploaded files remain', e)
    throw new FileSweepError()
  }
  const { data, error } = await supabase.rpc('delete_account')
  if (error) throw new Error(error.message)
  return data as DeleteAccountResult
}

/** What deletion is about to do, so the confirm step can state it plainly. */
export function deletionImpact<T extends { workspace?: { owner_id: string } | null }>(
  memberships: T[],
  userId: string,
): { owned: T[]; joined: T[] } {
  const owned = memberships.filter((m) => m.workspace?.owner_id === userId)
  const joined = memberships.filter((m) => m.workspace && m.workspace.owner_id !== userId)
  return { owned, joined }
}
