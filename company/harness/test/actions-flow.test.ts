import { describe, it, expect, beforeEach } from 'vitest';
import { freshNotebook, fakeGitHub, ALL_ROLES } from './helpers.js';
import * as A from '../src/actions.js';
import { loadChecks } from '../src/checks.js';
import type { Sql } from '../src/db.js';

let sql: Sql;
const cfgP = loadChecks();
const as = async (employee: string): Promise<A.Ctx> => ({ sql, gh: fakeGitHub(), cfg: await cfgP, roles: ALL_ROLES, employee,
  role: ALL_ROLES.get(employee.replace(/-\d+$/, ''))!, release: async () => 'released' });
const jobs = () => sql.q<{ role: string; kind: string; employee: string | null }>("select role, kind, employee from jobs where state = 'queued' order by id");

beforeEach(async () => { sql = await freshNotebook(); });

describe('ideas and debate', () => {
  it('filing an idea opens a debate with the right people', async () => {
    const msg = await A.fileIdea(await as('user-tester'), { title: 'Deadline reminders', problem: 'Students miss deadlines', who: 'students', evidence: 'Weekly test: missed 2 of 5', size: 'medium', touches_data: true });
    expect(msg).toMatch(/#1/);
    expect((await jobs()).map(j => j.role)).toEqual(['devils-advocate', 'product-manager', 'architect', 'product-designer', 'counsel']);
    const [w] = await sql.q<{ stage: string; author: string }>('select stage, author from work_items');
    expect(w).toEqual({ stage: 'debate', author: 'user-tester' });
  });

  it("the devil's advocate gets a rebuttal from the author, and nobody argues more than twice", async () => {
    await A.fileIdea(await as('user-tester'), { title: 't', problem: 'p', who: 'w', evidence: 'e', size: 'small', touches_data: false });
    const da = await as('devils-advocate');
    await A.argue(da, 1, 'Students already get email reminders.');
    expect((await jobs()).at(-1)).toEqual({ role: 'user-tester', kind: 'rebuttal', employee: 'user-tester' });
    await A.argue(da, 1, 'Second point.');
    await expect(A.argue(da, 1, 'Third point.')).rejects.toThrow(A.Refusal);
  });

  it('only the CEO decides ideas; approval sends it to planning with a logged reason', async () => {
    await A.fileIdea(await as('user-tester'), { title: 't', problem: 'p', who: 'w', evidence: 'e', size: 'small', touches_data: false });
    await expect(A.decide(await as('product-manager'), 1, 'approve', 'r')).rejects.toThrow(A.Refusal);
    await A.decide(await as('ceo'), 1, 'approve', 'Clear evidence from testing.');
    const [w] = await sql.q<{ stage: string }>('select stage from work_items');
    expect(w.stage).toBe('plan');
    const [d] = await sql.q<{ what: string; why: string }>('select what, why from decisions');
    expect(d).toEqual({ what: 'approve #1', why: 'Clear evidence from testing.' });
    expect((await jobs()).at(-1)).toMatchObject({ role: 'product-manager', kind: 'plan' });
  });

  it('bugs skip debate and the product manager may decide them', async () => {
    await A.fileBug(await as('site-watcher'), { title: 'Planner crashes', details: 'TypeError on load' });
    expect((await jobs())[0]).toMatchObject({ role: 'product-manager', kind: 'triage' });
    await A.decide(await as('product-manager'), 1, 'approve', 'Real crash.');
    const [w] = await sql.q<{ stage: string }>('select stage from work_items');
    expect(w.stage).toBe('plan');
  });
});

describe('plans and design', () => {
  async function approved(size: 'small' | 'medium') {
    await A.fileIdea(await as('user-tester'), { title: 't', problem: 'p', who: 'w', evidence: 'e', size, touches_data: false });
    await A.decide(await as('ceo'), 1, 'approve', 'ok');
    await sql.q("update jobs set state = 'done'");
  }

  it('a small plan without design goes straight to build', async () => {
    await approved('small');
    await A.writePlan(await as('product-manager'), 1, { part: 'product', plan: 'Done when X.', size: 'small', needs_design: false });
    expect(await jobs()).toEqual([{ role: 'engineer', kind: 'build', employee: null }]);
  });

  it('a medium plan goes to the architect, then to design', async () => {
    await approved('medium');
    await A.writePlan(await as('product-manager'), 1, { part: 'product', plan: 'Done when X.', size: 'medium', needs_design: true });
    expect((await jobs()).map(j => j.kind)).toEqual(['tech-plan']);
    await sql.q("update jobs set state = 'done'");
    await A.writePlan(await as('architect'), 1, { part: 'technical', plan: 'Add a table.' });
    expect((await jobs()).map(j => `${j.role}:${j.kind}`)).toEqual(['product-designer:design']);
    await A.writeDesign(await as('product-designer'), 1, 'A card on the dashboard.');
    expect((await jobs()).at(-1)).toMatchObject({ role: 'design-critic', kind: 'check:design' });
  });

  it('notebooks are capped at 2,000 words', async () => {
    await expect(A.writeNotebook(await as('ceo'), 'word '.repeat(2001))).rejects.toThrow(A.Refusal);
    await A.writeNotebook(await as('ceo'), 'Remember the roadmap.');
    const [n] = await sql.q<{ body: string }>("select body from notebooks where employee = 'ceo'");
    expect(n.body).toBe('Remember the roadmap.');
  });
});
