/**
 * The schools catalog as rows, read from supabase/data/schools_catalog_import.csv.
 * Shared by scripts/seed-catalog.mjs (by hand: clears, then reloads) and
 * tests/global-setup.ts (automatic: loads only into an EMPTY table).
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const CATALOG_CSV = resolve(ROOT, 'supabase/data/schools_catalog_import.csv')
export const BATCH = 500

export function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += c
      }
    } else if (c === '"') {
      inQuotes = true
    } else if (c === ',') {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      field = ''
      if (row.length > 1 || row[0] !== '') rows.push(row)
      row = []
    } else {
      field += c
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    if (row.length > 1 || row[0] !== '') rows.push(row)
  }
  return rows
}

export function loadCatalogRecords(csvPath = CATALOG_CSV) {
  const [header, ...rows] = parseCsv(readFileSync(csvPath, 'utf8'))
  const col = Object.fromEntries(header.map((h, i) => [h.trim(), i]))

  const num = (v) => (v === '' || v == null ? null : Number(v))
  const int = (v) => (v === '' || v == null ? null : Math.round(Number(v)))

  return rows.map((r) => ({
    name: r[col.school_name].trim(),
    city: r[col.city]?.trim() || null,
    state: r[col.state]?.trim() || null,
    unitid: r[col.unitid]?.trim() || null,
    acceptance_rate_overall: num(r[col.acceptance_rate_overall]),
    acceptance_rate_ed: num(r[col.acceptance_rate_ed]),
    acceptance_rate_rd: num(r[col.acceptance_rate_rd]),
    acceptance_rate_out_of_state: num(r[col.acceptance_rate_out_of_state]),
    sat_low: int(r[col.sat_25]),
    sat_high: int(r[col.sat_75]),
    act_low: int(r[col.act_25]),
    act_high: int(r[col.act_75]),
    undergrad_population: int(r[col.undergrad_enrollment]),
    out_of_state_enrollment_pct: num(r[col.out_of_state_enrollment_pct]),
    cost_in_state: num(r[col.in_state_cost]),
    cost_out_of_state: num(r[col.out_of_state_cost]),
    // What those two figures MEASURE — see src/lib/cost-basis.ts. The CSV
    // declares it per row rather than the seed deriving it from the tier, so
    // normalising a bulk row up to a real cost of attendance is a data change
    // here and not a code change. Falls back to the tier for an older CSV.
    cost_basis: (r[col.cost_basis] ?? '').trim() || (r[col.data_tier].trim() === 'deep' ? 'coa' : 'tuition_fees'),
    data_tier: r[col.data_tier].trim(),
  }))
}

/**
 * Load `records` into schools_catalog ONLY if it holds no rows.
 * Never deletes, updates or upserts: the only write is insert, and only after
 * an exact count of 0. Any error before that means no write at all.
 * Returns { status: 'seeded' | 'present' | 'error', count, message }.
 */
export async function seedCatalogIfEmpty(supabase, records) {
  const before = await supabase.from('schools_catalog').select('id', { count: 'exact', head: true })
  if (before.error || typeof before.count !== 'number') {
    return { status: 'error', count: null, message: `could not count schools_catalog: ${before.error?.message ?? 'no count'}` }
  }
  if (before.count > 0) {
    return { status: 'present', count: before.count, message: `schools_catalog already has ${before.count} rows; left as is` }
  }
  for (let i = 0; i < records.length; i += BATCH) {
    const { error } = await supabase.from('schools_catalog').insert(records.slice(i, i + BATCH))
    if (error) {
      return {
        status: 'error',
        count: null,
        message: `insert batch ${i / BATCH} failed: ${error.message}. The catalog may be partial: run \`npm run seed\``,
      }
    }
  }
  const after = await supabase.from('schools_catalog').select('id', { count: 'exact', head: true })
  return { status: 'seeded', count: after.count ?? null, message: `seeded schools_catalog: ${after.count} rows` }
}
