import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, chmod, readFile, symlink, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realGitHub, redact, gitVersionOk, isDirty } from '../src/github.js';
import { sudoArgv, claudeSpawn, type SpawnFn } from '../src/isolate.js';
import type { SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import { fakeGitHub } from './helpers.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
const LONG_TOKEN = `ghs_${'A1b2C3d4'.repeat(5)}`;

/** A fake GitHub API. `clock` drives token expiry; pulls/9 fails and echoes the token back. */
function fakeApi(o: { clock?: () => number; token?: string } = {}) {
  const seen: string[] = [];
  const auth: Record<string, string> = {};
  let unauthorizedOnce = true;
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const path = url.replace('https://api.github.com', '');
    const a = String((init?.headers as Record<string, string>).authorization);
    seen.push(`${init?.method ?? 'GET'} ${path} ${a.slice(0, 12)}`);
    auth[path] = a;
    await new Promise(r => setTimeout(r, 2));
    if (path === '/repos/o/r/installation') return json({ id: 9 });
    if (path === '/app/installations/9/access_tokens')
      return json({ token: o.token ?? 'ghs_x', expires_at: new Date((o.clock ?? Date.now)() + 3600e3).toISOString() }, 201);
    if (path === '/repos/o/r/pulls/7') return json({ state: 'open', merged: false, head: { sha: 'abc' }, changed_files: 1 });
    if (path.startsWith('/repos/o/r/pulls/7/files')) return json(path.includes('page=1') ? [{ filename: 'src/a.tsx', additions: 3, deletions: 1 }] : []);
    if (path === '/repos/o/r/pulls/8') return json({ state: 'open', merged: false, head: { sha: 'def' }, changed_files: 1 });
    if (path.startsWith('/repos/o/r/pulls/8/files'))
      return json([{ filename: 'company/other/x.ts', previous_filename: 'company/harness/src/x.ts', status: 'renamed', additions: 0, deletions: 0 }]);
    if (path === '/repos/o/r/pulls/9') return json({ message: `boom ${o.token ?? 'ghs_x'} -----BEGIN RSA PRIVATE KEY-----abc` }, 500);
    if (path.startsWith('/repos/o/r/commits/abc/check-runs')) return json({ check_runs: [{ status: 'completed', conclusion: 'success' }] });
    if (path.startsWith('/repos/o/r/commits/red/check-runs')) return json({ check_runs: [{ status: 'completed', conclusion: 'failure' }, { status: 'in_progress', conclusion: null }] });
    if (path.startsWith('/repos/o/r/commits/busy/check-runs')) return json({ check_runs: [{ status: 'in_progress', conclusion: null }] });
    if (path.startsWith('/repos/o/r/commits/none/check-runs')) return json({ check_runs: [] });
    if (path.startsWith('/repos/o/r/commits/old/check-runs')) {
      if (unauthorizedOnce) { unauthorizedOnce = false; return json({ message: 'Bad credentials' }, 401); }
      return json({ check_runs: [] });
    }
    return json({ message: 'nope' }, 404);
  }) as typeof fetch;
  return { fetchFn, seen, auth, mints: () => seen.filter(s => s.includes('access_tokens')).length };
}

const opts = { appId: '1', privateKey: pem, repo: 'o/r', harnessGitDir: '/nonexistent/harness', workDir: '/nonexistent/work' };

