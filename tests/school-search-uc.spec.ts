/**
 * "UC <campus>" finds that campus first (work item #94).
 *
 * Before #94, a search token counted as a hit anywhere inside a name, so "uc"
 * scored inside B-uc-knell, Bar-uc-h and Kent-uc-ky (all deep tier) while the
 * campus itself, filed as "University of California …", never matched "uc" at
 * all: "UC Davis" showed it 4th. "UC Santa Cruz" lost the bulk-tier row before
 * ranking, because the wide any-word request fills its 120 rows deep tier first.
 *
 * Part 1 runs the real searchCatalog() / fetchCatalogCandidates() through a
 * supabase-js client whose fetch is a fake PostgREST over the real catalog CSV
 * (1,971 rows, 398 deep), so it needs no database and runs in every shift.
 * Part 2 runs the same queries against the seeded local database when it is up.
 */
import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadCatalogRecords } from '../scripts/catalog-records.mjs'
import { RESULT_LIMIT, fetchCatalogCandidates, scoreCatalogMatch, searchCatalog } from '../src/lib/catalog-search'

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local') })

type Row = { id: string; name: string; unitid: string; data_tier: string | null } & Record<string, unknown>
const CATALOG: Row[] = (loadCatalogRecords() as Record<string, unknown>[]).map((r, i) => ({ ...r, id: `cat-${i}` }) as Row)

/** Each "UC <campus>" query and the unitid it must show first. */
const UC: Record<string, string> = {
  'UC Davis': '110644',
  'UC Irvine': '110653',
  'UC Berkeley': '110635',
  'UC Santa Cruz': '110714',
  'UC San Diego': '110680',
  'UC Santa Barbara': '110705',
  'UC Riverside': '110671',
  'UC Merced': '445188',
  'UC Los Angeles': '110662',
}
/** Schools that only contain "uc" inside a word; none may reach the top 5. */
const INSIDE_WORD = ['211291', '190512', '157085'] // Bucknell, CUNY Baruch, Kentucky

/* ---------- a fake PostgREST for schools_catalog (as in school-search.spec.ts) ---------- */

