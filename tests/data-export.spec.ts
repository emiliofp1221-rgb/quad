/**
 * #12: "Export your data" (Settings) must include every table that holds a
 * student's own content. The public site promises this export
 * (src/marketing/PricingMarketing.tsx).
 *
 * The guard tests here read supabase/migrations/ and need no backend.
 */
import { test, expect } from '@playwright/test'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { EXPORT_TABLES, EXPORT_EXCLUDED } from '../src/lib/exportTables'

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
