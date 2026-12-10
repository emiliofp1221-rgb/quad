import postgres from 'postgres';
import { readFile } from 'node:fs/promises';

export interface Sql {
  q<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  end(): Promise<void>;
}

const SCHEMA = new URL('../sql/schema.sql', import.meta.url);

export function pgSql(url: string): Sql {
  const sql = postgres(url, { prepare: false, max: 3, idle_timeout: 20, onnotice: () => {} });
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

/** NOTEBOOK_URL is a postgres:// URL (the live Supabase session pooler) or pglite:<dir> for local runs. */
export async function openSql(url = process.env.NOTEBOOK_URL): Promise<Sql> {
  if (!url) throw new Error('NOTEBOOK_URL is not set');
  if (url.startsWith('pglite:')) return pgliteSql(url.slice('pglite:'.length) || undefined);
  return pgSql(url);
}
