import { describe, it, expect } from 'vitest';
import { freshNotebook, fakeGitHub, ALL_ROLES } from './helpers.js';
import { officeTools } from '../src/office.js';
import { buildBriefing } from '../src/briefing.js';
import { loadChecks } from '../src/checks.js';
import { getJob } from '../src/jobs.js';
import type { Ctx } from '../src/actions.js';

const ctxFor = async (employee: string): Promise<Ctx> => ({ sql: await freshNotebook(), gh: fakeGitHub(), cfg: await loadChecks(), roles: ALL_ROLES,
  employee, role: ALL_ROLES.get(employee.replace(/-\d+$/, ''))!, release: async () => 'released' });
const names = (ctx: Ctx) => officeTools(ctx, { progress() {}, end() {} }).map(t => t.name);

describe('office tools', () => {
  it('each role sees only its tools', async () => {
    const eng = names(await ctxFor('engineer-1'));
    expect(eng).toContain('open_change');
    expect(eng).not.toContain('decide');
    expect(eng).not.toContain('submit_review');
    expect(eng).not.toContain('release');
    expect(names(await ctxFor('code-reviewer'))).toContain('submit_review');
    expect(names(await ctxFor('ceo'))).toEqual(expect.arrayContaining(['decide', 'set_roadmap', 'rule_on_finding']));
    expect(names(await ctxFor('release-manager'))).toEqual(expect.arrayContaining(['release', 'revert']));
    expect(names(await ctxFor('chief-of-staff'))).toContain('reopen');
    expect(eng).not.toContain('revert');
    expect(eng).not.toContain('reopen');
  });

  it('refusals come back as tool errors; work counts as progress; end_shift reports', async () => {
    const ctx = await ctxFor('ceo');
    let progress = 0; let ended = '';
    const tools = officeTools(ctx, { progress: () => { progress++; }, end: (s, n) => { ended = `${s} | ${n}`; } });
    const t = (n: string) => tools.find(x => x.name === n)!;
    const bad = await t('decide').handler({ work_item: 99, verdict: 'approve', reason: 'x' }, {});
    expect(bad).toMatchObject({ isError: true });
    expect(String((bad.content[0] as { text: string }).text)).toMatch(/no work item #99/);
    await t('set_status').handler({ text: 'Planning the week' }, {});
    expect(progress).toBe(0);
    await t('post').handler({ text: 'Weekly plan posted.' }, {});
    expect(progress).toBe(1);
    await t('end_shift').handler({ summary: 'Planned.', next_steps: 'None.' }, {});
    expect(ended).toBe('Planned. | None.');
  });
});

describe('briefing', () => {
  it('puts the handbook and role in the system prompt and the job in the first message', async () => {
    const ctx = await ctxFor('code-reviewer');
    await ctx.sql.q("insert into work_items (kind, title, body, stage, author, owner, branch, pr) values ('idea','Planner tweak','Fix the planner','checks','ceo','engineer-1','w/1-x',7)");
    await ctx.sql.q("insert into jobs (role, kind, priority, work_item) values ('code-reviewer','check:code-review',20,1)");
    await ctx.sql.q("insert into notebooks (employee, body) values ('code-reviewer','Watch for empty lists.')");
    const b = await buildBriefing(ctx.sql, await getJob(ctx.sql, 1), ctx.role, 'code-reviewer', '# HANDBOOK', new Date('2027-01-05T12:00:00Z'));
    expect(b.system).toMatch(/^# HANDBOOK/);
    expect(b.system).toMatch(/You are the code-reviewer\./);
    expect(b.prompt).toMatch(/Job #1: check:code-review/);
    expect(b.prompt).toMatch(/code-review check only/);
    expect(b.prompt).toMatch(/#1 Planner tweak/);
    expect(b.prompt).toMatch(/Watch for empty lists\./);
    expect(b.prompt).toMatch(/2027-01-05/);
  });
});