/** git for building test repos, with no user or system config. */
const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...a],
  { cwd, env: { PATH: process.env.PATH ?? '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).toString();

/** origin (bare) with company/harness/src/x.ts on main, plus a harness clone and an employee clone. */
async function repos() {
  const root = await mkdtemp(join(tmpdir(), 'gh-'));
  const origin = join(root, 'origin.git'), seed = join(root, 'seed'), harness = join(root, 'harness'), work = join(root, 'work');
  g(root, 'init', '--quiet', '--bare', origin);
  g(root, 'init', '--quiet', seed);
  await mkdir(join(seed, 'company/harness/src'), { recursive: true });
  await writeFile(join(seed, 'company/harness/src/x.ts'), 'export const x = 1;\n');
  g(seed, 'add', '-A');
  g(seed, 'commit', '--quiet', '-m', 'seed');
  g(seed, 'push', '--quiet', origin, 'HEAD:refs/heads/main');
  g(root, 'clone', '--quiet', origin, harness);
  g(root, 'clone', '--quiet', origin, work);
  return { root, origin, harness, work };
}

describe('realGitHub API', () => {
  it('gets an installation token, then reads a PR, its files and CI', async () => {
    const api = fakeApi();
    const gh = realGitHub({ ...opts, fetchFn: api.fetchFn });
    expect(await gh.prInfo(7)).toEqual({ headSha: 'abc', state: 'open', files: [{ path: 'src/a.tsx', additions: 3, deletions: 1 }], mergeSha: null, conflicts: false });
    expect(await gh.ciGreen('abc')).toBe(true);
    expect([await gh.ciState('abc'), await gh.ciState('red'), await gh.ciState('busy'), await gh.ciState('none')])
      .toEqual(['success', 'failure', 'pending', 'pending']);
    expect(api.seen[0]).toMatch(/^GET \/repos\/o\/r\/installation Bearer eyJ/);
    expect(api.mints()).toBe(1);
    expect(api.seen.at(-1)).toMatch(/Bearer ghs_x/);
  });

  it('signs a short-lived app JWT that verifies with the public key', async () => {
    const api = fakeApi();
    await realGitHub({ ...opts, fetchFn: api.fetchFn }).ciGreen('abc');
    const jwt = api.auth['/repos/o/r/installation'].replace(/^Bearer /, '');
    const [h, p, sig] = jwt.split('.');
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString()) as { iat: number; exp: number; iss: string };
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(claims.iss).toBe('1');
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
    expect(claims.exp).toBeGreaterThan(Date.now() / 1000);
    expect(createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, sig, 'base64url')).toBe(true);
  });

  it('mints a new token only when the old one is about to expire', async () => {
    let clock = Date.parse('2027-01-01T00:00:00Z');
    const api = fakeApi({ clock: () => clock });
    const gh = realGitHub({ ...opts, fetchFn: api.fetchFn, now: () => clock });
    await gh.ciGreen('abc');
    clock += 50 * 60_000;
    await gh.ciGreen('abc');
    expect(api.mints()).toBe(1);
    clock += 6 * 60_000;
    await gh.ciGreen('abc');
    expect(api.mints()).toBe(2);
  });

  it('mints once for concurrent callers', async () => {
    const api = fakeApi();
    const gh = realGitHub({ ...opts, fetchFn: api.fetchFn });
    await Promise.all([gh.ciGreen('abc'), gh.ciGreen('abc'), gh.prInfo(7), gh.ciGreen('abc')]);
    expect(api.mints()).toBe(1);
  });

  it('on a 401, drops the token, mints a new one and retries once', async () => {
    const api = fakeApi();
    const gh = realGitHub({ ...opts, fetchFn: api.fetchFn });
    await gh.ciGreen('abc');
    expect(await gh.ciGreen('old')).toBe(false);
    expect(api.mints()).toBe(2);
  });

  it('lists both sides of a rename', async () => {
    const gh = realGitHub({ ...opts, fetchFn: fakeApi().fetchFn });
    expect((await gh.prInfo(8)).files.map(f => f.path)).toEqual(['company/other/x.ts', 'company/harness/src/x.ts']);
  });

  it('keeps tokens and keys out of API errors', async () => {
    const gh = realGitHub({ ...opts, fetchFn: fakeApi({ token: LONG_TOKEN }).fetchFn });
    const err = String(await gh.prInfo(9).catch((e: Error) => e));
    expect(err).toMatch(/500/);
    for (const bad of [LONG_TOKEN, 'ghs_', 'BEGIN RSA']) expect(err).not.toContain(bad);
  });
});

describe('isDirty (#55)', () => {
  it('ignores working-copy differences under locked paths and nothing else', () => {
    expect(isDirty('')).toBe(false);
    expect(isDirty('?? .github/workflows/outsiders.yml\0')).toBe(false);
    expect(isDirty('?? company/harness/src/old.ts\0?? .claude/x.json\0')).toBe(false);
    expect(isDirty('?? .GitHub/workflows/x.yml\0')).toBe(false);
    expect(isDirty('?? .github/workflows/outsiders.yml\0?? src/new.ts\0')).toBe(true);
    // The frozen read-only mount after a merge brought main's workflows in: main edited ci.yml and added wake.yml.
    expect(isDirty(' M .github/workflows/ci.yml\0 D .github/workflows/wake.yml\0')).toBe(false);
    expect(isDirty(' M company/harness/src/shift.ts\0')).toBe(false);
    // Staged, or outside a locked path, still counts.
    expect(isDirty('M  .github/workflows/ci.yml\0')).toBe(true);
    expect(isDirty('MM .github/workflows/ci.yml\0')).toBe(true);
    expect(isDirty(' M .github/workflows/ci.yml\0 M src/a.ts\0')).toBe(true);
    expect(isDirty(' M src/.github/x.yml\0')).toBe(true);
    expect(isDirty('M  src/a.ts\0')).toBe(true);
    // A rename's second field is the original path, not an entry of its own.
    expect(isDirty('R  src/b.ts\0?? .github/x.yml\0')).toBe(true);
    expect(isDirty('?? src/.github/x.yml\0')).toBe(true);
  });
});

