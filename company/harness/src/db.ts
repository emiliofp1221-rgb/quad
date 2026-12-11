import postgres from 'postgres';
import { readFile } from 'node:fs/promises';

export interface Sql {
  q<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  end(): Promise<void>;
}

const SCHEMA = new URL('../sql/schema.sql', import.meta.url);

/** postgres.js JSON-encodes every json/jsonb parameter itself, but the engine passes JSON text it already encoded
 *  (as PGlite expects), so the live notebook stored each value as a quoted string ("[]" instead of []): the briefing
 *  crashed on review findings and every event insert failed. Text passes through; anything else is encoded once. */
export const jsonParam = (x: unknown): string => (typeof x === 'string' ? x : JSON.stringify(x));

export function pgSql(url: string): Sql {
  const sql = postgres(url, {
    prepare: false, max: 3, idle_timeout: 20, onnotice: () => {},
    types: { json: { to: 114, from: [114, 3802], serialize: jsonParam, parse: (x: string) => JSON.parse(x) } },
  });
  return {
    q: async (text, params = []) => (await sql.unsafe(text, params as never[])) as never,
    end: () => sql.end(),
  };
}

export async function pgliteSql(dir?: string): Promise<Sql> {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite(dir);
  await db.exec(await readFile(SCHEMA, 'utf8'));
  return {
    q: async (text, params = []) => (await db.query(text, params as never[])).rows as never,
    end: () => db.close(),
  };
}

/** Supabase's direct host (db.<ref>.supabase.co) is IPv6-only, which GitHub's runners cannot reach. Given the
 *  project's session-pooler host (a repository variable, not a secret), rewrite a direct URL to the pooler: same
 *  password and database, user postgres.<ref>, port 5432 (session mode). Any other URL is returned unchanged. */
export function viaPooler(url: string, poolerHost: string | undefined): string {
  if (!poolerHost || !/^[a-z0-9.-]+\.pooler\.supabase\.com$/.test(poolerHost)) return url;
  let u: URL;
  try { u = new URL(url); } catch { return url; }
  const m = /^db\.([a-z0-9]+)\.supabase\.co$/.exec(u.hostname);
  if (!m || !/^postgres(ql)?:$/.test(u.protocol)) return url;
  u.hostname = poolerHost;
  u.port = '5432';
  if (u.username === 'postgres') u.username = `postgres.${m[1]}`;
  return u.toString();
}

/** NOTEBOOK_URL is a postgres:// URL (the live Supabase session pooler) or pglite:<dir> for local runs. */
export async function openSql(url = process.env.NOTEBOOK_URL): Promise<Sql> {
  if (!url) throw new Error('NOTEBOOK_URL is not set');
  if (url.startsWith('pglite:')) return pgliteSql(url.slice('pglite:'.length) || undefined);
  return pgSql(viaPooler(url, process.env.NOTEBOOK_POOLER_HOST));
}
