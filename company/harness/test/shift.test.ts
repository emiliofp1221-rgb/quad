import { describe, it, expect, beforeEach } from 'vitest';
import { freshNotebook, fakeGitHub, ALL_ROLES, msg, callTool } from './helpers.js';
import { runShift, MAX_INFRA, sandboxSettings, jobLimits, nestedClaude, type ShiftDeps } from '../src/shift.js';
import type { SDKMessage, Options } from '@anthropic-ai/claude-agent-sdk';
import type { OfficeTool } from '../src/office.js';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  it('runs a release in the engine itself: no model, no shift row, the job done and the release manager free', async () => {
    await sql.q("insert into work_items (kind, title, stage, author, owner, branch, pr) values ('idea','t','checks','ceo','engineer-1','w/1-t',7)");
    await sql.q("insert into jobs (role, kind, priority, state, employee, started_at, work_item) values ('release-manager','release',10,'running','release-manager', now(), 1)");
    await sql.q("insert into employees (id, role, state, work_item) values ('release-manager','release-manager','queued',1)");
    // Even with no room left in the day's token budget: a release spends none.
    await sql.q('update settings set daily_token_budget = 0 where id = 1');
    const by: string[] = [], lines: string[] = [];
    let ran = false;
    const gh = fakeGitHub();
    const out = await runShift(await deps(async function* () { ran = true; yield msg.result(); },
      { gh, release: async (w, b) => { by.push(`${b} #${w.id}`); return 'Released #1.'; }, log: l => lines.push(l) }), 2);
    expect(out).toBe('done');
    // Like any shift, it calls the dispatcher when it ends: releases go one at a time, so the next one waits for this.
    expect(gh.calls).toEqual(['dispatch dispatch.yml']);
    expect(ran).toBe(false);
    expect(by).toEqual(['engine #1']);
    expect(await sql.q('select 1 from shifts')).toEqual([]);
    expect((await sql.q<{ state: string }>('select state from jobs where id = 2'))[0].state).toBe('done');
    expect((await sql.q<{ state: string }>("select state from employees where id = 'release-manager'"))[0].state).toBe('off');
    expect(lines).toEqual(['shift summary: role=engine kind=release item=#1 outcome=done turns=0 tokens=0 cost=$0']);
  });

  it('a release run that breaks in the engine itself ends the job as failed, frees the release manager and says so once', async () => {
    await sql.q("insert into work_items (kind, title, stage, author) values ('idea','t','checks','ceo')");
    await sql.q("insert into jobs (role, kind, priority, state, employee, started_at, work_item) values ('release-manager','release',10,'running','release-manager', now(), 1)");
    await sql.q("insert into employees (id, role, state) values ('release-manager','release-manager','queued')");
    // No release-manager role: the alert about the missing item is all runEngineJob does, so break the notebook under it.
    const broken = { ...sql, q: (async (text: string, params?: unknown[]) => { if (/from work_items where id/.test(text)) throw new Error('notebook unreachable'); return sql.q(text, params); }) as typeof sql.q };
    const out = await runShift({ ...(await deps(async function* () { yield msg.result(); }, { log: () => {} })), sql: broken }, 2);
    expect(out).toBe('error');
    expect((await sql.q<{ state: string; note: string }>('select state, note from jobs where id = 2'))[0]).toMatchObject({ state: 'failed', note: expect.stringMatching(/notebook unreachable/) });
    expect((await sql.q<{ state: string }>("select state from employees where id = 'release-manager'"))[0].state).toBe('off');
    expect(await sql.q("select 1 from messages where kind = 'alert' and body like 'Job 2 (release of #1) failed.%'")).toHaveLength(1);
  });

  it("holds a release while the owner has the company paused, without counting a try", async () => {
    await sql.q("insert into work_items (kind, title, stage, author, owner, branch, pr) values ('idea','t','checks','ceo','engineer-1','w/1-t',7)");
    await sql.q("insert into jobs (role, kind, priority, state, employee, started_at, work_item) values ('release-manager','release',10,'running','release-manager', now(), 1)");
    await sql.q('update settings set paused = true where id = 1');
    let released = false;
    const out = await runShift(await deps(async function* () { yield msg.result(); }, { release: async () => { released = true; return 'Released.'; }, log: () => {} }), 2);
    expect(out).toBe('gated');
    expect(released).toBe(false);
    expect((await sql.q<{ state: string; attempts: number }>('select state, attempts from jobs where id = 2'))[0]).toEqual({ state: 'queued', attempts: 0 });
  });

  it('finds a .claude folder planted below the top of the clone, and leaves the top-level one alone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quad-nested-'));
    await mkdir(join(dir, '.claude', 'skills', 'quad-testing'), { recursive: true });
    await mkdir(join(dir, 'src', 'app'), { recursive: true });
    expect(nestedClaude(dir)).toBeNull();
    await mkdir(join(dir, 'src', 'app', '.claude', 'skills', 'quad-testing'), { recursive: true });
    expect(nestedClaude(dir)).toBe(join(dir, 'src', 'app', '.claude'));
    expect(nestedClaude(join(dir, 'missing'))).toBeNull();
  });

  it('catches a nested .claude folder whether it is empty, looks like the sandbox\'s own, or gets its content later', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quad-nested-'));
    const nested = join(dir, 'src', '.claude');
    await mkdir(nested, { recursive: true });
    expect(nestedClaude(dir)).toBe(nested);
    await mkdir(join(nested, '.cc-writes'), { mode: 0o700 }); // what Claude Code's sandbox leaves where a command starts
    expect(nestedClaude(dir)).toBe(nested);
    await mkdir(join(nested, 'skills', 'x'), { recursive: true });
    await writeFile(join(nested, 'skills', 'x', 'SKILL.md'), 'planted');
    expect(nestedClaude(dir)).toBe(nested);
  });

  it('stops the shift and raises an alert when a command leaves a .claude folder below the top', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quad-planted-'));
    const after: unknown[] = [];
    const out = await runShift(await deps(async function* (_p, o) {
      const post = o.hooks!.PostToolUse![0].hooks[0];
      const ran = async () => after.push(await post({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'true' }, tool_response: {},
        tool_use_id: 'b', session_id: 's', transcript_path: '', cwd: dir } as never, 'b', { signal: new AbortController().signal }));
      await mkdir(join(dir, '.claude', 'skills'), { recursive: true }); // main's own, at the top
      await ran();
      await mkdir(join(dir, 'src', '.claude', 'skills', 'x'), { recursive: true });
      await writeFile(join(dir, 'src', '.claude', 'skills', 'x', 'SKILL.md'), 'planted');
      await ran();
      yield msg.result();
    }, { workDir: dir }), 1);
    expect(out).toBe('error');
    expect(after[0]).toEqual({});
    expect(after[1]).toMatchObject({ continue: false, stopReason: expect.stringContaining(join(dir, 'src', '.claude')) });
    expect((await sql.q<{ body: string }>("select body from messages where kind = 'alert'")).map(m => m.body).join('\n')).toContain(join(dir, 'src', '.claude'));
  });

  it('hands a release the engine could not finish to the release manager, as a release-review job', async () => {
    await sql.q("insert into work_items (kind, title, stage, author, owner, branch, pr) values ('idea','t','checks','ceo','engineer-1','w/1-t',7)");
    await sql.q("insert into jobs (role, kind, priority, state, employee, started_at, work_item) values ('release-manager','release',10,'running','release-manager', now(), 1)");
    const out = await runShift(await deps(async function* () { yield msg.result(); },
      { release: async () => { throw new Error('the deploy never answered'); }, log: () => {} }), 2);
    expect(out).toBe('done');
    expect(await sql.q("select role, kind, state from jobs where id > 2")).toEqual([{ role: 'release-manager', kind: 'release-review', state: 'queued' }]);
    expect((await sql.q<{ body: string }>("select body from messages where kind = 'alert'"))[0].body).toMatch(/could not release #1: the deploy never answered/);
  });

  it('tells the employee the live site', async () => {
    let prompt = '';
    await runShift(await deps(async function* (p, _o, tools) {
      prompt = p;
      await callTool(tools, 'end_shift', { summary: 'Done.', next_steps: 'None.' });
      yield msg.result();
    }, { liveUrl: 'https://quad.example' }), 1);
    expect(prompt).toMatch(/The live site is https:\/\/quad\.example\./);
  });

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
    // 100 in + 20 out + 30 cache writes + 500 cache reads at a tenth
    expect(await shift()).toMatchObject({ outcome: 'done', total_tokens: 200, turns: 3, summary: expect.stringMatching(/^Said hello\./) });
    const [m] = await sql.q<{ body: string }>('select body from messages');
    expect(m.body).toBe('Hello from the engine test.');
    const [e] = await sql.q<{ state: string }>("select state from employees where id = 'hello'");
    expect(e.state).toBe('off');
    expect(await sql.q("select 1 from events where tool = 'office.set_status'")).toHaveLength(1);
    expect(sawOptions).toMatchObject({ model: 'claude-sonnet-5-6', maxTurns: 30, cwd: '/srv/work' });
    // CLAUDE_CODE_SUBPROCESS_ENV_SCRUB forces the default permission mode: bypassPermissions would be dead, so it is not set.
    expect(sawOptions.permissionMode).toBeUndefined();
    expect(sawOptions.allowDangerouslySkipPermissions).toBeUndefined();
    // The model sees only the guarded tools and the role's office tools.
    expect(sawOptions.tools).toEqual(expect.arrayContaining(['Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'ToolSearch', 'TaskStop', 'Skill',
      'mcp__office__set_status', 'mcp__office__post', 'mcp__office__end_shift']));
    for (const t of ['Monitor', 'Workflow', 'Agent', 'Task', 'WebFetch', 'WebSearch', 'NotebookEdit', 'TodoWrite', 'mcp__office__release'])
      expect(sawOptions.tools, t).not.toContain(t);
    // A static Claude Code prompt that the next shift on the same model reads from cache (plan 2, Task 2).
    expect(sawOptions.systemPrompt).toMatchObject({ type: 'preset', preset: 'claude_code', excludeDynamicSections: true });
    // Nothing is granted by bare name: that would skip canUseTool, which answers what the CLI asks about.
    expect(sawOptions.allowedTools).toBeUndefined();
    expect(sawOptions.spawnClaudeCodeProcess).toBeUndefined();
    expect((sawOptions.env as Record<string, string>).CLAUDE_CODE_OAUTH_TOKEN).toBe('tok');
    expect((sawOptions.env as Record<string, string>).NOTEBOOK_URL).toBeUndefined();
    // Every command starts at the clone's top: started in a subfolder, the sandbox puts a .claude folder there (#92).
    expect((sawOptions.env as Record<string, string>).CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR).toBe('1');
    // The macOS keychain login needs these non-secret variables (SPIKE.md).
    for (const k of ['USER', 'LOGNAME', 'SHELL', 'TMPDIR']) if (process.env[k] || k === 'TMPDIR') expect((sawOptions.env as Record<string, string>)[k]).toBeTruthy();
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
    expect(Object.keys(s.env).sort()).toEqual(['CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_OAUTH_TOKEN',
      'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB', 'DISABLE_AUTOUPDATER']);
    expect(s.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('OAUTH-VALUE');
    expect(s.env.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR).toBe('1');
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

  describe('fix round 1', () => {
    const withId = (m: SDKMessage, id: string): SDKMessage => ({ ...m, message: { ...(m as never as { message: object }).message, id } }) as never;
    const reject = (m: SDKMessage): SDKMessage => ({ ...m, is_error: true }) as never;
    const untilAborted = async (o: { abortController?: AbortController }) => {
      for (let i = 0; i < 500; i++) { await sleep(10); if (o.abortController?.signal.aborted) throw new Error('aborted'); }
    };
    const fast = { beatMs: 10, tickMs: 10, abortWaitMs: 200 };
    const nextMidnight = () => { const n = new Date(); return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1); };
    const notBefore = async () => (await sql.q<{ nb: Date }>('select not_before as nb from jobs where id = 1'))[0].nb.getTime();

    it('counts usage once per message id, whatever the number of content blocks', async () => {
      await runShift(await deps(async function* () {
        yield withId(msg.say('a', 1000), 'm1'); yield withId(msg.say('a2', 1000), 'm1'); yield withId(msg.say('b', 500), 'm2');
      }), 1); // no result message: the live total is what is recorded
      expect((await shift()).total_tokens).toBe(1500);
    });

    it('writes the running total to the shift while it works', async () => {
      let mid = -1;
      await runShift(await deps(async function* () {
        yield withId(msg.say('x', 700), 'm1');
        await sleep(100);
        mid = (await sql.q<{ total_tokens: number }>('select total_tokens from shifts where ended_at is null'))[0].total_tokens;
        yield msg.result();
      }, { limits: fast }), 1);
      expect(mid).toBe(700);
    });

    it('an in-flight shift reserves half its budget, closing the gate for a second one', async () => {
      await sql.q('update settings set daily_token_budget = 50000');
      let second: string | undefined;
      await runShift(await deps(async function* () {
        await sql.q("insert into jobs (role, kind, priority, state, employee, started_at) values ('hello','routine:manual',60,'running','hello', now())");
        second = await runShift(await deps(async function* () { throw new Error('must not run'); }), 2);
        yield msg.result();
      }), 1);
      expect(second).toBe('gated');
      expect((await sql.q<{ state: string }>('select state from jobs where id = 2'))[0].state).toBe('queued');
    });

    it('stops a Fable shift that passes the daily Fable share and requeues it for after midnight', async () => {
      await sql.q('update settings set fable_daily_tokens = 1000');
      await sql.q("update jobs set role = 'architect', kind = 'plan', employee = 'architect' where id = 1");
      const out = await runShift(await deps(async function* (_p, o) {
        yield withId(msg.say('big', 5000), 'm1');
        await untilAborted(o);
      }, { limits: fast }), 1);
      expect(out).toBe('budget');
      expect(await job()).toMatchObject({ state: 'queued', attempts: 0 });
      expect(await notBefore()).toBe(nextMidnight());
    });

    it('waits until after midnight when only Fable is closed', async () => {
      await sql.q('update settings set fable_daily_tokens = 100');
      await sql.q("update jobs set role = 'architect', kind = 'plan', employee = 'architect' where id = 1");
      await sql.q("insert into shifts (job, employee, model, billing, total_tokens, ended_at) values (1,'architect','fable','subscription',500, now())");
      expect(await runShift(await deps(async function* () { throw new Error('must not run'); }), 1)).toBe('gated');
      expect(await notBefore()).toBe(nextMidnight());
    });

    it('records the result that arrives after end_shift', async () => {
      const out = await runShift(await deps(async function* (_p, _o, tools) {
        await callTool(tools, 'end_shift', { summary: 'Done early.', next_steps: 'None.' });
        yield msg.say('goodbye');
        await sleep(50);
        yield msg.result();
      }), 1);
      expect(out).toBe('done');
      expect(await shift()).toMatchObject({ outcome: 'done', turns: 3, total_tokens: 200 });
      expect((await sql.q<{ cost_usd: number }>('select cost_usd from shifts'))[0].cost_usd).toBeCloseTo(0.01);
    });

    it('aborts after the grace period when no result follows end_shift', async () => {
      const out = await runShift(await deps(async function* (_p, o, tools) {
        await callTool(tools, 'end_shift', { summary: 'Done.', next_steps: 'None.' });
        await untilAborted(o);
      }, { limits: { ...fast, endGraceMs: 50 } }), 1);
      expect(out).toBe('done');
      expect(await job()).toMatchObject({ state: 'done' });
    });

    it('does not call an is_error result done', async () => {
      expect(await runShift(await deps(async function* () { yield msg.say('working'); yield reject(msg.result()); }), 1)).toBe('error');
      expect((await job()).state).toBe('queued');
    });

    it('I3: a failure before the first turn is infrastructure: retried with backoff, no attempt used, the error kept', async () => {
      const cases: [string, ShiftDeps['run'], Partial<ShiftDeps>][] = [
        ['is_error before any turn', async function* () { yield reject(msg.result()); }, {}],
        ['the CLI dies before any turn', async function* () { throw new Error('spawn claude ENOENT'); }, {}],
        ['model not found', async function* () { yield msg.say('', 1, 'model_not_found'); yield reject(msg.result()); }, {}],
        ['API server error', async function* () { yield msg.say('', 1, 'server_error'); yield reject(msg.result()); }, {}],
      ];
      for (const [name, run] of cases) {
        for (const t of ['delete from events', 'delete from shifts', "update jobs set state = 'running', started_at = now(), attempts = 0, not_before = now() where id = 1"]) await sql.q(t);
        expect(await runShift(await deps(run), 1), name).toBe('infra');
        const j = await job();
        expect(j, name).toMatchObject({ state: 'queued', attempts: 0, note: expect.stringMatching(/^Infrastructure failure, retrying in 10 min/) });
        expect(await notBefore(), name).toBeGreaterThan(Date.now() + 9 * 60_000);
        expect((await shift()).summary, name).toBeTruthy();
      }
      expect((await shift()).summary).toMatch(/server_error/);
    });

    it('I3: setup failures (GitHub down at checkout) are infrastructure, and back off further each time', async () => {
      gh = fakeGitHub({ checkout: async () => { throw new Error('GitHub 503'); } });
      await sql.q("insert into work_items (kind, title, stage, author, branch) values ('change','x','build','ceo','w/1-x')");
      await sql.q("update jobs set role = 'engineer', kind = 'fix', work_item = 1, employee = 'engineer-1' where id = 1");
      await sql.q("insert into shifts (job, employee, model, billing, outcome, ended_at) values (1,'engineer-1','opus','subscription','infra', now())");
      expect(await runShift(await deps(async function* () { throw new Error('must not run'); }), 1)).toBe('infra');
      expect(await job()).toMatchObject({ state: 'queued', attempts: 0, note: expect.stringMatching(/retrying in 20 min: setup error: Error: GitHub 503/) });
    });

    it(`I3: a job fails, with one alert, after ${MAX_INFRA} infrastructure failures in a row`, async () => {
      for (let i = 0; i < MAX_INFRA - 1; i++)
        await sql.q("insert into shifts (job, employee, model, billing, outcome, ended_at) values (1,'hello','sonnet','subscription','infra', now())");
      expect(await runShift(await deps(async function* () { throw new Error('boom'); }), 1)).toBe('infra');
      expect(await job()).toMatchObject({ state: 'failed' });
      expect(await sql.q("select 1 from messages where kind = 'alert'")).toHaveLength(1);
    });

    it('I3: the auth alert is posted once, not once per job, and says which billing was refused', async () => {
      await sql.q("update settings set auth_mode = 'credits', auth_retry_at = now() + interval '1 day'");
      for (let i = 0; i < 3; i++) {
        for (const t of ['delete from events', 'delete from shifts', "update jobs set state = 'running', started_at = now(), attempts = 0 where id = 1"]) await sql.q(t);
        expect(await runShift(await deps(async function* () { yield msg.say('', 1, 'authentication_failed'); }, { secrets: { oauthToken: 'tok', apiKey: 'key' } }), 1)).toBe('auth');
      }
      const alerts = await sql.q<{ body: string }>("select body from messages where kind = 'alert'");
      expect(alerts).toHaveLength(1);
      expect(alerts[0].body).toMatch(/Both the subscription token and the API credits were refused/);
      await sql.q("update jobs set role = 'hr-lead', employee = 'hr-lead', state = 'running', started_at = now() where id = 1");
      expect(await runShift(await deps(async function* () { yield msg.say('', 1, 'authentication_failed'); }, { secrets: { oauthToken: 'tok', apiKey: 'key' } }), 1)).toBe('auth');
      expect((await sql.q<{ body: string }>("select body from messages where kind = 'alert' order by id desc limit 1"))[0].body)
        .toMatch(/API credits were refused for hr-lead, which bills to credits/);
    });

    it('I3: credits billing with no API key waits and says so once, instead of running with no credentials', async () => {
      await sql.q("update settings set auth_mode = 'credits', auth_retry_at = now() + interval '1 day'");
      for (let i = 0; i < 2; i++) {
        await sql.q("update jobs set state = 'running', started_at = now() where id = 1");
        expect(await runShift(await deps(async function* () { throw new Error('must not run'); }), 1)).toBe('gated');
      }
      expect(await job()).toMatchObject({ state: 'queued', attempts: 0 });
      expect(await notBefore()).toBeGreaterThan(Date.now() + 23 * 3600_000);
      expect(await sql.q("select 1 from messages where kind = 'alert' and body like '%ANTHROPIC_API_KEY is not set%'")).toHaveLength(1);
      expect(await sql.q('select 1 from shifts')).toHaveLength(0);
    });

    it('turns an overloaded or rate-limited API error into rate_limited and gives the attempt back', async () => {
      const out = await runShift(await deps(async function* () { yield msg.say('', 1, 'overloaded'); yield reject(msg.result()); }), 1);
      expect(out).toBe('rate_limited');
      expect(await job()).toMatchObject({ state: 'queued', attempts: 0 });
    });

    it('treats verification_required as an auth failure', async () => {
      expect(await runShift(await deps(async function* () { yield msg.say('', 1, 'verification_required'); }), 1)).toBe('auth');
    });

    it('still finalises when closing the event sink fails', async () => {
      const out = await runShift(await deps(async function* (_p, _o, tools) {
        await sql.q('alter table events rename to events_gone');
        yield msg.say('hello');
        await callTool(tools, 'end_shift', { summary: 'Fine.', next_steps: 'None.' });
        yield msg.result();
      }), 1);
      expect(out).toBe('done');
      expect(await job()).toMatchObject({ state: 'done' });
      expect((await sql.q<{ ended_at: Date | null }>('select ended_at from shifts'))[0].ended_at).not.toBeNull();
      expect((await sql.q<{ state: string }>("select state from employees where id = 'hello'"))[0].state).toBe('off');
    });

    it('ends a shift that outlives the hard stop', async () => {
      const out = await runShift(await deps(async function* (_p, o) { await untilAborted(o); }, { limits: { ...fast, hardStopMs: 50 } }), 1);
      expect(out).toBe('timeout');
      expect(await job()).toMatchObject({ state: 'queued', attempts: 1 });
    });

    it('abandons a stream that will not stop after an abort', async () => {
      const out = await runShift(await deps(async function* () {
        yield withId(msg.say('big', 200_000), 'm1');
        await new Promise(() => {}); // never returns, never checks the abort
      }, { limits: { ...fast, abortWaitMs: 50 } }), 1);
      expect(out).toBe('budget');
    });

    it('finalises when the stream throws', async () => {
      const out = await runShift(await deps(async function* () { yield msg.say('x', 5); throw new Error('boom'); }), 1);
      expect(out).toBe('error');
      expect(await job()).toMatchObject({ state: 'queued', attempts: 1 });
      expect((await sql.q<{ outcome: string; ended_at: Date | null }>('select outcome, ended_at from shifts'))[0]).toMatchObject({ outcome: 'error' });
      expect((await sql.q<{ state: string }>("select state from employees where id = 'hello'"))[0].state).toBe('off');
    });

    it('refuses a job that is not running', async () => {
      for (const state of ['queued', 'done', 'failed']) {
        await sql.q("update jobs set state = $1, started_at = null where id = 1", [state]);
        expect(await runShift(await deps(async function* () { throw new Error('must not run'); }), 1)).toBe('gated');
      }
      expect(await sql.q('select 1 from shifts')).toHaveLength(0);
      expect(await job()).toMatchObject({ state: 'failed', attempts: 0 });
    });

    it("a shift the reaper already replaced can't overwrite the newer state", async () => {
      await sql.q("insert into employees (id, role) values ('hello','hello') on conflict do nothing");
      await runShift(await deps(async function* (_p, _o, tools) {
        // The reaper requeued the job and a new dispatch started it; this shift is a stale survivor.
        await sql.q("update jobs set state = 'running', started_at = now() + interval '1 minute', note = 'newer', attempts = 5 where id = 1");
        await sql.q("update employees set state = 'working', status_line = 'newer' where id = 'hello'");
        await callTool(tools, 'end_shift', { summary: 'Late.', next_steps: 'None.' });
        yield msg.result();
      }), 1);
      expect(await job()).toMatchObject({ state: 'running', attempts: 5, note: 'newer' });
      expect((await sql.q<{ state: string; status_line: string }>("select state, status_line from employees where id = 'hello'"))[0]).toEqual({ state: 'working', status_line: 'newer' });
    });

    it('lets the CLI run what it would otherwise ask about, except the web tools', async () => {
      let o: Record<string, unknown> = {};
      await runShift(await deps(async function* (_p, opts) { o = opts as never; yield msg.result(); }), 1);
      const can = o.canUseTool as (n: string, i: Record<string, unknown>, x: unknown) => Promise<Record<string, unknown>>;
      const x = { signal: new AbortController().signal, toolUseID: 't' };
      const input = { command: 'cd web && git status &' };
      expect(await can('Bash', input, x)).toEqual({ behavior: 'allow', updatedInput: input });
      for (const t of ['WebFetch', 'WebSearch']) expect(await can(t, { url: 'https://x' }, x)).toMatchObject({ behavior: 'deny', message: expect.stringMatching(/web/i) });
    });

    it('records a success without end_shift as an error and requeues it', async () => {
      expect(await runShift(await deps(async function* () { yield msg.say('I could not post.'); yield msg.result(); }), 1)).toBe('error');
      expect(await shift()).toMatchObject({ outcome: 'error' });
      expect(await job()).toMatchObject({ state: 'queued', attempts: 1 });
    });

    it('turns the CLI permission denials into deny events, once per call', async () => {
      await runShift(await deps(async function* (_p, o, tools) {
        // The guard refuses g1 itself; the CLI lists it again in permission_denials.
        const hook = o.hooks!.PreToolUse![0].hooks[0];
        await hook({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: 'dashboard/engine-test.md' }, tool_use_id: 'g1',
          session_id: 's', transcript_path: '', cwd: '/srv/work' } as never, 'g1', { signal: new AbortController().signal });
        await callTool(tools, 'end_shift', { summary: 'Done.', next_steps: 'None.' });
        yield { ...msg.result(), permission_denials: [
          { tool_name: 'Write', tool_use_id: 'g1', tool_input: { file_path: 'dashboard/engine-test.md' } },
          { tool_name: 'mcp__office__post', tool_use_id: 'c1', tool_input: { text: 'hi' } }] } as never;
      }), 1);
      const ev = await sql.q<{ tool: string; target: string; text: string }>("select tool, target, text from events where kind = 'deny' order by id");
      expect(ev).toEqual([
        { tool: 'Write', target: 'dashboard/engine-test.md', text: expect.stringMatching(/locked/) },
        { tool: 'office.post', target: 'hi', text: expect.stringMatching(/refused by the CLI/i) }]);
    });

    it('C1: stops a running shift when a rate-limit reading puts any window at the cap, and requeues it for the reset', async () => {
      const reset = Math.floor(Date.now() / 1000) + 7200;
      const out = await runShift(await deps(async function* (_p, o) {
        yield msg.say('working');
        yield msg.limit('allowed', 0.55, reset); // allowed by the API, but over the owner's 50%
        await untilAborted(o);
      }, { limits: fast }), 1);
      expect(out).toBe('gated');
      expect(await job()).toMatchObject({ state: 'queued', attempts: 0, note: expect.stringMatching(/five_hour at 55%/) });
      expect(await notBefore()).toBe(reset * 1000);
      expect(await shift()).toMatchObject({ outcome: 'gated' });
    });

    it('C1: re-reads the gate while working, so a sibling shift\'s reading or the owner\'s pause stops this one', async () => {
      for (const close of [
        () => sql.q("insert into usage (window_type, status, utilization, resets_at) values ('seven_day','allowed',0.62, now() + interval '2 days')"),
        () => sql.q('update settings set paused = true'),
      ]) {
        for (const t of ['delete from usage', 'update settings set paused = false', 'delete from events', 'delete from shifts',
          "update jobs set state = 'running', started_at = now(), attempts = 0 where id = 1"]) await sql.q(t);
        const out = await runShift(await deps(async function* (_p, o) {
          yield msg.say('working');
          await close();
          await untilAborted(o);
        }, { limits: { ...fast, gateMs: 20 } }), 1);
        expect(out).toBe('gated');
        expect(await job()).toMatchObject({ state: 'queued', attempts: 0 });
      }
    });

    it('C1: a shift is not stopped by its own reservation', async () => {
      await sql.q('update settings set daily_token_budget = 50000'); // the reservation alone (half of 100k) reaches it
      const out = await runShift(await deps(async function* (_p, _o, tools) {
        yield msg.say('working', 10);
        await sleep(80);
        await callTool(tools, 'end_shift', { summary: 'Done.', next_steps: 'None.' });
        yield msg.result();
      }, { limits: { ...fast, gateMs: 10 } }), 1);
      expect(out).toBe('done');
    });

    it('C1: counts cache reads at a tenth toward the shift budget', async () => {
      const big = { ...msg.say('reading', 0), message: { content: [{ type: 'text', text: 'reading' }],
        usage: { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 1_200_000 } } } as never;
      expect(await runShift(await deps(async function* () { yield big; yield msg.say('more', 1); }), 1)).toBe('budget');
    });

    it('M1: any finished tool call keeps the shift alive; a long time with no commit or office call is only noted', async () => {
      const toolResult = { type: 'user', parent_tool_use_id: null, session_id: 's', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] } } as never;
      const out = await runShift(await deps(async function* (_p, o, tools) {
        for (let i = 0; i < 12; i++) { await sleep(20); if (o.abortController?.signal.aborted) throw new Error('aborted'); yield msg.tool('Read', { file_path: 'x' }); yield toolResult; }
        await callTool(tools, 'end_shift', { summary: 'Read a lot.', next_steps: 'None.' });
        yield msg.result();
      }, { limits: { ...fast, stallMs: 100 } }), 1);
      expect(out).toBe('done');
      expect(await sql.q("select 1 from events where kind = 'status' and text like 'No commit or office call%'")).toHaveLength(1);
    });

    it('M10: a job whose role file is gone clears the employee the dispatcher marked queued', async () => {
      await sql.q("update jobs set role = 'gone', employee = 'gone' where id = 1");
      await sql.q("insert into employees (id, role, state, work_item) values ('gone','gone','queued',null)");
      expect(await runShift(await deps(async function* () { throw new Error('must not run'); }), 1)).toBe('no_role');
      expect(await job()).toMatchObject({ state: 'failed' });
      expect((await sql.q<{ state: string }>("select state from employees where id = 'gone'"))[0].state).toBe('off');
    });

    it('M8: writes the running total every 15 seconds and re-reads the gate every minute by default', async () => {
      let n = 0;
      const counting: Sql = { ...sql, q: async (t: string, p?: unknown[]) => { if (/set total_tokens = \$2 where id = \$1 and ended_at is null/.test(t)) n++; return sql.q(t, p); } };
      await runShift({ ...(await deps(async function* (_p, _o, tools) {
        await sleep(300);
        await callTool(tools, 'end_shift', { summary: 'Done.', next_steps: 'None.' });
        yield msg.result();
      })), sql: counting }, 1);
      expect(n).toBe(0); // nothing in 300 ms at a 15-second beat
    });

    it('I8: on Actions, Bash runs in the sandbox: network allowlist, no escape, auth variables denied; none locally', async () => {
      const seen: Options[] = [];
      const capture = (async function* (_p: string, o: Options) { seen.push(o); yield msg.result(); }) as ShiftDeps['run'];
      await runShift(await deps(capture, { sandbox: { liveUrl: 'https://quad.example/app' } }), 1);
      expect(seen[0].sandbox).toEqual({
        enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false,
        network: { allowedDomains: ['registry.npmjs.org', 'quad.example', 'localhost', '127.0.0.1'], strictAllowlist: true, allowLocalBinding: true },
        // Skills load from .claude: no command may write there, whatever the guards miss.
        filesystem: { denyWrite: ['/srv/work/.claude'] },
        credentials: { envVars: [{ name: 'CLAUDE_CODE_OAUTH_TOKEN', mode: 'deny' }, { name: 'ANTHROPIC_API_KEY', mode: 'deny' }] },
      });
      await sql.q("update jobs set state = 'running', started_at = now() where id = 1");
      await runShift(await deps(capture), 1);
      expect(seen[1].sandbox).toBeUndefined();
      expect(sandboxSettings('not a url').network?.allowedDomains).toEqual(['registry.npmjs.org', 'localhost', '127.0.0.1']);
    });

    it('blocks the tool call when a guard hook fails', async () => {
      let o: Record<string, unknown> = {};
      await runShift(await deps(async function* (_p, opts) { o = opts as never; yield msg.result(); }), 1);
      const matchers = Object.values(o.hooks as Record<string, { onFailure?: string }[]>).flat();
      expect(matchers.length).toBeGreaterThan(0);
      for (const m of matchers) expect(m.onFailure).toBe('block');
    });
  });
});

