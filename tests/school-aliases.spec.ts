/**
 * School search finds a school by the short name students use (work item #62).
 *
 * "UCLA" can never match "University of California Los Angeles" by substring,
 * so the dialog keeps a hand-kept list of short names → catalog unitids
 * (SCHOOL_ALIASES). These specs check, without a browser or a database:
 *
 *  1. every alias points at a row in the seeded catalog CSV, under the exact
 *     name written beside it (a wrong or stale unitid fails CI);
 *  2. UCLA, USC and SJSU put the intended school(s) first, ignoring case and
 *     surrounding spaces, and an ambiguous alias returns every school it means;
 *  3. no path where an alias row is lost to the 120-row cut: the other requests
 *     can return 120 unrelated rows and the alias rows still come first;
 *  4. a query that is not an alias gives the same rows in the same order as
 *     before #62 (snapshots taken on main b368d4a);
 *  5. CSULB (#143), the one alias a tester pass saw missed twice, puts Cal
 *     State Long Beach first; it is the only alias #143 adds (26 in all);
 *  6. "Cal Poly" (#181) lists SLO, Pomona and Humboldt first, above Cal Poly
 *     Maritime Academy, and only for the whole query (27 in all).
 *
 * The app's real supabase-js client runs against a fake PostgREST (a custom
 * fetch) that applies the filters, order and limit the app sends to the real
 * catalog CSV.
 */
import { test, expect } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { loadCatalogRecords } from '../scripts/catalog-records.mjs'
import { CANDIDATE_LIMIT, RESULT_LIMIT, SCHOOL_ALIASES, aliasUnitids, searchCatalog } from '../src/lib/catalog-search'

type Row = { id: string; name: string; unitid: string | null; data_tier: string | null } & Record<string, unknown>
const CATALOG: Row[] = (loadCatalogRecords() as Record<string, unknown>[]).map((r, i) => ({ ...r, id: `cat-${i}` }) as Row)

function likeRegex(pattern: string): RegExp {
  const body = [...pattern]
    .map((c) => (c === '%' || c === '*' ? '.*' : c === '_' ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('')
  return new RegExp(`^${body}$`, 'is')
}

/** `in.(a,b)` or `in.("a","b")` → ['a', 'b'] */
const inList = (v: string) =>
  v
    .replace(/^in\.\(|\)$/g, '')
    .split(',')
    .map((s) => s.replace(/^"|"$/g, ''))

/** Answers a schools_catalog GET like PostgREST, over `rows`. Requests are logged. */
function fakePostgrest(rows: Row[], log: URL[] = [], nameRows?: Row[]) {
  return async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    log.push(url)
    if (!url.pathname.endsWith('/schools_catalog')) throw new Error(`fake: unexpected ${url.pathname}`)
    let out = rows
    let byName = false
    for (const [key, value] of url.searchParams) {
      if (key === 'name' && value.startsWith('ilike.')) {
        byName = true
        const re = likeRegex(value.slice('ilike.'.length))
        out = out.filter((r) => re.test(r.name))
      } else if (key === 'unitid' && value.startsWith('in.')) {
        const ids = new Set(inList(value))
        out = out.filter((r) => r.unitid != null && ids.has(r.unitid))
      } else if (key === 'or') {
        byName = true
        const res = value
          .replace(/^\(|\)$/g, '')
          .split(',')
          .map((p) => {
            const m = p.match(/^name\.ilike\.(.*)$/)
            if (!m) throw new Error(`fake: unsupported or-part ${p}`)
            return likeRegex(m[1])
          })
        out = out.filter((r) => res.some((re) => re.test(r.name)))
      } else if (!['select', 'order', 'limit', 'offset'].includes(key)) {
        throw new Error(`fake: unsupported param ${key}=${value}`)
      }
    }
    // The "full cut" case: every name request comes back with its whole limit
    // of rows that are not the alias school.
    if (byName && nameRows) out = nameRows
    const order = (url.searchParams.get('order') ?? '').split(',').filter(Boolean)
    out = [...out].sort((a, b) => {
      for (const o of order) {
        const [col, dir] = o.split('.')
        const c = String(a[col] ?? '').localeCompare(String(b[col] ?? ''))
        if (c !== 0) return dir === 'desc' ? -c : c
      }
      return 0
    })
    const limit = url.searchParams.get('limit')
    if (limit) out = out.slice(0, Number(limit))
    return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } })
  }
}

