import { describe, it, expect, beforeEach } from 'vitest';
import { freshNotebook, fakeGitHub, ALL_ROLES, role } from './helpers.js';
import { dispatch, lastDue } from '../src/dispatch.js';
import type { Sql } from '../src/db.js';
import type { Role } from '../src/roles.js';
import { loadChecks } from '../src/checks.js';

let sql: Sql;
let gh: ReturnType<typeof fakeGitHub>;
const now = new Date('2027-01-06T12:00:00Z'); // a Wednesday
const roles = new Map<string, Role>([...ALL_ROLES].map(([k, v]) => [k, { ...v, routines: [] }]));
const run = (r = roles) => dispatch({ sql, gh, roles: r, now: () => now });
const add = (role: string, kind: string, priority: number, extra = '') =>
  sql.q(`insert into jobs (role, kind, priority, not_before${extra ? ', ' + extra.split('=')[0] : ''}) values ($1,$2,$3,'2027-01-01'${extra ? `, '${extra.split('=')[1]}'` : ''})`, [role, kind, priority]);

beforeEach(async () => { sql = await freshNotebook(); gh = fakeGitHub(); });

describe('lastDue', () => {
  it('finds the most recent due time', () => {
    expect(lastDue('daily 13:00', now).toISOString()).toBe('2027-01-05T13:00:00.000Z');
    expect(lastDue('daily 09:30', now).toISOString()).toBe('2027-01-06T09:30:00.000Z');
    expect(lastDue('weekly mon 09:00', now).toISOString()).toBe('2027-01-04T09:00:00.000Z');
    expect(lastDue('weekly wed 13:00', now).toISOString()).toBe('2026-12-30T13:00:00.000Z');
    expect(lastDue('monthly 1 09:00', now).toISOString()).toBe('2027-01-01T09:00:00.000Z');
    expect(lastDue('monthly 10 09:00', now).toISOString()).toBe('2026-12-10T09:00:00.000Z');
  });
});

