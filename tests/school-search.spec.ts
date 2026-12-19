/**
 * School search finds the school whose name was typed (work item #58).
 *
 * Invariant: there is no path where a catalog row whose name equals the typed
 * term (case-insensitive) or starts with it is left out of the results because
 * of its tier or a row limit. Before #58 the dialog fetched 120 rows matching
 * ANY word, deep tier first, and ranked only those. "san", "state" and
 * "university" match 1,300+ rows (266 deep), so the bulk-tier row "San Jose
 * State University" was never fetched, even when typed in full.
 *
 * Part 1 drives the real dialog against a fake PostgREST that applies the
 * filters, order and limit the app sends, over the real catalog CSV (1,971
 * rows). Part 2 checks the invariant for EVERY catalog name against the local
 * database, through the same searchCatalog() the dialog calls.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadCatalogRecords } from '../scripts/catalog-records.mjs'
import {
  RESULT_LIMIT,
  SCHOOL_ALIASES,
  fetchCatalogCandidates,
  searchCatalog,
} from '../src/lib/catalog-search'
import { SCHOOL_NO_MATCH_HINT } from '../src/lib/school-copy'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

type Row = { id: string; name: string; data_tier: string | null } & Record<string, unknown>
const CATALOG: Row[] = (loadCatalogRecords() as Record<string, unknown>[]).map((r, i) => ({ ...r, id: `cat-${i}` }) as Row)
const SJSU = 'San Jose State University'

/* ---------- a fake PostgREST for schools_catalog ---------- */

