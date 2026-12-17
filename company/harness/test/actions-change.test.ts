import { describe, it, expect, beforeEach } from 'vitest';
import { freshNotebook, fakeGitHub, ALL_ROLES } from './helpers.js';
import * as A from '../src/actions.js';
import { loadChecks } from '../src/checks.js';
import type { Sql } from '../src/db.js';
import type { GitHubPort } from '../src/github.js';

let sql: Sql;
let gh: ReturnType<typeof fakeGitHub>;
const cfgP = loadChecks();
const as = async (employee: string, g: GitHubPort = gh, checkedOutSha: string | null = 'sha1'): Promise<A.Ctx> => ({ sql, gh: g, cfg: await cfgP, roles: ALL_ROLES, employee,
  role: ALL_ROLES.get(employee.replace(/-\d+$/, ''))!, release: async () => 'released', checkedOutSha });
const queued = async () => (await sql.q<{ role: string; kind: string; employee: string | null }>("select role, kind, employee from jobs where state = 'queued' order by id"))
  .map(j => `${j.role}:${j.kind}${j.employee ? '@' + j.employee : ''}`);
const block = [{ where: 'src/app/PlannerPage.tsx:12', why: 'Crashes when the list is empty', fix: 'Guard the empty case' }];

beforeEach(async () => {
  sql = await freshNotebook();
  gh = fakeGitHub();
  await sql.q("insert into work_items (kind, title, stage, author, owner, branch) values ('idea','Planner tweak','build','ceo','engineer-1','w/1-test')");
});

