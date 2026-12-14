/**
 * Playwright globalSetup: make sure the local schools catalog is filled before
 * any spec searches it (item #44). A fresh local Supabase starts with an empty
 * schools_catalog; only `npm run seed` filled it, by hand.
 *
 * Safety: this loads the CSV ONLY into an empty table (seedCatalogIfEmpty in
 * scripts/catalog-records.mjs). It never deletes, updates or upserts, so a
 * catalog that already has rows, local or live, is left exactly as it is.
 *
 * It never fails the run: with no URL or service-role key, an unreachable
 * backend, or a failed insert, it prints why and returns, so specs that need
 * no backend still run and backend specs skip or fail on their own terms.
 */
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import { loadCatalogRecords, seedCatalogIfEmpty } from '../scripts/catalog-records.mjs'

export const CATALOG_SETUP_PREFIX = '[catalog setup]'

type Env = { VITE_SUPABASE_URL?: string; SUPABASE_SERVICE_ROLE_KEY?: string }
type MakeClient = (url: string, key: string) => unknown

export async function catalogSetup(
  env: Env,
  makeClient: MakeClient = (url, key) => createClient(url, key, { auth: { persistSession: false } }),
  log: (line: string) => void = console.log,
): Promise<{ status: string; count: number | null; message: string }> {
  const url = env.VITE_SUPABASE_URL
  const key = env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    const result = {
      status: 'skipped',
      count: null,
      message: 'skipped: VITE_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not set, so the catalog was not checked',
    }
    log(`${CATALOG_SETUP_PREFIX} ${result.message}`)
    return result
  }
  let result
  try {
    result = await seedCatalogIfEmpty(makeClient(url, key), loadCatalogRecords())
  } catch (e) {
    result = { status: 'error', count: null, message: `could not reach the backend: ${(e as Error).message}` }
  }
  log(`${CATALOG_SETUP_PREFIX} ${result.message}`)
  return result
}

export default async function globalSetup() {
  config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env.local'), quiet: true })
  await catalogSetup(process.env)
}