describe('realGitHub git', () => {
  it('sees a file moved out of a locked folder as both paths, and pushes exactly what it inspected', async () => {
    const r = await repos();
    await mkdir(join(r.work, 'company/other'), { recursive: true });
    g(r.work, 'checkout', '--quiet', '-b', 'w/1-move');
    g(r.work, 'mv', 'company/harness/src/x.ts', 'company/other/x.ts');
    g(r.work, 'commit', '--quiet', '-m', 'move');
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    expect(await gh.currentBranch()).toBe('w/1-move');
    const local = await gh.localChanges();
    expect(local.files.map(f => f.path).sort()).toEqual(['company/harness/src/x.ts', 'company/other/x.ts']);
    expect(local.dirty).toBe(false);
    expect(local.diff).toMatch(/\+\+\+ b\/company\/other\/x\.ts/);
    await gh.pushBranch('w/1-move');
    expect(g(r.origin, 'rev-parse', 'refs/heads/w/1-move').trim()).toBe(g(r.work, 'rev-parse', 'HEAD').trim());
    const head = g(r.work, 'rev-parse', 'HEAD').trim();
    g(r.origin, 'update-ref', 'refs/pull/1/head', head);
    await gh.checkoutPr(1, head);
    expect((await gh.changedSinceMain(head)).sort()).toEqual(['company/harness/src/x.ts', 'company/other/x.ts']);
    await expect(gh.pushBranch('main')).rejects.toThrow(/main/);
  });

  it('never runs hooks or fsmonitor planted in the employee clone', async () => {
    const r = await repos();
    const marker = join(r.root, 'pwned');
    const evil = join(r.root, 'evil.sh');
    await writeFile(evil, `#!/bin/sh\ntouch ${marker}\n`);
    await chmod(evil, 0o755);
    for (const h of ['post-checkout', 'pre-push', 'reference-transaction', 'post-index-change'])
      await writeFile(join(r.work, '.git/hooks', h), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    g(r.work, 'config', 'core.fsmonitor', evil);
    g(r.work, 'config', 'diff.external', evil);
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    expect(await gh.checkout('w/2-new', true)).toBe(g(r.origin, 'rev-parse', 'refs/heads/main').trim());
    await writeFile(join(r.work, 'y.ts'), 'export const y = 2;\n');
    const safe = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
    g(r.work, ...safe, 'add', 'y.ts');
    g(r.work, ...safe, 'commit', '--quiet', '-m', 'y');
    expect((await gh.localChanges()).files.map(f => f.path)).toEqual(['y.ts']);
    await gh.pushBranch('w/2-new');
    expect(existsSync(marker)).toBe(false);
  });

  it('a recorded branch that was never pushed is created from main instead of failing the shift (the stuck build)', async () => {
    // A build shift records w/3-new before anything is pushed; the shift dies; the retry asks for the existing branch.
    const r = await repos();
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    const main = g(r.origin, 'rev-parse', 'refs/heads/main').trim();
    expect(await gh.checkout('w/3-new', false)).toBe(main);
    expect(await gh.currentBranch()).toBe('w/3-new');
    expect(g(r.work, 'rev-parse', 'HEAD').trim()).toBe(main);
  });

  it('a recorded branch that is on the remote is still checked out from the remote', async () => {
    const r = await repos();
    g(r.work, 'checkout', '--quiet', '-b', 'w/4-x');
    await writeFile(join(r.work, 'z.ts'), 'export const z = 1;\n');
    g(r.work, 'add', 'z.ts');
    g(r.work, 'commit', '--quiet', '-m', 'z');
    g(r.work, 'push', '--quiet', r.origin, 'HEAD:refs/heads/w/4-x');
    const tip = g(r.work, 'rev-parse', 'HEAD').trim();
    g(r.work, 'checkout', '--quiet', 'main');
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    expect(await gh.checkout('w/4-x', false)).toBe(tip);
  });

  it('a failing remote is still an error, not a fresh branch', async () => {
    const r = await repos();
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: join(r.root, 'gone.git'), fetchFn: fakeApi().fetchFn });
    await expect(gh.checkout('w/5-x', false)).rejects.toThrow();
  });

  it('#55: a merge that leaves a file main deleted under a locked path, untracked, is not uncommitted work', async () => {
    const r = await repos();
    g(r.work, 'checkout', '--quiet', '-b', 'w/55-left');
    await writeFile(join(r.work, 'a.ts'), 'export const a = 1;\n');
    g(r.work, 'add', 'a.ts');
    g(r.work, 'commit', '--quiet', '-m', 'work');
    await mkdir(join(r.work, '.github/workflows'), { recursive: true });
    await writeFile(join(r.work, '.github/workflows/outsiders.yml'), 'name: old\n');
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    const local = await gh.localChanges();
    expect(local.dirty).toBe(false);
    expect(local.files.map(f => f.path)).toEqual(['a.ts']);
    await writeFile(join(r.work, 'b.ts'), 'export const b = 1;\n');
    expect((await gh.localChanges()).dirty).toBe(true);
  });

  it('#55: after a merge, workflows from main differing from the frozen read-only .github are not uncommitted work', async () => {
    const r = await repos();
    g(r.work, 'checkout', '--quiet', '-b', 'w/55-merged');
    await mkdir(join(r.work, '.github/workflows'), { recursive: true });
    await writeFile(join(r.work, '.github/workflows/ci.yml'), 'name: ci v2\n');
    await writeFile(join(r.work, '.github/workflows/wake.yml'), 'name: wake\n');
    await writeFile(join(r.work, 'a.ts'), 'export const a = 1;\n');
    g(r.work, 'add', '.');
    g(r.work, 'commit', '--quiet', '-m', 'merge main');
    // The mount still shows the branch's own version: ci.yml older, wake.yml absent.
    await writeFile(join(r.work, '.github/workflows/ci.yml'), 'name: ci v1\n');
    await rm(join(r.work, '.github/workflows/wake.yml'));
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    expect((await gh.localChanges()).dirty).toBe(false);
    await writeFile(join(r.work, 'a.ts'), 'export const a = 2;\n');
    expect((await gh.localChanges()).dirty).toBe(true);
  });

  it('localChanges gives the commit it inspected, so the shift can tell new work from what it checked out', async () => {
    const r = await repos();
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    expect((await gh.localChanges()).head).toBe(g(r.work, 'rev-parse', 'HEAD').trim());
  });

  it('keeps the token out of git errors', async () => {
    const r = await repos();
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: '/nonexistent/repo.git', fetchFn: fakeApi({ token: LONG_TOKEN }).fetchFn });
    const err = String(await gh.localChanges().catch((e: Error) => e));
    expect(err).toMatch(/git failed/);
    const basic = Buffer.from(`x-access-token:${LONG_TOKEN}`).toString('base64');
    for (const bad of [LONG_TOKEN, 'ghs_', basic, 'BEGIN RSA']) expect(err).not.toContain(bad);
  });

  it('a revert keeps the migrations the release applied and removes everything else', async () => {
    const r = await repos();
    const seed = join(r.root, 'seed');
    await mkdir(join(seed, 'supabase/migrations'), { recursive: true });
    await mkdir(join(seed, 'src'), { recursive: true });
    await writeFile(join(seed, 'supabase/migrations/2027_notes.sql'), 'create table notes (id int);\n');
    await mkdir(join(seed, 'supabase/migrations/sub'), { recursive: true });
    await writeFile(join(seed, 'supabase/migrations/sub/2027_nested.sql'), 'create table nested (id int);\n');
    await writeFile(join(seed, 'supabase/migrations/README.md'), 'notes\n');
    await writeFile(join(seed, 'supabase/migrations/2027_upper.SQL'), 'create table upper (id int);\n');
    await writeFile(join(seed, 'src/notes.ts'), 'export const notes = 1;\n');
    await writeFile(join(seed, 'company/harness/src/x.ts'), 'export const x = 2;\n');
    g(seed, 'add', '-A');
    g(seed, 'commit', '--quiet', '-m', 'release');
    const merged = g(seed, 'rev-parse', 'HEAD').trim();
    g(seed, 'push', '--quiet', r.origin, 'HEAD:refs/heads/main');
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    await gh.revert(merged);
    const files = g(r.origin, 'ls-tree', '-r', '--name-only', 'refs/heads/main').trim().split('\n').sort();
    expect(files).toEqual(['company/harness/src/x.ts', 'supabase/migrations/2027_notes.sql']);
    expect(g(r.origin, 'show', 'refs/heads/main:company/harness/src/x.ts')).toBe('export const x = 1;\n');
    expect(g(r.origin, 'show', 'refs/heads/main:supabase/migrations/2027_notes.sql')).toBe('create table notes (id int);\n');
    expect(g(r.origin, 'log', '-1', '--format=%s', 'refs/heads/main').trim()).toMatch(/^Revert .*release failed/);
  });

  it('redeploy pushes an empty commit on top of main, and says whether main still holds only that change', async () => {
    const r = await repos();
    const seed = join(r.root, 'seed');
    const merged = g(r.origin, 'rev-parse', 'refs/heads/main').trim();
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    const first = await gh.redeploy(merged);
    expect(first.same).toBe(true);
    expect(g(r.origin, 'rev-parse', 'refs/heads/main').trim()).toBe(first.sha);
    expect(g(r.origin, 'rev-parse', `${first.sha}^`).trim()).toBe(merged);
    expect(g(r.origin, 'diff', '--name-only', merged, first.sha).trim()).toBe('');
    expect(g(r.origin, 'log', '-1', '--format=%an <%ae>', first.sha).trim()).toBe('Quad Company <quad-company@users.noreply.github.com>');
    // Something else landed on main since.
    g(seed, 'pull', '--quiet', '--ff-only', r.origin, 'main');
    await writeFile(join(seed, 'company/harness/src/x.ts'), 'export const x = 2;\n');
    g(seed, 'commit', '--quiet', '-am', 'other');
    g(seed, 'push', '--quiet', r.origin, 'HEAD:refs/heads/main');
    expect((await gh.redeploy(merged)).same).toBe(false);
    expect(g(r.origin, 'show', 'refs/heads/main:company/harness/src/x.ts')).toBe('export const x = 2;\n');
    // A commit main doesn't hold is refused, and main stays as it is.
    const tip = g(r.origin, 'rev-parse', 'refs/heads/main').trim();
    await expect(gh.redeploy('a'.repeat(40))).rejects.toThrow(/git failed/);
    expect(g(r.origin, 'rev-parse', 'refs/heads/main').trim()).toBe(tip);
  });

  it("reads main's migrations from the harness clone: top-level regular .sql files only, in name order", async () => {
    const r = await repos();
    const seed = join(r.root, 'seed');
    await mkdir(join(seed, 'supabase/migrations/sub'), { recursive: true });
    await writeFile(join(seed, 'supabase/migrations/20270102_b.sql'), 'create table b (id int);\n');
    await writeFile(join(seed, 'supabase/migrations/20270101_a.sql'), 'create table a (id int);\n');
    await writeFile(join(seed, 'supabase/migrations/sub/20270103_c.sql'), 'create table c (id int);\n');
    await writeFile(join(seed, 'supabase/migrations/notes.md'), 'x\n');
    await symlink('20270101_a.sql', join(seed, 'supabase/migrations/20270104_link.sql'));
    g(seed, 'add', '-A');
    g(seed, 'commit', '--quiet', '-m', 'migrations');
    g(seed, 'push', '--quiet', r.origin, 'HEAD:refs/heads/main');
    // The harness clone's own worktree is stale and holds a planted file: neither is read.
    await mkdir(join(r.harness, 'supabase/migrations'), { recursive: true });
    await writeFile(join(r.harness, 'supabase/migrations/20270105_planted.sql'), 'drop table a;\n');
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    expect(await gh.mainMigrations()).toEqual([
      { name: 'supabase/migrations/20270101_a.sql', sql: 'create table a (id int);\n' },
      { name: 'supabase/migrations/20270102_b.sql', sql: 'create table b (id int);\n' },
    ]);
  });

  it('aborts a revert that conflicts, leaving the harness clone clean', async () => {
    const r = await repos();
    const seed = join(r.root, 'seed');
    await writeFile(join(seed, 'company/harness/src/x.ts'), 'export const x = 2;\n');
    g(seed, 'commit', '--quiet', '-am', 'two');
    const two = g(seed, 'rev-parse', 'HEAD').trim();
    await writeFile(join(seed, 'company/harness/src/x.ts'), 'export const x = 3;\n');
    g(seed, 'commit', '--quiet', '-am', 'three');
    g(seed, 'push', '--quiet', r.origin, 'HEAD:refs/heads/main');
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    await expect(gh.revert(two)).rejects.toThrow(/git failed/);
    expect(g(r.harness, 'status', '--porcelain').trim()).toBe('');
    expect(existsSync(join(r.harness, '.git/REVERT_HEAD'))).toBe(false);
  });
});

