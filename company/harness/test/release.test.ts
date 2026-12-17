import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshNotebook, fakeGitHub } from './helpers.js';
import { Handled, makeRelease, queueOverdueLookBacks } from '../src/release.js';
import { loadChecks } from '../src/checks.js';
import { Refusal } from '../src/actions.js';
import type { Sql } from '../src/db.js';
import type { WorkItem } from '../src/types.js';

let sql: Sql;
/** A migration the vetter passes: a new table with row level security and a policy. */
const NOTES_SQL = 'create table notes (id int); alter table notes enable row level security; create policy p on notes for select using (true);';
const okFetch = (async () => new Response('<div id="root"></div>', { status: 200 })) as typeof fetch;
const item = async () => (await sql.q<WorkItem>('select * from work_items where id = 1'))[0];
const passAll = async () => {
  for (const c of ['code-review', 'tests'])
    await sql.q("insert into reviews (work_item, check_name, reviewer, verdict, commit_sha) values (1,$1,'x','pass','sha1')", [c]);
};
const deps = async (gh = fakeGitHub(), extra = {}) => ({ sql, gh, cfg: await loadChecks(), liveUrl: 'https://quad.example',
  applyMigrations: async () => {}, vetSandbox: async () => null, fetchFn: okFetch, deployTimeoutMs: 10, ...extra });
/** A harness checkout of a PR head holding one migration file. */
const prHead = async (name: string, text: string | null, linkTo?: string) => {
  const dir = await mkdtemp(join(tmpdir(), 'rel-'));
  await mkdir(join(dir, 'supabase/migrations'), { recursive: true });
  if (linkTo) await symlink(linkTo, join(dir, 'supabase/migrations', name));
  else if (text != null) await writeFile(join(dir, 'supabase/migrations', name), text);
  return dir;
};
const migrationPr = (name: string, dir: string, log: string[] = []) => fakeGitHub({
  prInfo: async () => ({ headSha: 'sha1', state: 'open', files: [{ path: `supabase/migrations/${name}`, additions: 1, deletions: 0 }] }),
  checkoutPr: async (pr, sha) => { log.push(`checkoutPr ${pr}@${sha}`); return dir; },
});
const passMigrationChecks = async () => {
  for (const c of ['code-review', 'tests', 'security', 'legal'])
    await sql.q("insert into reviews (work_item, check_name, reviewer, verdict, commit_sha) values (1,$1,'x','pass','sha1')", [c]);
};

beforeEach(async () => {
  sql = await freshNotebook();
  await sql.q("insert into work_items (kind, title, stage, author, owner, branch, pr) values ('idea','t','checks','ceo','engineer-1','w/1-t',7)");
});

