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

  it("CI retries the engine's own tests once", async () => {
    expect((await step('ci.yml', 'Test the company engine')).run).toMatch(/npm test -- --retry=1/);
  });
});