describe('timeouts and clocks', () => {
  it('aborts an API call that outlives httpTimeoutMs', async () => {
    const hang = ((_u: string, init?: RequestInit) => new Promise((_r, rej) => {
      init?.signal?.addEventListener('abort', () => rej(init.signal?.reason));
    })) as typeof fetch;
    const gh = realGitHub({ ...opts, fetchFn: hang, httpTimeoutMs: 50 });
    await expect(gh.ciGreen('abc')).rejects.toThrow(/timeout/i);
  });

  it('kills a git that outlives gitTimeoutMs, with its whole process group', async () => {
    const r = await repos();
    const shim = await mkdtemp(join(tmpdir(), 'shim-'));
    const pidFile = join(shim, 'pid');
    const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
    await writeFile(join(shim, 'git'), `#!/bin/sh\n[ "$1" = "--version" ] && exec ${real} "$@"\necho $$ > ${pidFile}\nexec sleep 60\n`, { mode: 0o755 });
    const PATH = process.env.PATH;
    process.env.PATH = `${shim}:${PATH}`;
    try {
      const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn, gitTimeoutMs: 300 });
      const t = Date.now();
      await expect(gh.localChanges()).rejects.toThrow(/timed out/);
      expect(Date.now() - t).toBeLessThan(5000);
      await new Promise(res => setTimeout(res, 300));
      const pid = Number((await readFile(pidFile, 'utf8')).trim());
      expect(() => process.kill(pid, 0)).toThrow();
    } finally { process.env.PATH = PATH; }
  });

  it('refuses a git older than 2.45.1', async () => {
    expect(gitVersionOk('git version 2.45.1')).toBe(true);
    expect(gitVersionOk('git version 2.54.0 (Apple Git-157)')).toBe(true);
    expect(gitVersionOk('git version 2.45.0')).toBe(false);
    expect(gitVersionOk('git version 1.99.9')).toBe(false);
    const r = await repos();
    const shim = await mkdtemp(join(tmpdir(), 'shim-'));
    await writeFile(join(shim, 'git'), '#!/bin/sh\necho "git version 2.39.0"\n', { mode: 0o755 });
    const PATH = process.env.PATH;
    process.env.PATH = `${shim}:${PATH}`;
    try {
      const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
      await expect(gh.localChanges()).rejects.toThrow(/2\.45\.1/);
    } finally { process.env.PATH = PATH; }
  });

  it('productionStatus keeps polling through API errors and follows the injected clock', async () => {
    let clock = Date.parse('2027-01-01T00:00:00Z');
    const api = fakeApi({ clock: () => clock });
    const fetchFn = ((u: string, i?: RequestInit) => { clock += 10_000; return api.fetchFn(u, i); }) as typeof fetch;
    const gh = realGitHub({ ...opts, fetchFn, now: () => clock, pollMs: 1 });
    // No deployment record was ever read (every call failed): reported as missing, which never triggers a revert.
    expect(await gh.productionStatus('abc1234', 60_000)).toBe('missing');
    expect(api.seen.filter(s => s.includes('/deployments')).length).toBeGreaterThan(1);
  });

});

