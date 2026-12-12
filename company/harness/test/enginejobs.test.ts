import { describe, it, expect, beforeEach } from 'vitest';
import { freshNotebook, fakeGitHub, ALL_ROLES } from './helpers.js';
import { isEngineJob, runEngineJob } from '../src/enginejobs.js';
import { makeRelease, Handled } from '../src/release.js';
import { Refusal } from '../src/actions.js';
import { loadChecks } from '../src/checks.js';
import { getJob } from '../src/jobs.js';
import type { Sql } from '../src/db.js';
import type { Job, WorkItem } from '../src/types.js';

let sql: Sql;
const cfgP = loadChecks();
const job = async (kind = 'release') => {
  const [{ id }] = await sql.q<{ id: number }>("insert into jobs (role, kind, priority, work_item) values ('release-manager',$1,10,1) returning id", [kind]);
  return getJob(sql, id);
};
const deps = async (release: (w: WorkItem, by: string) => Promise<string>) => ({ sql, gh: fakeGitHub(), cfg: await cfgP, roles: ALL_ROLES, release });
const queued = async () => (await sql.q<{ role: string; kind: string; note: string }>("select role, kind, note from jobs where state = 'queued' and kind <> 'release' order by id"));
const messages = async () => sql.q<{ author: string; kind: string; body: string }>('select author, kind, body from messages order by id');

beforeEach(async () => {
  sql = await freshNotebook();
  await sql.q("insert into work_items (kind, title, stage, author, owner, branch, pr) values ('idea','t','checks','ceo','engineer-1','w/1-t',7)");
});

describe('engine jobs', () => {
  it('only release jobs run without a model', () => {
    const j = (kind: string) => ({ kind } as Job);
    expect(isEngineJob(j('release'))).toBe(true);
    for (const k of ['release-review', 'revert', 'look-back', 'check:code-review', 'routine:release']) expect(isEngineJob(j(k))).toBe(false);
  });

  it('a release that goes through, or schedules its own retry, is done; the engine is the one releasing', async () => {
    const by: string[] = [];
    expect(await runEngineJob(await deps(async (_w, b) => { by.push(b); return 'Released #1 (merged1).'; }), await job())).toBe('done');
    expect(await runEngineJob(await deps(async () => 'CI has not finished yet. A retry is queued for 10 minutes from now. End your shift.'), await job())).toBe('done');
    expect(by).toEqual(['engine']);
    expect(await queued()).toEqual([]);
  });

  it('a refusal the release already dealt with (a bounce, a pause, a dependency) needs nobody', async () => {
    expect(await runEngineJob(await deps(async () => { throw new Handled('Sent back to its builder.'); }), await job())).toBe('done');
    expect(await queued()).toEqual([]);
    expect(await messages()).toEqual([]);
  });

  it('any other refusal or failure is posted on the item and handed to the release manager', async () => {
    expect(await runEngineJob(await deps(async () => { throw new Refusal('PR #7 is closed.'); }), await job())).toBe('handoff');
    expect(await runEngineJob(await deps(async () => { throw new Error('GitHub said 502'); }), await job())).toBe('handoff');
    const m = await messages();
    expect(m.map(x => x.author)).toEqual(['engine', 'engine']);
    expect(m[0].body).toMatch(/PR #7 is closed\./);
    expect(m[1].body).toMatch(/GitHub said 502/);
    const q = await queued();
    expect(q.map(j => `${j.role}:${j.kind}`)).toEqual(['release-manager:release-review']);
    expect(q[0].note).toMatch(/PR #7 is closed/);
  });

  it('with the real release tool: checks not passed is a hand-off; a release with everything passed is done', async () => {
    const release = makeRelease({ sql, gh: fakeGitHub(), cfg: await cfgP, liveUrl: 'https://quad.example', applyMigrations: async () => {},
      vetSandbox: async () => null, deployTimeoutMs: 10, fetchFn: (async () => new Response('<div id="root"></div>', { status: 200 })) as typeof fetch });
    const d = { sql, gh: fakeGitHub(), cfg: await cfgP, roles: ALL_ROLES, release: (w: WorkItem, by: string) => release(w, by) };
    expect(await runEngineJob(d, await job())).toBe('handoff');
    await sql.q("update jobs set state = 'done'");
    for (const c of ['code-review', 'tests'])
      await sql.q("insert into reviews (work_item, check_name, reviewer, verdict, commit_sha) values (1,$1,'x','pass','sha1')", [c]);
    expect(await runEngineJob(d, await job())).toBe('done');
    expect((await sql.q<{ stage: string }>('select stage from work_items'))[0].stage).toBe('released');
    expect((await messages()).at(-1)).toMatchObject({ author: 'engine', kind: 'summary' });
  });
});