describe('dispatch', () => {
  it('starts the highest-priority jobs, one per employee', async () => {
    await add('engineer', 'build', 50); await add('engineer', 'build', 50); await add('engineer', 'build', 50);
    await add('release-manager', 'release', 10);
    const r = await run();
    expect(r.started).toEqual([4, 1, 2]);
    expect(gh.calls.filter(c => c === 'dispatch shift.yml')).toHaveLength(3);
    const running = await sql.q<{ id: number; employee: string }>("select id, employee from jobs where state = 'running' order by id");
    expect(running).toEqual([{ id: 1, employee: 'engineer-1' }, { id: 2, employee: 'engineer-2' }, { id: 4, employee: 'release-manager' }]);
  });

  it('respects the concurrency limit, the pause, and fable\'s daily share', async () => {
    await sql.q('update settings set max_concurrent = 1');
    await add('qa-tester', 'check:tests', 20); await add('code-reviewer', 'check:code-review', 20);
    expect((await run()).started).toEqual([1]);
    await sql.q("update settings set paused = true, max_concurrent = 6");
    expect((await run()).started).toEqual([]);
    await sql.q("update settings set paused = false, fable_daily_tokens = 0");
    await add('security-reviewer', 'check:security', 20);
    expect((await run()).started).toEqual([2]);
  });

  it('ages waiting jobs so a stream of checks cannot starve routines', async () => {
    await sql.q('update settings set max_concurrent = 1');
    const at = (h: number) => new Date(now.getTime() - h * 3_600_000);
    await sql.q("insert into jobs (role, kind, priority, not_before) values ('qa-tester','check:tests',20,$1)", [at(0)]);
    await sql.q("insert into jobs (role, kind, priority, not_before) values ('ceo','routine:decide-pitches',60,$1)", [at(1)]);
    expect((await run()).started).toEqual([1]); // an hour of waiting is not yet enough to pass a check
    await sql.q("update jobs set state = 'done' where id = 1");
    await sql.q("insert into jobs (role, kind, priority, not_before) values ('qa-tester','check:tests',20,$1)", [at(0)]);
    await sql.q("update jobs set not_before = $1 where id = 2", [at(5)]);
    expect((await run()).started).toEqual([2]); // five hours waiting: ahead of a fresh check
  });

  it('calls the CEO as soon as a debate has finished, once per change in the thread', async () => {
    await sql.q("insert into work_items (kind, title, body, stage, author) values ('idea','Privacy notice','b','debate','counsel')");
    await sql.q("insert into messages (work_item, author, kind, body) values (1,'architect','argument','feasible')");
    await sql.q("insert into jobs (role, kind, priority, work_item, state) values ('product-manager','debate',40,1,'queued')");
    await run();
    const ceo = () => sql.q<{ note: string }>("select note from jobs where role = 'ceo' and kind = 'routine:decide-pitches'");
    expect(await ceo()).toEqual([]); // the product manager has yet to argue
    await sql.q("update jobs set state = 'done' where role = 'product-manager'");
    await sql.q("update jobs set state = 'done' where role = 'ceo'");
    await run();
    expect((await ceo()).map(j => j.note)).toEqual(['The debate on #1 has finished. Decide it now.']);
    await sql.q("update jobs set state = 'done' where role = 'ceo'");
    await run();
    expect(await ceo()).toHaveLength(1); // left open by the CEO: not sent again until someone posts
  });

  it('keeps bound jobs for their employee and waits while that employee is busy', async () => {
    await add('engineer', 'fix', 30, 'employee=engineer-2');
    await sql.q("insert into jobs (role, kind, priority, state, employee, started_at) values ('engineer','build',50,'running','engineer-2', $1)", [now]);
    await sql.q("insert into shifts (job, employee, model, billing, started_at, heartbeat_at) values (2,'engineer-2','opus','subscription', $1, $1)", [now]);
    expect((await run()).started).toEqual([]);
  });

  it('reaps shifts with no heartbeat for 20 minutes', async () => {
    await sql.q("insert into jobs (role, kind, priority, state, employee, started_at) values ('engineer','fix',30,'running','engineer-1', $1)", [new Date('2027-01-06T11:00:00Z')]);
    await sql.q("insert into shifts (job, employee, model, billing, started_at, heartbeat_at) values (1,'engineer-1','opus','subscription', $1, $1)", [new Date('2027-01-06T11:30:00Z')]);
    const r = await run();
    expect(r.reaped).toEqual([1]);
    const [s] = await sql.q<{ outcome: string }>('select outcome from shifts');
    expect(s.outcome).toBe('lost');
    expect(r.started).toEqual([1]);
  });

  it('queues routines once per due time', async () => {
    const withRoutine = new Map(roles);
    withRoutine.set('ceo', role('ceo', { routines: [{ name: 'daily-decisions', every: 'daily 13:00' }] }));
    await sql.q('update settings set paused = true');
    await run(withRoutine); await run(withRoutine);
    const jobs = await sql.q<{ kind: string }>('select kind from jobs');
    expect(jobs).toEqual([{ kind: 'routine:daily-decisions' }]);
  });

  it('posts one alert per broken role file', async () => {
    const errs = [{ file: 'ceo.md', error: 'ceo.md: bad cadence' }];
    await dispatch({ sql, gh, roles, roleErrors: errs, now: () => now });
    await dispatch({ sql, gh, roles, roleErrors: errs, now: () => now });
    expect(await sql.q("select 1 from messages where kind = 'alert'")).toHaveLength(1);
  });

  it('puts a job back and stops when gh.dispatch fails', async () => {
    gh = fakeGitHub({ dispatch: async () => { throw new Error('github down'); } });
    await add('engineer', 'build', 50); await add('engineer', 'build', 50);
    const r = await run();
    expect(r.started).toEqual([]);
    const jobs = await sql.q<{ state: string; employee: string | null; started_at: Date | null }>('select state, employee, started_at from jobs order by id');
    expect(jobs).toEqual([{ state: 'queued', employee: null, started_at: null }, { state: 'queued', employee: null, started_at: null }]);
    expect(await sql.q("select 1 from employees where state <> 'off'")).toHaveLength(0);
    expect(await sql.q('select 1 from employees')).toHaveLength(1); // stopped after the first failure
  });

  it('does not start a job whose not_before is in the future', async () => {
    await sql.q("insert into jobs (role, kind, priority, not_before) values ('engineer','build',50,'2027-01-07')");
    expect((await run()).started).toEqual([]);
  });

  it('holds the per-role max_concurrent', async () => {
    const capped = new Map(roles); capped.set('engineer', role('engineer', { headcount: 2, max_concurrent: 1 }));
    await add('engineer', 'build', 50); await add('engineer', 'build', 50);
    expect((await run(capped)).started).toEqual([1]);
  });

  it('starts nothing while another dispatcher holds the lease', async () => {
    await add('engineer', 'build', 50);
    await sql.q('update settings set last_dispatch_at = $1', [new Date(now.getTime() - 60_000)]);
    expect((await run()).started).toEqual([]);
    await sql.q('update settings set last_dispatch_at = $1', [new Date(now.getTime() - 10 * 60_000)]); // expired
    expect((await run()).started).toEqual([1]);
  });

  it('skips a job someone else claimed after the select', async () => {
    await add('engineer', 'build', 50);
    const racing: Sql = { ...sql, q: async (t: string, p?: unknown[]) => {
      const rows = await sql.q(t, p);
      if (t.startsWith("select * from jobs where state = 'queued'")) await sql.q("update jobs set state = 'running', employee = 'engineer-2', started_at = $1", [now]);
      return rows as never;
    } };
    const r = await dispatch({ sql: racing, gh, roles, now: () => now });
    expect(r.started).toEqual([]);
    expect(gh.calls.filter(c => c.startsWith('dispatch'))).toEqual([]);
    expect(await sql.q('select 1 from employees')).toHaveLength(0);
  });

  it('does not requeue a done job', async () => {
    await sql.q("insert into jobs (role, kind, priority, state, employee, started_at) values ('engineer','fix',30,'done','engineer-1', $1)", [new Date('2027-01-06T10:00:00Z')]);
    const r = await run();
    expect(r.reaped).toEqual([]);
    expect((await sql.q<{ state: string }>('select state from jobs'))[0].state).toBe('done');
  });

  it('does not reap a fresh claim because of an older attempt\'s shift', async () => {
    await sql.q("insert into jobs (role, kind, priority, state, employee, started_at) values ('engineer','fix',30,'running','engineer-1', $1)", [new Date('2027-01-06T11:58:00Z')]);
    await sql.q("insert into shifts (job, employee, model, billing, started_at, heartbeat_at, ended_at, outcome) values (1,'engineer-1','opus','subscription',$1,$1,$1,'lost')", [new Date('2027-01-06T10:00:00Z')]);
    const r = await run();
    expect(r.reaped).toEqual([]);
    expect((await sql.q<{ state: string }>('select state from jobs'))[0].state).toBe('running');
  });

  it('C1: keeps headroom, starting a shift only while max utilization + running × estimate is under the cap', async () => {
    await sql.q("insert into usage (window_type, status, utilization, resets_at) values ('five_hour','allowed',0.42,'2027-01-06T15:00:00Z')");
    for (let i = 0; i < 4; i++) await add('qa-tester', 'check:tests', 20);
    await add('code-reviewer', 'check:code-review', 20); await add('copywriter', 'check:words', 20);
    const r = await run();
    expect(r.started).toEqual([1, 5]); // 0.42 + 0 and 0.42 + 0.05 are under 0.5; 0.42 + 0.10 is not
    expect(r.gate).toMatch(/no headroom/);
    await sql.q('update settings set shift_util_estimate = 0.01');
    expect((await run()).started).toEqual([6]); // the learned estimate is smaller: room for more (one qa-tester is busy)
  });

  it('M5: shifts started in one run reserve against the daily and Fable caps for the next pick', async () => {
    await sql.q('update settings set daily_token_budget = 150000'); // each test role reserves 50k
    await add('qa-tester', 'check:tests', 20); await add('code-reviewer', 'check:code-review', 20);
    await add('copywriter', 'check:words', 20); await add('counsel', 'check:legal', 20);
    expect((await run()).started).toEqual([1, 2, 3]);
    await sql.q("update settings set daily_token_budget = 10000000, fable_daily_tokens = 60000");
    await sql.q("update jobs set state = 'done'");
    await add('security-reviewer', 'check:security', 20); await add('architect', 'tech-plan', 20);
    expect((await run()).started).toEqual([5]); // the first fable shift's reservation leaves no room for the second
  });

  it('I3: gives a job with no shift row yet 45 minutes before reaping it (runner queued or still in setup)', async () => {
    await sql.q("insert into jobs (role, kind, priority, state, employee, started_at) values ('engineer','fix',30,'running','engineer-1', $1)", [new Date('2027-01-06T11:25:00Z')]);
    expect((await run()).reaped).toEqual([]); // 35 minutes
    await sql.q("update jobs set started_at = '2027-01-06T11:10:00Z'");
    expect((await run()).reaped).toEqual([1]); // 50 minutes
  });

  describe('I3 breaker', () => {
    const ended = async (job: number, outcome: string, summary = '') => {
      await sql.q("insert into jobs (id, role, kind, priority, state) values ($1,'engineer','build',50,'done') on conflict (id) do nothing", [job]);
      await sql.q("insert into shifts (job, employee, model, billing, ended_at, outcome, summary) values ($1,'engineer-1','opus','subscription', now(), $2, $3)", [job, outcome, summary]);
    };
    const settings = async () => (await sql.q<{ paused: boolean; paused_reason: string | null }>('select paused, paused_reason from settings'))[0];

    it('pauses the company with one alert when shifts across several jobs keep failing, naming the likely cause', async () => {
      for (let i = 0; i < 6; i++) await ended(100 + (i % 3), 'infra', 'API error: model_not_found');
      await run(); await run();
      expect(await settings()).toEqual({ paused: true, paused_reason: expect.stringMatching(/model was not found/) });
      const alerts = await sql.q<{ body: string }>("select body from messages where kind = 'alert'");
      expect(alerts).toHaveLength(1);
      expect(alerts[0].body).toMatch(/paused itself.*update the engine/);
    });

    it('does not trip again on the same shifts once the owner unpauses, nor for one job failing alone', async () => {
      for (let i = 0; i < 6; i++) await ended(100 + (i % 3), 'error', 'something broke');
      await run();
      expect((await settings()).paused).toBe(true);
      await sql.q('update settings set paused = false, paused_reason = null');
      await run();
      expect((await settings()).paused).toBe(false);
      for (let i = 0; i < 6; i++) await ended(200, 'error');
      await run();
      expect((await settings()).paused).toBe(false);
    });

    it('only alerts, without pausing, for a passing outage (infra failures before the shifts started)', async () => {
      for (let i = 0; i < 6; i++) await ended(100 + (i % 3), 'infra', 'setup error: GitHub 503');
      await run();
      expect((await settings()).paused).toBe(false);
      expect((await sql.q<{ body: string }>("select body from messages where kind = 'alert'"))[0].body).toMatch(/failed before they could start/);
    });

    it('is not tripped while a done shift is among the last six', async () => {
      for (let i = 0; i < 5; i++) await ended(100 + (i % 3), 'auth');
      await ended(103, 'done');
      await run();
      expect((await settings()).paused).toBe(false);
    });
  });

  it('M6: fails queued jobs whose role or bound employee is gone, with one alert, and keeps jobs of a broken role file', async () => {
    await add('ghost', 'build', 50); await add('engineer', 'fix', 30, 'employee=engineer-9'); await add('ceo', 'decide', 40);
    await add('engineer', 'build', 50);
    const noCeo = new Map(roles); noCeo.delete('ceo'); // ceo.md is there but invalid this run
    const r = await dispatch({ sql, gh, roles: noCeo, roleErrors: [{ file: 'ceo.md', error: 'bad' }], now: () => now });
    const jobs = await sql.q<{ id: number; state: string }>('select id, state from jobs order by id');
    expect(jobs.slice(0, 3)).toEqual([{ id: 1, state: 'failed' }, { id: 2, state: 'failed' }, { id: 3, state: 'queued' }]);
    expect(r.started).toContain(4);
    expect(await sql.q("select 1 from messages where kind = 'alert' and body like 'Failed 2 queued job(s)%'")).toHaveLength(1);
  });

  it('I5: re-enables the scheduled workflows once a day, and warns when main has been quiet for 45 days', async () => {
    gh = fakeGitHub({ lastMainCommit: async () => new Date('2026-11-01T00:00:00Z') });
    await run(); await run();
    expect(gh.calls.filter(c => c.startsWith('enable '))).toEqual(['enable dispatch.yml', 'enable nightly.yml', 'enable shift.yml']);
    expect(await sql.q("select 1 from messages where kind = 'alert' and body like 'main has had no commit since 2026-11-01%'")).toHaveLength(1);
    await dispatch({ sql, gh, roles, now: () => new Date(now.getTime() + 86_400_000 + 1000) });
    expect(gh.calls.filter(c => c.startsWith('enable '))).toHaveLength(6);
  });

  it('I6: warns when the notebook nears the free tier limit', async () => {
    await sql.q('update settings set db_bytes = $1', [400 * 1024 * 1024]);
    await run();
    expect(await sql.q("select 1 from messages where kind = 'alert' and body like 'The notebook is 400 MB%'")).toHaveLength(1);
  });

  describe('I4 sweep', () => {
    const sweepRun = async (at = now, g = gh) => dispatch({ sql, gh: g, roles, cfg: await loadChecks(), now: () => at });
    const queued = async () => (await sql.q<{ s: string }>("select role || ':' || kind || coalesce('@' || employee, '') || '#' || work_item as s from jobs where state = 'queued' order by id")).map(r => r.s);
    const item = (stage: string, extra = '', vals = '') =>
      sql.q(`insert into work_items (kind, title, stage, author, updated_at${extra}) values ('idea','t',$1,'ceo','2027-01-04T00:00:00Z'${vals})`, [stage]);

    it('re-evaluates items in checks with no open job: owed checks get jobs, and a fully passed item gets its release', async () => {
      await sql.q('update settings set max_concurrent = 0'); // keep everything queued to read it
      await item('checks', ', owner, branch, pr', ", 'engineer-1', 'w/1-t', 7");
      await item('checks', ', owner, branch, pr', ", 'engineer-2', 'w/2-t', 8");
      for (const c of ['code-review', 'tests']) await sql.q("insert into reviews (work_item, check_name, reviewer, verdict, commit_sha) values (2,$1,'x','pass','sha1')", [c]);
      await sweepRun();
      expect(await queued()).toEqual(['code-reviewer:check:code-review#1', 'qa-tester:check:tests#1', 'release-manager:release#2']);
      await sql.q("delete from jobs");
      await sweepRun(new Date(now.getTime() + 30 * 60_000)); // hourly, not every run
      expect(await queued()).toEqual([]);
    });

    it('restarts build, plan and design left a day with nothing queued, and leaves fresher work alone', async () => {
      await sql.q('update settings set max_concurrent = 0');
      await item('build', ', owner', ", 'engineer-1'"); await item('build'); await item('plan', ', plan, size', ", 'p', 'large'");
      await item('design'); await item('plan');
      await sql.q("update work_items set updated_at = $1 where id = 5", [now]);
      await sweepRun();
      expect(await queued()).toEqual(['engineer:fix@engineer-1#1', 'engineer:build#2', 'architect:tech-plan#3', 'product-designer:design#4']);
    });

    it('alerts about a broken item once a week, and about a closed PR waiting in checks', async () => {
      await item('broken', ', applied_sha', ", 'sha1'");
      await item('checks', ', pr', ', 9');
      const closed = fakeGitHub({ prInfo: async () => ({ headSha: 'sha1', state: 'closed', files: [] }) });
      await sweepRun(now, closed);
      await sweepRun(new Date(now.getTime() + 2 * 3_600_000), closed);
      const a = (await sql.q<{ body: string }>("select body from messages where kind = 'alert' order by id")).map(m => m.body);
      expect(a).toEqual([expect.stringMatching(/^#1 "t" is broken: its migrations are applied to production but its PR is not merged/),
        expect.stringMatching(/^#2 waits in checks, but PR #9 was closed/)]);
    });
  });

  it('fails a job after two lost shifts and alerts once', async () => {
    await sql.q("insert into jobs (role, kind, priority, state, employee, started_at, attempts) values ('engineer','fix',30,'running','engineer-1', $1, 2)", [new Date('2027-01-06T10:00:00Z')]);
    await sql.q("insert into shifts (job, employee, model, billing, started_at, heartbeat_at, ended_at, outcome) values (1,'engineer-1','opus','subscription',$1,$1,$1,'lost')", [new Date('2027-01-06T09:00:00Z')]);
    await sql.q("insert into shifts (job, employee, model, billing, started_at, heartbeat_at) values (1,'engineer-1','opus','subscription',$1,$1)", [new Date('2027-01-06T10:00:00Z')]);
    const r = await run(); await run();
    expect(r.reaped).toEqual([1]);
    expect(r.started).toEqual([]);
    expect((await sql.q<{ state: string }>('select state from jobs'))[0].state).toBe('failed');
    expect(await sql.q("select 1 from messages where kind = 'alert'")).toHaveLength(1);
  });
});
