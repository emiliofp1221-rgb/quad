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

  it('wake.yml: one sleeping waker at a time, gated, bounded under the 6-hour limit, then it starts the dispatcher', async () => {
    const w = parse(await raw('wake.yml')) as Workflow & { on: Record<string, unknown>; concurrency: unknown; permissions: unknown };
    const j = Object.values(w.jobs)[0] as { if?: string; steps: Step[]; 'timeout-minutes': number };
    expect(Object.keys(w.on)).toEqual(['workflow_dispatch']);
    expect(w.concurrency).toEqual({ group: 'wake', 'cancel-in-progress': true });
    expect(w.permissions).toEqual({ actions: 'write' });
    expect(j.if).toBe("github.repository == 'emiliofp1221-rgb/quad' && vars.COMPANY_ENABLED == 'true'");
    expect(j['timeout-minutes']).toBeLessThan(360);
    const s = j.steps[0];
    expect(j.steps).toHaveLength(1);
    expect(s.env?.AT).toBe('${{ inputs.at }}'); // never interpolated into the script
    expect(s.run).not.toMatch(/\$\{\{/);
    expect(s.run).toMatch(/=~ \^\[0-9\]\{4\}/);
    expect(s.run).toMatch(/if \[ "\$wait" -gt 18000 \]; then wait=18000; fi/);
    expect(s.run).toMatch(/gh workflow run dispatch\.yml --repo "\$REPO" --ref main\s*$/);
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
    for (const f of ['ci.yml', 'dispatch.yml', 'nightly.yml', 'shift.yml', 'wake.yml']) expect(Object.keys((parse(await raw(f)) as { on: object }).on), f).not.toContain('pull_request_target');
  });

  it("CI retries the engine's own tests once", async () => {
    expect((await step('ci.yml', 'Test the company engine')).run).toMatch(/npm test -- --retry=1/);
  });
});
