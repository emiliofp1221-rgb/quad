import { describe, it, expect, beforeEach } from 'vitest';
import { freshNotebook, fakeGitHub, ALL_ROLES, role } from './helpers.js';
import { dispatch, lastDue } from '../src/dispatch.js';
import type { Sql } from '../src/db.js';
import type { Role } from '../src/roles.js';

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

  it('keeps bound jobs for their employee and waits while that employee is busy', async () => {
    await add('engineer', 'fix', 30, 'employee=engineer-2');
    await sql.q("insert into jobs (role, kind, priority, state, employee, started_at) values ('engineer','build',50,'running','engineer-2', $1)", [now]);
    await sql.q("insert into shifts (job, employee, model, billing, heartbeat_at) values (2,'engineer-2','opus','subscription', $1)", [now]);
    expect((await run()).started).toEqual([]);
  });

  it('reaps shifts with no heartbeat for 20 minutes', async () => {
    await sql.q("insert into jobs (role, kind, priority, state, employee, started_at) values ('engineer','fix',30,'running','engineer-1', $1)", [new Date('2027-01-06T11:00:00Z')]);
    await sql.q("insert into shifts (job, employee, model, billing, heartbeat_at) values (1,'engineer-1','opus','subscription', $1)", [new Date('2027-01-06T11:30:00Z')]);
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
});
