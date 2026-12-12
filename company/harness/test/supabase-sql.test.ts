import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { setBoost } from '../src/governor.js';
import type { Sql } from '../src/db.js';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const file = (name: string) => readFile(new URL(`../sql/${name}`, import.meta.url), 'utf8');

/** Every function the dashboard may call. Each must check for the owner itself (or run under row-level security). */
const OWNER_FUNCTIONS = ['public.is_owner()', 'public.set_paused(boolean)', 'public.set_boost(double precision)', 'public.clear_boost()',
  'public.set_usage_cap(double precision)', 'public.usage_report()', 'public.cost_report()',
  'public.owner_file(text, text, text, text, boolean)', 'public.owner_post(bigint, text)', 'public.set_max_concurrent(integer)',
  'public.set_focus(text)', 'public.owner_run_routine(text, text)', 'public.owner_do_next(bigint)'];
/** The ones that write: security definer, so each starts with the owner check and a fixed search_path. */
const DEFINER = ['set_paused', 'set_boost', 'clear_boost', 'set_usage_cap', 'owner_file', 'owner_post', 'set_max_concurrent',
  'set_focus', 'owner_run_routine', 'owner_do_next'];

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
      // The live notebook already holds data when this runs again.
      await pg.exec(`update settings set max_concurrent = 3, owner_focus = 'Retention';
        insert into work_items (kind, title, stage, author) values ('idea', 'Digest', 'debate', 'owner');`);
      await pg.exec(sql); // re-run
      expect((await pg.query('select max_concurrent, owner_focus from settings')).rows).toEqual([{ max_concurrent: 3, owner_focus: 'Retention' }]);
      expect((await pg.query('select title from work_items')).rows).toEqual([{ title: 'Digest' }]);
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
    for (const f of OWNER_FUNCTIONS) {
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

  /** Row counts of every table the owner's functions could touch, to prove a call wrote only what it should. */
  const counts = async () => (await pg.query<Record<string, number>>(`select
    (select count(*)::int from work_items) as work_items, (select count(*)::int from messages) as messages,
    (select count(*)::int from jobs) as jobs, (select count(*)::int from decisions) as decisions`)).rows[0];
  const jobs = async () => (await pg.query<Record<string, unknown>>('select id, role, kind, priority, state, not_before, work_item, employee from jobs order by id')).rows;

  it('gives every write function the owner check and a fixed search_path, and keeps them from anon after a re-run', async () => {
    for (const f of DEFINER) {
      const [r] = (await pg.query<{ secdef: boolean; config: string[] | null; src: string }>(
        "select prosecdef as secdef, proconfig as config, prosrc as src from pg_proc where proname = $1 and pronamespace = 'public'::regnamespace", [f])).rows;
      expect(r.secdef, f).toBe(true);
      expect(r.config, f).toContain('search_path=""');
      // A declare line may come first, but with no initial values: nothing runs before the check.
      expect(r.src.trimStart(), f).toMatch(/^(declare [^:\n]*\n)?begin\s+if not public\.is_owner\(\) then raise exception 'not allowed'; end if;/);
    }
  });

  it('files an idea or a bug for the owner, as an employee would but with no jobs, and refuses anyone else', async () => {
    const [{ id }] = await as(OWNER, "select public.owner_file('idea', '  Weekly digest  ', 'A **weekly** email.\n\nThat is all.', 'large', true)::int as id");
    const [{ bug }] = await as(OWNER, "select public.owner_file('bug', 'Login button dead', 'Tapping it does nothing.')::int as bug");
    const items = (await pg.query<Record<string, unknown>>('select id, kind, title, body, stage, author, size, touches_data, owner from work_items order by id')).rows;
    expect(items).toEqual([
      { id, kind: 'idea', title: 'Weekly digest', body: 'A **weekly** email.\n\nThat is all.', stage: 'debate', author: 'owner', size: 'large', touches_data: true, owner: null },
      // A bug is filed small, as file_bug files it: the product manager sizes it in triage.
      { id: bug, kind: 'bug', title: 'Login button dead', body: 'Tapping it does nothing.', stage: 'decided', author: 'owner', size: 'small', touches_data: false, owner: null },
    ]);
    expect(await counts()).toEqual({ work_items: 2, messages: 0, jobs: 0, decisions: 0 });

    await expect(as(OTHER, "select public.owner_file('idea', 'Sneaky idea', 'x')")).rejects.toThrow(/not allowed/);
    await expect(as('anon', "select public.owner_file('idea', 'Sneaky idea', 'x')")).rejects.toThrow(/permission denied/);
    const bad: [string, unknown[]][] = [
      ['kind', ['change', 'A good title', 'body', 'medium', false]],
      ['kind', [null, 'A good title', 'body', 'medium', false]],
      ['title', ['idea', 'ab', 'body', 'medium', false]],
      ['title', ['idea', '   ab   ', 'body', 'medium', false]],
      ['title', ['idea', 'x'.repeat(121), 'body', 'medium', false]],
      ['title', ['idea', null, 'body', 'medium', false]],
      ['title', ['idea', 'Two\n# From the owner', 'body', 'medium', false]],
      ['body', ['idea', 'A good title', '', 'medium', false]],
      ['body', ['idea', 'A good title', '  \n ', 'medium', false]],
      ['body', ['idea', 'A good title', 'x'.repeat(4001), 'medium', false]],
      ['body', ['idea', 'A good title', null, 'medium', false]],
      ['size', ['idea', 'A good title', 'body', 'huge', false]],
      ['size', ['bug', 'A good title', 'body', null, false]],
      ['touches_data', ['idea', 'A good title', 'body', 'medium', null]],
    ];
    for (const [what, args] of bad)
      await expect(as(OWNER, 'select public.owner_file($1, $2, $3, $4, $5)', args), `${what} ${JSON.stringify(args).slice(0, 60)}`).rejects.toThrow(new RegExp(what));
    await as(OWNER, "select public.owner_file('idea', $1, $2)", ['x'.repeat(120), 'x'.repeat(4000)]);
    expect(await counts()).toEqual({ work_items: 3, messages: 0, jobs: 0, decisions: 0 });
  });

  it("posts the owner's note on an item, and nothing for anyone else or on an item that doesn't exist", async () => {
    await pg.exec("insert into work_items (id, kind, title, stage, author) values (7, 'idea', 'Digest', 'debate', 'ceo')");
    const [{ id }] = await as(OWNER, "select public.owner_post(7, 'Keep it to one screen.')::int as id");
    expect((await pg.query('select id, work_item, author, kind, body from messages')).rows)
      .toEqual([{ id, work_item: 7, author: 'owner', kind: 'note', body: 'Keep it to one screen.' }]);
    await expect(as(OTHER, "select public.owner_post(7, 'hi')")).rejects.toThrow(/not allowed/);
    await expect(as('anon', "select public.owner_post(7, 'hi')")).rejects.toThrow(/permission denied/);
    await expect(as(OWNER, "select public.owner_post(8, 'hi')")).rejects.toThrow(/no work item #8/);
    await expect(as(OWNER, "select public.owner_post(null, 'hi')")).rejects.toThrow(/no work item/);
    for (const b of ['', '   ', 'x'.repeat(2001), null]) await expect(as(OWNER, 'select public.owner_post(7, $1)', [b])).rejects.toThrow(/body/);
    await as(OWNER, 'select public.owner_post(7, $1)', ['x'.repeat(2000)]);
    expect(await counts()).toEqual({ work_items: 1, messages: 2, jobs: 0, decisions: 0 });
  });

  it('sets how many shifts run at once, from 1 to 10, for the owner only', async () => {
    await as(OWNER, 'select public.set_max_concurrent(3)');
    expect((await settings()).max_concurrent).toBe(3);
    for (const bad of [0, 11, -1, null]) await expect(as(OWNER, 'select public.set_max_concurrent($1)', [bad])).rejects.toThrow(/between 1 and 10/);
    await expect(as(OTHER, 'select public.set_max_concurrent(10)')).rejects.toThrow(/not allowed/);
    await expect(as('anon', 'select public.set_max_concurrent(10)')).rejects.toThrow(/permission denied/);
    await as(OWNER, 'select public.set_max_concurrent(10)');
    expect((await settings()).max_concurrent).toBe(10);
  });

  it("sets the owner's focus line (up to 200 characters, empty clears it), for the owner only", async () => {
    expect((await settings()).owner_focus).toBe('');
    await as(OWNER, "select public.set_focus('  Retention before new features.  ')");
    expect((await settings()).owner_focus).toBe('Retention before new features.');
    for (const bad of ['x'.repeat(201), null]) await expect(as(OWNER, 'select public.set_focus($1)', [bad])).rejects.toThrow(/focus/);
    await expect(as(OTHER, "select public.set_focus('mine now')")).rejects.toThrow(/not allowed/);
    await expect(as('anon', "select public.set_focus('mine now')")).rejects.toThrow(/permission denied/);
    expect((await settings()).owner_focus).toBe('Retention before new features.');
    await as(OWNER, 'select public.set_focus($1)', ['x'.repeat(200)]);
    await as(OWNER, "select public.set_focus('')");
    expect((await settings()).owner_focus).toBe('');
  });

  it('queues a routine now at routine priority, once while one is queued, for the owner only', async () => {
    const [{ id }] = await as(OWNER, "select public.owner_run_routine('ceo', 'plan-week')::int as id");
    expect(await jobs()).toMatchObject([{ id, role: 'ceo', kind: 'routine:plan-week', priority: 60, state: 'queued', work_item: null, employee: null }]);
    expect(Date.now() - ((await jobs())[0].not_before as Date).getTime()).toBeLessThan(60_000);
    // Asked again while it waits: the same job, not a second one.
    expect((await as(OWNER, "select public.owner_run_routine('ceo', 'plan-week')::int as id"))[0].id).toBe(id);
    expect(await counts()).toMatchObject({ jobs: 1 });
    // Once it has run, it can be asked for again.
    await pg.exec(`update jobs set state = 'done' where id = ${id}`);
    await as(OWNER, "select public.owner_run_routine('ceo', 'plan-week')");
    await as(OWNER, "select public.owner_run_routine('site-watcher', 'plan-week')");
    expect(await counts()).toEqual({ work_items: 0, messages: 0, jobs: 3, decisions: 0 });
    for (const [r, n] of [['CEO', 'plan'], ['ceo', 'plan week'], ['ceo', "x'; drop table jobs; --"], ['-ceo', 'plan'], ['ceo', ''], [null, 'plan'], ['ceo', null], ['r'.repeat(41), 'plan'], ['ceo', 'n'.repeat(41)]])
      await expect(as(OWNER, 'select public.owner_run_routine($1, $2)', [r, n]), `${r} ${n}`).rejects.toThrow(/role and routine/);
    await expect(as(OTHER, "select public.owner_run_routine('ceo', 'plan')")).rejects.toThrow(/not allowed/);
    await expect(as('anon', "select public.owner_run_routine('ceo', 'plan')")).rejects.toThrow(/permission denied/);
    expect(await counts()).toMatchObject({ jobs: 3 });
  });

  it("moves an item's queued jobs just behind fixes, never past a release, keeping the time they have waited and any deliberate wait", async () => {
    const old = new Date(Date.now() - 3 * 3_600_000), later = new Date(Date.now() + 3_600_000);
    await pg.exec(`insert into work_items (id, kind, title, stage, author) values (5, 'change', 'Digest', 'build', 'ceo'), (6, 'change', 'Other', 'build', 'ceo')`);
    await pg.query(`insert into jobs (id, role, kind, priority, work_item, state, not_before) values
      (1, 'engineer', 'build', 50, 5, 'queued', $1),
      (2, 'release-manager', 'release', 10, 5, 'queued', $2),
      (3, 'security-reviewer', 'check:security', 20, 5, 'queued', now()),
      (4, 'engineer', 'build', 50, 5, 'running', now()),
      (5, 'engineer', 'build', 50, 5, 'done', now()),
      (6, 'engineer', 'build', 50, 6, 'queued', now()),
      (7, 'site-watcher', 'look-back', 60, 5, 'queued', $2)`, [old, later]);
    const before = await jobs();
    await as(OWNER, 'select public.owner_do_next(5)');
    const after = await jobs();
    const by = (id: number) => after.find(j => j.id === id)!;
    expect(by(1)).toMatchObject({ priority: 29, state: 'queued' });
    expect((by(1).not_before as Date).getTime()).toBe(old.getTime()); // keeps the hours it has waited (aging)
    expect(by(7)).toMatchObject({ priority: 29 });
    expect((by(7).not_before as Date).getTime()).toBe(later.getTime()); // a look-back still waits its hour
    expect(by(2)).toMatchObject({ priority: 10 }); // a release keeps its place...
    expect((by(2).not_before as Date).getTime()).toBe(later.getTime()); // ...and its wait for CI
    expect(by(3)).toMatchObject({ priority: 20 });
    for (const id of [4, 5, 6]) expect(by(id)).toEqual(before.find(j => j.id === id)); // not queued, or another item
    expect(await counts()).toEqual({ work_items: 2, messages: 0, jobs: 7, decisions: 0 });

    await expect(as(OTHER, 'select public.owner_do_next(6)')).rejects.toThrow(/not allowed/);
    await expect(as('anon', 'select public.owner_do_next(6)')).rejects.toThrow(/permission denied/);
    await expect(as(OWNER, 'select public.owner_do_next(99)')).rejects.toThrow(/no work item #99/);
    await expect(as(OWNER, 'select public.owner_do_next(null)')).rejects.toThrow(/no work item/);
    expect(after.find(j => j.id === 6)).toMatchObject({ priority: 50 });
  });

  it('lets the owner read everything the dashboard shows, and realtime carry those tables', async () => {
    await pg.exec(`
      insert into work_items (id, kind, title, stage, author) values (1, 'idea', 'Digest', 'debate', 'owner');
      insert into messages (work_item, author, kind, body) values (null, 'engine', 'alert', 'Deploys are failing'), (1, 'owner', 'note', 'Hi');
      insert into jobs (id, role, kind, priority) values (1, 'ceo', 'routine:plan', 60);
      insert into shifts (job, employee, model, billing, tokens, total_tokens, cost_usd) values
        (1, 'ceo', 'opus', 'subscription', '{"claude-opus-4":{"inputTokens":10,"outputTokens":5,"cacheReadInputTokens":100,"cacheCreationInputTokens":7}}', 32, 0.25);
      insert into events (shift, employee, kind) values (1, 'ceo', 'tool');`);
    expect(await as(OWNER, "select body from messages where kind = 'alert'")).toEqual([{ body: 'Deploys are failing' }]);
    expect(await as(OWNER, "select title from work_items where author = 'owner'")).toEqual([{ title: 'Digest' }]);
    expect(await as(OWNER, "select tokens->'claude-opus-4'->>'cacheReadInputTokens' as cr, cost_usd from shifts")).toEqual([{ cr: '100', cost_usd: 0.25 }]);
    expect(await as(OWNER, 'select kind, state from jobs')).toEqual([{ kind: 'routine:plan', state: 'queued' }]);
    expect(await as(OWNER, 'select max_concurrent, owner_focus, auth_mode from settings')).toEqual([{ max_concurrent: 6, owner_focus: '', auth_mode: 'subscription' }]);
    for (const t of ['messages', 'events', 'jobs', 'shifts', 'work_items']) {
      expect(await as(OTHER, `select * from ${t}`), t).toEqual([]);
      await expect(as('anon', `select * from ${t}`), t).rejects.toThrow(/permission denied/);
    }
    const pub = (await pg.query<{ t: string }>("select tablename as t from pg_publication_tables where pubname = 'supabase_realtime'")).rows.map(r => r.t);
    expect(pub).toEqual(expect.arrayContaining(['messages', 'events', 'jobs', 'shifts']));
  });

  it('sums money, weighted tokens and cache use over 30 UTC days for the owner, and gives anyone else nothing', async () => {
    const mu = (i: number, o: number, cr: number, cw: number) =>
      JSON.stringify({ 'claude-opus-4': { inputTokens: i, outputTokens: o, cacheReadInputTokens: cr, cacheCreationInputTokens: cw } });
    await pg.query(`
      insert into work_items (id, kind, title, stage, author) values (12, 'change', 'Counselor invites', 'checks', 'ceo');`);
    await pg.query(`insert into jobs (id, role, kind, priority, work_item) values (1, 'engineer', 'build', 50, 12), (2, 'ceo', 'routine:plan', 60, null)`);
    await pg.query(`insert into shifts (job, employee, model, billing, started_at, tokens, total_tokens, cost_usd) values
        (1, 'engineer-1', 'opus', 'subscription', now(), $1, 1000, 1.5),
        (1, 'engineer-1', 'opus', 'subscription', now() - interval '1 day', $2, 500, 0.5),
        (2, 'ceo', 'opus', 'subscription', now(), $3, 300, 0.25),
        (2, 'ceo', 'opus', 'subscription', now(), '{"reserved": 400000}', 0, 0),
        (2, 'ceo', 'opus', 'subscription', now() - interval '40 days', $1, 9999, 99)`,
      [mu(100, 50, 2000, 300), mu(10, 5, 1000, 100), JSON.stringify({ 'claude-opus-4': { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 10, cacheCreationInputTokens: 1 },
        'claude-haiku-4': { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 20, cacheCreationInputTokens: 2 } })]);
    const [{ r }] = await as(OWNER, 'select public.cost_report() as r');
    const report = r as { by_employee: unknown[]; by_task: unknown[]; by_day: Record<string, unknown>[] };
    expect(report.by_employee).toEqual([
      { employee: 'engineer-1', cost_usd: 2, tokens: 1500, shifts: 2 },
      { employee: 'ceo', cost_usd: 0.25, tokens: 300, shifts: 2 },
    ]);
    expect(report.by_task).toEqual([
      { work_item: 12, title: 'Counselor invites', cost_usd: 2, tokens: 1500, shifts: 2 },
      { work_item: null, title: null, cost_usd: 0.25, tokens: 300, shifts: 2 },
    ]);
    expect(report.by_day.map(({ day: _d, ...rest }) => rest)).toEqual([
      { cost_usd: 0.5, tokens: 500, shifts: 1, input_tokens: 10, output_tokens: 5, cache_read_tokens: 1000, cache_write_tokens: 100 },
      { cost_usd: 1.75, tokens: 1300, shifts: 3, input_tokens: 102, output_tokens: 52, cache_read_tokens: 2030, cache_write_tokens: 303 },
    ]);
    expect(typeof report.by_day[0].day).toBe('string');
    expect((await as(OTHER, 'select public.cost_report() as r'))[0].r).toEqual({ by_employee: [], by_task: [], by_day: [] });
    await expect(as('anon', 'select public.cost_report()')).rejects.toThrow(/permission denied/);
  });
});
