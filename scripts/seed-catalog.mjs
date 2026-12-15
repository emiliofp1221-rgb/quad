/**
 * Seed schools_catalog from supabase/data/schools_catalog_import.csv.
 * Uses the service-role key (schools_catalog has no client write policies).
 * Safe to re-run: clears the table first.
 * (The test suite's automatic seed, tests/global-setup.ts, never clears: it
 * loads only into an empty table.)
 */
import { resolve } from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { ROOT as root, BATCH, loadCatalogRecords } from './catalog-records.mjs'

config({ path: resolve(root, '.env.local') })
const url = process.env.VITE_SUPABASE_URL
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !serviceKey) {
  console.error('Missing VITE_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in .env.local')
  process.exit(1)
}

const supabase = createClient(url, serviceKey, { auth: { persistSession: false } })

const records = loadCatalogRecords()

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
