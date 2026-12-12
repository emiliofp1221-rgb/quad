import { describe, it, expect, beforeEach } from 'vitest';
import { freshNotebook, fakeGitHub, ALL_ROLES } from './helpers.js';
import * as A from '../src/actions.js';
import { loadChecks } from '../src/checks.js';
import type { Sql } from '../src/db.js';
import type { WorkItem } from '../src/types.js';

let sql: Sql;
const cfgP = loadChecks();
const as = async (employee: string): Promise<A.Ctx> => ({ sql, gh: fakeGitHub(), cfg: await cfgP, roles: ALL_ROLES, employee,
  role: ALL_ROLES.get(employee.replace(/-\d+$/, ''))!, release: async () => 'released' });
const jobs = () => sql.q<{ role: string; kind: string; employee: string | null }>("select role, kind, employee from jobs where state = 'queued' order by id");

beforeEach(async () => { sql = await freshNotebook(); });

describe('ideas and debate', () => {
  it('filing an idea opens a debate with the right people', async () => {
    const msg = await A.fileIdea(await as('user-tester'), { title: 'Deadline reminders', problem: 'Students miss deadlines', who: 'students', evidence: 'Weekly test: missed 2 of 5', size: 'medium', touches_data: true, changes_screens: true });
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

describe('a panel that fits the pitch', () => {
  const pitch = { title: 'Pitch', problem: 'p', who: 'w', evidence: 'e' };
  const panel = async () => (await jobs()).filter(j => j.kind === 'debate').map(j => j.role);

  it('always the devil\'s advocate and the product manager; the architect unless small; the designer when it changes screens; counsel for data', async () => {
    await A.fileIdea(await as('user-tester'), { ...pitch, size: 'small', touches_data: false, changes_screens: false });
    expect(await panel()).toEqual(['devils-advocate', 'product-manager']);
    await sql.q("update jobs set state = 'done'");
    await A.fileIdea(await as('user-tester'), { ...pitch, title: 'Second', size: 'medium', touches_data: false, changes_screens: false });
    expect(await panel()).toEqual(['devils-advocate', 'product-manager', 'architect']);
    await sql.q("update jobs set state = 'done'");
    await A.fileIdea(await as('user-tester'), { ...pitch, title: 'Third', size: 'small', touches_data: true, changes_screens: true });
    expect(await panel()).toEqual(['devils-advocate', 'product-manager', 'product-designer', 'counsel']);
    const rows = await sql.q<{ changes_screens: boolean }>('select changes_screens from work_items order by id');
    expect(rows.map(r => r.changes_screens)).toEqual([false, false, true]);
  });

  it('the pitcher is not on its own panel, and changes_screens defaults to true when unknown', async () => {
    await A.fileIdea(await as('product-designer'), { ...pitch, size: 'large', touches_data: false });
    expect(await panel()).toEqual(['devils-advocate', 'product-manager', 'architect']);
    expect((await sql.q<{ changes_screens: boolean }>('select changes_screens from work_items'))[0].changes_screens).toBe(true);
  });

  it('startDebate and startTriage start the same work for an item the owner filed', async () => {
    const [idea] = await sql.q<WorkItem>("insert into work_items (kind, title, body, stage, author, size, touches_data) values ('idea','Owner idea','b','debate','owner','small',true) returning *");
    const [bug] = await sql.q<WorkItem>("insert into work_items (kind, title, body, stage, author, size) values ('bug','Owner bug','b','decided','owner','small') returning *");
    await A.startDebate({ sql, roles: ALL_ROLES }, idea, null);
    await A.startTriage({ sql, roles: ALL_ROLES }, bug);
    expect((await jobs()).map(j => `${j.role}:${j.kind}`)).toEqual(
      ['devils-advocate:debate', 'product-manager:debate', 'product-designer:debate', 'counsel:debate', 'product-manager:triage']);
  });
});

describe('duplicates', () => {
  it('refuses a bug or idea whose title matches an open item, ignoring case, punctuation and spacing', async () => {
    await A.fileBug(await as('engineer-1'), { title: 'Planner crashes on load', details: 'TypeError' });
    await expect(A.fileBug(await as('engineer-2'), { title: '  planner CRASHES, on load! ', details: 'Same' })).rejects.toThrow(/#1 .*Planner crashes on load/);
    await expect(A.fileIdea(await as('ceo'), { title: 'Planner crashes on-load', problem: 'p', who: 'w', evidence: 'e', size: 'small', touches_data: false }))
      .rejects.toThrow(/#1/);
    await sql.q("update work_items set stage = 'released'");
    expect(await A.fileBug(await as('engineer-2'), { title: 'Planner crashes on load', details: 'Again' })).toMatch(/#2/);
  });
});

describe('approving a bug and planning it in one shift', () => {
  it('a bug approved in a triage shift queues no separate plan job; the product manager writes the plan in the same shift', async () => {
    await A.fileBug(await as('site-watcher'), { title: 'Planner crashes', details: 'TypeError on load' });
    await sql.q("update jobs set state = 'running' where kind = 'triage'");
    expect(await A.decide(await as('product-manager'), 1, 'approve', 'Real crash.')).toMatch(/write_plan/);
    expect(await jobs()).toEqual([]);
    await A.writePlan(await as('product-manager'), 1, { part: 'product', plan: 'Done when it loads.', size: 'small', needs_design: false });
    expect(await jobs()).toEqual([{ role: 'engineer', kind: 'build', employee: null }]);
  });

  it('outside a triage shift an approved bug still gets its plan job', async () => {
    await A.fileBug(await as('site-watcher'), { title: 'Planner crashes', details: 'TypeError on load' });
    await sql.q("update jobs set state = 'done'");
    await A.decide(await as('product-manager'), 1, 'approve', 'Real crash.');
    expect((await jobs()).map(j => j.kind)).toEqual(['plan']);
  });
});

describe('conditions and dependencies carry forward', () => {
  it('a decision\'s conditions are stored and shown under their own heading', async () => {
    await A.fileIdea(await as('user-tester'), { title: 't', problem: 'p', who: 'w', evidence: 'e', size: 'small', touches_data: false });
    await A.decide(await as('ceo'), 1, 'approve', 'Good.', ['Works with a keyboard', 'No new table']);
    const [w] = await sql.q<{ conditions: string[] }>('select conditions from work_items');
    expect(w.conditions).toEqual(['Works with a keyboard', 'No new table']);
    const text = await A.itemText(sql, 1);
    expect(text).toMatch(/## Conditions of approval\n- Works with a keyboard\n- No new table/);
    expect((await sql.q<{ body: string }>("select body from messages where kind = 'summary'"))[0].body).toMatch(/Works with a keyboard/);
  });

  it('the technical plan records what the work depends on', async () => {
    await sql.q("insert into work_items (kind, title, stage, author) values ('idea','Base','build','ceo')");
    await A.fileIdea(await as('user-tester'), { title: 'On top', problem: 'p', who: 'w', evidence: 'e', size: 'medium', touches_data: false });
    await A.decide(await as('ceo'), 2, 'approve', 'ok');
    await A.writePlan(await as('product-manager'), 2, { part: 'product', plan: 'Done when X.', size: 'medium', needs_design: false });
    await expect(A.writePlan(await as('architect'), 2, { part: 'technical', plan: 'p', depends_on: [9] })).rejects.toThrow(/no work item #9/);
    await expect(A.writePlan(await as('architect'), 2, { part: 'technical', plan: 'p', depends_on: [2] })).rejects.toThrow(/itself/);
    await A.writePlan(await as('architect'), 2, { part: 'technical', plan: 'Build on #1.', depends_on: [1] });
    expect((await sql.q<{ depends_on: number[] }>('select depends_on from work_items where id = 2'))[0].depends_on).toEqual([1]);
    expect(await A.itemText(sql, 2)).toMatch(/Depends on: #1 \(build\)/);
  });
});

describe('look-backs', () => {
  it('posting on the item clears a look-back the builder owes', async () => {
    await sql.q("insert into work_items (kind, title, stage, author, owner, lookback_owed, lookback_since) values ('idea','t','released','ceo','engineer-1','engineer-1', now())");
    await A.post(await as('engineer-2'), 1, 'Nice work.');
    expect((await sql.q<{ lookback_owed: string | null }>('select lookback_owed from work_items'))[0].lookback_owed).toBe('engineer-1');
    await A.post(await as('engineer-1'), 1, 'Went well: tests. Did not: CI. Change: smaller PRs.');
    expect((await sql.q<{ lookback_owed: string | null }>('select lookback_owed from work_items'))[0].lookback_owed).toBeNull();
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

  it('append_notebook adds an entry without rewriting, and refuses past 2,000 words', async () => {
    await A.appendNotebook(await as('ceo'), 'npm test needs npm ci first.');
    await A.writeNotebook(await as('ceo'), 'Remember the roadmap.');
    await A.appendNotebook(await as('ceo'), 'I owe #3 a look-back.');
    const [n] = await sql.q<{ body: string }>("select body from notebooks where employee = 'ceo'");
    expect(n.body).toMatch(/^Remember the roadmap\.\n.*I owe #3 a look-back\.$/);
    await A.writeNotebook(await as('ceo'), 'word '.repeat(1995));
    await expect(A.appendNotebook(await as('ceo'), 'one two three four five six seven')).rejects.toThrow(/write_notebook/);
  });
});
