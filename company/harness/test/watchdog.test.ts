import { describe, it, expect, beforeEach } from 'vitest';
import { freshNotebook } from './helpers.js';
import { watch, watchVerdict, WATCH_MS } from '../src/watchdog.js';
import type { Sql } from '../src/db.js';

const T0 = new Date('2026-12-17T04:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);
const REL = { sha: 'a'.repeat(40), item: 7, at: T0.toISOString() };
const calm = { paused: false, at: null };

describe('watchVerdict', () => {
  it('reverts after three failed dispatch runs in a row within two days of an engine release', () => {
    expect(watchVerdict(REL, {}, false, calm, at(60_000))).toEqual({ fails: 1, revert: null });
    expect(watchVerdict(REL, { fails: 1 }, false, calm, at(60_000))).toEqual({ fails: 2, revert: null });
    expect(watchVerdict(REL, { fails: 2 }, false, calm, at(60_000)).revert).toMatch(/failed 3 runs/);
  });

  it('a good run resets the count', () => {
    expect(watchVerdict(REL, { fails: 2 }, true, calm, at(60_000))).toEqual({ fails: 0, revert: null });
  });

  it('reverts when the breaker paused the company after the release, not before it', () => {
    expect(watchVerdict(REL, {}, true, { paused: true, at: at(3600_000).toISOString() }, at(7200_000)).revert).toMatch(/breaker/);
    expect(watchVerdict(REL, {}, true, { paused: true, at: at(-60_000).toISOString() }, at(7200_000)).revert).toBeNull();
    expect(watchVerdict(REL, {}, true, { paused: false, at: at(3600_000).toISOString() }, at(7200_000)).revert).toBeNull();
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
    expect(await watch(deps(), false)).toMatch(/1 failed run/);
    expect(await watch(deps(), false)).toMatch(/2 failed run/);
    expect(reverted).toEqual([]);
    expect(await watch(deps(), false)).toMatch(/reverted aaaaaaa \(#7\)/);
    expect(reverted).toEqual([[REL.sha, expect.stringMatching(/watchdog: the dispatcher failed 3 runs/)]]);
    const [w] = await sql.q<{ stage: string; owner: string | null; pr: number | null }>('select stage, owner, pr from work_items where id = 7');
    expect(w).toEqual({ stage: 'build', owner: null, pr: null });
    expect(await sql.q("select role, kind, work_item from jobs where state = 'queued'")).toEqual([{ role: 'mechanic', kind: 'build', work_item: 7 }]);
    expect((await sql.q<{ body: string }>("select body from messages where kind = 'alert'"))[0].body).toMatch(/watchdog reverted #7/);
    // Already reverted: nothing more, however many runs fail.
    expect(await watch(deps(), false)).toMatch(/0 failed run/);
    expect(reverted).toHaveLength(1);
  });

  it('undoes a breaker pause caused by the release', async () => {
    await sql.q("update settings set paused = true, paused_reason = 'breaker', chores = chores || jsonb_build_object('breaker', $1::text) where id = 1", [at(30_000).toISOString()]);
    expect(await watch(deps(), true)).toMatch(/breaker/);
    const [s] = await sql.q<{ paused: boolean }>('select paused from settings where id = 1');
    expect(s.paused).toBe(false);
  });

  it('leaves an owner pause alone when it is not the breaker after a release', async () => {
    await sql.q("update settings set paused = true, paused_reason = 'owner' where id = 1");
    expect(await watch(deps(), true)).toMatch(/watching/);
    const [s] = await sql.q<{ paused: boolean }>('select paused from settings where id = 1');
    expect(s.paused).toBe(true);
  });

  it('a failed revert leaves the count, so the next run tries again', async () => {
    await sql.q(`update settings set chores = chores || jsonb_build_object('watch', '{"fails":2}'::jsonb) where id = 1`);
    await expect(watch({ ...deps(), revert: async () => { throw new Error('push refused'); } }, false)).rejects.toThrow(/push refused/);
    expect(await watch(deps(), false)).toMatch(/reverted/);
  });
});
