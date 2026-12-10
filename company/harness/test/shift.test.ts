import { describe, it, expect, beforeEach } from 'vitest';
import { freshNotebook, fakeGitHub, ALL_ROLES, msg, callTool } from './helpers.js';
import { runShift, type ShiftDeps } from '../src/shift.js';
import { loadChecks } from '../src/checks.js';
import type { SpawnFn } from '../src/isolate.js';
import type { Sql } from '../src/db.js';

let sql: Sql;
let gh: ReturnType<typeof fakeGitHub>;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const deps = async (run: ShiftDeps['run'], extra: Partial<ShiftDeps> = {}): Promise<ShiftDeps> => ({
  sql, gh, cfg: await loadChecks(), roles: ALL_ROLES, workDir: '/srv/work', handbook: '# H', secrets: { oauthToken: 'tok' },
  release: async () => 'released', run, ...extra });
const job = async () => (await sql.q<{ state: string; attempts: number; employee: string | null; note: string }>('select state, attempts, employee, note from jobs where id = 1'))[0];
const shift = async () => (await sql.q<{ outcome: string; total_tokens: number; turns: number; summary: string }>('select outcome, total_tokens, turns, summary from shifts'))[0];

beforeEach(async () => {
  sql = await freshNotebook();
  gh = fakeGitHub();
  await sql.q("insert into jobs (role, kind, priority, state, employee, started_at) values ('hello','routine:manual',60,'running','hello', now())");
});