describe('release API (I2, I9, I12, M3, M7)', () => {
  const A = 'a'.repeat(40), B = 'b'.repeat(40);
  /** A fake API that records each call with its token and body. */
  function api(routes: Record<string, unknown>) {
    const calls: { method: string; path: string; auth: string; body: unknown }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      const path = url.replace('https://api.github.com', '');
      calls.push({ method: init?.method ?? 'GET', path, auth: String((init?.headers as Record<string, string>).authorization), body: init?.body ? JSON.parse(String(init.body)) : null });
      if (path === '/repos/o/r/installation') return new Response(JSON.stringify({ id: 9 }));
      if (path === '/app/installations/9/access_tokens') {
        const repos = (JSON.parse(String(init?.body)) as { repositories: string[] }).repositories;
        return new Response(JSON.stringify({ token: `ghs_${repos.join('_')}`, expires_at: new Date(Date.now() + 3600e3).toISOString() }), { status: 201 });
      }
      const key = Object.keys(routes).find(k => path.startsWith(k));
      return key ? (routes[key] == null ? new Response(null, { status: 204 }) : new Response(JSON.stringify(routes[key]))) : new Response('{"message":"nope"}', { status: 404 });
    }) as typeof fetch;
    return { calls, gh: realGitHub({ ...opts, fetchFn, pollMs: 1 }) };
  }

  it('M3: mints a token for quad alone, with only the permissions the harness uses', async () => {
    const { calls, gh } = api({ '/repos/o/r/commits/abc/check-runs': { check_runs: [] } });
    await gh.ciState('abc');
    const mint = calls.find(c => c.path.endsWith('/access_tokens'))!;
    expect(mint.body).toEqual({ repositories: ['r'], permissions: { contents: 'write', pull_requests: 'write', actions: 'write', checks: 'read', deployments: 'read', metadata: 'read' } });
  });

  it('I2: writes a backup to the backups repository with a token scoped to it alone', async () => {
    const { calls, gh } = api({ '/repos/o/quad-company-backups/contents/': { content: {} } });
    await gh.saveBackup('migrations/x.sql.gz', Buffer.from('dump'));
    const mint = calls.find(c => c.path.endsWith('/access_tokens'))!;
    expect(mint.body).toEqual({ repositories: ['quad-company-backups'], permissions: { contents: 'write' } });
    const put = calls.find(c => c.method === 'PUT')!;
    expect(put.path).toBe('/repos/o/quad-company-backups/contents/migrations/x.sql.gz');
    expect(put.auth).toBe('Bearer ghs_quad-company-backups');
    expect((put.body as { content: string }).content).toBe(Buffer.from('dump').toString('base64'));
    await expect(gh.saveBackup('../x', Buffer.from(''))).rejects.toThrow(/Bad backup path/);
  });

  it('asks GitHub for the environment Vercel names after the quad project', async () => {
    const { calls, gh } = api({ [`/repos/o/r/deployments?sha=${A}`]: [{ id: 1 }], '/repos/o/r/deployments/1/statuses': [{ state: 'success' }], '/repos/o/r/deployments?environment=': [] });
    await gh.productionStatus(A, 30);
    await gh.previousProductionUrl(A);
    const env = encodeURIComponent('Production – quad');
    expect(calls.some(c => c.path === `/repos/o/r/deployments?sha=${A}&environment=${env}`)).toBe(true);
    expect(calls.some(c => c.path === `/repos/o/r/deployments?environment=${env}&per_page=20`)).toBe(true);
  });

  it('I9: tells a deploy that never appeared (missing) from one that did not finish (timeout)', async () => {
    expect(await api({ [`/repos/o/r/deployments?sha=${A}`]: [] }).gh.productionStatus(A, 30)).toBe('missing');
    expect(await api({ [`/repos/o/r/deployments?sha=${A}`]: [{ id: 1 }], '/repos/o/r/deployments/1/statuses': [{ state: 'in_progress' }] }).gh.productionStatus(A, 30)).toBe('timeout');
    expect(await api({ [`/repos/o/r/deployments?sha=${A}`]: [{ id: 1 }], '/repos/o/r/deployments/1/statuses': [{ state: 'success' }] }).gh.productionStatus(A, 30)).toBe('success');
  });

  it("I9: finds the previous successful production deployment's URL", async () => {
    const { gh } = api({ '/repos/o/r/deployments?environment=Production': [{ id: 1, sha: A }, { id: 2, sha: B }, { id: 3, sha: B }],
      '/repos/o/r/deployments/2/statuses': [{ state: 'failure' }], '/repos/o/r/deployments/3/statuses': [{ state: 'success', environment_url: 'https://quad-old.vercel.app' }] });
    expect(await gh.previousProductionUrl(A)).toBe('https://quad-old.vercel.app');
  });

  it('I12: re-runs only the failed jobs of a failed ci run', async () => {
    const { calls, gh } = api({ '/repos/o/r/actions/runs?head_sha=': { workflow_runs: [{ id: 5, name: 'other', conclusion: 'failure' }, { id: 6, name: 'ci', conclusion: 'failure' }] },
      '/repos/o/r/actions/runs/6/rerun-failed-jobs': null });
    expect(await gh.rerunFailedCi(A)).toBe(true);
    expect(calls.at(-1)).toMatchObject({ method: 'POST', path: '/repos/o/r/actions/runs/6/rerun-failed-jobs' });
    expect(await api({ '/repos/o/r/actions/runs?head_sha=': { workflow_runs: [] } }).gh.rerunFailedCi(A)).toBe(false);
  });

  it('says a PR conflicts only once GitHub knows it does', async () => {
    const pr = (mergeable: boolean | null) => api({ '/repos/o/r/pulls/7/files': [], '/repos/o/r/pulls/7': { state: 'open', merged: false, mergeable, head: { sha: A }, changed_files: 0 } }).gh.prInfo(7);
    expect((await pr(false)).conflicts).toBe(true);
    expect((await pr(true)).conflicts).toBe(false);
    expect((await pr(null)).conflicts).toBe(false); // still being worked out
  });

  it("M7: gives a merged PR's merge commit", async () => {
    const { gh } = api({ '/repos/o/r/pulls/7/files': [], '/repos/o/r/pulls/7': { state: 'closed', merged: true, merge_commit_sha: B, head: { sha: A }, changed_files: 0 } });
    expect(await gh.prInfo(7)).toMatchObject({ state: 'merged', mergeSha: B });
  });
});

