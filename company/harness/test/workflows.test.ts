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
