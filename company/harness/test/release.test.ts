import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtemp, mkdir, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshNotebook, fakeGitHub } from './helpers.js';
import { makeRelease } from '../src/release.js';
import { loadChecks } from '../src/checks.js';
import { Refusal } from '../src/actions.js';
import type { Sql } from '../src/db.js';
import type { WorkItem } from '../src/types.js';

let sql: Sql;
const okFetch = (async () => new Response('<div id="root"></div>', { status: 200 })) as typeof fetch;
const item = async () => (await sql.q<WorkItem>('select * from work_items where id = 1'))[0];
const passAll = async () => {
  for (const c of ['code-review', 'tests'])
    await sql.q("insert into reviews (work_item, check_name, reviewer, verdict, commit_sha) values (1,$1,'x','pass','sha1')", [c]);
};
const deps = async (gh = fakeGitHub(), extra = {}) => ({ sql, gh, cfg: await loadChecks(), liveUrl: 'https://quad.example',
  applyMigrations: async () => {}, fetchFn: okFetch, deployTimeoutMs: 10, ...extra });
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
    const gh = fakeGitHub({ ciGreen: async () => false });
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
    const dir = await prHead('2027_x.sql', 'create table notes (id int);');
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
