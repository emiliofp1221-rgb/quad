import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const file = (name: string) => readFile(new URL(`../sql/${name}`, import.meta.url), 'utf8');

/** The parts of Supabase supabase.sql relies on: the API roles, auth.users with its columns and auth.uid(), and the
 *  realtime publication, plus Supabase's default grants to the API roles. */
const STUB = `
create role anon nologin; create role authenticated nologin;
grant usage on schema public to anon, authenticated;
create schema auth;
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create publication supabase_realtime;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
`;

describe('supabase.sql', () => {
  it('leaves functions made later (in any schema) closed to anon, and is safe to re-run', async () => {
    const pg = new PGlite();
    try {
      await pg.exec(STUB);
      const sql = (await file('schema.sql')) + '\n' + (await file('supabase.sql')).replace(/:'owner_email'/g, "'owner@example.com'");
      await pg.exec(sql);
      await pg.exec(sql); // re-run
      // Made after the last run: neither a public function nor one in another schema may be executable by anon.
      await pg.exec(`create function public.later() returns int language sql as $$ select 1 $$;
        create schema other; grant usage on schema other to anon;
        create function other.later() returns int language sql as $$ select 1 $$;`);
      const can = async (f: string) => (await pg.query<{ ok: boolean }>(`select has_function_privilege('anon', '${f}', 'execute') ok`)).rows[0].ok;
      expect(await can('public.later()')).toBe(false);
      expect(await can('other.later()')).toBe(false);
      expect(await can('public.set_paused(boolean)')).toBe(false);
      expect((await pg.query<{ ok: boolean }>("select has_table_privilege('anon', 'public.settings', 'select') ok")).rows[0].ok).toBe(false);
      expect((await pg.query<{ ok: boolean }>("select has_table_privilege('authenticated', 'public.settings', 'select') ok")).rows[0].ok).toBe(true);
    } finally { await pg.close(); }
  });

  it('says to run as one transaction, stopping at the first error', async () => {
    expect(await file('supabase.sql')).toMatch(/psql "\$NOTEBOOK_URL" -1 -v ON_ERROR_STOP=1 /);
  });
});