function likeRegex(pattern: string): RegExp {
  const body = [...pattern]
    .map((c) => (c === '%' || c === '*' ? '.*' : c === '_' ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('')
  return new RegExp(`^${body}$`, 'is')
}

function answerCatalog(url: URL): Row[] {
  let rows = CATALOG
  for (const [key, value] of url.searchParams) {
    if (key === 'name' && value.startsWith('ilike.')) {
      const re = likeRegex(value.slice('ilike.'.length))
      rows = rows.filter((r) => re.test(r.name))
    } else if (key === 'or') {
      const res = value
        .replace(/^\(|\)$/g, '')
        .split(',')
        .map((p) => {
          const m = p.match(/^name\.ilike\.(.*)$/)
          if (!m) throw new Error(`fake PostgREST: unsupported or-part ${p}`)
          return likeRegex(m[1])
        })
      rows = rows.filter((r) => res.some((re) => re.test(r.name)))
    } else if (key === 'unitid' && value.startsWith('in.')) {
      const ids = new Set(value.replace(/^in\.\(|\)$/g, '').split(',').map((s) => s.replace(/^"|"$/g, '')))
      rows = rows.filter((r) => ids.has(r.unitid))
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

/** A real supabase-js client whose requests the fake answers; counts the requests. */
function fakeClient() {
  const sent: string[] = []
  const client = createClient('http://stub.supabase.local', 'stub-anon', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
        if (url.pathname !== '/rest/v1/schools_catalog') throw new Error(`fake: unexpected ${url.pathname}`)
        sent.push(url.search)
        return new Response(JSON.stringify(answerCatalog(url)), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      },
    },
  })
  return { client, sent }
}

function checkUcQueries(shownFor: (term: string) => Promise<Row[]>) {
  return Promise.all(
    Object.entries(UC).map(async ([term, unitid]) => {
      const shown = await shownFor(term)
      const fails: string[] = []
      if (shown[0]?.unitid !== unitid) fails.push(`${term}: first is ${shown[0]?.name ?? 'nothing'}`)
      const top5 = shown.slice(0, 5)
      for (const id of INSIDE_WORD) {
        const r = top5.find((x) => x.unitid === id)
        if (r) fails.push(`${term}: ${r.name} in the top 5`)
      }
      return fails
    }),
  ).then((f) => f.flat())
}

test.describe('"UC <campus>", real catalog behind a fake PostgREST', () => {
  test('guards the fake: spelled out, the any-word request alone cuts the bulk UCSC row', () => {
    // So once "UC" reads as "University of California", only the name-prefix
    // request can bring UCSC in; the candidates test below relies on that.
    const wide = new URL('http://x/rest/v1/schools_catalog')
    wide.searchParams.set('select', '*')
    wide.searchParams.set(
      'or',
      '(name.ilike.%university%,name.ilike.%of%,name.ilike.%california%,name.ilike.%santa%,name.ilike.%cruz%)',
    )
    wide.searchParams.set('order', 'data_tier.desc,name.asc')
    wide.searchParams.set('limit', '120')
    expect(CATALOG.find((r) => r.unitid === '110714')?.data_tier).toBe('bulk')
    expect(answerCatalog(wide).filter((r) => r.data_tier === 'deep').length).toBe(120)
    expect(answerCatalog(wide).map((r) => r.unitid)).not.toContain('110714')
  })

  test('each "UC <campus>" query shows that campus first, with no inside-word match in the top 5', async () => {
    const fails = await checkUcQueries(async (term) => (await searchCatalog(fakeClient().client, term)) as Row[])
    expect(fails).toEqual([])
  })

  test('lower case and extra spaces find the same campus', async () => {
    for (const term of ['uc davis', '  UC   Santa   Cruz  ', 'Uc Merced']) {
      const shown = (await searchCatalog(fakeClient().client, term)) as Row[]
      const want = UC[Object.keys(UC).find((k) => k.toLowerCase() === term.trim().replace(/\s+/g, ' ').toLowerCase())!]
      expect(shown[0]?.unitid, term).toBe(want)
    }
  })

  test('a search still sends two requests, three for a short name, never one per word', async () => {
    for (const term of [...Object.keys(UC), 'San Jose State University', 'Penn State University Park']) {
      const { client, sent } = fakeClient()
      const shown = await searchCatalog(client, term)
      expect(sent.length, term).toBe(2)
      expect(shown.length, term).toBeLessThanOrEqual(RESULT_LIMIT)
    }
    for (const term of ['UCLA', 'UCSC']) {
      const { client, sent } = fakeClient()
      await searchCatalog(client, term)
      expect(sent.length, term).toBe(3)
    }
  })

  test('"Penn" still finds Pennsylvania schools; "Cornell" puts Cornell University above Cornell College', async () => {
    const penn = (await searchCatalog(fakeClient().client, 'Penn')).map((r) => r.name)
    expect(penn.filter((n) => /pennsylvania/i.test(n)).length).toBeGreaterThan(0)
    const cornell = (await searchCatalog(fakeClient().client, 'Cornell')).map((r) => r.name)
    expect(cornell.indexOf('Cornell University')).toBeGreaterThanOrEqual(0)
    expect(cornell.indexOf('Cornell University')).toBeLessThan(cornell.indexOf('Cornell College'))
  })

  test('UCSC is among the candidates for "UC Santa Cruz" (not cut before ranking)', async () => {
    const rows = (await fetchCatalogCandidates(fakeClient().client, 'UC Santa Cruz')) as Row[]
    expect(rows.map((r) => r.unitid)).toContain('110714')
  })
})

test.describe('scoreCatalogMatch: a word start beats the inside of a word', () => {
  test('"University of California Davis" outranks "Bucknell University" for "UC Davis"', () => {
    expect(scoreCatalogMatch('University of California Davis', 'UC Davis', 'deep')).toBeGreaterThan(
      scoreCatalogMatch('Bucknell University', 'UC Davis', 'deep'),
    )
  })

  test('the same token scores less inside a word than at a word start', () => {
    // Same length and tier, and the whole term "qq uc" is in neither name, so
    // only where "uc" sits can differ.
    const atStart = scoreCatalogMatch('Uc Abcdefgh', 'qq uc', 'deep')
    const inside = scoreCatalogMatch('Abucdefghij', 'qq uc', 'deep')
    expect(atStart).toBeGreaterThan(inside)
    expect(scoreCatalogMatch('East Pennsyl College', 'penn', 'bulk')).toBeGreaterThan(
      scoreCatalogMatch('Eastpennsyl College', 'penn', 'bulk') + 0.25, // one char shorter, so +0.25 back
    )
  })
})

/* ---------- the same queries on the seeded local database ---------- */

const URL_ = process.env.VITE_SUPABASE_URL
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY

test.describe('"UC <campus>", local database', () => {
  test.skip(!URL_ || !SERVICE, 'needs VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY')

  test('each "UC <campus>" query shows that campus first, with no inside-word match in the top 5', async () => {
    const admin: SupabaseClient = createClient(URL_!, SERVICE!, { auth: { persistSession: false } })
    const { count, error } = await admin.from('schools_catalog').select('id', { count: 'exact', head: true })
    test.skip(!!error || (count ?? 0) < CATALOG.length, `catalog not reachable or not seeded (${count} rows)`)
    const fails = await checkUcQueries(async (term) => (await searchCatalog(admin, term)) as unknown as Row[])
    expect(fails).toEqual([])
  })
})
