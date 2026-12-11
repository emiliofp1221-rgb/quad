import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { setBoost } from '../src/governor.js';
import type { Sql } from '../src/db.js';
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

describe("supabase.sql: the dashboard's owner API", () => {
  const OWNER = '00000000-0000-0000-0000-000000000001';
  const OTHER = '00000000-0000-0000-0000-000000000002';
  let pg: PGlite;

  /** One statement as a signed-in user (or anon), the way PostgREST runs it: a local role and a JWT subject. */
  const as = (who: string, q: string, params: unknown[] = []) => pg.transaction(async tx => {
    await tx.query("select set_config('role', $1, true), set_config('request.jwt.claim.sub', $2, true)",
      [who === 'anon' ? 'anon' : 'authenticated', who === 'anon' ? '' : who]);
    return (await tx.query<Record<string, unknown>>(q, params)).rows;
  });
  const settings = async () => (await pg.query<Record<string, unknown>>('select * from settings')).rows[0];

  beforeEach(async () => {
    pg = new PGlite();
    await pg.exec(STUB);
    await pg.exec((await file('schema.sql')) + '\n' + (await file('supabase.sql')).replace(/:'owner_email'/g, "'owner@example.com'"));
    await pg.exec(`insert into auth.users values ('${OWNER}', 'Owner@Example.com', now()), ('${OTHER}', 'someone@example.com', now())`);
  });
  afterEach(async () => { await pg.close(); });

  it('lets only the owner read, and nobody write directly', async () => {
    expect(await as(OWNER, 'select paused from settings')).toEqual([{ paused: false }]);
    expect(await as(OTHER, 'select paused from settings')).toEqual([]);
    await expect(as('anon', 'select paused from settings')).rejects.toThrow(/permission denied/);
    await expect(as(OWNER, 'update settings set usage_cap = 0.9')).rejects.toThrow(/permission denied/);
    await expect(as(OWNER, "insert into messages (author, body) values ('x', 'x')")).rejects.toThrow(/permission denied/);
  });

  it("pauses and resumes for the owner only, and the owner's choice clears the reason the company paused itself", async () => {
    await pg.exec("update settings set paused = true, paused_reason = 'renew CLAUDE_CODE_OAUTH_TOKEN (or the API credits)'");
    await expect(as(OTHER, 'select public.set_paused(false)')).rejects.toThrow(/not allowed/);
    await expect(as('anon', 'select public.set_paused(false)')).rejects.toThrow(/permission denied/);
    expect(await settings()).toMatchObject({ paused: true });
    await as(OWNER, 'select public.set_paused(false)');
    expect(await settings()).toMatchObject({ paused: false, paused_reason: null });
    await as(OWNER, 'select public.set_paused(true)');
    expect(await settings()).toMatchObject({ paused: true, paused_reason: null });
  });

  it('boosts until the next weekly reset, with the same rules as the CLI', async () => {
    const reset = new Date(Date.now() + 3 * 86_400_000);
    await pg.query("insert into usage (window_type, status, utilization, resets_at) values ('seven_day', 'allowed', 0.4, $1)", [reset]);
    const [{ until }] = await as(OWNER, 'select public.set_boost(0.75) as until');
    expect((until as Date).getTime()).toBe(reset.getTime());
    const s = await settings();
    expect(s.boost_cap).toBeCloseTo(0.75);
    expect((s.boost_until as Date).getTime()).toBe(reset.getTime());
    // The engine's own setBoost, on the same notebook, ends the boost at the same moment.
    const sql: Sql = { q: async (t, p = []) => (await pg.query(t, p)).rows as never, end: async () => {} };
    expect((await setBoost(sql, 0.75, new Date())).getTime()).toBe(reset.getTime());
    for (const bad of [0.95, 0.4]) await expect(as(OWNER, 'select public.set_boost($1)', [bad])).rejects.toThrow(/between 0.5 and 0.9/);
    await expect(as(OTHER, 'select public.set_boost(0.75)')).rejects.toThrow(/not allowed/);
    await expect(as(OTHER, 'select public.clear_boost()')).rejects.toThrow(/not allowed/);
    await as(OWNER, 'select public.clear_boost()');
    expect(await settings()).toMatchObject({ boost_cap: null, boost_until: null });
  });

  it('boosts for 7 days when no weekly reset is known', async () => {
    const before = Date.now();
    const [{ until }] = await as(OWNER, 'select public.set_boost(0.6) as until');
    const ms = (until as Date).getTime() - before;
    expect(ms).toBeGreaterThan(7 * 86_400_000 - 60_000);
    expect(ms).toBeLessThan(7 * 86_400_000 + 60_000);
  });

  it('sets the usage cap from 10% to 90%, for the owner only', async () => {
    await as(OWNER, 'select public.set_usage_cap(0.2)');
    expect((await settings()).usage_cap).toBeCloseTo(0.2);
    for (const bad of [0.05, 0.95]) await expect(as(OWNER, 'select public.set_usage_cap($1)', [bad])).rejects.toThrow(/between 0.1 and 0.9/);
    await expect(as(OTHER, 'select public.set_usage_cap(0.9)')).rejects.toThrow(/not allowed/);
    expect((await settings()).usage_cap).toBeCloseTo(0.2);
  });

  it('does not treat an unconfirmed owner address as the owner', async () => {
    await pg.exec(`update auth.users set email_confirmed_at = null where id = '${OWNER}'`);
    expect(await as(OWNER, 'select public.is_owner() as ok')).toEqual([{ ok: false }]);
    await expect(as(OWNER, 'select public.set_boost(0.75)')).rejects.toThrow(/not allowed/);
  });

  it('opens the dashboard functions to signed-in users only (each checks for the owner, or runs under row-level security)', async () => {
    for (const f of ['public.set_boost(double precision)', 'public.clear_boost()', 'public.set_usage_cap(double precision)', 'public.usage_report()']) {
      const [r] = (await pg.query<{ anon: boolean; auth: boolean }>(
        `select has_function_privilege('anon', '${f}', 'execute') as anon, has_function_privilege('authenticated', '${f}', 'execute') as auth`)).rows;
      expect(r, f).toEqual({ anon: false, auth: true });
    }
  });

  it('sums tokens by employee, work item and UTC day for the owner, and gives anyone else nothing', async () => {
    await pg.exec(`
      insert into work_items (id, kind, title, stage, author) values (12, 'change', 'Counselor invites', 'checks', 'ceo');
      insert into jobs (id, role, kind, priority, work_item) values (1, 'engineer', 'build', 2, 12), (2, 'ceo', 'routine:plan', 5, null);
      insert into shifts (job, employee, model, billing, started_at, total_tokens) values
        (1, 'engineer-1', 'opus', 'subscription', now(), 1000),
        (1, 'engineer-1', 'opus', 'subscription', now() - interval '1 day', 500),
        (2, 'ceo', 'opus', 'subscription', now(), 300),
        (2, 'ceo', 'opus', 'subscription', now() - interval '20 days', 9999);`);
    const [{ r }] = await as(OWNER, 'select public.usage_report() as r');
    const report = r as { by_employee: unknown[]; by_task: unknown[]; by_day: { tokens: number }[] };
    expect(report.by_employee).toEqual([
      { employee: 'engineer-1', today: 1000, week: 1500, shifts: 2 },
      { employee: 'ceo', today: 300, week: 300, shifts: 1 },
    ]);
    expect(report.by_task).toEqual([
      { work_item: 12, title: 'Counselor invites', tokens: 1500, shifts: 2 },
      { work_item: null, title: null, tokens: 300, shifts: 1 },
    ]);
    expect(report.by_day.map(d => d.tokens)).toEqual([500, 1300]);
    expect((await as(OTHER, 'select public.usage_report() as r'))[0].r).toEqual({ by_employee: [], by_task: [], by_day: [] });
  });
});