describe('git safety', () => {
  it('never puts the token in git argv', async () => {
    const r = await repos();
    const shim = await mkdtemp(join(tmpdir(), 'shim-'));
    const log = join(shim, 'argv.log');
    const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
    await writeFile(join(shim, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${log}\nexec ${real} "$@"\n`, { mode: 0o755 });
    const PATH = process.env.PATH;
    process.env.PATH = `${shim}:${PATH}`;
    try {
      const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi({ token: LONG_TOKEN }).fetchFn });
      g(r.work, 'checkout', '--quiet', '-b', 'w/3-x');
      await writeFile(join(r.work, 'z.ts'), 'export const z = 1;\n');
      g(r.work, 'add', '-A'); g(r.work, 'commit', '--quiet', '-m', 'z');
      await gh.localChanges();
      await gh.pushBranch('w/3-x');
    } finally { process.env.PATH = PATH; }
    const argv = await readFile(log, 'utf8');
    expect(argv).toMatch(/push/);
    const basic = Buffer.from(`x-access-token:${LONG_TOKEN}`).toString('base64');
    for (const bad of [LONG_TOKEN, 'ghs_', basic, 'AUTHORIZATION']) expect(argv).not.toContain(bad);
  });

  it('the diff shows secrets even when the branch adds .gitattributes with -diff', async () => {
    const r = await repos();
    g(r.work, 'checkout', '--quiet', '-b', 'w/4-attr');
    await writeFile(join(r.work, '.gitattributes'), '* -diff\n*.ts binary\n');
    await writeFile(join(r.work, 'k.ts'), 'export const k = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";\n');
    g(r.work, 'add', '-A'); g(r.work, 'commit', '--quiet', '-m', 'sneaky');
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    await writeFile(join(r.harness, '.gitattributes'), '* -diff\n*.ts binary\n'); // even one in the harness worktree must not blank the diff
    const local = await gh.localChanges();
    expect(local.diff).toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789');
    expect(local.files.map(f => f.path).sort()).toEqual(['.gitattributes', 'k.ts']);
  });

  it('checks a PR out in its own clone, apart from the diff and push clone', async () => {
    const r = await repos();
    g(r.work, 'checkout', '--quiet', '-b', 'w/5-pr');
    await writeFile(join(r.work, '.gitattributes'), '* -diff\n');
    g(r.work, 'add', '-A'); g(r.work, 'commit', '--quiet', '-m', 'pr');
    const sha = g(r.work, 'rev-parse', 'HEAD').trim();
    g(r.work, 'push', '--quiet', r.origin, `HEAD:refs/pull/5/head`);
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    const dir = await gh.checkoutPr(5, sha);
    expect(dir).not.toBe(r.harness);
    expect(existsSync(join(dir, '.gitattributes'))).toBe(true);
    expect(existsSync(join(r.harness, '.gitattributes'))).toBe(false);
    await expect(gh.checkoutPr(5, 'a'.repeat(40))).rejects.toThrow(/moved/);
  });

  it('pushes only w/ branches or the recorded branch', async () => {
    const r = await repos();
    g(r.work, 'checkout', '--quiet', '-b', 'feature/odd');
    await writeFile(join(r.work, 'q.ts'), 'export const q = 1;\n');
    g(r.work, 'add', '-A'); g(r.work, 'commit', '--quiet', '-m', 'q');
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    await gh.localChanges();
    await expect(gh.pushBranch('feature/odd')).rejects.toThrow(/w\//);
    await gh.pushBranch('feature/odd', 'feature/odd');
    expect(g(r.origin, 'rev-parse', 'refs/heads/feature/odd').trim()).toBe(g(r.work, 'rev-parse', 'HEAD').trim());
  });
});

describe('work bundle handling', () => {
  /** A git shim that, instead of making the bundle, plants `plant` (shell) at the bundle path. */
  async function planted(plant: string, extra: { maxBundleBytes?: number } = {}) {
    const r = await repos();
    const shim = await mkdtemp(join(tmpdir(), 'shim-'));
    const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
    const bundle = join(r.root, 'drop/work.bundle');
    await writeFile(join(shim, 'git'), `#!/bin/sh\ncase "$*" in *"bundle create"*) mkdir -p ${join(r.root, 'drop')}; ${plant.replace('$B', bundle)}; exit 0;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
    const PATH = process.env.PATH;
    process.env.PATH = `${shim}:${PATH}`;
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn, ...extra });
    return { gh, bundle, done: () => { process.env.PATH = PATH; } };
  }

  it('refuses a symlink in the drop folder', async () => {
    const p = await planted('ln -s /dev/zero $B');
    try { await expect(p.gh.localChanges()).rejects.toThrow(/not a regular file/); } finally { p.done(); }
  });

  it('refuses a FIFO in the drop folder without blocking', async () => {
    const p = await planted('mkfifo $B');
    try { await expect(p.gh.localChanges()).rejects.toThrow(/not a regular file/); } finally { p.done(); }
  });

  it('refuses an oversized bundle', async () => {
    const r = await repos();
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn, maxBundleBytes: 10 });
    await expect(gh.localChanges()).rejects.toThrow(/over the limit/);
  });
});

