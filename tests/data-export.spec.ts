/**
 * #12: "Export your data" (Settings) must include every table that holds a
 * student's own content. The public site promises this export
 * (src/marketing/PricingMarketing.tsx).
 *
 * The guard tests read supabase/migrations/ and need no backend. The tests in
 * "export against the local backend" need the local Supabase.
 */
import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EXPORT_TABLES, EXPORT_EXCLUDED } from '../src/lib/exportTables'
import { login } from './support/login'

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations')

/** Index of the `)` that closes the `(` at `open`. */
function closingParen(sql: string, open: number): number {
  let depth = 0
  for (let i = open; i < sql.length; i++) {
    if (sql[i] === '(') depth++
    else if (sql[i] === ')' && --depth === 0) return i
  }
  return -1
}

/**
 * Every public table that ends up with a `workspace_id` column after all
 * migrations run, in order. Reads `create table` bodies, `alter table … add
 * column workspace_id`, and `drop table`.
 */
function workspaceTablesFromMigrations(dir = MIGRATIONS_DIR): Set<string> {
  const tables = new Set<string>()
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = readFileSync(join(dir, file), 'utf8').replace(/--[^\n]*/g, '')
    const re =
      /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?(\w+)"?\s*\(|alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(?:public\.)?"?(\w+)"?\s+add\s+column\s+(?:if\s+not\s+exists\s+)?"?workspace_id"?\b|drop\s+table\s+(?:if\s+exists\s+)?(?:public\.)?"?(\w+)"?/gi
    for (let m; (m = re.exec(sql)); ) {
      if (m[1]) {
        const open = m.index + m[0].length - 1
        const body = sql.slice(open + 1, closingParen(sql, open))
        if (/(^|,)\s*"?workspace_id"?\s/i.test(body)) tables.add(m[1].toLowerCase())
      } else if (m[2]) {
        tables.add(m[2].toLowerCase())
      } else if (m[3]) {
        tables.delete(m[3].toLowerCase())
      }
    }
  }
  return tables
}

test('every workspace_id table is exported or excluded with a reason', () => {
  const exported = new Set<string>(EXPORT_TABLES)
  const missing = [...workspaceTablesFromMigrations()].filter(
    (t) => !exported.has(t) && !(t in EXPORT_EXCLUDED),
  )
  expect(missing, 'add these to EXPORT_TABLES or EXPORT_EXCLUDED (src/lib/exportTables.ts)').toEqual([])
})

test('every exported or excluded table really has a workspace_id column', () => {
  const real = workspaceTablesFromMigrations()
  const unknown = [...EXPORT_TABLES, ...Object.keys(EXPORT_EXCLUDED)].filter((t) => !real.has(t))
  expect(unknown).toEqual([])
})

test('no table is both exported and excluded, and every exclusion says why', () => {
  for (const [table, reason] of Object.entries(EXPORT_EXCLUDED)) {
    expect((EXPORT_TABLES as readonly string[]).includes(table), table).toBe(false)
    expect(reason.trim().length, `reason for ${table}`).toBeGreaterThan(20)
  }
})