describe('runShift', () => {
  it('runs the employee, records events and tokens, and finishes the job', async () => {
    let sawOptions: Record<string, unknown> = {};
    const out = await runShift(await deps(async function* (_p, o, tools) {
      sawOptions = o as never;
      yield msg.tool('mcp__office__set_status', { text: 'Saying hello' });
      await callTool(tools, 'set_status', { text: 'Saying hello' });
      await callTool(tools, 'post', { text: 'Hello from the engine test.' });
      await callTool(tools, 'end_shift', { summary: 'Said hello.', next_steps: 'None.' });
      yield msg.result();
    }), 1);
    expect(out).toBe('done');
    expect(await job()).toMatchObject({ state: 'done', attempts: 1 });
    expect(await shift()).toMatchObject({ outcome: 'done', total_tokens: 150, turns: 3, summary: expect.stringMatching(/^Said hello\./) });
    const [m] = await sql.q<{ body: string }>('select body from messages');
    expect(m.body).toBe('Hello from the engine test.');
    const [e] = await sql.q<{ state: string }>("select state from employees where id = 'hello'");
    expect(e.state).toBe('off');
    expect(await sql.q("select 1 from events where tool = 'office.set_status'")).toHaveLength(1);
    expect(sawOptions).toMatchObject({ model: 'sonnet', permissionMode: 'bypassPermissions', maxTurns: 30, cwd: '/srv/work' });
    expect(sawOptions.spawnClaudeCodeProcess).toBeUndefined();
    expect((sawOptions.env as Record<string, string>).CLAUDE_CODE_OAUTH_TOKEN).toBe('tok');
    expect((sawOptions.env as Record<string, string>).NOTEBOOK_URL).toBeUndefined();
    expect(gh.calls).toContain('dispatch dispatch.yml');
  });

  it('runs an isolated employee as the worker user through sudo, with only Claude settings', async () => {
    const spawned: { command: string; args: string[]; env: Record<string, string>; cwd?: string }[] = [];
    const spawnFn: SpawnFn = (command, args, o) => { spawned.push({ command, args, env: o.env, cwd: o.cwd }); return {} as never; };
    let sawOptions: Record<string, unknown> = {};
    await runShift(await deps(async function* (_p, o) {
      sawOptions = o as never;
      // What the SDK hands its spawner: the env from options, plus its own flags. The secrets are planted to prove they are dropped.
      o.spawnClaudeCodeProcess!({ command: '/usr/local/bin/claude-company', args: ['--output-format', 'stream-json'], cwd: o.cwd,
        signal: new AbortController().signal,
        env: { ...o.env, CLAUDE_CODE_ENTRYPOINT: 'sdk-ts', GH_APP_PRIVATE_KEY: 'KEY-VALUE', NOTEBOOK_URL: 'NOTEBOOK-VALUE', QUAD_DB_URL: 'QUADDB-VALUE' } });
      yield msg.result();
    }, { isolateAs: 'worker', claudeBin: '/usr/local/bin/claude-company', spawnFn, secrets: { oauthToken: 'OAUTH-VALUE' } }), 1);
    expect(sawOptions).toMatchObject({ cwd: '/srv/work', pathToClaudeCodeExecutable: '/usr/local/bin/claude-company' });
    expect(spawned).toHaveLength(1);
    const [s] = spawned;
    expect(s.command).toBe('/usr/bin/sudo');
    expect(s.cwd).toBe('/srv/work');
    expect(s.args.slice(0, 4)).toEqual(['-n', '-u', 'worker', '-H']);
    expect(s.args).toContain('HOME=/home/worker');
    expect(s.args.slice(-3)).toEqual(['/usr/local/bin/claude-company', '--output-format', 'stream-json']);
    expect(Object.keys(s.env).sort()).toEqual(['CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE', 'CLAUDE_CODE_OAUTH_TOKEN',
      'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB', 'DISABLE_AUTOUPDATER']);
    expect(s.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('OAUTH-VALUE');
    expect(s.args.join(' ')).not.toContain('OAUTH-VALUE');
    const all = JSON.stringify(s);
    for (const bad of ['GH_APP_PRIVATE_KEY', 'NOTEBOOK_URL', 'QUAD_DB_URL', 'KEY-VALUE', 'NOTEBOOK-VALUE', 'QUADDB-VALUE']) expect(all).not.toContain(bad);
  });

  it('stops at the token budget and re-queues once', async () => {
    const out = await runShift(await deps(async function* () { yield msg.say('reading', 200_000); yield msg.say('more', 10); }), 1);
    expect(out).toBe('budget');
    expect(await job()).toMatchObject({ state: 'queued', attempts: 1, employee: null });
    expect((await job()).note).toMatch(/budget/);
  });

  it('fails the job after a second bad shift and alerts the company', async () => {
    await sql.q('update jobs set attempts = 1 where id = 1');
    await runShift(await deps(async function* () { yield msg.say('reading', 200_000); }), 1);
    expect((await job()).state).toBe('failed');
    expect(await sql.q("select 1 from messages where kind = 'alert'")).toHaveLength(1);
  });

  it('waits without starting while the company is paused', async () => {
    await sql.q('update settings set paused = true');
    expect(await runShift(await deps(async function* () { throw new Error('must not run'); }), 1)).toBe('gated');
    expect(await job()).toMatchObject({ state: 'queued', attempts: 0 });
    expect(await sql.q('select 1 from shifts')).toHaveLength(0);
  });

  it('pauses on a rejected rate limit and retries after the reset', async () => {
    const reset = Math.floor(Date.now() / 1000) + 3600;
    expect(await runShift(await deps(async function* () { yield msg.limit('rejected', 1, reset); yield msg.say('x'); }), 1)).toBe('rate_limited');
    const [j] = await sql.q<{ state: string; attempts: number; later: boolean }>("select state, attempts, not_before > now() + interval '50 minutes' as later from jobs");
    expect(j).toEqual({ state: 'queued', attempts: 0, later: true });
    expect(await sql.q("select 1 from usage where status = 'rejected'")).toHaveLength(1);
  });

  it('switches the company to API credits when the subscription token fails', async () => {
    expect(await runShift(await deps(async function* () { yield msg.say('', 1, 'authentication_failed'); }), 1)).toBe('auth');
    const [s] = await sql.q<{ auth_mode: string; later: boolean }>("select auth_mode, auth_retry_at > now() as later from settings");
    expect(s).toEqual({ auth_mode: 'credits', later: true });
    expect(await job()).toMatchObject({ state: 'queued', attempts: 0 });
  });

  it('ends a shift that stops making progress', async () => {
    const out = await runShift(await deps(async function* (_p, o) {
      yield msg.say('thinking');
      for (let i = 0; i < 50; i++) { await sleep(20); if (o.abortController?.signal.aborted) throw new Error('aborted'); yield msg.say('still thinking', 1); }
    }, { limits: { stallMs: 100, tickMs: 10 } }), 1);
    expect(out).toBe('stalled');
  });

  it('checks out the item branch, or creates one for a new build', async () => {
    await sql.q("insert into work_items (kind, title, stage, author) values ('idea','Deadline reminders!','build','ceo')");
    await sql.q("update jobs set role = 'engineer', kind = 'build', work_item = 1, employee = 'engineer-1' where id = 1");
    await runShift(await deps(async function* () { yield msg.result(); }), 1);
    expect(gh.calls[0]).toBe('checkout w/1-deadline-reminders new');
    const [w] = await sql.q<{ branch: string; owner: string }>('select branch, owner from work_items');
    expect(w).toEqual({ branch: 'w/1-deadline-reminders', owner: 'engineer-1' });
    const [s] = await sql.q<{ checked_out_sha: string }>('select checked_out_sha from shifts');
    expect(s.checked_out_sha).toBe('sha1');
  });
});
