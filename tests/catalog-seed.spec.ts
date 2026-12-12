/**
 * Item #44: the test setup fills an empty schools_catalog, and never touches
 * one that already has rows.
 *
 * The first block runs with no backend: a fake client that keeps its rows and
 * records every call, so "never deletes/updates/upserts" is checked on every
 * path (empty, present, count error, insert error, missing env).
 * The last block runs against the local Supabase when it is configured, and
 * checks the real catalog after globalSetup ran.
 */
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import {
  BATCH,
  CATALOG_CSV,
  loadCatalogRecords,
  parseCsv,
  seedCatalogIfEmpty,
} from '../scripts/catalog-records.mjs'
import globalSetup, { catalogSetup, CATALOG_SETUP_PREFIX } from './global-setup'

const here = dirname(fileURLToPath(import.meta.url))

type Row = Record<string, unknown>
type FakeOpts = { rows?: Row[]; countError?: boolean; failInsertAt?: number; throwOnFrom?: boolean }

/** A schools_catalog that behaves like PostgREST for the calls the seed makes. */
function fakeClient(opts: FakeOpts = {}) {
  const rows: Row[] = [...(opts.rows ?? [])]
  const calls: string[] = []
  let inserts = 0
  const client = {
    from(table: string) {
      if (opts.throwOnFrom) throw new Error('fetch failed')
      calls.push(`from:${table}`)
      return new Proxy(
        {},
        {
          get(_t, method: string) {
            calls.push(method)
            if (method === 'select') {
              return async (_cols: string, o?: { count?: string; head?: boolean }) => {
                expect(o).toEqual({ count: 'exact', head: true })
                return opts.countError
                  ? { count: null, error: { message: 'boom' } }
                  : { count: rows.length, error: null }
              }
            }
            if (method === 'insert') {
              return async (batch: Row[]) => {
                const n = inserts++
                if (opts.failInsertAt === n) return { error: { message: 'insert refused' } }
                batch.forEach((r, i) => rows.push({ id: `new-${n}-${i}`, ...r }))
                return { error: null }
              }
            }
            // delete, update, upsert, rpc … : any other write path
            return () => {
              throw new Error(`catalog setup called .${method}()`)
            }
          },
        },
      )
    },
  }
  return { client, rows, calls }
}

const WRITE_METHODS = ['delete', 'update', 'upsert']
const noForbiddenWrites = (calls: string[]) => calls.filter((c) => WRITE_METHODS.includes(c))

test.describe('catalog records from the CSV', () => {
  test('one record per data row, Harvard and Vermont among them', () => {
    const records = loadCatalogRecords()
    const dataRows = parseCsv(readFileSync(CATALOG_CSV, 'utf8')).length - 1
    expect(records.length).toBe(dataRows)
    expect(records.length).toBeGreaterThan(BATCH) // so batching is exercised
    const names = records.map((r: Row) => r.name)
    expect(names).toContain('Harvard University')
    expect(names.some((n: string) => n.startsWith('University of Vermont'))).toBe(true)
  })
})

test.describe('seedCatalogIfEmpty: loads only into an empty table', () => {
  const records = loadCatalogRecords()

  test('empty table: inserts every record, in batches, and nothing else', async () => {
    const fake = fakeClient()
    const result = await seedCatalogIfEmpty(fake.client, records)
    expect(result.status).toBe('seeded')
    expect(result.count).toBe(records.length)
    expect(fake.rows.length).toBe(records.length)
    expect(fake.calls.filter((c) => c === 'insert').length).toBe(Math.ceil(records.length / BATCH))
    expect(noForbiddenWrites(fake.calls)).toEqual([])
  })

  test('table with rows (one, or many): no write of any kind, ids unchanged', async () => {
    for (const existing of [[{ id: 'a', name: 'Only School' }], records.map((r: Row, i: number) => ({ id: `x${i}`, ...r }))]) {
      const fake = fakeClient({ rows: existing })
      const before = JSON.stringify(fake.rows)
      const result = await seedCatalogIfEmpty(fake.client, records)
      expect(result.status).toBe('present')
      expect(result.count).toBe(existing.length)
      expect(JSON.stringify(fake.rows)).toBe(before)
      expect(fake.calls.filter((c) => c !== 'from:schools_catalog' && c !== 'select')).toEqual([])
    }
  })

  test('count fails: no write at all', async () => {
    const fake = fakeClient({ countError: true })
    const result = await seedCatalogIfEmpty(fake.client, records)
    expect(result.status).toBe('error')
    expect(fake.rows).toEqual([])
    expect(fake.calls.filter((c) => c !== 'from:schools_catalog' && c !== 'select')).toEqual([])
  })

  test('an insert fails: stops, says so, and never clears what went in', async () => {
    const fake = fakeClient({ failInsertAt: 1 })
    const result = await seedCatalogIfEmpty(fake.client, records)
    expect(result.status).toBe('error')
    expect(result.message).toMatch(/npm run seed/)
    expect(fake.rows.length).toBe(BATCH)
    expect(fake.calls.filter((c) => c === 'insert').length).toBe(2)
    expect(noForbiddenWrites(fake.calls)).toEqual([])
  })
})