test('the guard catches a new workspace_id table in a migration', () => {
  const tmp = join(process.cwd(), 'test-results', `guard-${Date.now()}`)
  mkdirSync(tmp, { recursive: true })
  try {
    for (const f of readdirSync(MIGRATIONS_DIR)) copyFileSync(join(MIGRATIONS_DIR, f), join(tmp, f))
    writeFileSync(
      join(tmp, '29991231000999_dummy.sql'),
      'create table public.dummy_things (\n  id uuid primary key,\n  workspace_id uuid not null references public.workspaces (id)\n);\n' +
        'alter table public.schools_catalog add column if not exists workspace_id uuid;\n',
    )
    const tables = workspaceTablesFromMigrations(tmp)
    expect(tables.has('dummy_things')).toBe(true)
    expect(tables.has('schools_catalog')).toBe(true)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// Against the local Supabase backend: seed one row per table through the
// service role, then export through Settings as each user and read the file.
// Three throwaway users (…@quadtest.dev), removed afterwards:
//   A  student, owns workspace W, has a row in every table
//   B  counselor in W with finance access set to none, so RLS hides
//      list_school_finance and decision_aid from them
//   C  owns their own workspace and joined one of A's essays by share link,
//      so C's share membership sits in a workspace C does not belong to
// ---------------------------------------------------------------------------

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

const stamp = Date.now()
const PASSWORD = 'quadtest123'
const emails = {
  a: `export-a-${stamp}@quadtest.dev`,
  b: `export-b-${stamp}@quadtest.dev`,
  c: `export-c-${stamp}@quadtest.dev`,
}

function admin(): SupabaseClient {
  return createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
}

async function must<T>(label: string, q: PromiseLike<{ data: T | null; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await q
  if (error || data === null) throw new Error(`seed ${label}: ${error?.message ?? 'no data'}`)
  return data
}

type Row = Record<string, unknown>
type Export = {
  account: (Row & Record<string, Row[] | undefined>) | null
  workspaces: Array<{ id: string; role: string; data: Record<string, Row[] | undefined> }>
}

async function exportAs(page: Page, email: string): Promise<{ file: string; data: Export }> {
  await login(page, { email, password: PASSWORD, role: 'exporter' })
  await page.goto('/app/settings')
  await page.getByRole('tab', { name: 'Your data' }).click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Download my data/ }).click(),
  ])
  const path = await download.path()
  return { file: download.suggestedFilename(), data: JSON.parse(readFileSync(path!, 'utf8')) as Export }
}

