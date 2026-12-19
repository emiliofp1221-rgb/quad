/**
 * #137 slice 1: fetchCaseloadUpcoming() must return EVERY upcoming deadline,
 * because done 2 allows no path where an item due within 14 days is missing.
 * PostgREST stops a result at 1,000 rows, so the fetch reads page by page
 * through readAllPages(). These tests drive that pager with a fake page
 * source of N rows and check nothing is lost or duplicated at the edges, and
 * that an error on any page throws instead of returning a partial list.
 *
 * Pure: imports caseload-signals (no supabase client), so it runs in node.
 * The source scan pins fetchCaseloadUpcoming to the pager and .range().
 */
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readAllPages, UPCOMING_PAGE_SIZE } from '../src/lib/caseload-signals'

const here = dirname(fileURLToPath(import.meta.url))

/** A fake .range() source over `n` rows; records every (from, to) asked. */
function source(n: number, failAt?: number) {
  const rows = Array.from({ length: n }, (_, i) => ({ i }))
  const calls: [number, number][] = []
  const getPage = async (from: number, to: number) => {
    calls.push([from, to])
    if (failAt !== undefined && from >= failAt) return { data: null, error: new Error('page failed') }
    return { data: rows.slice(from, to + 1), error: null }
  }
  return { rows, calls, getPage }
}

test('the page size is the API cap', () => {
  expect(UPCOMING_PAGE_SIZE).toBe(1000)
})

for (const n of [0, 1, 999, 1000, 1001, 2000, 2500]) {
  test(`${n} rows: every row once, in order`, async () => {
    const s = source(n)
    const got = await readAllPages(s.getPage)
    expect(got.length).toBe(n)
    expect(got.map((r) => r.i)).toEqual(s.rows.map((r) => r.i))
    // Consecutive, inclusive ranges of 1,000, and one call past the last full page.
    expect(s.calls.length).toBe(Math.floor(n / 1000) + 1)
    s.calls.forEach(([from, to], k) => {
      expect(from).toBe(k * 1000)
      expect(to).toBe(k * 1000 + 999)
    })
  })
}

test('an error on a later page throws, never a partial list', async () => {
  const s = source(1500, 1000)
  await expect(readAllPages(s.getPage)).rejects.toThrow('page failed')
})

test('an error on the first page throws', async () => {
  const s = source(10, 0)
  await expect(readAllPages(s.getPage)).rejects.toThrow('page failed')
})

test('a small page size pages the same way (3 rows of 2 = 2 calls)', async () => {
  const s = source(3)
  const got = await readAllPages(s.getPage, 2)
  expect(got.map((r) => r.i)).toEqual([0, 1, 2])
  expect(s.calls).toEqual([[0, 1], [2, 3]])
})

test('fetchCaseloadUpcoming reads through the pager with .range()', () => {
  const src = readFileSync(resolve(here, '../src/lib/caseload.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  const body = src.slice(src.indexOf('export async function fetchCaseloadUpcoming'))
  const fn = body.slice(0, body.indexOf('\n}\n') + 2)
  expect(fn).toContain('readAllPages')
  expect(fn).toMatch(/rpc\(\s*'caseload_upcoming'/)
  expect(fn).toMatch(/\.range\(\s*from\s*,\s*to\s*\)/)
})
