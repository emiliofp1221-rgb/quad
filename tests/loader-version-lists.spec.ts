/**
 * #124 done 3: no page goes stale now that canView is stable.
 *
 * Until #124, canView took a new identity on every realtime event, so these
 * five loaders (canView in their deps) reloaded on ANY event and a table missing
 * from their useTableVersion list went unnoticed. Now a loader reloads only for
 * its listed tables, so the list must cover every table the loader reads,
 * including the ones fetchDatedItems reads for it.
 *
 * Source scan, comments stripped: the tables come from the `load` callback's
 * `.from('…')` calls and from fetchDatedItems' own `.from('…')` calls.
 */
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const src = (p: string) =>
  readFileSync(resolve(root, p), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')

const fromTables = (code: string) => [...code.matchAll(/\.from\('([a-z_]+)'\)/g)].map((m) => m[1])

function datedItemsTables(): string[] {
  const code = src('src/lib/deadlines.ts')
  const start = code.indexOf('export async function fetchDatedItems')
  expect(start, 'fetchDatedItems exists').toBeGreaterThan(-1)
  const body = code.slice(start, code.indexOf('\n}\n', start))
  return fromTables(body)
}

function loaderOf(file: string) {
  const code = src(file)
  const start = code.indexOf('const load = useCallback(')
  expect(start, `${file} has a load callback`).toBeGreaterThan(-1)
  const end = code.indexOf('}, [', start)
  const body = code.slice(start, end)
  const deps = code.slice(end, code.indexOf(']', end))
  const versionCall = code.match(/useTableVersion\(([\s\S]*?)\)/)
  expect(versionCall, `${file} calls useTableVersion`).not.toBeNull()
  const listed = [...versionCall![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1])
  const reads = new Set(fromTables(body))
  // test_scores is read only by a page that opts in to planned tests (#182).
  const optsIn = /includeTests:\s*true/.test(body)
  if (body.includes('fetchDatedItems('))
    for (const t of datedItemsTables()) if (t !== 'test_scores' || optsIn) reads.add(t)
  return { reads: [...reads].sort(), listed, usesCanView: deps.includes('canView') }
}

const PAGES = [
  'src/app/students/StudentDetailPage.tsx',
  'src/app/CalendarPage.tsx',
  'src/app/PlannerPage.tsx',
  'src/app/dash/StudentDashboard.tsx',
  'src/app/MaterialsPage.tsx',
]

test('fetchDatedItems reads the seven tables the plans name (seed check)', () => {
  expect(datedItemsTables().sort()).toEqual(
    ['essays', 'events', 'list_schools', 'requirements', 'scholarships', 'tasks', 'test_scores'],
  )
})

/* #182 C2: planned tests are opt-in, off by default, and only Planner and
   Calendar opt in. Today and the counselor's student page never do. */
test('only Planner and Calendar opt in to planned test dates', () => {
  const callers = PAGES.filter((f) => /includeTests:\s*true/.test(src(f)))
  expect(callers.sort()).toEqual(['src/app/CalendarPage.tsx', 'src/app/PlannerPage.tsx'])
  for (const f of ['src/app/dash/StudentDashboard.tsx', 'src/app/students/StudentDetailPage.tsx'])
    expect(src(f), f).not.toContain('includeTests')
  // Each opt-in is gated on profile view as well.
  for (const f of callers) expect(src(f), f).toMatch(/includeProfile:\s*canView\('profile'\)/)
})

test('fetchDatedItems reads test_scores only when asked and allowed', () => {
  const code = src('src/lib/deadlines.ts')
  expect(code).toMatch(/opts:\s*\{[^}]*\}\s*=\s*\{\}/)
  expect(code).toMatch(/includeTests === true && opts\.includeProfile === true/)
  // The scores themselves never enter the dated stream.
  expect(code).not.toMatch(/from\('test_scores'\)\s*\.select\('[^']*section/)
})

for (const file of PAGES) {
  test(`${file}: the version list covers every table its loader reads`, () => {
    const { reads, listed, usesCanView } = loaderOf(file)
    expect(usesCanView, 'this page is one of the canView loaders').toBe(true)
    expect(reads.length, 'the scan found the loader reads').toBeGreaterThan(0)
    expect(reads.filter((t) => !listed.includes(t)), 'tables read but not on the version list').toEqual([])
  })
}

test('the student file lists events and scholarships (hard-coded, #124)', () => {
  const { listed } = loaderOf('src/app/students/StudentDetailPage.tsx')
  expect(listed).toEqual(expect.arrayContaining(['events', 'scholarships']))
})