/** PostgREST like pattern → RegExp: `%` and `*` match any run, `_` one char. */
function likeRegex(pattern: string): RegExp {
  const body = [...pattern]
    .map((c) => (c === '%' || c === '*' ? '.*' : c === '_' ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('')
  return new RegExp(`^${body}$`, 'is')
}

/** Answers a schools_catalog GET the way PostgREST would, for the filters the app uses. */
function answerCatalog(url: URL): Row[] {
  let rows = CATALOG
  for (const [key, value] of url.searchParams) {
    if (key === 'name' && value.startsWith('ilike.')) {
      const re = likeRegex(value.slice('ilike.'.length))
      rows = rows.filter((r) => re.test(r.name))
    } else if (key === 'or') {
      const parts = value.replace(/^\(|\)$/g, '').split(',')
      const res = parts.map((p) => {
        const m = p.match(/^name\.ilike\.(.*)$/)
        if (!m) throw new Error(`fake PostgREST: unsupported or-part ${p}`)
        return likeRegex(m[1])
      })
      rows = rows.filter((r) => res.some((re) => re.test(r.name)))
    } else if (key === 'unitid' && value.startsWith('in.')) {
      // The short-name request (#62): unitid=in.(a,b)
      const ids = new Set(value.replace(/^in\.\(|\)$/g, '').split(',').map((s) => s.replace(/^"|"$/g, '')))
      rows = rows.filter((r) => typeof r.unitid === 'string' && ids.has(r.unitid))
    } else if (!['select', 'order', 'limit', 'offset'].includes(key)) {
      throw new Error(`fake PostgREST: unsupported param ${key}=${value}`)
    }
  }
  const order = (url.searchParams.get('order') ?? '').split(',').filter(Boolean)
  rows = [...rows].sort((a, b) => {
    for (const o of order) {
      const [col, dir] = o.split('.')
      const c = String(a[col] ?? '').localeCompare(String(b[col] ?? ''))
      if (c !== 0) return dir === 'desc' ? -c : c
    }
    return 0
  })
  const limit = url.searchParams.get('limit')
  return limit ? rows.slice(0, Number(limit)) : rows
}

/* ---------- signed-in app stub (pattern: schools-add-refresh.spec.ts) ---------- */

const USER_ID = '00000000-0000-4000-8000-000000000058'
const WS_ID = '00000000-0000-4000-8000-0000000000b8'
const EMAIL = 'school-search@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'
const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600
const ACCESS_TOKEN = [
  b64url({ alg: 'HS256', typ: 'JWT' }),
  b64url({ sub: USER_ID, email: EMAIL, role: 'authenticated', aud: 'authenticated', exp }),
  'sig',
].join('.')
const user = {
  id: USER_ID,
  aud: 'authenticated',
  role: 'authenticated',
  email: EMAIL,
  app_metadata: { provider: 'email' },
  user_metadata: { name: 'Search Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Search Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }
const OTHER_OWNER_ID = '00000000-0000-4000-8000-000000000143'
/** 'add': the student owns the list. 'suggest' (#143): a counselor who may comment on it, not edit it. */
const membershipFor = (mode: 'add' | 'suggest') => ({
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: mode === 'add' ? 'owner' : 'advisor',
  perms: mode === 'add' ? {} : { schools: 'comment' },
  created_at: NOW,
  profile,
  workspace: {
    id: WS_ID,
    name: 'Search Test',
    owner_id: mode === 'add' ? USER_ID : OTHER_OWNER_ID,
    grad_year: 2027,
    home_state: null,
    created_at: NOW,
  },
})
const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

async function openAddSchool(page: Page, mode: 'add' | 'suggest' = 'add') {
  const membership = membershipFor(mode)
  const catalogRequests: string[] = []
  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, {
        access_token: ACCESS_TOKEN,
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: exp,
        refresh_token: 'refresh-token',
        user,
      })
    if (url.includes('/user')) return json(route, user)
    return json(route, {})
  })
  await page.route('**/rest/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    const path = url.pathname
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (path.endsWith('/schools_catalog')) {
      catalogRequests.push(url.search)
      return json(route, answerCatalog(url))
    }
    if (path.endsWith('/list_schools') && req.method() === 'HEAD')
      return route.fulfill({ status: 200, headers: { 'content-range': '*/0' }, body: '' })
    if (req.method() === 'POST') return route.fulfill({ status: 201, body: '' })
    return json(route, one ? null : [])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/schools')
  if (mode === 'add') await page.getByRole('button', { name: 'Add your first school' }).click()
  else await page.getByRole('button', { name: /Suggest/ }).first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
  return catalogRequests
}

const searchBox = (page: Page) => page.getByRole('dialog').getByRole('textbox').first()
const resultNames = (page: Page) => page.locator('.school-results .school-result-id strong')

/** Types `term` as one keystroke pause and waits until its requests are answered. */
async function search(page: Page, requests: string[], term: string) {
  const before = requests.length
  await searchBox(page).fill(term)
  await expect.poll(() => requests.length - before).toBeGreaterThan(0)
  // The debounce is 220 ms; give a second wave time to show up if there were one.
  await page.waitForTimeout(600)
  return requests.length - before
}

test.describe('Add a school, full catalog behind a fake PostgREST', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 })
  })

  test('the fake is the bug: before #58, the wide request alone never returns SJSU', () => {
    // Guards the fake itself: the old single request (any word, deep first, 120 rows).
    const old = new URL('http://x/rest/v1/schools_catalog')
    old.searchParams.set('select', '*')
    old.searchParams.set('or', '(name.ilike.%san%,name.ilike.%jose%,name.ilike.%state%,name.ilike.%university%)')
    old.searchParams.set('order', 'data_tier.desc,name.asc')
    old.searchParams.set('limit', '120')
    expect(CATALOG.find((r) => r.name === SJSU)?.data_tier).toBe('bulk')
    expect(answerCatalog(old).map((r) => r.name)).not.toContain(SJSU)
  })

  test('"San Jose State University" puts SJSU first, in at most two requests, at most 14 rows', async ({ page }) => {
    const requests = await openAddSchool(page)
    const sent = await search(page, requests, SJSU)
    await expect(resultNames(page).first()).toHaveText(SJSU)
    expect(sent).toBeLessThanOrEqual(2)
    expect(await resultNames(page).count()).toBeLessThanOrEqual(RESULT_LIMIT)
  })

  test('"San Jose State" and "San Jose" both show SJSU', async ({ page }) => {
    const requests = await openAddSchool(page)
    for (const term of ['San Jose State', 'San Jose']) {
      const sent = await search(page, requests, term)
      await expect(resultNames(page).filter({ hasText: SJSU })).toHaveCount(1)
      expect(sent, term).toBeLessThanOrEqual(2)
    }
  })

  test('a very common word still shows at most 14 rows, in at most two requests', async ({ page }) => {
    const requests = await openAddSchool(page)
    const sent = await search(page, requests, 'university')
    await expect(resultNames(page).first()).toBeVisible()
    expect(await resultNames(page).count()).toBeLessThanOrEqual(RESULT_LIMIT)
    expect(sent).toBeLessThanOrEqual(2)
  })

  test('short names (#62): UCLA, USC, SJSU put the school first; the custom row stays last; nothing new on screen', async ({ page }) => {
    const requests = await openAddSchool(page)
    const expected: Record<string, string[]> = {
      UCLA: ['University of California Los Angeles'],
      USC: ['University of Southern California', 'University of South Carolina'],
      SJSU: [SJSU],
    }
    const results = page.locator('.school-results')
    for (const [term, first] of Object.entries(expected)) {
      await search(page, requests, term)
      await expect(resultNames(page).first()).toHaveText(first[0])
      const shown = await resultNames(page).allTextContents()
      expect(shown.slice(0, first.length), term).toEqual(first)
      // Only result rows and, last, the custom-school row: no hint, chip or note added.
      const kids = results.locator(':scope > *')
      const n = await kids.count()
      expect(n, term).toBe(shown.length + 1)
      await expect(kids.last()).toHaveClass(/\bcustom\b/)
      expect(await results.locator(':scope > button.school-result:not(.custom)').count(), term).toBe(shown.length)
    }
  })
})

