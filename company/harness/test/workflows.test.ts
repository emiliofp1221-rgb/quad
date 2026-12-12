import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';

type Step = { name?: string; run?: string; uses?: string; if?: string; with?: Record<string, unknown>; env?: Record<string, string>; id?: string };
type Workflow = { jobs: Record<string, { if?: string; steps: Step[] }> };
const raw = (f: string) => readFile(new URL(`../../../.github/workflows/${f}`, import.meta.url), 'utf8');
const wf = async (f: string) => parse(await raw(f)) as Workflow;
const job = async (f: string) => Object.values((await wf(f)).jobs)[0];
const step = async (f: string, name: string) => (await job(f)).steps.find(s => s.name === name)!;

describe('workflows', () => {
  it('runs the company only when the owner has opened the run gate (COMPANY_ENABLED), and never on forks', async () => {
    for (const f of ['dispatch.yml', 'nightly.yml', 'shift.yml'])
      expect((await job(f)).if, f).toBe("github.repository == 'emiliofp1221-rgb/quad' && vars.COMPANY_ENABLED == 'true'");
  });

  it('shift.yml refuses to start when the worker could write a program the harness runs', async () => {
    const run = (await step('shift.yml', 'Worker user and clones')).run!;
    expect(run).toMatch(/for d in \/opt\/hostedtoolcache "\$NODE_DIR" \/usr\/local\/bin; do/);
    expect(run).toMatch(/-writable -print -quit/);
  });

  it('shift.yml never writes .env.local through a committed link, and never follows links in chown', async () => {
    const run = (await step('shift.yml', 'Hand the work clone to the worker')).run!;
    const rm = run.indexOf('sudo rm -rf -- "$WORK_DIR/.env.local"'), install = run.indexOf('sudo install -T ');
    expect(rm).toBeGreaterThan(-1);
    expect(install).toBeGreaterThan(rm);
    expect(run).toMatch(/sudo chown -R -P -h /);
  });

  it('nightly installs the engine before any token exists, and prunes even after a failed backup', async () => {
    const steps = (await job('nightly.yml')).steps;
    const install = steps.findIndex(s => s.name === 'Install the engine');
    const token = steps.findIndex(s => s.uses?.startsWith('actions/create-github-app-token'));
    expect(install).toBeGreaterThan(-1);
    expect(token).toBeGreaterThan(install);
    const prune = steps.find(s => s.name === 'Prune old events')!;
    expect(prune.if).toBe('always()');
    expect(prune.env?.BACKUP_OK).toBe("${{ steps.push.outcome == 'success' }}");
    expect(steps.find(s => s.name === 'Push the backup')!.id).toBe('push');
  });

  it('I8: shift.yml installs bubblewrap and refuses to start unless the worker can sandbox a command', async () => {
    const steps = (await job('shift.yml')).steps;
    const i = steps.findIndex(s => s.name === 'Command sandbox for the worker');
    const run = steps[i].run!;
    expect(run).toMatch(/apt-get install -y -qq bubblewrap socat/);
    expect(run).toMatch(/apparmor_parser -r \/etc\/apparmor\.d\/bwrap/);
    expect(run).toMatch(/if ! as_worker bwrap .*--unshare-pid .* true; then[\s\S]*exit 1/);
    // Before anything runs as the worker in the shift.
    expect(i).toBeLessThan(steps.findIndex(s => s.name === 'Run the shift'));
  });

  it('metrics.yml measures each app change on main with no secrets, and records it from a separate job', async () => {
    const text = await raw('metrics.yml');
    const w = parse(text) as Workflow & { on: Record<string, { branches?: string[]; paths?: string[] }>; permissions: Record<string, string>;
      jobs: Record<string, { if?: string; needs?: string; permissions?: Record<string, string>; steps: Step[] }> };
    // Pushes to main only: never pull requests, never a trigger that runs a fork's code with secrets.
    expect(Object.keys(w.on)).toEqual(['push']);
    expect(w.on.push.branches).toEqual(['main']);
    expect(w.on.push.paths).toEqual(expect.arrayContaining(['src/**', 'api/**', 'index.html', 'public/**', 'package*.json', 'vite.config.ts']));
    expect(w.permissions).toEqual({ contents: 'read' });
    const { measure, record } = w.jobs;
    for (const j of [measure, record]) {
      expect(j.if).toBe("github.repository == 'emiliofp1221-rgb/quad' && vars.COMPANY_ENABLED == 'true'");
      expect(j.permissions ?? {}).toEqual({});
    }
    expect(record.needs).toBe('measure');
    // The job that installs and runs the app's code never sees a secret.
    expect(JSON.stringify(measure)).not.toMatch(/secrets\./);
    // Every action is pinned to a full commit SHA, and no checkout keeps its credentials.
    for (const s of [...measure.steps, ...record.steps].filter(s => s.uses)) {
      expect(s.uses, s.uses).toMatch(/^[\w-]+\/[\w-]+@[0-9a-f]{40}( |$)/);
      if (s.uses!.startsWith('actions/checkout')) expect(s.with?.['persist-credentials']).toBe(false);
    }
    // The record job installs the engine before the notebook's secret appears, and only the record step has it.
    const withSecrets = record.steps.filter(s => JSON.stringify(s).includes('secrets.'));
    expect(withSecrets.map(s => s.name)).toEqual(['Record the numbers']);
    expect(record.steps.findIndex(s => s.name === 'Install the engine')).toBeLessThan(record.steps.indexOf(withSecrets[0]));
    expect(text).not.toMatch(/pull_request/);
  });

  it('wake.yml: one sleeping waker at a time, gated, bounded under the 6-hour limit, then it starts the dispatcher', async () => {
    const w = parse(await raw('wake.yml')) as Workflow & { on: Record<string, unknown>; concurrency: unknown; permissions: unknown };
    const j = Object.values(w.jobs)[0] as { if?: string; steps: Step[]; 'timeout-minutes': number };
    expect(Object.keys(w.on)).toEqual(['workflow_dispatch']);
    expect(w.concurrency).toEqual({ group: 'wake', 'cancel-in-progress': true });
    expect(w.permissions).toEqual({ actions: 'write' });
    // Not behind the company's switch: what it starts is, and the chain must survive the switch going off and on.
    expect(j.if).toBe("github.repository == 'emiliofp1221-rgb/quad'");
    expect(j['timeout-minutes']).toBeLessThan(360);
    const s = j.steps[0];
    expect(j.steps).toHaveLength(1);
    expect(s.env?.AT).toBe('${{ inputs.at }}'); // never interpolated into the script
    expect(s.run).not.toMatch(/\$\{\{/);
    expect(s.run).toMatch(/=~ \^\[0-9\]\{4\}/);
    expect(s.run).toMatch(/if \[ "\$wait" -gt 18000 \]; then wait=18000; fi/);
    // It starts the dispatcher, then (last: this cancels the run) its own successor an hour out, whatever the first did.
    expect(s.run).toMatch(/gh workflow run dispatch\.yml --repo "\$REPO" --ref main \|\| echo/);
    expect(s.run).toMatch(/gh workflow run wake\.yml --repo "\$REPO" --ref main -f at="\$\(date -u -d '\+60 minutes' \+%Y-%m-%dT%H:%M:%SZ\)"\s*$/);
    expect(s.run!.indexOf('wake.yml')).toBeGreaterThan(s.run!.indexOf('dispatch.yml'));
    expect(await raw('wake.yml')).not.toMatch(/secrets\./);
  });

  it('dispatch.yml closes fork pull requests in its own job, with no checkout, and nothing uses pull_request_target', async () => {
    const w = parse(await raw('dispatch.yml')) as { jobs: Record<string, { if?: string; permissions?: unknown; steps: Step[] }> };
    const o = w.jobs.outsiders;
    expect(Object.keys(w.jobs)[0]).toBe('dispatch');
    expect(o.if).toBe("github.repository == 'emiliofp1221-rgb/quad' && vars.COMPANY_ENABLED == 'true'");
    expect(o.permissions).toEqual({ 'pull-requests': 'write' });
    expect(o.steps.every(s => !s.uses)).toBe(true);
    expect(o.steps[0].run).toMatch(/select\(\.isCrossRepository\)/);
    for (const f of ['ci.yml', 'dispatch.yml', 'metrics.yml', 'nightly.yml', 'shift.yml', 'wake.yml']) expect(Object.keys((parse(await raw(f)) as { on: object }).on), f).not.toContain('pull_request_target');
  });

  it('A2: shift.yml gives sandboxed commands a root-owned way to the local database, and checks the database as the worker', async () => {
    const steps = (await job('shift.yml')).steps as (Step & { 'continue-on-error'?: boolean })[];
    const sandbox = steps.find(s => s.name === 'Command sandbox for the worker')!.run!;
    expect(sandbox).toMatch(/sudo tee \/usr\/local\/bin\/with-local-db/);
    expect(sandbox).toMatch(/PROXY:\$phost:127\.0\.0\.1:54321/);
    expect(sandbox).toMatch(/sudo chown root:root \/usr\/local\/bin\/with-local-db/);
    expect(sandbox).toMatch(/the local database is unreachable from the command sandbox/);
    const db = steps.findIndex(s => s.name === 'Throwaway local database');
    const check = steps.findIndex(s => s.name === 'Check the local database');
    expect(steps[db]['continue-on-error']).toBe(true);
    expect(check).toBeGreaterThan(db);
    expect(check).toBeLessThan(steps.findIndex(s => s.name === 'Run the shift'));
    expect(steps[check].if).toBe("contains(inputs.needs, 'local-db')");
    expect(steps[check].run).toMatch(/sudo -n -u "\$WORKER_USER"[\s\S]*curl[\s\S]*LOCAL_DB_CHECK=ok" >> "\$GITHUB_ENV"/);
  });

  it('A2: shift.yml no longer passes CODE_MODE, which does nothing headless', async () => {
    expect(await raw('shift.yml')).not.toMatch(/CODE_MODE/);
  });

  it("CI retries the engine's own tests once", async () => {
    expect((await step('ci.yml', 'Test the company engine')).run).toMatch(/npm test -- --retry=1/);
  });
});
