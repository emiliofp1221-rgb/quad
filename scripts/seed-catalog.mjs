/**
 * Seed schools_catalog from supabase/data/schools_catalog_import.csv.
 * Uses the service-role key (schools_catalog has no client write policies).
 * Safe to re-run: clears the table first.
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import { config } from 'dotenv'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
config({ path: resolve(root, '.env.local') })
const url = process.env.VITE_SUPABASE_URL
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !serviceKey) {
  console.error('Missing VITE_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in .env.local')
  process.exit(1)
}

const supabase = createClient(url, serviceKey, { auth: { persistSession: false } })

function parseCsv(text) {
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

const csv = readFileSync(resolve(root, 'supabase/data/schools_catalog_import.csv'), 'utf8')
const [header, ...rows] = parseCsv(csv)
const col = Object.fromEntries(header.map((h, i) => [h.trim(), i]))

const num = (v) => (v === '' || v == null ? null : Number(v))
const int = (v) => (v === '' || v == null ? null : Math.round(Number(v)))

const records = rows.map((r) => ({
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

const basisCount = records.filter((r) => r.cost_basis === 'coa').length
console.log(
  `Parsed ${records.length} schools ` +
    `(${records.filter((r) => r.data_tier === 'deep').length} deep tier; ` +
    `${basisCount} full cost of attendance, ${records.length - basisCount} tuition & fees only)`,
)

// Reset, then insert in batches.
const del = await supabase.from('schools_catalog').delete().not('id', 'is', null)
if (del.error) {
  console.error('Clear failed:', del.error.message)
  process.exit(1)
}

const BATCH = 500
for (let i = 0; i < records.length; i += BATCH) {
  const batch = records.slice(i, i + BATCH)
  const { error } = await supabase.from('schools_catalog').insert(batch)
  if (error) {
    console.error(`Batch ${i / BATCH} failed:`, error.message)
    process.exit(1)
  }
  console.log(`Inserted ${Math.min(i + BATCH, records.length)}/${records.length}`)
}

const { count } = await supabase
  .from('schools_catalog')
  .select('*', { count: 'exact', head: true })
console.log(`Done. Catalog rows: ${count}`)