const clientFor = (fetch: ReturnType<typeof fakePostgrest>) =>
  createClient('http://fake.local', 'anon', { auth: { persistSession: false }, global: { fetch } })

const names = async (term: string, log: URL[] = []) =>
  (await searchCatalog(clientFor(fakePostgrest(CATALOG, log)), term)).map((r) => r.name)

const UCLA = 'University of California Los Angeles'
const USC_SOUTHERN = 'University of Southern California'
const USC_CAROLINA = 'University of South Carolina'
const SJSU = 'San Jose State University'
const CSULB = 'California State University-Long Beach'
const CAL_POLY_SLO = '110422'
const CAL_POLY_POMONA = '110529'
const CAL_POLY_HUMBOLDT = '115755'
const CAL_POLY_MARITIME = '111188'

const unitids = async (term: string) =>
  (await searchCatalog(clientFor(fakePostgrest(CATALOG)), term)).map((r) => r.unitid)

test.describe('SCHOOL_ALIASES against the seeded catalog', () => {
  test('every alias unitid is in the catalog CSV under the name written beside it', () => {
    const byUnitid = new Map(CATALOG.filter((r) => r.unitid).map((r) => [r.unitid!, r.name]))
    const problems: string[] = []
    for (const a of SCHOOL_ALIASES) {
      for (const s of a.schools) {
        const actual = byUnitid.get(s.unitid)
        if (actual === undefined) problems.push(`${a.alias}: unitid ${s.unitid} is not in the catalog`)
        else if (actual !== s.name) problems.push(`${a.alias}: unitid ${s.unitid} is "${actual}", not "${s.name}"`)
      }
    }
    expect(problems).toEqual([])
  })

  test('the list stays small, unique, and every entry has a source note', () => {
    expect(SCHOOL_ALIASES.length).toBeGreaterThan(0)
    // #62 capped the list at about 25; #143 added CSULB, the 26th; #181 raised the
    // cap to about 30. Growing it needs a tester pass that saw the miss (the rule
    // above SCHOOL_ALIASES); past about 30 it goes back to the CEO.
    expect(SCHOOL_ALIASES.length).toBeLessThanOrEqual(30)
    const keys = SCHOOL_ALIASES.map((a) => a.alias.trim().toLowerCase())
    expect(new Set(keys).size).toBe(keys.length)
    for (const a of SCHOOL_ALIASES) {
      expect(a.source.trim().length, a.alias).toBeGreaterThan(0)
      expect(a.schools.length, a.alias).toBeGreaterThan(0)
    }
  })
})

