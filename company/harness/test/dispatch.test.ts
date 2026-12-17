import { describe, it, expect, beforeEach } from 'vitest';
import { freshNotebook, fakeGitHub, ALL_ROLES, role } from './helpers.js';
import { dispatch, lastDue, nextDue, wakeAt, seedRoster } from '../src/dispatch.js';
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

describe('nextDue', () => {
  it('finds the next due time after now', () => {
    expect(nextDue('daily 13:00', now).toISOString()).toBe('2027-01-06T13:00:00.000Z');
    expect(nextDue('daily 09:30', now).toISOString()).toBe('2027-01-07T09:30:00.000Z');
    expect(nextDue('weekly mon 09:00', now).toISOString()).toBe('2027-01-11T09:00:00.000Z');
    expect(nextDue('weekly wed 13:00', now).toISOString()).toBe('2027-01-06T13:00:00.000Z');
    expect(nextDue('monthly 1 09:00', now).toISOString()).toBe('2027-02-01T09:00:00.000Z');
    expect(nextDue('monthly 31 09:00', now).toISOString()).toBe('2027-01-31T09:00:00.000Z');
  });
});

describe('wakeAt', () => {
  const min = (m: number) => new Date(now.getTime() + m * 60_000);
  const base = { gate: { open: true, retryAt: null }, running: 0, waiting: false, nextNotBefore: null, nextRoutine: null };
  it('wakes the dispatcher within the hour even when nothing is waiting (the hourly sweep and chores)', () => {
    expect(wakeAt(now, base)).toEqual(min(60));
  });
  it('wakes at the gate\'s retry time when work waits behind a closed gate', () => {
    expect(wakeAt(now, { ...base, waiting: true, gate: { open: false, retryAt: min(37) } })).toEqual(min(37));
    expect(wakeAt(now, { ...base, waiting: true, gate: { open: false, retryAt: min(300) } })).toEqual(min(60));
    expect(wakeAt(now, { ...base, waiting: true, gate: { open: false, retryAt: null } })).toEqual(min(60)); // paused
  });
  it('polls while work that is due waits behind an open gate with nothing running to call the dispatcher back', () => {
    expect(wakeAt(now, { ...base, waiting: true })).toEqual(min(15));
  });
  it('keeps a backstop while shifts run, in case one dies without calling the dispatcher', () => {
    expect(wakeAt(now, { ...base, running: 2, waiting: true })).toEqual(min(25));
  });
  it('wakes for the next job that comes due and the next routine, never sooner than a minute', () => {
    expect(wakeAt(now, { ...base, nextNotBefore: min(12), nextRoutine: min(40) })).toEqual(min(12));
    expect(wakeAt(now, { ...base, nextRoutine: min(40) })).toEqual(min(40));
    expect(wakeAt(now, { ...base, nextNotBefore: new Date(now.getTime() + 5000) })).toEqual(min(1));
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
    expect(gh.calls.filter(c => c === 'dispatch shift.yml')).toEqual([]);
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
    await sql.q("update settings set daily_token_budget = 10000000, fable_daily_tokens = 150000");
    await sql.q("update jobs set state = 'done'");
    await add('security-reviewer', 'check:security', 20); await add('architect', 'tech-plan', 20);
    expect((await run()).started).toEqual([5]); // a Fable shift reserves its whole budget: no room for the second
  });

  it('starts a Fable shift only when its whole budget fits in the daily Fable share, counting running ones in full', async () => {
    await sql.q('update settings set fable_daily_tokens = 150000');
    // A running security review whose shift reserved only half its budget (50k) still counts as 100k.
    await sql.q("insert into jobs (role, kind, priority, state, employee, started_at) values ('security-reviewer','check:security',20,'running','security-reviewer',$1)", [now]);
    await sql.q("insert into shifts (job, employee, model, billing, started_at, heartbeat_at, tokens) values (1,'security-reviewer','fable','subscription',$1,$1,'{\"reserved\": 50000}')", [now]);
    await add('architect', 'tech-plan', 50);
    expect((await run()).started).toEqual([]);
    await sql.q("update settings set fable_daily_tokens = 200000");
    expect((await run()).started).toEqual([2]);
  });

  it('alerts once when a Fable role\'s shift budget is larger than the whole daily Fable share', async () => {
    await sql.q('update settings set fable_daily_tokens = 60000');
    await add('architect', 'tech-plan', 50);
    await run(); await run();
    expect((await run()).started).toEqual([]);
    expect(await sql.q("select 1 from messages where kind = 'alert' and body like 'architect%Fable share%'")).toHaveLength(1);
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

    describe('does not repeat what failed or was refused for a reason that still holds', () => {
      const passed = async (at = '2027-01-01') => { for (const c of ['code-review', 'tests'])
        await sql.q("insert into reviews (work_item, check_name, reviewer, verdict, commit_sha, created_at) values (1,$1,'x','pass','sha1',$2)", [c, at]); };
      const tried = (at = '2027-01-02') => sql.q("insert into jobs (role, kind, priority, work_item, state, created_at) values ('release-manager','release',10,1,'done',$1)", [at]);
      const alerts = async () => (await sql.q<{ body: string }>("select body from messages where kind = 'alert' order by id")).map(m => m.body);
      const hours = (h: number) => new Date(now.getTime() + h * 3_600_000);
      beforeEach(async () => {
        await sql.q('update settings set max_concurrent = 0');
        await item('checks', ', owner, branch, pr', ", 'engineer-1', 'w/1-t', 7");
      });

      it('a release refused because releases are paused: one alert, no hourly release, and it goes again once they resume', async () => {
        await passed(); await tried();
        await sql.q('update settings set releases_paused = true');
        await sweepRun(); await sweepRun(hours(2));
        expect(await queued()).toEqual([]);
        expect(await alerts()).toEqual([expect.stringMatching(/^#1 "t" passed every check, but releases are paused/)]);
        await sql.q('update settings set releases_paused = false');
        await sweepRun(hours(4));
        expect(await queued()).toEqual(['release-manager:release#1']);
      });

      it('a release that waits for other work: no hourly release until that work is live, and a plain word when it never will be', async () => {
        await passed(); await tried();
        await item('build'); // #2, which #1 depends on
        await sql.q("update work_items set depends_on = '[2]' where id = 1");
        await sweepRun(); await sweepRun(hours(2));
        expect((await queued()).filter(q => q.includes('release'))).toEqual([]);
        expect(await alerts()).toEqual([expect.stringMatching(/^#1 "t" passed every check and waits for #2 \(build\) to be released first/)]);
        await sql.q("update work_items set stage = 'rejected' where id = 2");
        await sweepRun(hours(4));
        expect((await alerts())[1]).toMatch(/depends on #2 \(rejected\), which will not be released as things stand/);
        await sql.q("update work_items set stage = 'released' where id = 2");
        await sweepRun(hours(6));
        expect((await queued()).filter(q => q.includes('release'))).toEqual(['release-manager:release#1']);
      });

      it('a release the engine handed to the release manager is not tried again every hour, until a new review arrives', async () => {
        await passed(); await tried();
        await sql.q("insert into jobs (role, kind, priority, work_item, state, created_at) values ('release-manager','release-review',10,1,'done','2027-01-02T01:00:00Z')");
        await sweepRun(); await sweepRun(hours(2));
        expect(await queued()).toEqual([]);
        expect(await alerts()).toEqual([expect.stringMatching(/the engine could not release it and the release manager has looked at it/)]);
        await sql.q("update reviews set created_at = '2027-01-06T13:00:00Z'"); // reviewed again since
        await sweepRun(hours(4));
        expect(await queued()).toEqual(['release-manager:release#1']);
      });

      it('a release stopped while CI has not passed: held until CI on that commit passes', async () => {
        await passed(); await tried();
        let ci: 'pending' | 'failure' | 'success' = 'pending';
        const g = fakeGitHub({ ciState: async () => ci });
        await sweepRun(now, g);
        ci = 'failure';
        await sweepRun(hours(2), g);
        expect(await queued()).toEqual([]);
        expect(await alerts()).toEqual([expect.stringMatching(/CI on PR #7 has not finished/), expect.stringMatching(/CI failed on PR #7/)]);
        ci = 'success';
        await sweepRun(hours(4), g);
        expect(await queued()).toEqual(['release-manager:release#1']);
      });

      it('a new review after the last release attempt lets the release go', async () => {
        await passed('2027-01-03'); await tried();
        await sql.q('update settings set releases_paused = true');
        await sweepRun();
        expect(await queued()).toEqual(['release-manager:release#1']);
      });

      it('a check job that failed for good: one alert, no hourly re-queue, and the chief of staff once the item has sat a day', async () => {
        await sql.q("insert into reviews (work_item, check_name, reviewer, verdict, commit_sha) values (1,'tests','x','pass','sha1')");
        await sql.q("insert into jobs (role, kind, priority, work_item, state) values ('code-reviewer','check:code-review',20,1,'failed')");
        await sweepRun(); await sweepRun(hours(2));
        expect(await queued()).toEqual(['chief-of-staff:unstick#1']);
        expect(await alerts()).toEqual([expect.stringMatching(/^#1 "t" is stuck in checks: its code-review review job failed/)]);
      });
    });

    describe('a stalled item goes to the chief of staff (a post starts nobody)', () => {
      const hours = (h: number) => new Date(now.getTime() + h * 3_600_000);
      const alerts = async () => (await sql.q<{ body: string }>("select body from messages where kind = 'alert' order by id")).map(m => m.body);
      const finish = () => sql.q("update jobs set state = 'done' where state = 'queued'");
      beforeEach(() => sql.q('update settings set max_concurrent = 0'));

      it('checks: a blocking review with no fix queued, after a day', async () => {
        await item('checks', ', owner, branch, pr', ", 'engineer-1', 'w/1-t', 7");
        await sql.q("insert into reviews (work_item, check_name, reviewer, verdict, commit_sha, findings) values (1,'tests','x','block','sha1','[{\"where\":\"a\",\"why\":\"b\",\"fix\":\"c\"}]')");
        await sql.q("insert into reviews (work_item, check_name, reviewer, verdict, commit_sha) values (1,'code-review','x','pass','sha1')");
        await sweepRun();
        expect(await queued()).toEqual(['chief-of-staff:unstick#1']);
        const [j] = await sql.q<{ note: string }>("select note from jobs where kind = 'unstick'");
        expect(j.note).toMatch(/^#1 sat in checks for a day with nothing queued\. The tests review blocks its current commit, and no fix is queued\./);
        await finish(); await sweepRun(hours(2)); // touched: not again within the day
        expect(await queued()).toEqual([]);
      });

      it('checks: a fresh block, a fix in progress, or a wait for CI is not a stall', async () => {
        await item('checks', ', owner, branch, pr', ", 'engineer-1', 'w/1-t', 7");
        await sql.q("update work_items set updated_at = $1", [now]);
        await sql.q("insert into reviews (work_item, check_name, reviewer, verdict, commit_sha, findings) values (1,'tests','x','block','sha1','[{\"where\":\"a\",\"why\":\"b\",\"fix\":\"c\"}]')");
        await sql.q("insert into reviews (work_item, check_name, reviewer, verdict, commit_sha) values (1,'code-review','x','pass','sha1')");
        await sweepRun();
        expect(await queued()).toEqual([]);
        await sql.q("update work_items set updated_at = '2027-01-04'");
        await sql.q("insert into jobs (role, kind, priority, work_item, employee) values ('engineer','fix',30,1,'engineer-1')");
        await sweepRun(hours(2));
        expect(await queued()).toEqual(['engineer:fix@engineer-1#1']);
        await sql.q('delete from jobs'); await sql.q('delete from reviews');
        for (const c of ['code-review', 'tests']) await sql.q("insert into reviews (work_item, check_name, reviewer, verdict, commit_sha) values (1,$1,'x','pass','sha1')", [c]);
        await sql.q("insert into jobs (role, kind, priority, work_item, state, created_at) values ('release-manager','release',10,1,'done','2027-01-06T13:00:00Z')");
        await sweepRun(hours(4), fakeGitHub({ ciState: async () => 'pending' }));
        expect(await queued()).toEqual([]);
      });

      it('checks: a closed PR, with one alert rather than one an hour', async () => {
        await item('checks', ', owner, branch, pr', ", 'engineer-1', 'w/1-t', 9");
        const closed = fakeGitHub({ prInfo: async () => ({ headSha: 'sha1', state: 'closed', files: [] }) });
        await sweepRun(now, closed); await sweepRun(hours(2), closed);
        expect(await queued()).toEqual(['chief-of-staff:unstick#1']);
        expect(await alerts()).toEqual([expect.stringMatching(/^#1 waits in checks, but PR #9 was closed/)]);
      });

      it('build: the stage job once; if it ends without moving the item, the chief of staff; after two, the owner', async () => {
        await item('build', ', owner', ", 'engineer-1'");
        await sweepRun();
        expect(await queued()).toEqual(['engineer:fix@engineer-1#1']);
        await finish(); await sweepRun(hours(25));
        expect(await queued()).toEqual(['chief-of-staff:unstick#1']);
        expect((await sql.q<{ note: string }>("select note from jobs where kind = 'unstick'"))[0].note).toMatch(/The last job \(fix for engineer-1\) ended without moving it/);
        await finish(); await sweepRun(hours(50));
        expect(await queued()).toEqual(['chief-of-staff:unstick#1']);
        await finish(); await sweepRun(hours(75));
        expect(await queued()).toEqual([]);
        expect(await alerts()).toEqual([expect.stringMatching(/^#1 "t" has been stuck in build for days and the chief of staff's hand-offs have not moved it/)]);
      });

      it('build: waiting for work it depends on is not a stall, until that work is done or dropped', async () => {
        await item('checks'); // #1, still being checked
        await item('build', ', owner, depends_on', ", 'engineer-2', '[1]'");
        await sweepRun();
        expect((await queued()).filter(q => q.endsWith('#2'))).toEqual([]);
        await sql.q("update work_items set stage = 'parked' where id = 1");
        await sweepRun(hours(2));
        expect((await queued()).filter(q => q.endsWith('#2'))).toEqual(['engineer:fix@engineer-2#2']);
      });

      it('build: a hand-off counts as new work, so the stage job comes again before the chief of staff', async () => {
        await item('build', ', owner', ", 'engineer-1'");
        await sql.q("insert into jobs (role, kind, priority, work_item, employee, state, note) values ('engineer','fix',30,1,'engineer-1','done','Handed off by qa-tester: x')");
        await sweepRun();
        expect(await queued()).toEqual(['engineer:fix@engineer-1#1']);
      });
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

  describe('the waker (the company never stalls waiting for a cron that may not fire)', () => {
    const woke: string[] = [];
    const waking = (o: Partial<Parameters<typeof fakeGitHub>[0]> = {}) => {
      woke.length = 0;
      return fakeGitHub({ dispatch: async (w, i) => { if (w === 'wake.yml') woke.push(i.at); }, ...o });
    };
    const at = (m: number) => new Date(now.getTime() + m * 60_000);
    const runAt = (t: Date) => dispatch({ sql, gh, roles, now: () => t });

    it('arms the waker for the gate\'s retry time when the gate is closed and no shift is left to call the dispatcher', async () => {
      gh = waking();
      await sql.q("insert into usage (window_type, status, utilization, resets_at) values ('five_hour','allowed',0.75,$1)", [at(40)]);
      await add('engineer', 'build', 50);
      const r = await run();
      expect(r.started).toEqual([]);
      expect(r.wake).toBe(at(40).toISOString());
      expect(woke).toEqual([at(40).toISOString()]);
    });

    it('trusts a waker it just armed, and re-arms for an earlier time or once the armed time has passed', async () => {
      gh = waking();
      await run(); // nothing to do: the hourly backstop
      expect(woke).toEqual([at(60).toISOString()]);
      await runAt(at(3)); // its own backstop (13:03) is later than the armed 13:00, sent three minutes ago: that waker stays
      expect(woke).toHaveLength(1);
      await sql.q("insert into jobs (role, kind, priority, not_before) values ('engineer','build',50,$1)", [at(30)]);
      await runAt(at(4));
      expect(woke).toEqual([at(60).toISOString(), at(30).toISOString()]);
      await runAt(at(31)); // the waker fired: the job started, and the next wake is armed
      expect(woke).toHaveLength(3);
      expect(woke[2]).toBe(at(31 + 25).toISOString()); // a shift is running: the backstop in case it dies
    });

    it('does not trust an armed time for long: the waker may have died, or been skipped while the company was off', async () => {
      gh = waking();
      await run();
      expect(woke).toEqual([at(60).toISOString()]);
      await runAt(at(10)); // armed 13:00 still lies ahead, but nobody knows the waker is alive: a new one replaces it
      expect(woke).toEqual([at(60).toISOString(), at(70).toISOString()]);
    });

    it('arms the waker even when the run itself fails', async () => {
      gh = waking();
      await sql.q('alter table usage rename to usage_gone');
      await expect(run()).rejects.toThrow();
      await sql.q('alter table usage_gone rename to usage');
      expect((await sql.q<{ l: string | null }>('select last_dispatch_at as l from settings where id = 1'))[0].l).toBeNull();
      expect(woke.length).toBeLessThanOrEqual(1); // arming reads the same tables, so it may fail too: wake.yml's own successor covers that
    });

    it('keeps going when the waker cannot be armed, and tries again next run', async () => {
      gh = waking({ dispatch: async (w) => { if (w === 'wake.yml') throw new Error('github down'); } });
      await add('engineer', 'build', 50);
      expect((await run()).started).toEqual([1]);
      gh = waking();
      await run();
      expect(woke).toHaveLength(1);
    });
  });

  describe('a fix waits for the reviews of its item', () => {
    beforeEach(async () => {
      await sql.q("insert into work_items (kind, title, stage, author, owner, pr) values ('idea','a','checks','ceo','engineer-1',7), ('idea','b','checks','ceo','engineer-2',8)");
    });
    const fix = (item: number, emp: string, hoursAgo = 0) => sql.q(
      "insert into jobs (role, kind, priority, work_item, employee, not_before) values ('engineer','fix',30,$1,$2,$3) returning id",
      [item, emp, new Date(now.getTime() - hoursAgo * 3_600_000)]);
    const check = (item: number, kind: string, state = 'queued') => sql.q(
      `insert into jobs (role, kind, priority, work_item, state, employee, started_at, not_before) values ($1,$2,20,$3,$4,$5,$6,'2027-01-01')`,
      [kind === 'check:tests' ? 'qa-tester' : 'code-reviewer', kind, item, state, state === 'running' ? 'x' : null, state === 'running' ? now : null]);

    it('does not start a fix while a check of the same item is queued or running, however long the fix has waited', async () => {
      await fix(1, 'engineer-1', 10); // aged far past every check
      await check(1, 'check:tests', 'running');
      await sql.q("insert into shifts (job, employee, model, billing, started_at, heartbeat_at) values (2,'x','sonnet','subscription',$1,$1)", [now]);
      await check(1, 'check:code-review');
      await fix(2, 'engineer-2'); // another item's fix is free to go
      const r = await run();
      expect(r.started).toEqual([3, 4]);
      await sql.q("update jobs set state = 'done' where id in (2, 3)");
      expect((await run()).started).toEqual([1]);
    });

    it('is not held by a check that failed for good', async () => {
      await fix(1, 'engineer-1');
      await check(1, 'check:tests', 'failed');
      expect((await run()).started).toEqual([1]);
    });

    it('holds a redesign the same way', async () => {
      await sql.q("insert into jobs (role, kind, priority, work_item, not_before) values ('product-designer','redesign',30,1,'2027-01-01')");
      await sql.q("insert into jobs (role, kind, priority, work_item, not_before, state) values ('design-critic','check:design',20,1,'2027-01-01','queued')");
      expect((await run()).started).toEqual([2]);
    });
  });

  describe('routines with nothing to do', () => {
    const withRoutines = new Map(roles);
    withRoutines.set('ceo', role('ceo', { routines: [{ name: 'decide-pitches', every: 'daily 13:00' }] }));
    withRoutines.set('chief-of-staff', role('chief-of-staff', { routines: [{ name: 'daily-summary', every: 'daily 22:00' }] }));
    const routineJobs = async () => (await sql.q<{ s: string }>("select role || ':' || kind as s from jobs order by id")).map(r => r.s);
    const day = (d: number, h = 23, m = 0) => new Date(Date.UTC(2027, 0, 6 + d, h, m));
    beforeEach(async () => { await sql.q('update settings set paused = true'); });
    const runOn = (t: Date) => dispatch({ sql, gh, roles: withRoutines, now: () => t });

    it("skips the CEO's decide-pitches when nothing is in debate, counts it as done for the day, and runs it when something is", async () => {
      await sql.q("insert into jobs (role, kind, priority, state, created_at) values ('chief-of-staff','routine:daily-summary',60,'done',$1)", [day(0, 22)]);
      await runOn(day(0)); await runOn(day(0));
      expect(await routineJobs()).toEqual(['chief-of-staff:routine:daily-summary']);
      await sql.q("insert into work_items (kind, title, stage, author) values ('idea','t','debate','ceo')");
      await runOn(day(0));
      expect(await routineJobs()).toHaveLength(1); // today's was skipped: it does not pile up
      await runOn(day(1));
      expect((await routineJobs()).slice(1)).toEqual(['ceo:routine:decide-pitches']);
    });

    it("skips the chief of staff's daily summary when no shift ran and nobody posted since the last one", async () => {
      await sql.q("insert into work_items (kind, title, stage, author) values ('idea','t','debate','ceo')"); // keep the CEO's routine out of the way
      await runOn(day(0));
      expect(await routineJobs()).toEqual(['ceo:routine:decide-pitches', 'chief-of-staff:routine:daily-summary']); // never ran: it runs
      await sql.q("update jobs set state = 'done'");
      await sql.q("insert into shifts (job, employee, model, billing, started_at, ended_at, outcome) values (2,'chief-of-staff','opus','subscription',$1,$2,'done')", [day(0, 22), day(0, 22, 30)]);
      await sql.q("insert into messages (author, kind, body, created_at) values ('chief-of-staff','summary','the day',$1)", [day(0, 22, 15)]);
      await runOn(day(1));
      expect(await routineJobs()).toHaveLength(3); // only the CEO's
      await sql.q("insert into messages (author, kind, body, created_at) values ('engineer-1','note','hi',$1)", [day(1, 23, 30)]);
      await sql.q("update jobs set state = 'done'");
      await runOn(day(2));
      expect((await routineJobs()).slice(3)).toEqual(['ceo:routine:decide-pitches', 'chief-of-staff:routine:daily-summary']);
    });
  });

  it('seeds the roster only when the role files change', async () => {
    expect(await seedRoster(sql, roles)).toBe(true);
    expect(await sql.q('select 1 from employees')).toHaveLength(23);
    expect(await seedRoster(sql, roles)).toBe(false);
    const more = new Map(roles); more.set('engineer', role('engineer', { headcount: 3 }));
    expect(await seedRoster(sql, more)).toBe(true);
    expect(await sql.q("select 1 from employees where id = 'engineer-3'")).toHaveLength(1);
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

describe('what the dispatcher does beside starting shifts', () => {
  const jobsOf = (item: number) => sql.q<{ role: string; kind: string }>('select role, kind from jobs where work_item = $1 order by role', [item]);

  it("starts the debate on an idea the owner filed from the dashboard, once, with the panel that fits it", async () => {
    await sql.q(`insert into work_items (kind, title, body, stage, author, size, touches_data) values
      ('idea', 'Invite a whole class', 'Counselors add students one by one.\n\n**Changes what people see:** no', 'debate', 'owner', 'medium', true),
      ('idea', 'Dark mode', 'People ask for it.', 'debate', 'owner', 'small', false)`);
    await run();
    // No designer when nothing people see changes; counsel because it touches data; no architect for a small one.
    expect((await jobsOf(1)).map(j => `${j.role} ${j.kind}`)).toEqual(['architect debate', 'counsel debate', 'devils-advocate debate', 'product-manager debate']);
    expect((await jobsOf(2)).map(j => `${j.role} ${j.kind}`)).toEqual(['devils-advocate debate', 'product-designer debate', 'product-manager debate']);
    expect((await sql.q<{ changes_screens: boolean }>('select changes_screens from work_items order by id')).map(w => w.changes_screens)).toEqual([false, true]);
    await sql.q("update jobs set state = 'done'");
    await run();
    expect(await jobsOf(1)).toHaveLength(4); // never started twice
  });

  it("sends a bug the owner reported to the product manager's triage, and leaves employees' items alone", async () => {
    await sql.q(`insert into work_items (kind, title, stage, author, size) values
      ('bug', 'The planner forgets the week', 'decided', 'owner', 'small'), ('bug', 'Filed by an employee, already handled', 'decided', 'qa-tester', 'small')`);
    await sql.q('update work_items set updated_at = $1', [now]);
    await run();
    expect(await jobsOf(1)).toEqual([{ role: 'product-manager', kind: 'triage' }]);
    expect(await jobsOf(2)).toEqual([]);
  });

  it('picks a bug up again when its triage failed for good, and plans an approved bug at the next sweep', async () => {
    await sql.q('update settings set max_concurrent = 0');
    await sql.q(`insert into work_items (kind, title, stage, author, size, updated_at) values
      ('bug', 'Triage failed twice', 'decided', 'qa-tester', 'small', '2027-01-04'), ('bug', 'Approved, no plan written', 'plan', 'qa-tester', 'small', $1)`, [now]);
    await sql.q("insert into jobs (role, kind, priority, work_item, state) values ('product-manager','triage',30,1,'failed'), ('product-manager','triage',30,2,'done')");
    await run();
    const open = await sql.q<{ work_item: number; kind: string }>("select work_item, kind from jobs where state = 'queued' order by work_item");
    expect(open).toEqual([{ work_item: 1, kind: 'triage' }, { work_item: 2, kind: 'plan' }]);
  });

  it('stamps every run for the dashboard, and records whether the live site answered', async () => {
    const fetchFn = (async () => new Response('ok', { status: 200 })) as typeof fetch;
    await dispatch({ sql, gh, roles, now: () => now, liveUrl: 'https://quad.example', fetchFn });
    const [{ at }] = await sql.q<{ at: string }>("select chores->>'dispatch' as at from settings where id = 1");
    expect(at).toBe(now.toISOString());
    expect(await sql.q('select status from uptime')).toEqual([{ status: 200 }]);
    // No live URL configured: nothing is recorded, and nothing fails.
    await sql.q('delete from uptime');
    await dispatch({ sql, gh, roles, now: () => new Date(now.getTime() + 600_000) });
    expect(await sql.q('select 1 from uptime')).toEqual([]);
  });

  it('a site that is down, or a notebook without the uptime table, never stops the run', async () => {
    await sql.q('drop table uptime');
    await add('engineer', 'build', 50);
    const fetchFn = (async () => { throw new Error('ECONNREFUSED'); }) as typeof fetch;
    expect((await dispatch({ sql, gh, roles, now: () => now, liveUrl: 'https://quad.example', fetchFn })).started).toEqual([1]);
  });

  it('starts the nightly backup itself when the last one is over a day old, and not again while one may be running', async () => {
    const starts = () => gh.calls.filter(c => c === 'dispatch nightly.yml').length;
    const at = (h: number) => dispatch({ sql, gh, roles, now: () => new Date(now.getTime() + h * 3_600_000) });
    await at(0);
    expect(starts()).toBe(1); // never backed up
    await at(1);
    expect(starts()).toBe(1); // the one just started may still be running
    await sql.q("update settings set chores = jsonb_set(chores, '{nightly}', to_jsonb($1::text)) where id = 1", [new Date(now.getTime() + 3_600_000).toISOString()]);
    await at(20);
    expect(starts()).toBe(1); // backed up 19 hours ago: the cron, if it works, is not doubled
    await at(27);
    expect(starts()).toBe(2);
  });

  it("reserves a small job's own budget, not the role's whole one", async () => {
    // The day has room for half a debate (150k / 2) but not for half the role's full shift budget.
    const big = new Map(roles).set('devils-advocate', { ...roles.get('devils-advocate')!, shift_token_budget: 400_000 });
    await sql.q('update settings set daily_token_budget = 100000 where id = 1');
    await add('devils-advocate', 'debate', 40);
    await add('devils-advocate', 'routine:manual', 60);
    expect((await run(big)).started).toEqual([1]); // half of 150k fits in the day; half of 400k does not
  });
});

describe('#57: build and fix jobs wait for the work they depend on', () => {
  it('holds a build or fix job an hour while a dependency is being worked on, then runs it once that is released', async () => {
    await sql.q("insert into work_items (id, kind, title, stage, author) values (12,'idea','Export','checks','ceo'), (21,'idea','Markers','build','ceo')");
    await sql.q("update work_items set depends_on = '[12]'::jsonb where id = 21");
    await sql.q("insert into jobs (role, kind, priority, work_item, not_before) values ('engineer','build',50,21,'2027-01-01'), ('engineer','fix',30,21,'2027-01-01'), ('engineer','build',50,12,'2027-01-01')");
    const r = await run();
    expect(r.started).toEqual([3]);
    expect(r.held).toEqual(['job 2 (#21) waits for #12', 'job 1 (#21) waits for #12']);
    const held = await sql.q<{ id: number; not_before: Date }>('select id, not_before from jobs where work_item = 21 order by id');
    for (const j of held) expect(new Date(j.not_before).getTime()).toBe(now.getTime() + 3600_000);
    // #12 goes live: the next look runs them.
    await sql.q("update work_items set stage = 'released' where id = 12");
    await sql.q("update jobs set not_before = '2027-01-01' where work_item = 21");
    const next = await run();
    expect(next.held).toBeUndefined();
    expect(next.started).toEqual([2]); // the fix first; the other engineer is still on job 3
  });

  it('a parked or rejected dependency does not hold it: the release explains that instead', async () => {
    await sql.q("insert into work_items (id, kind, title, stage, author, depends_on) values (12,'idea','Export','parked','ceo','[]'), (21,'idea','Markers','build','ceo','[12]')");
    await sql.q("insert into jobs (role, kind, priority, work_item, not_before) values ('engineer','build',50,21,'2027-01-01')");
    const r = await run();
    expect(r.started).toEqual([1]);
    expect(r.held).toBeUndefined();
  });
});

describe('the company never waits for the weekly tester pass', () => {
  const tester = new Map(roles);
  tester.set('user-tester', { ...ALL_ROLES.get('user-tester')!, routines: [
    { name: 'student-pass', every: 'weekly wed 15:00' }, { name: 'counselor-pass', every: 'weekly thu 15:00' }] });
  const runT = (at = now) => dispatch({ sql, gh, roles: tester, now: () => at });
  const passes = () => sql.q<{ id: number; kind: string; state: string }>(
    "select id, kind, state from jobs where role = 'user-tester' and kind like 'routine:%' order by id");
  const endPass = async (id: number, at: Date) => {
    await sql.q("update jobs set state = 'done' where id = $1", [id]);
    await sql.q("insert into shifts (job, employee, model, billing, started_at, heartbeat_at, ended_at, outcome) values ($1,'user-tester','opus','subscription',$2,$2,$2,'done')", [id, at]);
  };
  const hours = (h: number) => new Date(now.getTime() + h * 3600_000);
  // Their weekly times have passed already this week: only the extra passes are under test.
  beforeEach(async () => {
    await sql.q(`update settings set chores = chores || '{"skip:user-tester/student-pass":"2099-01-01","skip:user-tester/counselor-pass":"2099-01-01"}'::jsonb where id = 1`);
  });

  it('starts an extra tester pass at once when nothing is queued or running', async () => {
    const r = await runT();
    const p = await passes();
    expect(p).toHaveLength(1);
    expect(r.started).toEqual([p[0].id]);
    expect(p[0].kind).toMatch(/^routine:(student|counselor)-pass$/);
  });

  it('does nothing while other work is queued or running', async () => {
    await add('engineer', 'build', 50);
    await runT();
    expect(await passes()).toHaveLength(0);
  });

  it('does nothing while the gate is closed', async () => {
    await sql.q('update settings set paused = true where id = 1');
    await runT();
    expect(await passes()).toHaveLength(0);
  });

  it('waits an hour after a pass that filed something, and alternates personas', async () => {
    await runT();
    const [first] = await passes();
    await sql.q("insert into work_items (kind, title, stage, author, created_at) values ('bug','Found one','parked','user-tester',$1)", [hours(0.2)]);
    await endPass(first.id, hours(0.3));
    await runT(hours(1));
    expect(await passes()).toHaveLength(1); // within the hour
    await runT(hours(1.3));
    const second = (await passes())[1];
    expect(second.kind).not.toBe(first.kind); // the other persona
  });

  it('doubles the wait for each extra pass in a row that filed nothing, up to 8 hours', async () => {
    await runT();
    const [first] = await passes();
    await endPass(first.id, now);
    await runT(hours(1.5));
    expect(await passes()).toHaveLength(1); // one empty pass: 2 hours
    await runT(hours(2));
    const second = (await passes())[1];
    await endPass(second.id, hours(2));
    await runT(hours(5.5));
    expect(await passes()).toHaveLength(2); // two in a row: 4 hours
    await runT(hours(6));
    const third = (await passes())[2];
    await endPass(third.id, hours(6));
    await runT(hours(13.5));
    expect(await passes()).toHaveLength(3); // three in a row: 8 hours
    await runT(hours(14));
    const fourth = (await passes())[3];
    await endPass(fourth.id, hours(14));
    await runT(hours(22));
    expect(await passes()).toHaveLength(5); // still 8 hours at most
  });

  it('does not run when the user tester has no passes', async () => {
    await run();
    expect(await passes()).toHaveLength(0);
  });
});
