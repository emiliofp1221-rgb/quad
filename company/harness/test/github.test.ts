import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realGitHub, redact } from '../src/github.js';
import { sudoArgv } from '../src/isolate.js';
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
    expect(await gh.prInfo(7)).toEqual({ headSha: 'abc', state: 'open', files: [{ path: 'src/a.tsx', additions: 3, deletions: 1 }] });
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
    expect((await gh.changedSinceMain(g(r.work, 'rev-parse', 'HEAD').trim())).sort()).toEqual(['company/harness/src/x.ts', 'company/other/x.ts']);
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

  it('keeps the token out of git errors', async () => {
    const r = await repos();
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: '/nonexistent/repo.git', fetchFn: fakeApi({ token: LONG_TOKEN }).fetchFn });
    const err = String(await gh.localChanges().catch((e: Error) => e));
    expect(err).toMatch(/git failed/);
    const basic = Buffer.from(`x-access-token:${LONG_TOKEN}`).toString('base64');
    for (const bad of [LONG_TOKEN, 'ghs_', basic, 'BEGIN RSA']) expect(err).not.toContain(bad);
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