test.describe('short names, real catalog behind a fake PostgREST', () => {
  test('"UCLA", "ucla" and " UCLA " put UCLA first', async () => {
    for (const term of ['UCLA', 'ucla', ' UCLA ']) {
      expect((await names(term))[0], JSON.stringify(term)).toBe(UCLA)
    }
  })

  test('"USC" shows Southern California and South Carolina (main campus) above Tusculum and every substring hit', async () => {
    const got = await names('USC')
    expect(got.slice(0, 2)).toEqual([USC_SOUTHERN, USC_CAROLINA])
    expect(got).toContain('Tusculum University')
    expect(got.length).toBeLessThanOrEqual(RESULT_LIMIT)
  })

  test('"SJSU" puts San Jose State University first', async () => {
    expect((await names('SJSU'))[0]).toBe(SJSU)
  })

  test('"CSULB" (#143), any case, outer spaces ignored, puts Cal State Long Beach (110583) first', async () => {
    // Hard-coded from the seed, not from SCHOOL_ALIASES, so a drifted alias row fails here too.
    const seed = CATALOG.find((r) => r.unitid === '110583')
    expect(seed?.name).toBe(CSULB)
    const entry = SCHOOL_ALIASES.find((a) => a.alias === 'CSULB')
    expect(entry?.schools).toEqual([{ unitid: '110583', name: CSULB }])
    expect(entry?.source).toContain('#143')
    for (const term of ['CSULB', 'csulb', '  CsuLb ']) {
      const log: URL[] = []
      expect((await names(term, log))[0], JSON.stringify(term)).toBe(CSULB)
      expect(log.some((u) => u.searchParams.get('unitid')?.includes('110583')), term).toBe(true)
    }
  })

  test('#143 adds CSULB and no other alias: no other Cal State short name is listed', async () => {
    const aliases = SCHOOL_ALIASES.map((a) => a.alias)
    // 26 after #143; #181 adds "Cal Poly", the 27th.
    expect(aliases.length).toBe(27)
    for (const unseen of ['CSUF', 'CSUN', 'CSULA', 'CPP', 'CSUS', 'CSUEB']) expect(aliases, unseen).not.toContain(unseen)
  })

  test('"cal poly" and " Cal  Poly " (#181) list SLO, Pomona, Humboldt first, Maritime below them', async () => {
    // Hard-coded from the seed (CSV rows 451, 455, 479, 470), not from SCHOOL_ALIASES.
    const seed = new Map(CATALOG.filter((r) => r.unitid).map((r) => [r.unitid!, r.name]))
    expect(seed.get(CAL_POLY_SLO)).toBe('California Polytechnic State University-San Luis Obispo')
    expect(seed.get(CAL_POLY_POMONA)).toBe('California State Polytechnic University-Pomona')
    expect(seed.get(CAL_POLY_HUMBOLDT)).toBe('California State Polytechnic University-Humboldt')
    expect(seed.get(CAL_POLY_MARITIME)).toBe('Cal Poly Maritime Academy')
    const entry = SCHOOL_ALIASES.find((a) => a.alias === 'Cal Poly')
    expect(entry?.source).toContain('2026-12-16')
    expect(entry?.source).toContain('#2320')
    expect(entry?.source).toContain('#181')
    for (const term of ['cal poly', ' Cal  Poly ', 'CAL POLY']) {
      const ids = await unitids(term)
      expect(ids.slice(0, 3), JSON.stringify(term)).toEqual([CAL_POLY_SLO, CAL_POLY_POMONA, CAL_POLY_HUMBOLDT])
      expect(ids.indexOf(CAL_POLY_MARITIME), JSON.stringify(term)).toBeGreaterThan(2)
    }
  })

  test('"Cal Poly" (#181) matches the whole query only: longer queries keep normal scoring', async () => {
    expect(aliasUnitids('cal poly pomona')).toEqual([])
    expect(aliasUnitids('cal pol')).toEqual([])
    expect((await unitids('cal poly pomona'))[0]).toBe(CAL_POLY_POMONA)
    // "Cal Poly SLO" keeps its own single-school alias.
    expect(aliasUnitids('cal poly slo')).toEqual([CAL_POLY_SLO])
    expect((await unitids('cal poly slo'))[0]).toBe(CAL_POLY_SLO)
  })

  test('only the whole query is an alias: "UCL" and "UCLA Extension" do not jump UCLA to the top', async () => {
    expect((await names('UCL'))[0]).not.toBe(UCLA)
    const log: URL[] = []
    await names('UCLA Extension', log)
    expect(log.some((u) => u.searchParams.has('unitid'))).toBe(false)
  })

  test('no path where an alias row is lost to the 120-row cut', async () => {
    // Every name request returns CANDIDATE_LIMIT rows that are none of the USC schools.
    const filler = CATALOG.filter((r) => !['123961', '218663'].includes(r.unitid ?? '')).slice(0, CANDIDATE_LIMIT + 30)
    const got = (await searchCatalog(clientFor(fakePostgrest(CATALOG, [], filler)), 'USC')).map((r) => r.name)
    expect(got.slice(0, 2)).toEqual([USC_SOUTHERN, USC_CAROLINA])
  })

  test('a query that is not an alias sends the same two requests and gives the same rows as before #62', async () => {
    // Snapshots from main b368d4a, before #62.
    const before: Record<string, string[]> = {
      Tusculum: ['Tusculum University'],
      'Los Angeles': LOS_ANGELES_BEFORE,
    }
    for (const [term, expected] of Object.entries(before)) {
      const log: URL[] = []
      expect(await names(term, log), term).toEqual(expected)
      expect(log.length, term).toBe(2)
      expect(log.some((u) => u.searchParams.has('unitid')), term).toBe(false)
    }
  })
})

const LOS_ANGELES_BEFORE: string[] = [
  'Los Angeles Film School',
  'Los Angeles College of Music',
  'Los Angeles Pacific University',
  'University of California Los Angeles',
  'Antioch University-Los Angeles',
  'University of West Los Angeles',
  'The Chicago School at Los Angeles',
  'West Coast University-Los Angeles',
  'California State University-Los Angeles',
  'Professional University Dr. Carlos J. Borrero Rios',
]