test.describe('export against the local backend', () => {
  const ids: Record<string, string> = {}

  test.beforeAll(async () => {
    const db = admin()
    for (const [k, email] of Object.entries(emails)) {
      const { data, error } = await db.auth.admin.createUser({
        email,
        password: PASSWORD,
        email_confirm: true,
        user_metadata: { name: `Export ${k.toUpperCase()}`, age_attested: 'true' },
      })
      if (error || !data.user) throw new Error(`create user ${k}: ${error?.message}`)
      ids[k] = data.user.id
    }
    const { a, b, c } = ids

    const ws = await must('workspaces', db.from('workspaces').insert({ name: 'Export W', owner_id: a }).select().single())
    const wsC = await must('workspaces C', db.from('workspaces').insert({ name: 'Export C', owner_id: c }).select().single())
    ids.ws = (ws as Row).id as string
    const W = ids.ws
    // Every row names its perms: a bulk upsert sends null for a column some rows omit,
    // and workspace_members.perms is NOT NULL (review #403).
    await must('members', db.from('workspace_members').upsert([
      { workspace_id: W, user_id: a, role: 'owner', perms: {} },
      { workspace_id: W, user_id: b, role: 'advisor', perms: { finance: 'none' } },
      { workspace_id: (wsC as Row).id, user_id: c, role: 'owner', perms: {} },
    ]).select())

    const school = (await must('list_schools', db.from('list_schools').insert({ workspace_id: W, name: 'Export U' }).select().single())) as Row
    const S = school.id
    await must('decisions', db.from('decisions').insert({ list_school_id: S, workspace_id: W }).select())
    await must('decision_aid', db.from('decision_aid').insert({ list_school_id: S, workspace_id: W, coa: 81234 }).select())
    await must('list_school_finance', db.from('list_school_finance').insert({ list_school_id: S, workspace_id: W, net_price: 23456 }).select())

    const essay = (await must('essays', db.from('essays').insert({ workspace_id: W, title: 'Export essay' }).select().single())) as Row
    await must('essay_review_requests', db.from('essay_review_requests').insert({ essay_id: essay.id, workspace_id: W, requested_of: b, requested_by: a, note: 'export-review' }).select())
    const share = (await must('essay_shares', db.from('essay_shares').insert({ essay_id: essay.id, workspace_id: W, created_by: a }).select().single())) as Row
    ids.share = share.id as string
    await must('essay_share_members', db.from('essay_share_members').insert({ share_id: share.id, user_id: c, essay_id: essay.id, workspace_id: W }).select())

    await must('notes', db.from('notes').insert({ workspace_id: W, author_id: a, title: 'export-note' }).select())
    await must('note_clusters', db.from('note_clusters').insert({ workspace_id: W, author_id: a, name: 'export-cluster' }).select())
    const conv = (await must('conversations', db.from('conversations').insert({ workspace_id: W, kind: 'group', created_by: a }).select().single())) as Row
    await must('conversation_participants', db.from('conversation_participants').insert({ conversation_id: conv.id, workspace_id: W, user_id: a }).select())
    await must('chat_messages', db.from('chat_messages').insert({ conversation_id: conv.id, workspace_id: W, author_id: a, body: 'export-chat' }).select())
    const tpl = (await must('brag_sheet_templates', db.from('brag_sheet_templates').insert({ workspace_id: W, name: 'export-format', created_by: a }).select().single())) as Row
    await must('brag_sheets', db.from('brag_sheets').insert({ workspace_id: W, template_id: tpl.id, title: 'export-brag', created_by: a }).select())
    await must('courses', db.from('courses').insert({ workspace_id: W, name: 'export-course' }).select())
    await must('test_scores', db.from('test_scores').insert({ workspace_id: W, kind: 'sat', section1: 700, section2: 710 }).select())
    await must('workspace_dictionary', db.from('workspace_dictionary').insert({ workspace_id: W, word: 'exportword', added_by: a }).select())
    await must('notification_prefs', db.from('notification_prefs').upsert({ user_id: a, muted_kinds: ['chat'] }).select())
  })

  test.afterAll(async () => {
    const db = admin()
    // ONLY this run's users. Deleting an owner cascades to their workspace.
    for (const id of [ids.a, ids.b, ids.c].filter(Boolean)) await db.auth.admin.deleteUser(id)
  })

  test('a student’s export has every table they hold content in, plus their account rows', async ({ page }) => {
    const { file, data } = await exportAs(page, emails.a)
    expect(file).toMatch(/^quad-export-.+\.json$/)

    // Existing sections unchanged: the profile fields are still the account.
    expect(data.account?.id).toBe(ids.a)
    expect(data.account?.email).toBe(emails.a)

    const w = data.workspaces.find((x) => x.id === ids.ws)
    expect(w?.role).toBe('owner')
    const has = (table: string, field: string, value: unknown) =>
      expect(w?.data[table]?.some((r) => r[field] === value), table).toBe(true)
    has('notes', 'title', 'export-note')
    has('note_clusters', 'name', 'export-cluster')
    has('chat_messages', 'body', 'export-chat')
    has('conversations', 'workspace_id', ids.ws)
    has('conversation_participants', 'user_id', ids.a)
    has('brag_sheet_templates', 'name', 'export-format')
    has('brag_sheets', 'title', 'export-brag')
    has('courses', 'name', 'export-course')
    has('test_scores', 'section1', 700)
    has('list_school_finance', 'net_price', 23456)
    has('decision_aid', 'coa', 81234)
    has('essay_review_requests', 'note', 'export-review')
    has('workspace_dictionary', 'word', 'exportword')
    // The owner can manage shares, so they see who joined their essay.
    has('essay_share_members', 'user_id', ids.c)

    expect(data.account?.notification_prefs?.[0]?.muted_kinds).toEqual(['chat'])
    expect(data.account?.signup_attestations?.[0]?.user_id).toBe(ids.a)
  })

  test('a counselor’s export of a shared workspace holds nothing RLS hides from them', async ({ page }) => {
    const { data } = await exportAs(page, emails.b)
    const w = data.workspaces.find((x) => x.id === ids.ws)
    expect(w?.role).toBe('advisor')
    // Visible to them in the app, so in the file…
    expect(w?.data.notes?.some((r) => r.title === 'export-note')).toBe(true)
    // …but finance is off for them, so the student's figures are not.
    expect(w?.data.list_school_finance).toBeUndefined()
    expect(w?.data.decision_aid).toBeUndefined()
    // Their account section is theirs alone.
    expect(data.account?.id).toBe(ids.b)
    expect(data.account?.notification_prefs).toBeUndefined()
    expect(data.account?.signup_attestations?.map((r) => r.user_id)).toEqual([ids.b])
    expect(JSON.stringify(data)).not.toContain('23456')
    expect(JSON.stringify(data)).not.toContain('81234')
  })

  test('a share-link guest’s export lists the share they joined in someone else’s workspace', async ({ page }) => {
    const { data } = await exportAs(page, emails.c)
    expect(data.workspaces.some((x) => x.id === ids.ws)).toBe(false)
    const mine = data.account?.essay_share_members ?? []
    expect(mine.map((r) => r.share_id)).toEqual([ids.share])
    expect(mine[0]?.workspace_id).toBe(ids.ws)
  })
})