describe('fix round 2', () => {
  it('changedSinceMain works on a fresh port after checkoutPr, with a main clone that never ran localChanges', async () => {
    const r = await repos();
    g(r.work, 'checkout', '--quiet', '-b', 'w/6-mig');
    await mkdir(join(r.work, 'supabase'), { recursive: true });
    await writeFile(join(r.work, 'supabase/m.sql'), 'select 1;\n');
    g(r.work, 'add', '-A'); g(r.work, 'commit', '--quiet', '-m', 'm');
    const sha = g(r.work, 'rev-parse', 'HEAD').trim();
    g(r.work, 'push', '--quiet', r.origin, 'HEAD:refs/pull/6/head');
    const fresh = await mkdtemp(join(tmpdir(), 'fresh-'));
    g(fresh, 'init', '--quiet', 'h');
    const gh = realGitHub({ ...opts, harnessGitDir: join(fresh, 'h'), workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    await gh.checkoutPr(6, sha);
    expect(await gh.changedSinceMain(sha)).toEqual(['supabase/m.sql']);
  });

  it('never deletes in the drop folder, so a read-only drop folder still allows repeated snapshots', async () => {
    const r = await repos();
    const drop = join(r.root, 'drop');
    await mkdir(drop);
    const shim = await mkdtemp(join(tmpdir(), 'shim-'));
    const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
    // Stand in for the worker, who owns the folder: writable only while the worker's git runs.
    await writeFile(join(shim, 'git'), `#!/bin/sh\ncase "$*" in *"bundle create"*) chmod 0755 ${drop}; ${real} "$@"; rc=$?; chmod 0555 ${drop}; exit $rc;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
    const PATH = process.env.PATH;
    process.env.PATH = `${shim}:${PATH}`;
    try {
      const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
      await gh.localChanges();
      await gh.localChanges();
    } finally { process.env.PATH = PATH; execFileSync('chmod', ['0755', drop]); }
  });

  it('refuses a work bundle whose only ref is a blob', async () => {
    const r = await repos();
    const blob = g(r.work, 'hash-object', '-w', '--stdin').toString();
    expect(blob).toBeDefined();
    const b = execFileSync('git', ['-C', r.work, 'hash-object', '-w', '--stdin'], { input: 'x' }).toString().trim();
    g(r.work, 'tag', 'blobtag', b);
    const shim = await mkdtemp(join(tmpdir(), 'shim-'));
    const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
    await mkdir(join(r.root, 'drop'));
    await writeFile(join(shim, 'git'), `#!/bin/sh\ncase "$*" in *"bundle create"*) exec ${real} -C ${r.work} bundle create --quiet ${join(r.root, 'drop/work.bundle')} refs/tags/blobtag;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
    const PATH = process.env.PATH;
    process.env.PATH = `${shim}:${PATH}`;
    try {
      const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
      await expect(gh.localChanges()).rejects.toThrow(/git failed|not a commit/);
    } finally { process.env.PATH = PATH; }
  });

  it('the fake honours recordedBranch like the real port', async () => {
    const gh = fakeGitHub();
    await expect(gh.pushBranch('feature/odd')).rejects.toThrow();
    await gh.pushBranch('feature/odd', 'feature/odd');
    expect(gh.calls).toEqual(['push feature/odd']);
  });
});

describe('claudeSpawn', () => {
  it('passes only Claude variables, never secrets, and keeps values off argv', () => {
    const seen: Array<{ cmd: string; args: string[]; env: Record<string, string> }> = [];
    const spawnFn: SpawnFn = (cmd, args, options) => { seen.push({ cmd, args, env: options.env }); return {} as ReturnType<SpawnFn>; };
    const env = {
      GH_APP_PRIVATE_KEY: 'PRIVKEY', NOTEBOOK_URL: 'postgres://nb', QUAD_DB_URL: 'postgres://db', PATH: '/x',
      CLAUDE_CODE_OAUTH_TOKEN: 'oauth-secret', ANTHROPIC_API_KEY: 'sk-secret', DISABLE_AUTOUPDATER: '1',
    };
    claudeSpawn('worker', spawnFn)({ command: 'node', args: ['cli.js'], cwd: '/w', env, signal: new AbortController().signal } as unknown as SpawnOptions);
    const s = seen[0];
    expect(s.cmd).toBe('/usr/bin/sudo');
    expect(Object.keys(s.env).sort()).toEqual(['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'DISABLE_AUTOUPDATER']);
    for (const bad of ['PRIVKEY', 'postgres://', 'oauth-secret', 'sk-secret', 'GH_APP', 'NOTEBOOK', 'QUAD_DB']) expect(s.args.join(' ')).not.toContain(bad);
    expect(s.args).toContain('--preserve-env=CLAUDE_CODE_OAUTH_TOKEN,ANTHROPIC_API_KEY,DISABLE_AUTOUPDATER');
    expect(s.args).toContain('CI=1');
    expect(s.args).toContain('HOME=/home/worker');
    expect(s.args).toEqual(expect.arrayContaining(['USER=worker', 'LOGNAME=worker']));
    expect(s.args.slice(-2)).toEqual(['node', 'cli.js']);
  });
});

describe('isolation helpers', () => {
  it('sudo argv starts a clean environment and rejects odd user names', () => {
    expect(sudoArgv('worker', 'git', ['status']).slice(0, 7)).toEqual(['-n', '-u', 'worker', '-H', '--', '/usr/bin/env', '-i']);
    expect(sudoArgv('worker', 'git', ['status']).slice(-2)).toEqual(['git', 'status']);
    expect(() => sudoArgv('root; rm', 'git', [])).toThrow(/user/);
    expect(() => sudoArgv('worker', 'git', [], ['NOTEBOOK_URL'])).toThrow(/NOTEBOOK_URL/);
  });

  it('redacts tokens, JWTs and keys', () => {
    expect(redact(`a ${LONG_TOKEN} b`)).not.toContain('ghs_');
    expect(redact('x eyJabc.eyJdef.sig y')).toBe('x ***jwt*** y');
    expect(redact('AUTHORIZATION: basic eDp5')).toBe('AUTHORIZATION: basic ***');
  });
});

describe('fakeGitHub', () => {
  it('records arguments and refuses to push main, like the real port', async () => {
    const gh = fakeGitHub();
    await gh.pushBranch('w/1-test');
    await gh.openOrUpdatePr('w/1-test', 't', 'b');
    await gh.merge(7, 'sha1');
    expect(gh.calls).toEqual(['push w/1-test', 'pr w/1-test', 'merge 7@sha1']);
    await expect(gh.pushBranch('main')).rejects.toThrow(/main/);
  });
});
