import { supabase } from './supabase'

/**
 * Every workspace-scoped table, in the order they read most sensibly in the
 * exported file. All of them key off `workspace_id`, so the gather is generic —
 * RLS decides what actually comes back, which is exactly the guarantee we want:
 * an export can never contain more than the account could already see.
 */
export const EXPORT_TABLES = [
  'workspace_members',
  'list_schools',
  'school_suggestions',
  'requirements',
  'events',
  'tasks',
  'essays',
  'essay_drafts',
  'essay_versions',
  'essay_reviews',
  'essay_shares',
  'comments',
  'academic_profiles',
  'activities_entries',
  'recommenders',
  'scholarships',
  'decisions',
  'documents',
  'invites',
  'activity',
  'notifications',
] as const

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
    // twenty concurrent selects per workspace is a rude way to treat the API.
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
    account: profile ?? null,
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
 * Best-effort by design — a storage failure must not block the erasure itself.
 * Returns the paths it could not remove so the caller can say so.
 */
async function sweepWorkspaceObjects(workspaceIds: string[]): Promise<string[]> {
  const failed: string[] = []
  for (const wsId of workspaceIds) {
    try {
      // list() pages at 100; keep going until a short page comes back.
      for (let offset = 0; ; offset += 100) {
        const { data, error } = await supabase.storage
          .from('vault')
          .list(wsId, { limit: 100, offset })
        if (error || !data || data.length === 0) break
        const paths = data.map((f) => `${wsId}/${f.name}`)
        const { error: rmErr } = await supabase.storage.from('vault').remove(paths)
        if (rmErr) failed.push(...paths)
        if (data.length < 100) break
      }
    } catch {
      failed.push(`${wsId}/*`)
    }
  }
  return failed
}

/**
 * Irreversible. Workspaces this account OWNS are deleted with everything in
 * them — including their uploaded files; workspaces it merely joined keep all
 * their data and just lose this member. See migration 000010 for the rule, and
 * `sweepWorkspaceObjects` for why the files go first.
 */
export async function deleteAccount(ownedWorkspaceIds: string[] = []): Promise<DeleteAccountResult> {
  const orphaned = await sweepWorkspaceObjects(ownedWorkspaceIds)
  const { data, error } = await supabase.rpc('delete_account')
  if (error) throw new Error(error.message)
  if (orphaned.length > 0) {
    // Nothing the user can do about it now, but they are entitled to know their
    // erasure was partial — and it belongs in the console for support.
    console.warn('deleteAccount: could not remove uploaded files', orphaned)
  }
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