/* ---------- the no-match hint (#143) ---------- */

test.describe('no catalog match: the full-name hint (#143)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 })
  })

  for (const mode of ['add', 'suggest'] as const) {
    test(`${mode} mode: a no-match query shows the hint right under the no-match line, then the unchanged custom button`, async ({ page }) => {
      const requests = await openAddSchool(page, mode)
      await search(page, requests, 'zzqx')
      const results = page.locator('.school-results')
      const kids = results.locator(':scope > *')
      // Exactly: the no-match block, then the custom-school button. No result rows.
      await expect(kids).toHaveCount(2)
      const block = kids.first()
      await expect(block).toContainText('zzqx')
      // The hint is the copy constant, inside the same block as the no-match line.
      await expect(block).toContainText(SCHOOL_NO_MATCH_HINT)
      await expect(results.getByText(SCHOOL_NO_MATCH_HINT)).toHaveCount(1)
      // Plain text: not a live region, nothing focusable added.
      expect(await block.evaluate((el) => el.closest('[aria-live],[role="alert"],[role="status"]') === null)).toBe(true)
      expect(await block.locator('a,button,input,[tabindex]').count()).toBe(0)
      // The custom button keeps its place (last, right after the block) and its label.
      const custom = kids.last()
      await expect(custom).toHaveClass(/\bcustom\b/)
      await expect(custom).toHaveText(mode === 'add' ? 'Add “zzqx” as a custom school' : 'Suggest “zzqx”')
      // Keyboard order is unchanged: the search field, (suggest: the note field,) then the custom button.
      await searchBox(page).focus()
      if (mode === 'suggest') {
        await page.keyboard.press('Tab')
        await expect(page.getByRole('dialog').getByPlaceholder('Why this school? (optional note)')).toBeFocused()
      }
      await page.keyboard.press('Tab')
      await expect(custom).toBeFocused()
    })

    test(`${mode} mode: a matching query ("UCLA") shows no hint`, async ({ page }) => {
      const requests = await openAddSchool(page, mode)
      await search(page, requests, 'UCLA')
      await expect(resultNames(page).first()).toHaveText('University of California Los Angeles')
      await expect(page.getByRole('dialog').getByText(SCHOOL_NO_MATCH_HINT)).toHaveCount(0)
    })
  }
})

