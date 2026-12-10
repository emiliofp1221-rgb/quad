import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshNotebook, fakeGitHub } from './helpers.js';
import { makeRelease } from '../src/release.js';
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
    const [j] = await sql.q<{ kind: string; employee: string }>('select kind, employee from jobs');
    expect(j).toEqual({ kind: 'look-back', employee: 'engineer-1' });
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
    expect(await makeRelease(await deps(gh, { applyMigrations: async (d: string) => { applied.push(d); } }))(await item(), 'release-manager'))
      .toMatch(/Released #1/);
    expect(log).toEqual(['checkoutPr 7@sha1']);
    expect(applied).toEqual([dir]);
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

  it('a release that goes live queues a look back for the builder and for the site watcher', async () => {
    await passAll();
    expect(await rel()).toMatch(/Released #1/);
    expect(await jobs()).toEqual(['engineer:look-back@engineer-1/60', 'site-watcher:look-back/60']);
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

  it('a failed revert marks the item broken, raises an alert and queues a top-priority fix for the release manager', async () => {
    await passAll();
    const gh = fakeGitHub({ productionStatus: async () => 'failure', revert: async () => { throw new Error('git failed: conflict'); } });
    expect(await rel(gh)).toMatch(/revert .* failed too/);
    expect((await item()).stage).toBe('broken');
    expect((await alerts())[0]).toMatch(/revert of merged1 failed too: Error: git failed: conflict/);
    expect(await jobs()).toEqual(['release-manager:fix/10']);
  });

  it('a deploy check that throws is treated as a failed release and reverted', async () => {
    await passAll();
    const gh = fakeGitHub({ productionStatus: async () => { throw new Error('API down'); } });
    expect(await rel(gh)).toMatch(/reverted/);
    expect(gh.calls).toEqual(['merge 7@sha1', 'revert merged1']);
  });

  it('CI that failed sends a fix to the builder and stops, without a retry', async () => {
    await passAll();
    const gh = fakeGitHub({ ciState: async () => 'failure' });
    expect(await rel(gh)).toMatch(/CI failed/);
    expect(gh.calls).toEqual([]);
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
    for (const path of ['company/harness/src/shift.ts', 'Company/Harness/src/shift.ts', '.GitHub/workflows/ci.yml']) {
      const gh = fakeGitHub({ prInfo: async () => ({ headSha: 'sha1', state: 'open', files: [{ path, additions: 1, deletions: 0 }] }) });
      await expect(rel(gh)).rejects.toThrow(/touches locked files/);
      expect(gh.calls).toEqual([]);
    }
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
    expect(await alerts()).toEqual([]);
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
    for (let n = 0; n < 2; n++) {
      await expect(makeRelease(await deps(gh, sandbox))(await item(), 'release-manager', () => { beats++; })).rejects.toThrow(/change table public\.essays.*only add/s);
    }
    expect(order).toEqual(['checkout', 'diff', 'sandbox', 'checkout', 'diff', 'sandbox']);
    expect(seen[0]).toEqual([`supabase/migrations/2027_x.sql:${NOTES_SQL}`]);
    expect(beats).toBeGreaterThanOrEqual(2);
    expect(await alerts()).toEqual([`The migration sandbox refused PR #7 (sha1): On a copy of main's database, the migrations change table public.essays. Nothing was applied or merged.`]);
    expect((await item()).stage).toBe('checks');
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
    await writeFile(join(dir, 'supabase/migrations/2027_b.sql'), 'create policy p on notes for select using (auth.uid() = user_id);');
    expect(await rel(pr(dir, ['supabase/migrations/2027_a.sql', 'supabase/migrations/2027_b.sql']), apply)).toMatch(/Released #1/);
    expect(await summary()).toMatch(/with 2 migration/);
  });

  it('refuses a supabase folder that is a link, a link anywhere under it, and a case variant of it', async () => {
    const real = await prHead('2027_x.sql', NOTES_SQL);
    const linked = await mkdtemp(join(tmpdir(), 'rel-'));
    await symlink(join(real, 'supabase'), join(linked, 'supabase'));
    await expect(rel(pr(linked, ['supabase/migrations/2027_x.sql']), apply)).rejects.toThrow(/supabase\/ is not a real folder/);
    const inner = await prHead('2027_x.sql', NOTES_SQL);
    await symlink('/etc', join(inner, 'supabase/seed'));
    await expect(rel(pr(inner, ['supabase/config.toml']), apply)).rejects.toThrow(/supabase\/seed is a link/);
    const migLink = await prHead('2027_x.sql', NOTES_SQL);
    await rm(join(migLink, 'supabase/migrations'), { recursive: true });
    await symlink(join(real, 'supabase/migrations'), join(migLink, 'supabase/migrations'));
    await expect(rel(pr(migLink, ['supabase/migrations/2027_x.sql']), apply)).rejects.toThrow(/supabase\/migrations\/ is not a real folder/);
    await expect(rel(pr(real, ['Supabase/migrations/2027_x.sql']), apply)).rejects.toThrow(/only in case/);
    expect(order).not.toContain('apply');
  });
});