test.describe('catalogSetup: never crashes the run', () => {
  test('missing URL or service-role key: skips with a reason, makes no client', async () => {
    for (const env of [{}, { VITE_SUPABASE_URL: 'http://x' }, { SUPABASE_SERVICE_ROLE_KEY: 'k' }]) {
      const lines: string[] = []
      let made = 0
      const result = await catalogSetup(env, () => (made++, fakeClient().client), (l) => lines.push(l))
      expect(result.status).toBe('skipped')
      expect(made).toBe(0)
      expect(lines).toHaveLength(1)
      expect(lines[0].startsWith(CATALOG_SETUP_PREFIX)).toBe(true)
      expect(lines[0]).toMatch(/SUPABASE_SERVICE_ROLE_KEY/)
    }
  })

  test('backend unreachable (client throws): returns an error result, does not throw', async () => {
    const lines: string[] = []
    const env = { VITE_SUPABASE_URL: 'http://x', SUPABASE_SERVICE_ROLE_KEY: 'k' }
    const result = await catalogSetup(env, () => fakeClient({ throwOnFrom: true }).client, (l) => lines.push(l))
    expect(result.status).toBe('error')
    expect(lines[0].startsWith(CATALOG_SETUP_PREFIX)).toBe(true)
  })

  test('playwright.config.ts runs this file as its globalSetup', async () => {
    const { default: cfg } = await import('../playwright.config')
    expect(cfg.globalSetup && resolve(cfg.globalSetup as string)).toBe(resolve(here, 'global-setup.ts'))
    expect(typeof globalSetup).toBe('function')
  })
})

// --- Against the local Supabase, after globalSetup ran -----------------------
config({ path: resolve(here, '../.env.local'), quiet: true })
const URL_ = process.env.VITE_SUPABASE_URL
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY

test.describe('real catalog', () => {
  test.skip(!URL_ || !SERVICE, 'needs VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY')

  test('is filled to the CSV row count, and a second setup leaves count and ids unchanged', async () => {
    const admin = createClient(URL_!, SERVICE!, { auth: { persistSession: false } })
    const ids = async () => {
      const out: string[] = []
      for (let from = 0; ; from += 1000) {
        const { data, error } = await admin.from('schools_catalog').select('id').order('id').range(from, from + 999)
        if (error) throw new Error(error.message)
        out.push(...data!.map((r) => r.id as string))
        if (data!.length < 1000) return out
      }
    }
    const before = await ids()
    expect(before.length).toBe(loadCatalogRecords().length)

    const result = await catalogSetup({ VITE_SUPABASE_URL: URL_, SUPABASE_SERVICE_ROLE_KEY: SERVICE }, undefined, () => {})
    expect(result.status).toBe('present')
    expect(await ids()).toEqual(before)

    // The two names e2e.spec.ts searches for.
    const { data: harvard } = await admin.from('schools_catalog').select('name').ilike('name', 'Harvard%')
    expect(harvard!.map((r) => r.name)).toContain('Harvard University')
    const { data: vermont } = await admin.from('schools_catalog').select('name').ilike('name', 'University of Vermont%')
    expect(vermont!.length).toBeGreaterThan(0)
  })
})