describe('release', () => {
  it('refuses until every owed check has passed on the current commit', async () => {
    await expect(makeRelease(await deps())(await item(), 'release-manager')).rejects.toThrow(/code-review waiting/);
  });

  it('merges, checks the live site and queues a look back', async () => {
    await passAll();
    const gh = fakeGitHub();
    expect(await makeRelease(await deps(gh))(await item(), 'release-manager')).toMatch(/Released #1/);
    expect(gh.calls).toEqual(['merge 7@sha1']);
    expect((await item()).stage).toBe('released');
    const [w] = await sql.q<{ lookback_owed: string; recent: boolean }>("select lookback_owed, lookback_since > now() - interval '1 minute' as recent from work_items");
    expect(w).toEqual({ lookback_owed: 'engineer-1', recent: true });
  });

  describe('a conflict with main goes back to the builder as a fix job', () => {
    const open = (conflicts?: boolean) => async () => ({ headSha: 'sha1', state: 'open' as const, conflicts,
      files: [{ path: 'src/app/PlannerPage.tsx', additions: 10, deletions: 2 }] });
    const sentBack = async () => {
      expect((await item()).stage).toBe('build');
      const js = await sql.q<{ kind: string; employee: string; note: string }>("select kind, employee, note from jobs where state = 'queued'");
      expect(js).toEqual([{ kind: 'fix', employee: 'engineer-1', note: expect.stringMatching(/conflicts with main.*git merge origin\/main/s) }]);
    };

    it('when GitHub already says so, before CI is asked (it does not run on a conflicted pull request)', async () => {
      await passAll();
      const gh = fakeGitHub({ prInfo: open(true), ciState: async () => 'pending' });
      await expect(makeRelease(await deps(gh))(await item(), 'engine')).rejects.toThrow(Handled);
      expect(gh.calls).toEqual([]);
      await sentBack();
    });

    it('when only the merge finds it', async () => {
      await passAll();
      const gh = fakeGitHub({ prInfo: open(), merge: async () => { throw new Error('GitHub PUT /repos/o/r/pulls/7/merge: 405 {"message":"Pull Request has merge conflicts"}'); } });
      await expect(makeRelease(await deps(gh))(await item(), 'engine')).rejects.toThrow(Handled);
      await sentBack();
    });

    it('but any other merge failure is not blamed on the builder', async () => {
      await passAll();
      const gh = fakeGitHub({ prInfo: open(), merge: async () => { throw new Error('GitHub said 502'); } });
      await expect(makeRelease(await deps(gh))(await item(), 'engine')).rejects.toThrow(/502/);
      expect((await item()).stage).toBe('checks');
      expect(await sql.q('select 1 from jobs')).toEqual([]);
    });

    it('and before its migration is applied, even if GitHub only worked it out meanwhile', async () => {
      await passMigrationChecks();
      const files = [{ path: 'supabase/migrations/2027_notes.sql', additions: 1, deletions: 0 }];
      const dir = await prHead('2027_notes.sql', NOTES_SQL);
      let asked = 0;
      const gh = fakeGitHub({ prInfo: async () => ({ headSha: 'sha1', state: 'open', files, conflicts: ++asked > 1 }), checkoutPr: async () => dir });
      const applied: number[] = [];
      await expect(makeRelease(await deps(gh, { applyMigrations: async () => { applied.push(1); } }))(await item(), 'engine')).rejects.toThrow(Handled);
      expect(applied).toEqual([]);
      expect(await item()).toMatchObject({ applied_sha: null });
      await sentBack();
    });
  });

  it('waits for CI by queueing its own retry', async () => {
    await passAll();
    const gh = fakeGitHub({ ciState: async () => 'pending' });
    expect(await makeRelease(await deps(gh))(await item(), 'release-manager')).toMatch(/retry/);
    expect(gh.calls).toEqual([]);
    const [j] = await sql.q<{ kind: string; later: boolean }>("select kind, not_before > now() + interval '5 minutes' as later from jobs");
    expect(j).toEqual({ kind: 'release', later: true });
  });

  it('reverts and sends the work back when the deploy fails', async () => {
    await passAll();
    const gh = fakeGitHub({ productionStatus: async () => 'failure' });
    expect(await makeRelease(await deps(gh))(await item(), 'release-manager')).toMatch(/reverted/);
    expect(gh.calls).toEqual(['merge 7@sha1', 'revert merged1']);
    expect((await item()).stage).toBe('build');
    const [j] = await sql.q<{ kind: string }>('select kind from jobs');
    expect(j.kind).toBe('fix');
  });

  it('refuses destructive migrations and locked files', async () => {
    await passMigrationChecks();
    const mig = migrationPr('2027_x.sql', await prHead('2027_x.sql', 'DROP TABLE essays;'));
    await expect(makeRelease(await deps(mig))(await item(), 'release-manager')).rejects.toThrow(/only add/);
    expect(mig.calls).toEqual([]);
    const locked = fakeGitHub({ prInfo: async () => ({ headSha: 'sha1', state: 'open', files: [{ path: 'company/harness/src/shift.ts', additions: 1, deletions: 0 }] }) });
    await expect(makeRelease(await deps(locked))(await item(), 'release-manager')).rejects.toThrow(Refusal);
  });

  it('refuses a locked file that was renamed away, because GitHub lists both paths', async () => {
    const moved = fakeGitHub({ prInfo: async () => ({ headSha: 'sha1', state: 'open', files: [
      { path: 'company/other/shift.ts', additions: 0, deletions: 0 }, { path: 'company/harness/src/shift.ts', additions: 0, deletions: 0 }] }) });
    await expect(makeRelease(await deps(moved))(await item(), 'release-manager')).rejects.toThrow(/company\/harness\/src\/shift\.ts/);
  });

  it('reads and applies migrations from the harness checkout of the PR head', async () => {
    await passMigrationChecks();
    const dir = await prHead('2027_x.sql', NOTES_SQL);
    const log: string[] = [];
    const gh = migrationPr('2027_x.sql', dir, log);
    const applied: string[] = [];
    // I2: apply gets main's migrations plus the pending files read from the checkout, never the PR's folder itself.
    expect(await makeRelease(await deps(gh, { applyMigrations: async (main: { name: string }[], pending: { name: string; sql: string }[]) => {
      applied.push(`${main.length} on main; ${pending.map(f => `${f.name}:${f.sql}`).join()}`); } }))(await item(), 'release-manager'))
      .toMatch(/Released #1/);
    expect(log).toEqual(['checkoutPr 7@sha1']);
    expect(applied).toEqual([`0 on main; supabase/migrations/2027_x.sql:${NOTES_SQL}`]);
    expect(gh.calls).toEqual(['merge 7@sha1']);
  });

  it('refuses a migration that is a link', async () => {
    await passMigrationChecks();
    const gh = migrationPr('2027_y.sql', await prHead('2027_y.sql', null, '/etc/passwd'));
    await expect(makeRelease(await deps(gh))(await item(), 'release-manager')).rejects.toThrow(/regular file/);
  });
});

const rel = async (gh = fakeGitHub(), extra = {}) => makeRelease(await deps(gh, extra))(await item(), 'release-manager');
const jobs = async () => (await sql.q<{ role: string; kind: string; employee: string | null; priority: number }>(
  "select role, kind, employee, priority from jobs where state = 'queued' order by id")).map(j => `${j.role}:${j.kind}${j.employee ? '@' + j.employee : ''}/${j.priority}`);
const summary = async () => (await sql.q<{ body: string }>("select body from messages where kind = 'summary' order by id desc limit 1"))[0]?.body;
const alerts = async () => (await sql.q<{ body: string }>("select body from messages where kind = 'alert' order by id")).map(m => m.body);

describe('release safety', () => {
  it('reverts when the live site answers without the app, with an error status, or not at all', async () => {
    await passAll();
    const seen: string[] = [];
    const cases: [typeof fetch, object][] = [
      [(async (u: URL) => { seen.push(String(u)); return new Response('<html>maintenance</html>', { status: 200 }); }) as unknown as typeof fetch, {}],
      [(async () => new Response('<div id="root"></div>', { status: 500 })) as typeof fetch, {}],
      [(async () => new Response('<div id="root"></div>', { status: 203 })) as typeof fetch, {}],
      [(() => new Promise(() => {})) as typeof fetch, { liveTimeoutMs: 20 }],
    ];
    for (const [fetchFn, extra] of cases) {
      await sql.q("update work_items set stage = 'checks'");
      const gh = fakeGitHub();
      expect(await rel(gh, { fetchFn, liveUrl: 'https://quad.example/some/page', ...extra })).toMatch(/reverted/);
      expect(gh.calls).toEqual(['merge 7@sha1', 'revert merged1']);
      expect((await item()).stage).toBe('build');
    }
    expect(seen).toEqual(['https://quad.example/']);
  });

  it('a release that goes live records the builder\'s look-back and queues the site watcher\'s', async () => {
    await passAll();
    expect(await rel()).toMatch(/Released #1/);
    expect(await jobs()).toEqual(['site-watcher:look-back/60']);
    expect((await item()).lookback_owed).toBe('engineer-1');
  });

  it('a look-back still owed after 7 days falls back to its own job, once', async () => {
    await sql.q("insert into work_items (kind, title, stage, author, owner, lookback_owed, lookback_since) values ('idea','old','released','ceo','engineer-2','engineer-2', now() - interval '8 days')");
    await sql.q("insert into work_items (kind, title, stage, author, owner, lookback_owed, lookback_since) values ('idea','new','released','ceo','engineer-1','engineer-1', now() - interval '2 days')");
    expect(await queueOverdueLookBacks(sql)).toBe(1);
    expect(await jobs()).toEqual(['engineer:look-back@engineer-2/60']);
    expect((await sql.q<{ lookback_owed: string | null }>('select lookback_owed from work_items where id = 2'))[0].lookback_owed).toBeNull();
    expect(await queueOverdueLookBacks(sql)).toBe(0);
    // A release runs the same sweep.
    await sql.q("update work_items set lookback_since = now() - interval '9 days' where id = 3");
    await passAll();
    await rel();
    expect(await jobs()).toContain('engineer:look-back@engineer-1/60');
  });

  it('refuses while a dependency is not released, and says which', async () => {
    await sql.q("insert into work_items (kind, title, stage, author) values ('idea','base','build','ceo')");
    await sql.q("update work_items set depends_on = '[2]' where id = 1");
    await passAll();
    const gh = fakeGitHub();
    await expect(rel(gh)).rejects.toThrow(/depends on #2 .*not released/);
    expect(gh.calls).toEqual([]);
    expect(await alerts()).toEqual([]);
    expect(await summary()).toMatch(/waits for #2/);
    await sql.q("update work_items set stage = 'released' where id = 2");
    expect(await rel(gh)).toMatch(/Released #1/);
  });

  it('waits for the deploy in short slices and beats while it waits', async () => {
    await passAll();
    const states = ['timeout', 'timeout', 'success'] as const;
    const slices: number[] = [];
    const gh = fakeGitHub({ productionStatus: async (_s, ms) => { slices.push(ms); return states[slices.length - 1]; } });
    let beats = 0;
    expect(await makeRelease(await deps(gh, { deployTimeoutMs: 10 * 60_000 }))(await item(), 'release-manager', () => { beats++; })).toMatch(/Released/);
    expect(slices).toHaveLength(3);
    expect(Math.max(...slices)).toBeLessThanOrEqual(60_000);
    expect(beats).toBe(3);
  });

  it('a failed revert marks the item broken, raises an alert and queues a top-priority revert for the release manager', async () => {
    await passAll();
    const gh = fakeGitHub({ productionStatus: async () => 'failure', revert: async () => { throw new Error('git failed: conflict'); } });
    expect(await rel(gh)).toMatch(/revert .* failed too/);
    expect((await item()).stage).toBe('broken');
    expect((await alerts())[0]).toMatch(/revert of merged1 failed too: Error: git failed: conflict/);
    expect(await jobs()).toEqual(['release-manager:revert/10']); // I4: the job uses the revert tool, with its own hint
    expect((await item()).merged_sha).toBe('merged1');
  });

  it('I9: a deploy check that throws is unobservable: nothing is reverted, releases pause, a check is queued', async () => {
    await passAll();
    const gh = fakeGitHub({ productionStatus: async () => { throw new Error('API down'); } });
    expect(await rel(gh)).toMatch(/Nothing was reverted/);
    expect(gh.calls).toEqual(['merge 7@sha1']);
    expect(await jobs()).toEqual(['release-manager:release/10']);
  });

  it('I12: CI that failed is re-run once; failing again sends a fix to the builder and stops, without a retry', async () => {
    await passAll();
    const gh = fakeGitHub({ ciState: async () => 'failure' });
    expect(await rel(gh)).toMatch(/running again/);
    expect(gh.calls).toEqual(['rerun sha1']);
    expect(await jobs()).toEqual(['release-manager:release/10']);
    await sql.q("update jobs set state = 'done'");
    expect(await rel(gh)).toMatch(/CI failed/);
    expect(gh.calls).toEqual(['rerun sha1']);
    expect(await jobs()).toEqual(['engineer:fix@engineer-1/30']);
  });

  it('caps CI-failure rounds at three: the third parks the item and alerts, with no fix job', async () => {
    await passAll();
    const gh = fakeGitHub({ ciState: async () => 'failure', rerunFailedCi: async () => false });
    for (let n = 1; n <= 2; n++) {
      expect(await rel(gh)).toMatch(/builder has a fix job/);
      await sql.q("update jobs set state = 'done'");
    }
    expect(await rel(gh)).toMatch(/parked/);
    expect(await jobs()).toEqual([]);
    const [w] = await sql.q<{ stage: string }>('select stage from work_items where id = 1');
    expect(w.stage).toBe('parked');
    expect(await sql.q("select 1 from messages where author = 'engine' and kind = 'alert' and body like '%is parked: CI failed%'")).toHaveLength(1);
  });

  it('I12: with no failed run to re-run, CI failure goes straight to the builder', async () => {
    await passAll();
    const gh = fakeGitHub({ ciState: async () => 'failure', rerunFailedCi: async () => false });
    expect(await rel(gh)).toMatch(/CI failed/);
    expect(await jobs()).toEqual(['engineer:fix@engineer-1/30']);
  });

  it('CI still pending after 6 retries raises an alert and stops retrying', async () => {
    await passAll();
    const gh = fakeGitHub({ ciState: async () => 'pending' });
    for (let n = 1; n <= 6; n++) {
      expect(await rel(gh)).toMatch(/retry is queued/);
      await sql.q("update jobs set state = 'done'");
    }
    expect(await rel(gh)).toMatch(/after 6 retries/);
    expect(await jobs()).toEqual([]);
    expect(await alerts()).toHaveLength(1);
    expect(gh.calls).toEqual([]);
  });

  it('refuses a PR that touches only locked files for the lock, before anything else', async () => {
    for (const path of ['company/harness/src/shift.ts', 'Company/Harness/src/shift.ts', '.GitHub/workflows/ci.yml', '.claude/settings.json', '.mcp.json']) {
      await sql.q("update work_items set stage = 'checks'"); // each refusal sends the item back to build
      const gh = fakeGitHub({ prInfo: async () => ({ headSha: 'sha1', state: 'open', files: [{ path, additions: 1, deletions: 0 }] }) });
      await expect(rel(gh)).rejects.toThrow(/touches locked files/);
      expect(gh.calls).toEqual([]);
    }
  });

  it('engine lane: an engine item releases non-core engine files only, and never the core or Quad code', async () => {
    await sql.q("update work_items set engine = true, owner = 'mechanic'");
    for (const path of ['company/harness/src/guards.ts', 'company/harness/src/release.ts', 'company/harness/package.json', 'company/harness/sql/schema.sql',
      'company/harness/test/guards.test.ts', '.github/workflows/ci.yml', 'src/app/PlannerPage.tsx', 'company/HANDBOOK.md']) {
      await sql.q("update work_items set stage = 'checks'");
      const gh = fakeGitHub({ prInfo: async () => ({ headSha: 'sha1', state: 'open', files: [{ path, additions: 1, deletions: 0 }] }) });
      await expect(rel(gh), path).rejects.toThrow(/outside the engine's non-core part/);
      expect(gh.calls).toEqual([]);
    }
    await sql.q("update work_items set stage = 'checks'");
    const ok = fakeGitHub({ prInfo: async () => ({ headSha: 'sha1', state: 'open', files: [{ path: 'company/harness/src/dispatch.ts', additions: 3, deletions: 1 }] }) });
    await expect(rel(ok)).rejects.toThrow(/Not every check has passed: ceo-approval waiting, code-review waiting, engine waiting, security waiting/);
  });

  it('a review of an older commit does not count', async () => {
    for (const c of ['code-review', 'tests'])
      await sql.q("insert into reviews (work_item, check_name, reviewer, verdict, commit_sha) values (1,$1,'x','pass','sha0')", [c]);
    await expect(rel()).rejects.toThrow(/code-review waiting, tests waiting/);
  });

  it("the builder's own review does not count", async () => {
    for (const c of ['code-review', 'tests'])
      await sql.q("insert into reviews (work_item, check_name, reviewer, verdict, commit_sha) values (1,$1,'engineer-1','pass','sha1')", [c]);
    await expect(rel()).rejects.toThrow(/code-review waiting/);
  });

  it('refuses a closed or merged PR, and an item that is not waiting for release', async () => {
    await passAll();
    for (const state of ['closed', 'merged'] as const) {
      const gh = fakeGitHub({ prInfo: async () => ({ headSha: 'sha1', state, files: [] }) });
      await expect(rel(gh)).rejects.toThrow(new RegExp(`PR #7 is ${state}`));
      expect(gh.calls).toEqual([]);
    }
    for (const stage of ['build', 'released', 'broken']) {
      await sql.q('update work_items set stage = $1', [stage]);
      const gh = fakeGitHub();
      await expect(rel(gh)).rejects.toThrow(/not waiting for release/);
      expect(gh.calls).toEqual([]);
    }
  });
});

describe('release migrations', () => {
  const order: string[] = [];
  const pr = (dir: string, files: string[], changed: string[] = files) => fakeGitHub({
    prInfo: async () => ({ headSha: 'sha1', state: 'open', files: files.map(path => ({ path, additions: 1, deletions: 0 })) }),
    checkoutPr: async () => { order.push('checkout'); return dir; },
    changedSinceMain: async () => { order.push('diff'); return changed; },
    merge: async () => { order.push('merge'); return 'merged1'; },
  });
  const apply = { applyMigrations: async () => { order.push('apply'); }, vetSandbox: async () => { order.push('sandbox'); return null; } };
  beforeEach(async () => { order.length = 0; await passMigrationChecks(); });

  it('vets before it applies: a refused migration is never applied', async () => {
    const dir = await prHead('2027_x.sql', 'create table notes (id int);\ndelete from essays;');
    await expect(rel(pr(dir, ['supabase/migrations/2027_x.sql']), apply)).rejects.toThrow(/delete from essays.*only add/s);
    expect(order).toEqual(['checkout', 'diff']);
    // I4: the refusal goes back to the builder, with the reason, instead of stranding the item in checks.
    expect(await alerts()).toEqual([expect.stringMatching(/^Release of PR #7 refused: .*delete from essays.*Sent back to engineer-1\.$/s)]);
    expect((await item()).stage).toBe('build');
    expect(await jobs()).toEqual(['engineer:fix@engineer-1/30']);
  });

  it('applies a vetted migration after the scan and before the merge', async () => {
    const dir = await prHead('2027_x.sql', NOTES_SQL);
    expect(await rel(pr(dir, ['supabase/migrations/2027_x.sql']), apply)).toMatch(/Released #1/);
    expect(await summary()).toMatch(/with 1 migration/);
    expect(order).toEqual(['checkout', 'diff', 'sandbox', 'apply', 'merge']);
  });

  it('vets by text, then in the sandbox, then applies; a sandbox refusal blocks apply and merge and alerts once', async () => {
    const dir = await prHead('2027_x.sql', NOTES_SQL);
    await mkdir(join(dir, 'supabase/migrations/sub'));
    await writeFile(join(dir, 'supabase/migrations/sub/2027_y.sql'), NOTES_SQL);
    const seen: string[][] = [];
    let beats = 0;
    const sandbox = { ...apply, vetSandbox: async (files: { name: string; sql: string }[], beat?: () => void) => {
      order.push('sandbox'); seen.push(files.map(f => `${f.name}:${f.sql}`)); beat?.();
      return 'On a copy of main\'s database, the migrations change table public.essays.';
    } };
    const gh = pr(dir, ['supabase/migrations/2027_x.sql', 'supabase/migrations/sub/2027_y.sql']);
    await expect(makeRelease(await deps(gh, sandbox))(await item(), 'release-manager', () => { beats++; })).rejects.toThrow(/change table public\.essays.*only add/s);
    expect(order).toEqual(['checkout', 'diff', 'sandbox']);
    expect(seen[0]).toEqual([`supabase/migrations/2027_x.sql:${NOTES_SQL}`]);
    expect(beats).toBeGreaterThanOrEqual(2);
    // I4: a semantic refusal is the change's fault: back to the builder with the sandbox's reason, one alert.
    expect(await alerts()).toEqual([expect.stringMatching(/^Release of PR #7 refused: The migration sandbox refused PR #7 \(sha1\): On a copy of main's database, the migrations change table public\.essays\. .*Nothing was applied or merged\./s)]);
    expect((await item()).stage).toBe('build');
    expect(await jobs()).toEqual(['engineer:fix@engineer-1/30']);
  });

  it('a sandbox that cannot be built refuses the release (fails closed) and alerts once', async () => {
    const dir = await prHead('2027_x.sql', NOTES_SQL);
    const broken = { ...apply, vetSandbox: async () => { order.push('sandbox'); throw new Error('Cannot connect to the Docker daemon'); } };
    for (let n = 0; n < 2; n++)
      await expect(rel(pr(dir, ['supabase/migrations/2027_x.sql']), broken)).rejects.toThrow(/sandbox could not be built.*fails closed/);
    expect(order).toEqual(['checkout', 'diff', 'sandbox', 'checkout', 'diff', 'sandbox']);
    const a = await alerts();
    expect(a).toHaveLength(1);
    expect(a[0]).toMatch(/^The migration sandbox could not be built for PR #7 \(sha1\), so its release was refused: Error: Cannot connect to the Docker daemon/);
  });

  it('scans every migration the clone changes against main, not only the ones the PR lists', async () => {
    const dir = await prHead('2027_a.sql', NOTES_SQL);
    await writeFile(join(dir, 'supabase/migrations/2027_b.sql'), 'drop table essays;');
    await expect(rel(pr(dir, ['supabase/migrations/2027_a.sql'], ['supabase/migrations/2027_a.sql', 'supabase/migrations/2027_b.sql']), apply))
      .rejects.toThrow(/2027_b\.sql/);
    expect(order).not.toContain('apply');
  });

  it('checks row level security against the policies of every migration in the change', async () => {
    const dir = await prHead('2027_a.sql', 'create table notes (id int, user_id uuid); alter table notes enable row level security;');
    await expect(rel(pr(dir, ['supabase/migrations/2027_a.sql']), apply)).rejects.toThrow(/no permissive create policy/);
    // The vetter still reads row level security across every file of the change; I2 then allows one pending file per change.
    await sql.q("update work_items set stage = 'checks'");
    await writeFile(join(dir, 'supabase/migrations/2028_b.sql'), 'create policy p on notes for select using (auth.uid() = user_id);');
    await expect(rel(pr(dir, ['supabase/migrations/2027_a.sql', 'supabase/migrations/2028_b.sql']), apply)).rejects.toThrow(/adds 2 migrations.*one file/s);
    await sql.q("update work_items set stage = 'checks'");
    const one = await prHead('2027_a.sql', 'create table notes (id int, user_id uuid); alter table notes enable row level security;\n'
      + 'create policy p on notes for select using (auth.uid() = user_id);');
    expect(await rel(pr(one, ['supabase/migrations/2027_a.sql']), apply)).toMatch(/Released #1/);
    expect(await summary()).toMatch(/with 1 migration/);
  });

  it('refuses a supabase folder that is a link, a link anywhere under it, and a case variant of it', async () => {
    const real = await prHead('2027_x.sql', NOTES_SQL);
    const linked = await mkdtemp(join(tmpdir(), 'rel-'));
    await symlink(join(real, 'supabase'), join(linked, 'supabase'));
    const again = () => sql.q("update work_items set stage = 'checks'"); // each refusal sends the item back to build (I4)
    await expect(rel(pr(linked, ['supabase/migrations/2027_x.sql']), apply)).rejects.toThrow(/supabase\/ is not a real folder/);
    await again();
    const inner = await prHead('2027_x.sql', NOTES_SQL);
    await symlink('/etc', join(inner, 'supabase/seed'));
    await expect(rel(pr(inner, ['supabase/config.toml']), apply)).rejects.toThrow(/supabase\/seed is a link/);
    await again();
    const migLink = await prHead('2027_x.sql', NOTES_SQL);
    await rm(join(migLink, 'supabase/migrations'), { recursive: true });
    await symlink(join(real, 'supabase/migrations'), join(migLink, 'supabase/migrations'));
    await expect(rel(pr(migLink, ['supabase/migrations/2027_x.sql']), apply)).rejects.toThrow(/supabase\/migrations\/ is not a real folder/);
    await again();
    await expect(rel(pr(real, ['Supabase/migrations/2027_x.sql']), apply)).rejects.toThrow(/only in case/);
    expect(order).not.toContain('apply');
    expect(await jobs()).toEqual(['engineer:fix@engineer-1/30']); // one fix job: a second is not queued while one is open
  });
});

describe('release recovery (I2, I9, M7)', () => {
  const MAIN = [{ name: 'supabase/migrations/20270101000000_base.sql', sql: 'create table base (id int);' }];
  const migPr = (dir: string, extra: Partial<Parameters<typeof fakeGitHub>[0]> = {}) => fakeGitHub({
    prInfo: async () => ({ headSha: 'sha1', state: 'open', files: [{ path: 'supabase/migrations/20270201000000_x.sql', additions: 1, deletions: 0 }] }),
    checkoutPr: async () => dir, mainMigrations: async () => MAIN, ...extra,
  });
  const newDir = () => prHead('20270201000000_x.sql', NOTES_SQL);
  beforeEach(passMigrationChecks);

  it('I2: refuses, back to the builder, a migration that is not newer than main', async () => {
    const dir = await prHead('20261201000000_x.sql', NOTES_SQL);
    const applied: string[] = [];
    const gh = migPr(dir, { prInfo: async () => ({ headSha: 'sha1', state: 'open', files: [{ path: 'supabase/migrations/20261201000000_x.sql', additions: 1, deletions: 0 }] }) });
    await expect(rel(gh, { applyMigrations: async () => { applied.push('x'); } })).rejects.toThrow(/not newer than main's newest migration \(20270101000000\).*Rebase/s);
    expect(applied).toEqual([]);
    expect(gh.calls).toEqual([]);
    expect((await item()).stage).toBe('build');
    expect(await jobs()).toEqual(['engineer:fix@engineer-1/30']);
  });

  it('I2: a failed apply merges nothing and sends the change back to its builder', async () => {
    const gh = migPr(await newDir());
    await expect(rel(gh, { applyMigrations: async () => { throw new Error('could not create unique index'); } }))
      .rejects.toThrow(/Applying supabase\/migrations\/20270201000000_x\.sql to production failed: Error: could not create unique index/);
    expect(gh.calls).toEqual([]);
    expect((await item())).toMatchObject({ stage: 'build', applied_sha: null });
    expect(await jobs()).toEqual(['engineer:fix@engineer-1/30']);
  });

  it('I2: applied but not merged is broken, with a retry that merges without applying again', async () => {
    let fail = true;
    const applied: number[] = [];
    const gh = migPr(await newDir(), { merge: async () => { if (fail) throw new Error('405 Base branch was modified'); return 'merged1'; } });
    const extra = { applyMigrations: async () => { applied.push(1); } };
    expect(await rel(gh, extra)).toMatch(/applied but the merge failed.*broken/);
    expect(await item()).toMatchObject({ stage: 'broken', applied_sha: 'sha1' });
    expect(await jobs()).toEqual(['release-manager:release/10']);
    expect(await alerts()).toEqual([expect.stringMatching(/migrations are applied to production, but its merge failed/)]);
    // The retry: a broken item with applied_sha may be released; nothing is applied twice.
    await sql.q("update jobs set state = 'done'");
    fail = false;
    expect(await rel(gh, extra)).toMatch(/Released #1/);
    expect(applied).toEqual([1]);
    expect(await item()).toMatchObject({ stage: 'released', applied_sha: null, merged_sha: 'merged1' });
  });

  it('I2: a retry refuses if the PR moved after its migrations were applied', async () => {
    await sql.q("update work_items set stage = 'broken', applied_sha = 'sha0'");
    await expect(rel(migPr(await newDir()))).rejects.toThrow(/applied from sha0, but PR #7 is now at sha1/);
  });

  it('I9: a deploy that is never reported is not reverted; releases pause until a deploy is seen working', async () => {
    await passAll();
    const missing = fakeGitHub({ productionStatus: async () => 'missing' });
    expect(await rel(missing)).toMatch(/No production deployment was reported.*Nothing was reverted/s);
    expect(missing.calls).toEqual(['merge 7@sha1']);
    expect((await sql.q<{ releases_paused: boolean }>('select releases_paused from settings'))[0].releases_paused).toBe(true);
    expect(await jobs()).toEqual(['release-manager:release/10']);
    expect(await sql.q("select 1 from messages where kind = 'alert' and body like 'Releases are paused%'")).toHaveLength(1);
    // Another item can't release meanwhile.
    await sql.q("insert into work_items (kind, title, stage, author, owner, branch, pr) values ('idea','u','checks','ceo','engineer-2','w/2-u',8)");
    const [w2] = await sql.q<WorkItem>('select * from work_items where id = 2');
    await expect(makeRelease(await deps())(w2, 'release-manager')).rejects.toThrow(/Releases are paused/);
    // M7: the re-check of the merged PR finds it deployed and working: released, and releases resume.
    const merged = fakeGitHub({ prInfo: async () => ({ headSha: 'sha1', state: 'merged', files: [], mergeSha: 'merged1' }) });
    expect(await rel(merged)).toMatch(/Released #1/);
    expect(merged.calls).toEqual([]);
    expect((await sql.q<{ releases_paused: boolean }>('select releases_paused from settings'))[0].releases_paused).toBe(false);
  });

  it('I9: re-checks back off through a long outage, and a failed deploy seen later ends the pause and reverts', async () => {
    await passAll();
    const merged = fakeGitHub({ prInfo: async () => ({ headSha: 'sha1', state: 'merged', files: [], mergeSha: 'merged1' }), productionStatus: async () => 'missing' });
    const waits: number[] = [];
    for (let i = 0; i < 3; i++) {
      expect(await rel(merged)).toMatch(/Nothing was reverted/);
      const [{ m }] = await sql.q<{ m: number }>("select round(extract(epoch from (not_before - now())) / 60)::int as m from jobs where state = 'queued'");
      waits.push(m);
      await sql.q("update jobs set state = 'done'");
    }
    expect(waits).toEqual([30, 60, 120]);
    const failed = fakeGitHub({ prInfo: async () => ({ headSha: 'sha1', state: 'merged', files: [], mergeSha: 'merged1' }), productionStatus: async () => 'failure' });
    expect(await rel(failed)).toMatch(/reverted/);
    expect(failed.calls).toEqual(['revert merged1']);
    expect((await sql.q<{ releases_paused: boolean }>('select releases_paused from settings'))[0].releases_paused).toBe(false);
  });

  /** A merged PR whose own deploy Vercel refused (its daily limit) and never retried; `again` is how the new one ends. */
  const refused = (again: 'success' | 'failure' | 'missing', same = true) => {
    const gh = fakeGitHub({ prInfo: async () => ({ headSha: 'sha1', state: 'merged', files: [], mergeSha: 'merged1' }),
      productionStatus: async s => s === 'again1' ? again : 'missing' });
    gh.redeploy = async s => { gh.calls.push(`redeploy ${s}`); return { sha: 'again1', same }; };
    return gh;
  };
  const paused = async () => (await sql.q<{ releases_paused: boolean }>('select releases_paused from settings'))[0].releases_paused;

  it('I9: a re-check that still finds no deploy asks for a new one, and releases resume once it works', async () => {
    await passAll();
    const gh = refused('success');
    // The first look only waits: the deploy may just be slow to appear.
    expect(await rel(gh)).toMatch(/Nothing was reverted/);
    expect(gh.calls).toEqual([]);
    expect(await paused()).toBe(true);
    await sql.q("update jobs set state = 'done'");
    expect(await rel(gh)).toMatch(/Released #1/);
    expect(gh.calls).toEqual(['redeploy merged1']);
    expect(await item()).toMatchObject({ stage: 'released', merged_sha: 'merged1' });
    expect(await paused()).toBe(false);
  });

  it('I9: a new deploy that is refused too leaves releases paused and queues the next try', async () => {
    await passAll();
    const gh = refused('missing');
    await rel(gh);
    await sql.q("update jobs set state = 'done'");
    expect(await rel(gh)).toMatch(/Nothing was reverted/);
    expect(gh.calls).toEqual(['redeploy merged1']);
    expect(await paused()).toBe(true);
    expect(await jobs()).toEqual(['release-manager:release/10']);
  });

  it('I9: a new deploy that fails reverts the change, unless main holds other work since', async () => {
    await passAll();
    const other = refused('failure', false);
    await rel(other);
    await sql.q("update jobs set state = 'done'");
    expect(await rel(other)).toMatch(/other commits.*Nothing was reverted/s);
    expect(other.calls).toEqual(['redeploy merged1']);
    await sql.q("update jobs set state = 'done'");
    const own = refused('failure');
    expect(await rel(own)).toMatch(/reverted/);
    expect(own.calls).toEqual(['redeploy merged1', 'revert merged1']);
  });

  it('I9: a deploy still running at the deadline is not reverted either', async () => {
    await passAll();
    const gh = fakeGitHub({ productionStatus: async () => 'timeout' });
    expect(await rel(gh)).toMatch(/did not finish in time.*Nothing was reverted/s);
    expect(gh.calls).toEqual(['merge 7@sha1']);
  });

  it('I9: a failed live check while the previous deployment is down too is an outage: no revert', async () => {
    await passAll();
    const fetchFn = (async (u: URL) => String(u).startsWith('https://old.example') ? new Response('', { status: 503 }) : new Response('', { status: 502 })) as unknown as typeof fetch;
    const gh = fakeGitHub({ previousProductionUrl: async () => 'https://old.example' });
    expect(await rel(gh, { fetchFn })).toMatch(/previous deployment is down too.*Nothing was reverted/s);
    expect(gh.calls).toEqual(['merge 7@sha1']);
  });

  it('I9: a failed live check while the previous deployment is protected (401) or up still reverts', async () => {
    await passAll();
    for (const old of [401, 200]) {
      await sql.q("update work_items set stage = 'checks'");
      const fetchFn = (async (u: URL) => String(u).startsWith('https://old.example')
        ? new Response('<div id="root"></div>', { status: old }) : new Response('maintenance', { status: 200 })) as unknown as typeof fetch;
      const gh = fakeGitHub({ previousProductionUrl: async () => 'https://old.example' });
      expect(await rel(gh, { fetchFn })).toMatch(/reverted/);
      expect(gh.calls).toEqual(['merge 7@sha1', 'revert merged1']);
    }
  });

  it('M7: a merged PR left in checks by a dead release gets its deploy and live check, then is released', async () => {
    await passAll();
    const gh = fakeGitHub({ prInfo: async () => ({ headSha: 'sha1', state: 'merged', files: [], mergeSha: 'merged1' }) });
    expect(await rel(gh)).toMatch(/Released #1 \(merged1\)/);
    expect(gh.calls).toEqual([]);
    expect(await item()).toMatchObject({ stage: 'released', merged_sha: 'merged1' });
  });
});