/* ---------- the invariant, for every catalog name, on the local database ---------- */

const URL_ = process.env.VITE_SUPABASE_URL
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY

test.describe('every catalog name, local database', () => {
  test.skip(!URL_ || !SERVICE, 'needs VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY')
  test.setTimeout(240_000)

  test('no row that equals or starts with the typed name is lost to tier or row limits', async () => {
    // The service key reads past row-level security; catalog_select lets every
    // signed-in user read every row anyway, so the rows seen are the same.
    const admin = createClient(URL_!, SERVICE!, { auth: { persistSession: false } })
    const { count } = await admin.from('schools_catalog').select('id', { count: 'exact', head: true })
    test.skip((count ?? 0) < CATALOG.length, `catalog not seeded (${count} rows); globalSetup fills it`)

    /** A client that counts the requests one search sends. */
    function counted() {
      const c = { requests: 0 }
      const client = new Proxy(admin, {
        get(target, prop, receiver) {
          if (prop === 'from')
            return (table: string) => {
              c.requests++
              return target.from(table)
            }
          return Reflect.get(target, prop, receiver)
        },
      }) as SupabaseClient
      return { c, client }
    }

    const names = [...new Set(CATALOG.map((r) => r.name))]
    const lower = CATALOG.map((r) => r.name.toLowerCase())
    const failures: string[] = []
    // Ten at a time: 1,971 names, two requests each.
    for (let i = 0; i < names.length; i += 10) {
      await Promise.all(
        names.slice(i, i + 10).map(async (name) => {
          const term = name.toLowerCase()
          const a = counted()
          const candidates = await fetchCatalogCandidates(a.client, name)
          const got = new Set(candidates.map((r) => r.name.toLowerCase()))
          const prefixRows = lower.filter((n) => n.startsWith(term))
          const missing = prefixRows.filter((n) => !got.has(n))
          if (missing.length) failures.push(`${name}: candidates miss ${missing.join(' | ')}`)
          const b = counted()
          const shown = await searchCatalog(b.client, name)
          if (shown[0]?.name.toLowerCase() !== term) failures.push(`${name}: first is ${shown[0]?.name ?? 'nothing'}`)
          if (shown.length > RESULT_LIMIT) failures.push(`${name}: ${shown.length} rows shown`)
          for (const n of [a.c.requests, b.c.requests])
            if (n > 2) failures.push(`${name}: ${n} requests for one search`)
        }),
      )
    }
    expect(failures.slice(0, 20), `${failures.length} names fail`).toEqual([])
  })

  test('every short name in SCHOOL_ALIASES puts its schools first, in order (#62)', async () => {
    const admin = createClient(URL_!, SERVICE!, { auth: { persistSession: false } })
    const { count } = await admin.from('schools_catalog').select('id', { count: 'exact', head: true })
    test.skip((count ?? 0) < CATALOG.length, `catalog not seeded (${count} rows); globalSetup fills it`)
    const failures: string[] = []
    for (const a of SCHOOL_ALIASES) {
      for (const term of [a.alias, ` ${a.alias.toLowerCase()} `]) {
        const shown = (await searchCatalog(admin, term)).map((r) => r.name)
        const want = a.schools.map((s) => s.name)
        if (JSON.stringify(shown.slice(0, want.length)) !== JSON.stringify(want))
          failures.push(`${JSON.stringify(term)}: first ${shown.slice(0, want.length).join(' | ') || 'nothing'}`)
      }
    }
    expect(failures).toEqual([])
  })
})