describe('shift reliability (A2)', () => {
  const builderItem = async () => {
    await sql.q("insert into work_items (kind, title, stage, author, owner, branch) values ('idea','Reminders','build','ceo','engineer-1','w/1-reminders')");
    await sql.q("update jobs set role = 'engineer', kind = 'fix', work_item = 1, employee = 'engineer-1' where id = 1");
  };
  const maxTurns = (async function* (_p: string, _o: Options, tools: OfficeTool[]) {
    await callTool(tools, 'set_status', { text: 'Writing the reminder job' });
    await callTool(tools, 'set_status', { text: 'Running the tests' });
    yield msg.say('working');
    yield msg.result('error_max_turns');
  }) as ShiftDeps['run'];
  type Local = Awaited<ReturnType<ReturnType<typeof fakeGitHub>['localChanges']>>;

  describe('unfinished work is saved to the item branch', () => {
    it('pushes new commits through the same vetting as open_change, without a pull request, and says so in the requeue note', async () => {
      await builderItem();
      gh = fakeGitHub({ currentBranch: async () => 'w/1-reminders', localChanges: async () => ({
        files: [{ path: 'src/remind.ts', additions: 5, deletions: 0 }, { path: 'src/remind.test.ts', additions: 9, deletions: 0 }],
        diff: '+++ b/src/remind.ts\n+export const r = 1;', dirty: true, messages: 'Add reminders.\n', head: 'sha2' }) });
      expect(await runShift(await deps(maxTurns), 1)).toBe('max_turns');
      expect(gh.calls).toContain('push w/1-reminders');
      expect(gh.calls.some(c => c.startsWith('pr '))).toBe(false);
      const j = await job();
      expect(j.state).toBe('queued');
      expect(j.note).toMatch(/max_turns/);
      expect(j.note).toMatch(/saved to w\/1-reminders/i);
      expect(j.note).toMatch(/src\/remind\.ts/);
      expect(j.note).toMatch(/Running the tests/);
      expect(j.note).toMatch(/uncommitted changes were lost/i);
      expect(await sql.q('select 1 from reviews')).toHaveLength(0);
    });

    it('saves the work when the shift is stopped by the usage cap too', async () => {
      await builderItem();
      gh = fakeGitHub({ currentBranch: async () => 'w/1-reminders',
        localChanges: async () => ({ files: [{ path: 'src/a.ts', additions: 1, deletions: 0 }], diff: '+ok', dirty: false, messages: 'x\n', head: 'sha2' }) });
      const reset = Math.floor(Date.now() / 1000) + 3600;
      expect(await runShift(await deps(async function* () { yield msg.say('x'); yield msg.limit('rejected', 1, reset); }), 1)).toBe('rate_limited');
      expect(gh.calls).toContain('push w/1-reminders');
      expect((await job()).note).toMatch(/saved to w\/1-reminders/i);
    });

    it('refuses to push a secret, a locked path or another branch, and records why', async () => {
      const cases: [string, Partial<Local>, string, RegExp][] = [
        ['secret in the diff', { diff: '+++ b/src/a.ts\n+const k = "sk-ant-abcdefghijklmnop";' }, 'w/1-reminders', /secret/i],
        ['secret in a commit message', { messages: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789\n' }, 'w/1-reminders', /secret/i],
        ['locked path', { files: [{ path: '.github/workflows/x.yml', additions: 1, deletions: 0 }] }, 'w/1-reminders', /locked/i],
        ['other branch', {}, 'w/9-other', /w\/9-other/],
      ];
      for (const [name, over, branch, why] of cases) {
        sql = await freshNotebook();
        await sql.q("insert into jobs (role, kind, priority, state, employee, started_at) values ('hello','routine:manual',60,'running','hello', now())");
        await builderItem();
        gh = fakeGitHub({ currentBranch: async () => branch, localChanges: async () => ({
          files: [{ path: 'src/a.ts', additions: 1, deletions: 0 }], diff: '+++ b/src/a.ts\n+ok', dirty: false, messages: 'x\n', head: 'sha2', ...over }) });
        await runShift(await deps(maxTurns), 1);
        expect(gh.calls.some(c => c.startsWith('push')), name).toBe(false);
        expect((await job()).note, name).toMatch(/not saved/i);
        expect((await job()).note, name).toMatch(why);
      }
    });

    it('pushes nothing when there is nothing new, and never for a reviewer', async () => {
      await builderItem();
      gh = fakeGitHub({ currentBranch: async () => 'w/1-reminders', localChanges: async () => ({ files: [{ path: 'src/a.ts', additions: 1, deletions: 0 }], diff: '+ok', dirty: false, messages: '', head: 'sha1' }) });
      await runShift(await deps(maxTurns), 1);
      expect(gh.calls.some(c => c.startsWith('push'))).toBe(false);
      expect((await job()).note).toMatch(/no new commits/i);

      await sql.q("update jobs set role = 'code-reviewer', kind = 'check:code-review', employee = 'code-reviewer', state = 'running', started_at = now(), attempts = 0 where id = 1");
      gh = fakeGitHub({ currentBranch: async () => 'w/1-reminders', localChanges: async () => ({ files: [{ path: 'src/a.ts', additions: 1, deletions: 0 }], diff: '+ok', dirty: false, messages: '', head: 'sha9' }) });
      await runShift(await deps(maxTurns), 1);
      expect(gh.calls.some(c => c.startsWith('push'))).toBe(false);
    });
  });

  describe('limits per kind of job', () => {
    const big = new Map(ALL_ROLES);
    big.set('engineer', { ...ALL_ROLES.get('engineer')!, max_turns: 150, shift_token_budget: 1_500_000 });

    it('caps small jobs at the lower of the role and the kind; builds keep the role cap', () => {
      const eng = big.get('engineer')!;
      expect(jobLimits(eng, 'debate')).toEqual({ maxTurns: 15, tokens: 150_000 });
      expect(jobLimits(eng, 'rebuttal')).toEqual({ maxTurns: 15, tokens: 150_000 });
      expect(jobLimits(eng, 'look-back')).toEqual({ maxTurns: 10, tokens: 100_000 });
      expect(jobLimits(eng, 'release-review')).toEqual({ maxTurns: 20, tokens: 200_000 });
      for (const k of ['build', 'fix', 'check:code-review', 'plan', 'routine:sweep']) expect(jobLimits(eng, k), k).toEqual({ maxTurns: 150, tokens: 1_500_000 });
      expect(jobLimits(ALL_ROLES.get('engineer')!, 'debate')).toEqual({ maxTurns: 15, tokens: 100_000 }); // the role is lower
    });

    it('a debate shift runs, reserves and stops by the kind cap', async () => {
      await sql.q("insert into work_items (kind, title, stage, author) values ('idea','x','debate','ceo')");
      await sql.q("update jobs set role = 'engineer', kind = 'debate', work_item = 1, employee = 'engineer-1' where id = 1");
      let o: Options | undefined, reserved = -1;
      const out = await runShift(await deps(async function* (_p, opts) {
        o = opts;
        reserved = Number((await sql.q<{ r: string }>("select tokens->>'reserved' as r from shifts"))[0].r);
        yield msg.say('long', 160_000);
        yield msg.say('more', 1);
      }, { roles: big }), 1);
      expect(o?.maxTurns).toBe(15);
      expect(reserved).toBe(75_000);
      expect(out).toBe('budget');
    });
  });

  describe('a job whose main office call succeeded is done without end_shift', () => {
    it('a check whose review was recorded', async () => {
      await sql.q("insert into work_items (kind, title, stage, author, owner, branch, pr) values ('idea','x','checks','ceo','engineer-1','w/1-x',7)");
      await sql.q("update jobs set role = 'code-reviewer', kind = 'check:code-review', work_item = 1, employee = 'code-reviewer' where id = 1");
      const out = await runShift(await deps(async function* (_p, _o, tools) {
        const r = await callTool(tools, 'submit_review', { work_item: 1, check: 'code-review', verdict: 'pass', findings: [] });
        expect(r.isError).toBeFalsy();
        yield msg.result('error_max_turns');
      }), 1);
      expect(out).toBe('done');
      expect(await job()).toMatchObject({ state: 'done' });
    });

    it('a debate whose argument was recorded; a call on another item does not count', async () => {
      await sql.q("insert into work_items (kind, title, stage, author) values ('idea','x','debate','ceo'), ('idea','y','debate','ceo')");
      await sql.q("update jobs set role = 'product-manager', kind = 'debate', work_item = 1, employee = 'product-manager' where id = 1");
      expect(await runShift(await deps(async function* (_p, _o, tools) {
        await callTool(tools, 'argue', { work_item: 2, position: 'Elsewhere.' });
        yield msg.result();
      }), 1)).toBe('error');
      await sql.q("update jobs set state = 'running', started_at = now() where id = 1");
      expect(await runShift(await deps(async function* (_p, _o, tools) {
        await callTool(tools, 'argue', { work_item: 1, position: 'Yes, because.' });
        yield msg.result();
      }), 1)).toBe('done');
    });

    it('a refused call does not count', async () => {
      await sql.q("insert into work_items (kind, title, stage, author) values ('idea','x','parked','ceo')");
      await sql.q("update jobs set role = 'product-manager', kind = 'debate', work_item = 1, employee = 'product-manager' where id = 1");
      expect(await runShift(await deps(async function* (_p, _o, tools) {
        expect((await callTool(tools, 'argue', { work_item: 1, position: 'Late.' })).isError).toBe(true);
        yield msg.result();
      }), 1)).toBe('error');
    });
  });

  it('prints one summary line with no secrets', async () => {
    const lines: string[] = [];
    await sql.q("insert into work_items (kind, title, stage, author) values ('idea','x','debate','ceo')");
    await sql.q('update jobs set work_item = 1 where id = 1');
    await runShift(await deps(async function* (_p, _o, tools) {
      await callTool(tools, 'end_shift', { summary: 'Done.', next_steps: 'None.' });
      yield msg.result();
    }, { log: (l: string) => lines.push(l), secrets: { oauthToken: 'OAUTH-SECRET' } }), 1);
    expect(lines).toEqual(['shift summary: role=hello kind=routine:manual item=#1 outcome=done turns=3 tokens=200 cache_read=500 cache_write=30 cost=$0.0100']);
  });

  it('loads the project skills, and refuses the shell commands a skill would run', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'skills-'));
    for (const n of ['review-checklist', 'quad-stack']) {
      await mkdir(join(dir, '.claude/skills', n), { recursive: true });
      await writeFile(join(dir, '.claude/skills', n, 'SKILL.md'), `---\nname: ${n}\ndescription: x\n---\n`);
    }
    await mkdir(join(dir, '.claude/skills/no-skill-file'), { recursive: true });
    let o: Options | undefined;
    await runShift(await deps(async function* (_p, opts) { o = opts; yield msg.result(); }, { workDir: dir }), 1);
    expect(o?.tools).toContain('Skill');
    expect([...(o?.skills as string[])].sort()).toEqual(['quad-stack', 'review-checklist']);
    expect(o?.settingSources).toEqual(['project']);
    expect((o?.env as Record<string, string>).CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).toBeUndefined();
    const h = o!.hooks!.PreSkillShellCommand![0].hooks[0];
    const r = await h({ hook_event_name: 'PreSkillShellCommand', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 'k', command_name: 'quad-stack',
      invoked_by: 'claude', session_id: 's', transcript_path: '', cwd: dir } as never, 'k', { signal: new AbortController().signal });
    expect(r).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
  });

  describe('the local database for local-db roles', () => {
    const qa = new Map(ALL_ROLES);
    qa.set('qa-tester', { ...ALL_ROLES.get('qa-tester')!, needs: ['local-db'] });
    beforeEach(async () => { await sql.q("update jobs set role = 'qa-tester', employee = 'qa-tester' where id = 1"); });

    it('when the self-check failed: one alert, and the employee is told the backend is unavailable', async () => {
      for (let i = 0; i < 2; i++) {
        await sql.q("update jobs set state = 'running', started_at = now(), attempts = 0 where id = 1");
        let prompt = '';
        await runShift(await deps(async function* (p, _o, tools) {
          prompt = p;
          await callTool(tools, 'end_shift', { summary: 'Done.', next_steps: 'None.' });
          yield msg.result();
        }, { roles: qa, localDb: { ok: false, detail: 'curl exit 7' } }), 1);
        expect(prompt).toMatch(/local backend is unavailable this shift/i);
      }
      const alerts = await sql.q<{ body: string }>("select body from messages where kind = 'alert'");
      expect(alerts).toHaveLength(1);
      expect(alerts[0].body).toMatch(/local test database/i);
    });

    it('when it works: the employee is told how to reach it from the command sandbox', async () => {
      let prompt = '';
      await runShift(await deps(async function* (p) { prompt = p; yield msg.result(); }, { roles: qa, localDb: { ok: true } }), 1);
      expect(prompt).toMatch(/with-local-db/);
      expect(await sql.q("select 1 from messages where kind = 'alert'")).toHaveLength(0);
    });

    it('a report from inside the sandbox that the database is unreachable is recorded once', async () => {
      await runShift(await deps(async function* (_p, o) {
        const post = o.hooks!.PostToolUse![0].hooks[0];
        for (let i = 0; i < 2; i++)
          await post({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'with-local-db npm test' },
            tool_response: { stdout: '', stderr: 'with-local-db: the local database is unreachable from the command sandbox' },
            tool_use_id: 'b', session_id: 's', transcript_path: '', cwd: '/srv/work' } as never, 'b', { signal: new AbortController().signal });
        yield msg.result();
      }, { roles: qa, localDb: { ok: true } }), 1);
      expect(await sql.q("select 1 from messages where kind = 'alert'")).toHaveLength(1);
    });

    it('roles without local-db are told nothing', async () => {
      await sql.q("update jobs set role = 'hello', employee = 'hello' where id = 1");
      let prompt = '';
      await runShift(await deps(async function* (p) { prompt = p; yield msg.result(); }, { localDb: { ok: false, detail: 'x' } }), 1);
      expect(prompt).not.toMatch(/local backend|with-local-db/);
    });
  });
});