// ---------------------------------------------------------------------------
// The same Settings flow with Supabase stubbed in the browser, so the client
// side (which tables are read, how the file is put together) is checked even
// where the local backend is not running. RLS is NOT exercised here; the
// backend tests above do that.
// ---------------------------------------------------------------------------

test.describe('export with Supabase stubbed in the browser', () => {
  const U = '00000000-0000-4000-8000-0000000000aa'
  const W = '00000000-0000-4000-8000-0000000000bb'
  const SB = process.env.VITE_SUPABASE_URL!

  test('reads every export table and account table, and keeps the existing sections', async ({ page }) => {
    const queried: string[] = []
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
    const exp = Math.floor(Date.now() / 1000) + 3600
    const user = { id: U, aud: 'authenticated', role: 'authenticated', email: 'stub@quadtest.dev', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' }
    const session = {
      access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: U, exp, role: 'authenticated' })}.sig`,
      refresh_token: 'stub', token_type: 'bearer', expires_in: 3600, expires_at: exp, user,
    }
    const storageKey = `sb-${new URL(SB).hostname.split('.')[0]}-auth-token`
    await page.addInitScript(([k, v]) => localStorage.setItem(k, v), [storageKey, JSON.stringify(session)])

    const profile = { id: U, name: 'Stub Student', email: 'stub@quadtest.dev', onboarded: true }
    const workspace = { id: W, name: 'Stub W', owner_id: U }
    await page.route(`${SB}/**`, async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
      const reply = (body: unknown) =>
        route.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '0-0/0' }, body: JSON.stringify(body) })
      if (url.pathname.startsWith('/auth/')) return reply(user)
      if (!url.pathname.startsWith('/rest/v1/')) return reply({})
      const table = url.pathname.slice('/rest/v1/'.length)
      // The app's age gate asks rpc/age_confirmed before it lets a session into /app.
      if (table === 'rpc/age_confirmed') return reply(true)
      if (table.startsWith('rpc/')) return reply(null)
      if (table === 'profiles') return reply(one ? profile : [profile])
      if (table === 'workspace_members' && (url.searchParams.get('select') ?? '').includes('workspace:workspaces')) {
        const m = { workspace_id: W, user_id: U, role: 'owner', perms: {}, created_at: '2026-01-01T00:00:00Z', workspace }
        return reply(one ? m : [m])
      }
      // Only the export's own reads are filtered exactly like this.
      const ws = url.searchParams.get('workspace_id')
      const uid = url.searchParams.get('user_id')
      if (req.method() === 'GET' && url.searchParams.get('select') === '*' && (ws === `eq.${W}` || uid === `eq.${U}`)) {
        queried.push(`${ws ? 'ws' : 'user'}:${table}`)
        return reply([{ marker: table }])
      }
      return reply(one ? null : [])
    })

    await page.goto('/app/settings')
    await page.getByRole('tab', { name: 'Your data' }).click()
    queried.length = 0 // the app's own loads (entitlement, notifications) are not the export
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /Download my data/ }).click(),
    ])
    expect(download.suggestedFilename()).toMatch(/^quad-export-.+\.json$/)
    const data = JSON.parse(readFileSync((await download.path())!, 'utf8')) as Export

    // Existing sections are as before.
    expect(Object.keys(data)).toEqual(['exported_at', 'app_version', 'note', 'account', 'workspaces'])
    expect(data.account).toMatchObject(profile)
    expect(data.workspaces).toHaveLength(1)
    expect(data.workspaces[0]).toMatchObject({ id: W, name: 'Stub W', role: 'owner', owned: true })

    for (const table of [
      'notes', 'note_clusters', 'chat_messages', 'conversations', 'conversation_participants',
      'brag_sheets', 'courses', 'test_scores', 'list_school_finance', 'decision_aid',
      'essay_review_requests', 'workspace_dictionary', 'essay_share_members',
      ...EXPORT_TABLES,
    ]) {
      expect(data.workspaces[0].data[table], table).toEqual([{ marker: table }])
    }
    for (const table of ['notification_prefs', 'signup_attestations', 'essay_share_members']) {
      expect(data.account?.[table], table).toEqual([{ marker: table }])
    }
    for (const table of Object.keys(EXPORT_EXCLUDED)) {
      expect(queried, table).not.toContain(`ws:${table}`)
    }
  })
})