describe('open_change', () => {
  it('pushes, opens the PR and queues every owed check', async () => {
    const msg = await A.openChange(await as('engineer-1'), { work_item: 1, title: 'Planner tweak', summary: 'Small fix.' });
    expect(msg).toMatch(/PR #7/);
    expect(gh.calls).toEqual(['push w/1-test', 'pr w/1-test']);
    expect(await queued()).toEqual(['code-reviewer:check:code-review', 'qa-tester:check:tests']);
    const [w] = await sql.q<{ stage: string; pr: number }>('select stage, pr from work_items');
    expect(w).toEqual({ stage: 'checks', pr: 7 });
  });

  it('refuses uncommitted work, locked files, secrets and other people\'s items', async () => {
    const dirty = fakeGitHub({ localChanges: async () => ({ files: [{ path: 'a.ts', additions: 1, deletions: 0 }], diff: '', dirty: true, messages: '' }) });
    await expect(A.openChange(await as('engineer-1', dirty), { work_item: 1, title: 't', summary: 's' })).rejects.toThrow(/Commit/);
    const locked = fakeGitHub({ localChanges: async () => ({ files: [{ path: '.github/workflows/ci.yml', additions: 1, deletions: 0 }], diff: '', dirty: false, messages: '' }) });
    await expect(A.openChange(await as('engineer-1', locked), { work_item: 1, title: 't', summary: 's' })).rejects.toThrow(/locked/);
    const secret = fakeGitHub({ localChanges: async () => ({ files: [{ path: 'src/x.ts', additions: 1, deletions: 0 }], diff: 'diff --git a/src/x.ts b/src/x.ts\n+++ b/src/x.ts\n+const k = "sk-ant-api03-abcdefghijklmnop";', dirty: false, messages: '' }) });
    await expect(A.openChange(await as('engineer-1', secret), { work_item: 1, title: 't', summary: 's' })).rejects.toThrow(/src\/x\.ts/);
    const elsewhere = fakeGitHub({ currentBranch: async () => 'w/9-other' });
    await expect(A.openChange(await as('engineer-1', elsewhere), { work_item: 1, title: 't', summary: 's' })).rejects.toThrow(/w\/1-test/);
    await expect(A.openChange(await as('engineer-2'), { work_item: 1, title: 't', summary: 's' })).rejects.toThrow(/engineer-1/);
    expect(gh.calls).toEqual([]);
  });
});

describe('the engine lane', () => {
  const changes = (...paths: string[]) => {
    const files = paths.map(path => ({ path, additions: 2, deletions: 1 }));
    return fakeGitHub({ currentBranch: async () => 'w/2-engine', localChanges: async () => ({ files, diff: '+ok', dirty: false, messages: 'fix' }),
      prInfo: async () => ({ headSha: 'sha1', state: 'open' as const, files }) });
  };
  const engineItem = async () => sql.q("insert into work_items (kind, title, stage, author, owner, branch, engine) values ('bug','Engine bug','build','product-manager','mechanic','w/2-engine',true)");

  it('the mechanic publishes non-core engine files, and they owe the engine check', async () => {
    await engineItem();
    const g = changes('company/harness/src/briefing.ts', 'company/harness/test/briefing.test.ts');
    expect(await A.openChange(await as('mechanic', g), { work_item: 2, title: 'Engine bug', summary: 'Fix.' })).toMatch(/PR #7/);
    expect((await queued()).map(j => j.split(':check:')[1]).sort()).toEqual(['ceo-approval', 'code-review', 'engine', 'security']);
  });

  it('refuses the core, Quad code, the wrong builder, and engine files on an ordinary item', async () => {
    await engineItem();
    for (const p of ['company/harness/src/guards.ts', 'company/harness/package.json', 'src/app/PlannerPage.tsx'])
      await expect(A.openChange(await as('mechanic', changes(p)), { work_item: 2, title: 't', summary: 's' }), p).rejects.toThrow(/non-core/);
    await expect(A.openChange(await as('engineer-1', changes('company/harness/src/briefing.ts')), { work_item: 2, title: 't', summary: 's' })).rejects.toThrow(/only the mechanic/);
    await expect(A.openChange(await as('mechanic', changes('src/a.ts')), { work_item: 1, title: 't', summary: 's' })).rejects.toThrow(/not an engine item/);
    await expect(A.openChange(await as('mechanic', changes('company/harness/src/briefing.ts')), { title: 't', summary: 's' })).rejects.toThrow(/engine items only/);
    const onW1 = fakeGitHub({ localChanges: async () => ({ files: [{ path: 'company/harness/src/briefing.ts', additions: 1, deletions: 0 }], diff: '', dirty: false, messages: '' }) });
    await expect(A.openChange(await as('engineer-1', onW1), { work_item: 1, title: 't', summary: 's' })).rejects.toThrow(/locked/);
  });

  it('a refused new change leaves nothing on the board', async () => {
    const g = fakeGitHub({ currentBranch: async () => 'w/x-new',
      localChanges: async () => ({ files: [{ path: '.github/workflows/ci.yml', additions: 1, deletions: 0 }], diff: '', dirty: false, messages: '' }) });
    await expect(A.openChange(await as('chief-of-staff', g), { title: 'Handbook tweak', summary: 's' })).rejects.toThrow(/locked/);
    expect((await sql.q('select id from work_items')).length).toBe(1);
  });

  it('route_to_engine sends a parked engine bug to the mechanic, once, and only from the right roles and stages', async () => {
    await sql.q("insert into work_items (kind, title, stage, author, plan) values ('bug','open_change refuses after merging main','parked','engineer-2','p')");
    await sql.q("insert into jobs (role, kind, priority, work_item) values ('product-manager','triage',30,2)");
    await expect(A.routeToEngine(await as('engineer-1'), 2, 'x')).rejects.toThrow(/Only the product manager/);
    await expect(A.routeToEngine(await as('product-manager'), 2, ' ')).rejects.toThrow(/reason/);
    expect(await A.routeToEngine(await as('product-manager'), 2, 'The dirty check counts untracked locked files.')).toMatch(/mechanic/);
    const [w] = await sql.q<{ stage: string; engine: boolean; owner: string | null }>('select stage, engine, owner from work_items where id = 2');
    expect(w).toEqual({ stage: 'build', engine: true, owner: null });
    expect(await queued()).toEqual(['mechanic:build']);
    await expect(A.routeToEngine(await as('ceo'), 2, 'again')).rejects.toThrow(/already an engine item/);
    await expect(A.routeToEngine(await as('ceo'), 1, 'x')).resolves.toMatch(/mechanic/); // build, no PR yet
    await sql.q("insert into work_items (kind, title, stage, author, pr) values ('bug','Has a PR','checks','x',9)");
    await expect(A.routeToEngine(await as('ceo'), 3, 'x')).rejects.toThrow(/checks/);
  });
});

describe('M2: the secret scan covers everything that goes public', () => {
  it('refuses a secret in the PR title, the summary or a commit message', async () => {
    const key = 'sk-ant-api03-abcdefghijklmnop';
    await expect(A.openChange(await as('engineer-1'), { work_item: 1, title: `t ${key}`, summary: 's' })).rejects.toThrow(/the title/);
    await expect(A.openChange(await as('engineer-1'), { work_item: 1, title: 't', summary: `uses ${key}` })).rejects.toThrow(/the summary/);
    const msg = fakeGitHub({ localChanges: async () => ({ files: [{ path: 'src/x.ts', additions: 1, deletions: 0 }], diff: '+ok', dirty: false, messages: `Add x\n\nkey: ${key}\n` }) });
    await expect(A.openChange(await as('engineer-1', msg), { work_item: 1, title: 't', summary: 's' })).rejects.toThrow(/a commit message/);
    expect(gh.calls).toEqual([]);
    expect(msg.calls).toEqual([]);
  });
});

describe('I4: reopen and revert', () => {
  it('the chief of staff reopens broken work, and parked work that has a plan, but not applied-but-unmerged work', async () => {
    await sql.q("update work_items set stage = 'broken'");
    expect(await A.reopen(await as('chief-of-staff'), 1, 'The revert landed by hand.')).toMatch(/back in build/);
    expect(await queued()).toEqual(['engineer:fix@engineer-1']);
    await sql.q("update work_items set stage = 'parked', plan = null, owner = null");
    await expect(A.reopen(await as('chief-of-staff'), 1, 'x')).rejects.toThrow(/no plan/);
    await sql.q("update work_items set plan = 'Do it.'");
    await A.reopen(await as('chief-of-staff'), 1, 'Now is the time.');
    expect(await queued()).toEqual(['engineer:fix@engineer-1', 'engineer:build']);
    await sql.q("update work_items set stage = 'broken', applied_sha = 'sha1'");
    await expect(A.reopen(await as('chief-of-staff'), 1, 'x')).rejects.toThrow(/merge failed/);
    await sql.q("update work_items set stage = 'checks'");
    await expect(A.reopen(await as('chief-of-staff'), 1, 'x')).rejects.toThrow(/Only broken or parked/);
    await expect(A.reopen(await as('engineer-1'), 1, 'x')).rejects.toThrow(/Only the chief of staff/);
  });

  it('the release manager reverts a broken release and the builder gets a fix', async () => {
    await sql.q("update work_items set stage = 'broken', merged_sha = 'abc1234'");
    await expect(A.revert(await as('engineer-1'), 1)).rejects.toThrow(/Only the release manager/);
    expect(await A.revert(await as('release-manager'), 1)).toMatch(/Reverted abc1234/);
    expect(gh.calls).toEqual(['revert abc1234']);
    expect((await sql.q('select stage, merged_sha from work_items'))[0]).toEqual({ stage: 'build', merged_sha: null });
    expect(await queued()).toEqual(['engineer:fix@engineer-1']);
    await expect(A.revert(await as('release-manager'), 1)).rejects.toThrow(/no failed release/);
  });

  it('a revert that fails again is refused with the reason, and the item stays broken', async () => {
    await sql.q("update work_items set stage = 'broken', merged_sha = 'abc1234'");
    const bad = fakeGitHub({ revert: async () => { throw new Error('conflict'); } });
    await expect(A.revert(await as('release-manager', bad), 1)).rejects.toThrow(/failed again: Error: conflict.*by hand/s);
    expect((await sql.q<{ stage: string }>('select stage from work_items'))[0].stage).toBe('broken');
  });
});

describe('reviews', () => {
  beforeEach(async () => { await A.openChange(await as('engineer-1'), { work_item: 1, title: 't', summary: 's' }); });

  it('when every owed check passes, the release is queued', async () => {
    await A.submitReview(await as('code-reviewer'), 1, 'code-review', 'pass', []);
    expect(await queued()).not.toContain('release-manager:release');
    await A.submitReview(await as('qa-tester'), 1, 'tests', 'pass', []);
    expect(await queued()).toContain('release-manager:release');
  });

  it('only the owner of a check can submit it, and a block needs findings', async () => {
    await expect(A.submitReview(await as('code-reviewer'), 1, 'tests', 'pass', [])).rejects.toThrow(A.Refusal);
    await expect(A.submitReview(await as('code-reviewer'), 1, 'code-review', 'block', [])).rejects.toThrow(/findings/);
  });

  it('a block sends the change back to its builder; the third block goes to arbitration', async () => {
    const cr = await as('code-reviewer');
    await A.submitReview(cr, 1, 'code-review', 'block', block);
    expect(await queued()).toContain('engineer:fix@engineer-1');
    await sql.q("update jobs set state = 'done'");
    await A.submitReview(cr, 1, 'code-review', 'block', block);
    await sql.q("update jobs set state = 'done'");
    await A.submitReview(cr, 1, 'code-review', 'block', block);
    expect(await queued()).toContain('architect:arbitrate');
    expect(await queued()).not.toContain('engineer:fix@engineer-1');
  });

  it('a contested finding that is refuted stops blocking', async () => {
    await A.submitReview(await as('qa-tester'), 1, 'tests', 'pass', []);
    await A.submitReview(await as('code-reviewer'), 1, 'code-review', 'block', block);
    await sql.q("update jobs set state = 'done'");
    await A.contest(await as('engineer-1'), 2, 0, 'The list can never be empty here: see line 4.');
    expect(await queued()).toEqual(['devils-advocate:contest']);
    await A.ruleOnFinding(await as('devils-advocate'), 2, 0, 'refuted', 'Line 4 guarantees one item.');
    expect(await queued()).toContain('release-manager:release');
    const [d] = await sql.q<{ what: string }>('select what from decisions');
    expect(d.what).toBe('refuted finding 1 of review #2');
  });

  it('stamps the commit the shift checked out, and refuses a review of a commit the PR has moved past', async () => {
    await A.submitReview(await as('qa-tester'), 1, 'tests', 'pass', []);
    expect((await sql.q<{ commit_sha: string }>('select commit_sha from reviews'))[0].commit_sha).toBe('sha1');
    await sql.q("update jobs set state = 'done'");
    await expect(A.submitReview(await as('code-reviewer', gh, 'sha0'), 1, 'code-review', 'pass', [])).rejects.toThrow(/moved from sha0, .* to sha1/);
    expect(await sql.q('select 1 from reviews')).toHaveLength(1);
    expect(await queued()).toEqual(['code-reviewer:check:code-review']);
    await expect(A.submitReview(await as('code-reviewer', gh, null), 1, 'code-review', 'pass', [])).rejects.toThrow(/no checked-out commit/);
  });

  it('a stale review re-queues the check once: not while a review of the new head is open, but past reviews of the old one', async () => {
    await sql.q("update jobs set state = 'done'");
    const running = async (employee: string, sha: string | null) => {
      const [{ id }] = await sql.q<{ id: number }>(
        "insert into jobs (role, employee, work_item, kind, priority, state) values ('code-reviewer',$1,1,'check:code-review',20,'running') returning id", [employee]);
      await sql.q("insert into shifts (job, employee, model, billing, checked_out_sha) values ($1,$2,'opus','subscription',$3)", [id, employee, sha]);
    };
    await running('code-reviewer', 'sha0');
    await expect(A.submitReview(await as('code-reviewer', gh, 'sha0'), 1, 'code-review', 'pass', [])).rejects.toThrow(/moved from/);
    expect(await queued()).toEqual(['code-reviewer:check:code-review']);
    await expect(A.submitReview(await as('code-reviewer', gh, 'sha0'), 1, 'code-review', 'pass', [])).rejects.toThrow(/moved from/);
    expect(await queued()).toEqual(['code-reviewer:check:code-review']);
    await sql.q("update jobs set state = 'done' where state = 'queued'");
    await running('code-reviewer-2', 'sha1');
    await expect(A.submitReview(await as('code-reviewer', gh, 'sha0'), 1, 'code-review', 'pass', [])).rejects.toThrow(/moved from/);
    expect(await queued()).toEqual([]);
  });

  it('a push during a review gets a fresh check: the running review of the old head does not count as open', async () => {
    await sql.q("update jobs set state = 'done'");
    const [{ id }] = await sql.q<{ id: number }>(
      "insert into jobs (role, employee, work_item, kind, priority, state) values ('code-reviewer','code-reviewer',1,'check:code-review',20,'running') returning id");
    await sql.q("insert into shifts (job, employee, model, billing, checked_out_sha) values ($1,'code-reviewer','opus','subscription','sha1')", [id]);
    await A.submitReview(await as('code-reviewer'), 1, 'code-review', 'pass', []);
    await A.submitReview(await as('qa-tester'), 1, 'tests', 'pass', []);
    await sql.q("update jobs set state = 'done' where state = 'queued'");
    // The builder pushes B while the reviewer's job is still running.
    const pushed = fakeGitHub({ prInfo: async () => ({ headSha: 'sha2', state: 'open', files: [{ path: 'src/app/PlannerPage.tsx', additions: 10, deletions: 2 }] }) });
    await A.openChange(await as('engineer-1', pushed), { work_item: 1, title: 't', summary: 's' });
    expect(await queued()).toEqual(['code-reviewer:check:code-review', 'qa-tester:check:tests']);
  });

  it('a builder cannot review their own change', async () => {
    const own = { ...(await as('engineer-1')), role: { ...ALL_ROLES.get('engineer')!, owns_checks: ['code-review'] } };
    await expect(A.submitReview(own, 1, 'code-review', 'pass', [])).rejects.toThrow(/You built #1/);
    expect(await sql.q('select 1 from reviews')).toHaveLength(0);
  });

  it('only the release manager can release', async () => {
    await expect(A.release(await as('engineer-1'), 1)).rejects.toThrow(A.Refusal);
    expect(await A.release(await as('release-manager'), 1)).toBe('released');
  });
});

describe('review history survives fix rounds', () => {
  it('get_item shows earlier reviews of each check with their findings and rulings, newest first', async () => {
    await A.openChange(await as('engineer-1'), { work_item: 1, title: 't', summary: 's' });
    await A.submitReview(await as('code-reviewer'), 1, 'code-review', 'block', block);
    await A.ruleOnFinding(await as('devils-advocate'), 1, 0, 'narrowed', 'Only the first load.');
    const moved = fakeGitHub({ prInfo: async () => ({ headSha: 'sha2', state: 'open', files: [{ path: 'src/app/PlannerPage.tsx', additions: 10, deletions: 2 }] }) });
    await A.submitReview(await as('code-reviewer', moved, 'sha2'), 1, 'code-review', 'block', [{ where: 'src/a.ts:3', why: 'Off by one', fix: 'Use <=' }]);
    const text = await A.itemText(sql, 1);
    expect(text).toMatch(/Review #2 code-review: block by code-reviewer on sha2/);
    expect(text).toMatch(/Earlier: review #1 block by code-reviewer on sha1/);
    expect(text).toMatch(/Crashes when the list is empty.*\[narrowed: Only the first load\.\]/);
    expect(text.indexOf('Review #2')).toBeLessThan(text.indexOf('review #1'));
  });

  it('a fix round keeps the original summary and appends a numbered section', async () => {
    const bodies: string[] = [];
    const g = fakeGitHub({ openOrUpdatePr: async (_b, _t, body) => { bodies.push(body); return 7; } });
    await A.openChange(await as('engineer-1', g), { work_item: 1, title: 't', summary: 'Adds the planner card.' });
    await A.openChange(await as('engineer-1', g), { work_item: 1, title: 't', summary: 'Guards the empty list.' });
    await A.openChange(await as('engineer-1', g), { work_item: 1, title: 't', summary: 'Uses <= in the loop.' });
    expect(bodies[0]).toMatch(/^Adds the planner card\.\n\nWork item #1/);
    expect(bodies[2]).toMatch(/^Adds the planner card\.\n\n## Fix round 1\nGuards the empty list\.\n\n## Fix round 2\nUses <= in the loop\.\n\nWork item #1/);
  });
});

describe('design critique', () => {
  it('approving a design draft moves the item to build', async () => {
    await sql.q("update work_items set stage = 'design', owner = null, branch = null where id = 1");
    await A.submitReview(await as('design-critic'), 1, 'design', 'pass', []);
    const [w] = await sql.q<{ stage: string }>('select stage from work_items');
    expect(w.stage).toBe('build');
    expect(await queued()).toEqual(['engineer:build']);
  });
});
