import { describe, it, expect, beforeEach } from 'vitest';
import { freshNotebook } from './helpers.js';
import { watch, watchVerdict, WATCH_MS } from '../src/watchdog.js';
import type { Sql } from '../src/db.js';

const T0 = new Date('2026-12-17T04:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);
const REL = { sha: 'a'.repeat(40), item: 7, at: T0.toISOString() };
const calm = { paused: false, at: null };

describe('watchVerdict', () => {
  it('reverts after six failed dispatch runs in a row within two days of an engine release', () => {
    expect(watchVerdict(REL, {}, false, calm, at(60_000))).toEqual({ fails: 1, revert: null });
    expect(watchVerdict(REL, { fails: 4 }, false, calm, at(60_000))).toEqual({ fails: 5, revert: null });
    expect(watchVerdict(REL, { fails: 5 }, false, calm, at(60_000)).revert).toMatch(/failed 6 runs/);
  });

  it('a good run resets the count', () => {
    expect(watchVerdict(REL, { fails: 2 }, true, calm, at(60_000))).toEqual({ fails: 0, revert: null });
  });

  it('reverts when the breaker paused the company after the release, not before it', () => {
    const trip = { paused: true, at: at(3600_000).toISOString(), reason: 'a shift crashed', codeFailures: true };
    expect(watchVerdict(REL, {}, true, trip, at(7200_000)).revert).toMatch(/breaker/);
    expect(watchVerdict(REL, {}, true, { ...trip, at: at(-60_000).toISOString() }, at(7200_000)).revert).toBeNull();
    expect(watchVerdict(REL, {}, true, { ...trip, paused: false }, at(7200_000)).revert).toBeNull();
    // The owner's pause (no reason), or one for a token or an outage, is not the engine's fault.
    expect(watchVerdict(REL, {}, true, { ...trip, reason: null }, at(7200_000)).revert).toBeNull();
    expect(watchVerdict(REL, {}, true, { ...trip, codeFailures: false }, at(7200_000)).revert).toBeNull();
  });

  it('stops watching after two days, after a revert, and without a release', () => {
    expect(watchVerdict(REL, { fails: 2 }, false, calm, at(WATCH_MS + 1))).toEqual({ fails: 0, revert: null });
    expect(watchVerdict(REL, { fails: 2, reverted: REL.sha }, false, calm, at(60_000))).toEqual({ fails: 0, revert: null });
    expect(watchVerdict(null, { fails: 2 }, false, calm, at(60_000))).toEqual({ fails: 0, revert: null });
  });
});

describe('watch', () => {
  let sql: Sql;
  let reverted: [string, string][];
  const deps = (now = at(60_000)) => ({ sql, now, revert: async (sha: string, why: string) => { reverted.push([sha, why]); } });

  beforeEach(async () => {
    sql = await freshNotebook();
    reverted = [];
    await sql.q("insert into work_items (id, kind, title, stage, author, owner, branch, pr, merged_sha, engine) values (7,'bug','Engine bug','released','product-manager','mechanic','w/7-x',40,$1,true)", [REL.sha]);
    await sql.q("update settings set chores = chores || jsonb_build_object('engine_release', $1::jsonb) where id = 1", [JSON.stringify(REL)]);
  });

  it('counts failed runs, then reverts, sends the item back to the mechanic and stops watching it', async () => {
    for (let n = 1; n <= 5; n++) expect(await watch(deps(), false)).toMatch(new RegExp(`${n} failed run`));
    expect(reverted).toEqual([]);
    expect(await watch(deps(), false)).toMatch(/reverted aaaaaaa \(#7\)/);
    expect(reverted).toEqual([[REL.sha, expect.stringMatching(/watchdog: the dispatcher failed 6 runs/)]]);
    const [w] = await sql.q<{ stage: string; owner: string | null; pr: number | null }>('select stage, owner, pr from work_items where id = 7');
    expect(w).toEqual({ stage: 'build', owner: null, pr: null });
    expect(await sql.q("select role, kind, work_item from jobs where state = 'queued'")).toEqual([{ role: 'mechanic', kind: 'build', work_item: 7 }]);
    expect((await sql.q<{ body: string }>("select body from messages where kind = 'alert'"))[0].body).toMatch(/watchdog reverted #7/);
    // Already reverted: nothing more, however many runs fail.
    expect(await watch(deps(), false)).toMatch(/0 failed run/);
    expect(reverted).toHaveLength(1);
  });

  const crashed = async (outcome = 'error') => {
    for (let n = 0; n < 3; n++) await sql.q("insert into jobs (role, kind, priority) values ('engineer','build',50)");
    const ids = await sql.q<{ id: number }>('select id from jobs order by id');
    for (const { id } of ids) await sql.q("insert into shifts (job, employee, model, billing, started_at, ended_at, outcome) values ($1, 'engineer-1', 'opus', 'plan', $2, $2, $3)", [id, at(20_000).toISOString(), outcome]);
  };

  it('undoes a breaker pause caused by the release', async () => {
    await crashed();
    await sql.q("update settings set paused = true, paused_reason = 'a shift crashed', chores = chores || jsonb_build_object('breaker', $1::text) where id = 1", [at(30_000).toISOString()]);
    expect(await watch(deps(), true)).toMatch(/breaker/);
    const [s] = await sql.q<{ paused: boolean }>('select paused from settings where id = 1');
    expect(s.paused).toBe(false);
  });

  it('a breaker pause over an expired token reverts nothing and stays', async () => {
    await crashed('auth');
    await sql.q("update settings set paused = true, paused_reason = 'renew CLAUDE_CODE_OAUTH_TOKEN', chores = chores || jsonb_build_object('breaker', $1::text) where id = 1", [at(30_000).toISOString()]);
    expect(await watch(deps(), true)).toMatch(/watching/);
    expect(reverted).toEqual([]);
    const [s] = await sql.q<{ paused: boolean }>('select paused from settings where id = 1');
    expect(s.paused).toBe(true);
  });

  it('leaves an owner pause alone when it is not the breaker after a release', async () => {
    await sql.q("update settings set paused = true, paused_reason = 'owner' where id = 1");
    expect(await watch(deps(), true)).toMatch(/watching/);
    const [s] = await sql.q<{ paused: boolean }>('select paused from settings where id = 1');
    expect(s.paused).toBe(true);
  });

  it('a failed revert leaves the count, so the next run tries again', async () => {
    await sql.q(`update settings set chores = chores || jsonb_build_object('watch', '{"fails":5}'::jsonb) where id = 1`);
    await expect(watch({ ...deps(), revert: async () => { throw new Error('push refused'); } }, false)).rejects.toThrow(/push refused/);
    expect(await watch(deps(), false)).toMatch(/reverted/);
  });
});
