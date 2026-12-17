import { createSign } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { constants } from 'node:fs';
import { mkdir, mkdtemp, lstat, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ChangedFile } from './types.js';
import { SAFE_PATH, sudoArgv } from './isolate.js';
import { touchesLocked } from './checks.js';

export interface GitHubPort {
  /** The branch checked out in the employee's clone. */
  currentBranch(): Promise<string>;
  /** The employee's committed work compared with origin/main, plus whether uncommitted edits exist. Records the inspected commit for pushBranch. */
  localChanges(): Promise<{ files: ChangedFile[]; diff: string; dirty: boolean; messages: string; head?: string }>;
  /** Shift start, before the employee runs. create=true: new branch from origin/main. create=false: the existing remote
   *  branch, or a new one from origin/main when the remote has no such branch (recorded but never pushed).
   *  Returns the commit checked out, read from the harness clone. */
  checkout(branch: string, create: boolean): Promise<string>;
  /** Pushes the commit the last localChanges() inspected. Never main; only to a `w/` branch or `recordedBranch` (the work item's branch). */
  pushBranch(branch: string, recordedBranch?: string): Promise<void>;
  openOrUpdatePr(branch: string, title: string, body: string): Promise<number>;
  /** Closes a pull request with a comment saying why (withdrawn work). Never merges. */
  closePr(pr: number, comment: string): Promise<void>;
  /** files lists both sides of a rename. conflicts: GitHub says it can't merge into main; false also while GitHub is
   *  still working that out (asking starts it), so the merge itself can still find one. */
  prInfo(pr: number): Promise<{ headSha: string; state: 'open' | 'closed' | 'merged'; files: ChangedFile[]; mergeSha?: string | null; conflicts?: boolean }>;
  /** Checks out the PR head, which must be headSha, in a harness-owned clone and returns that directory. */
  checkoutPr(pr: number, headSha: string): Promise<string>;
  /** Paths whose content differs between origin/main and `sha`, from git in the harness-owned clone. */
  changedSinceMain(sha: string): Promise<string[]>;
  /** main's migrations as `supabase db push` reads them: regular top-level supabase/migrations/*.sql files of origin/main,
   *  read from the harness clone's object store (never a worktree), in name order. */
  mainMigrations(): Promise<{ name: string; sql: string }[]>;
  ciGreen(sha: string): Promise<boolean>;
  /** CI on `sha`: no run yet or still running is pending; any finished run that did not succeed is failure. */
  ciState(sha: string): Promise<'success' | 'pending' | 'failure'>;
  merge(pr: number, headSha: string): Promise<string>;
  /** Reverts `sha` on main. `why` ends the commit's subject; default: the release failed. */
  revert(sha: string, why?: string): Promise<void>;
  /** 'missing': no production deployment record for the commit at all (the integration is off, or not reporting). */
  productionStatus(sha: string, timeoutMs: number): Promise<'success' | 'failure' | 'timeout' | 'missing'>;
  /** Pushes an empty commit to main, so Vercel tries the deploy again: it never retries one it refused (its daily
   *  limit), and the harness has no Vercel login. Gives that commit, and whether main's content is still exactly `sha`'s. */
  redeploy(sha: string): Promise<{ sha: string; same: boolean }>;
  /** The URL of the newest successful production deployment of another commit, or null. */
  previousProductionUrl(sha: string): Promise<string | null>;
  /** Re-runs the failed jobs of the ci workflow for a commit. False if there was no failed run to re-run. */
  rerunFailedCi(sha: string): Promise<boolean>;
  /** Writes a file to the private backups repository, with a token scoped to that repository alone. */
  saveBackup(path: string, content: Buffer): Promise<void>;
  dispatch(workflow: string, inputs: Record<string, string>): Promise<void>;
  /** Re-enables a workflow (PUT …/enable). GitHub disables scheduled workflows after 60 days without repository activity. */
  enableWorkflow(workflow: string): Promise<void>;
  /** When main's newest commit was made, or null if unknown. */
  lastMainCommit(): Promise<Date | null>;
}

/** What the harness's token may do in quad (M3): push work branches, reverts and merges; open PRs; re-run and start
 *  workflows; read CI and deployments. Nothing else, and no other repository. */
export const REPO_PERMISSIONS = { contents: 'write', pull_requests: 'write', actions: 'write', checks: 'read', deployments: 'read', metadata: 'read' };

export interface GitHubOptions {
  appId: string; privateKey: string; repo: string;
  /** owner/name of the private backups repository. Default: <owner>/quad-company-backups. */
  backupsRepo?: string;
  /** The harness-owned clone. Diffs, pushes, reverts and release checkouts happen only here. */
  harnessGitDir: string;
  /** The employee's clone. The harness never runs git against it: only `isolateAs` does, and the harness reads a bundle file the worker writes. */
  workDir: string;
  /** Worker-writable folder for the snapshot bundle. Default: a `drop` folder beside workDir. */
  bundleDir?: string;
  /** Largest snapshot bundle the harness will read. Default 200 MB. */
  maxBundleBytes?: number;
  /** The Unix user the employee runs as. Unset (local runs, tests): git in workDir runs as the current user. */
  isolateAs?: string;
  /** Where git fetches and pushes. Default https://github.com/<repo>.git; tests use a local bare repo. */
  remoteUrl?: string;
  fetchFn?: typeof fetch; pollMs?: number; now?: () => number;
  /** GitHub deployment environment Vercel writes for Quad's live site. With two Vercel projects on one
   *  repository Vercel names it after the project (observed on setup day, 2026-12-11). */
  productionEnvironment?: string;
  httpTimeoutMs?: number; gitTimeoutMs?: number;
}

const GIT_SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.attributesFile=/dev/null'];
const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1', LANG: 'C' };
/** Diff flags that no attribute (-diff, diff drivers, textconv) can turn off. */
const DIFF = ['--text', '--no-renames', '--no-ext-diff', '--no-textconv'];
const MIN_GIT = [2, 45, 1];
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[A-Za-z0-9._/-]{1,100}$/;
const SHA = /^[0-9a-f]{7,40}$/;

function checkBranch(b: string): string {
  if (!BRANCH.test(b) || /(^|\/)\.|\.lock$|[/.]$/.test(b)) throw new Error(`Unsupported branch name: ${b.slice(0, 100)}`);
  return b;
}

/** Removes anything token- or key-shaped from text that may reach an employee or a log. */
/**
 * #55: whether `git status --porcelain -z --untracked-files=all` shows work the employee still has to commit. A
 * working-copy difference under a locked path doesn't count: untracked (??), modified ( M) or deleted ( D). The
 * employee's locked folders are read-only mounts frozen at the branch's version, so once a merge brings main's
 * version of them in, every file main added, edited or deleted there shows up, and no employee can write, restore
 * or ignore it. None of it is ever published: the change is read from committed refs, and a locked path in a
 * commit is still refused. A staged change (index column set) still counts, as does anything outside locked paths.
 */
export function isDirty(porcelainZ: string): boolean {
  const parts = porcelainZ.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (!e) continue;
    const code = e.slice(0, 2), path = e.slice(3);
    if (code[0] === 'R' || code[0] === 'C') i++; // a rename or copy is followed by its original path
    if ((code === '??' || code[0] === ' ') && touchesLocked([{ path, additions: 0, deletions: 0 }]).length) continue;
    return true;
  }
  return false;
}

export function redact(text: string, secrets: string[] = []): string {
  let out = text;
  for (const s of secrets) if (s) out = out.split(s).join('***');
  return out
    .replace(/-----BEGIN [^-]*-----[\s\S]*?(-----END [^-]*-----|$)/g, '***key***')
    .replace(/gh[pousr]_[A-Za-z0-9]{4,}/g, 'gh*_***')
    .replace(/github_pat_[A-Za-z0-9_]{10,}/g, 'github_pat_***')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '***jwt***')
    .replace(/(authorization:\s*(basic|bearer|token)\s+)\S+/gi, '$1***')
    .replace(/x-access-token:[^@\s]+/g, 'x-access-token:***');
}

/** Config for one git call, carried in the environment so values never appear in argv. */
function withConfig(env: Record<string, string>, pairs: [string, string][]): Record<string, string> {
  const out: Record<string, string> = { ...env, GIT_CONFIG_COUNT: String(pairs.length) };
  pairs.forEach(([k, v], i) => { out[`GIT_CONFIG_KEY_${i}`] = k; out[`GIT_CONFIG_VALUE_${i}`] = v; });
  return out;
}

/** Runs a command in its own process group. On timeout the whole group gets SIGTERM, then SIGKILL 5 s later. */
function runGit(cmd: string, argv: string[], env: Record<string, string>, timeoutMs: number, secrets: () => string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, argv, { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', done = false;
    let hard: NodeJS.Timeout | undefined;
    const killGroup = (sig: NodeJS.Signals) => { try { if (child.pid) process.kill(-child.pid, sig); } catch { /* already gone */ } };
    const finish = (fn: () => void) => { if (done) return; done = true; clearTimeout(timer); fn(); };
    const fail = (msg: string) => finish(() => reject(new Error(redact(`git failed: ${msg}`, secrets()))));
    const timer = setTimeout(() => {
      killGroup('SIGTERM');
      hard = setTimeout(() => killGroup('SIGKILL'), 5000);
      hard.unref();
      fail(`timed out after ${timeoutMs} ms: ${cmd} ${argv.join(' ')}`);
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      out += d;
      if (out.length > 64 * 1024 * 1024) { killGroup('SIGKILL'); fail('output too large'); }
    });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { if (err.length < 65536) err += d; });
    child.on('error', e => fail(e.message));
    child.on('close', (code, sig) => {
      if (hard && done) { clearTimeout(hard); }
      if (code === 0) finish(() => resolve(out));
      else fail(`${sig ?? `exit ${code}`}: ${cmd} ${argv.join(' ')}\n${err}`);
    });
  });
}

export function gitVersionOk(text: string): boolean {
  const m = /git version (\d+)\.(\d+)\.(\d+)/.exec(text);
  if (!m) return false;
  const v = [Number(m[1]), Number(m[2]), Number(m[3])];
  for (let i = 0; i < 3; i++) if (v[i] !== MIN_GIT[i]) return v[i] > MIN_GIT[i];
  return true;
}

/** Asserts once, on first use, that git is new enough to have the config-parsing fixes (2.45.1). */
function gitCheck(secrets: () => string[]): () => Promise<void> {
  let ready: Promise<void> | null = null;
  return () => ready ??= runGit('git', ['--version'], { PATH: process.env.PATH ?? SAFE_PATH, LANG: 'C' }, 10_000, secrets).then(v => {
    if (!gitVersionOk(v)) throw new Error(`git ${MIN_GIT.join('.')} or newer is required, found: ${v.trim().slice(0, 60)}`);
  });
}

/** git in the employee's clone: as `isolateAs` through sudo with an empty environment, or as the current user when unset. */
function workGit(workDir: string, isolateAs: string | undefined, timeoutMs: number, secrets: () => string[], check: () => Promise<void>) {
  const cfg = withConfig(GIT_ENV, [['safe.directory', '*']]);
  return async (args: string[]) => {
    await check();
    const argv = ['-C', workDir, ...GIT_SAFE, ...args];
    return isolateAs
      ? runGit('/usr/bin/sudo', sudoArgv(isolateAs, 'git', argv, [], cfg), { PATH: SAFE_PATH }, timeoutMs, secrets)
      : runGit('git', argv, { PATH: process.env.PATH ?? SAFE_PATH, ...cfg }, timeoutMs, secrets);
  };
}

function parseNumstatZ(out: string): ChangedFile[] {
  return out.split('\0').filter(Boolean).map(rec => {
    const [a, d, ...p] = rec.split('\t');
    return { path: p.join('\t'), additions: a === '-' ? 0 : Number(a), deletions: d === '-' ? 0 : Number(d) };
  });
}

export function realGitHub(o: GitHubOptions): GitHubPort {
  const f = o.fetchFn ?? fetch;
  const now = o.now ?? Date.now;
  const owner = o.repo.split('/')[0];
  const remote = o.remoteUrl ?? `https://github.com/${o.repo}.git`;
  const R = `/repos/${o.repo}`;
  const PROD_ENV = encodeURIComponent(o.productionEnvironment ?? 'Production – quad');
  const repoName = o.repo.split('/')[1];
  const backupsRepo = o.backupsRepo ?? `${owner}/quad-company-backups`;
  const gitTimeout = o.gitTimeoutMs ?? 300_000;
  let token: { value: string; expires: number } | null = null;
  let minting: Promise<string> | null = null;
  const basic = (t: string) => Buffer.from(`x-access-token:${t}`).toString('base64');
  const secrets = () => (token ? [token.value, basic(token.value)] : []);
  const check = gitCheck(secrets);
  const bundleDir = o.bundleDir ?? join(dirname(o.workDir), 'drop');
  const bundle = join(bundleDir, 'work.bundle');
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

  const jwt = () => {
    const t = Math.floor(now() / 1000);
    const b64 = (x: object) => Buffer.from(JSON.stringify(x)).toString('base64url');
    const body = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iat: t - 60, exp: t + 540, iss: o.appId })}`;
    return `${body}.${createSign('RSA-SHA256').update(body).sign(o.privateKey, 'base64url')}`;
  };

  async function api<T>(path: string, init: RequestInit = {}, bearer?: string, retried = false): Promise<T> {
    const auth = bearer ?? (await tok());
    let res: Response;
    try {
      res = await f(`https://api.github.com${path}`, {
        ...init,
        signal: AbortSignal.timeout(o.httpTimeoutMs ?? 30_000),
        headers: {
          accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
          authorization: `Bearer ${auth}`,
          ...(init.body ? { 'content-type': 'application/json' } : {}),
        },
      });
    } catch (e) {
      throw new Error(redact(`GitHub ${init.method ?? 'GET'} ${path}: ${String(e)}`, secrets()));
    }
    if (res.status === 401 && !bearer && !retried) { token = null; return api<T>(path, init, undefined, true); }
    if (!res.ok) throw new Error(redact(`GitHub ${init.method ?? 'GET'} ${path}: ${res.status} ${(await res.text()).slice(0, 300)}`, secrets()));
    return (res.status === 204 ? undefined : await res.json()) as T;
  }

  /** An installation token for only `repos` and only `permissions` (M3): never every repository the App is on. */
  async function mint(repos: string[], permissions: Record<string, string>) {
    const j = jwt();
    const inst = await api<{ id: number }>(`${R}/installation`, {}, j);
    return api<{ token: string; expires_at: string }>(`/app/installations/${inst.id}/access_tokens`,
      { method: 'POST', body: JSON.stringify({ repositories: repos, permissions }) }, j);
  }

  /** The installation token. Concurrent callers share one mint; it is renewed 5 minutes before it expires. */
  function tok(): Promise<string> {
    if (token && token.expires - now() > 5 * 60_000) return Promise.resolve(token.value);
    minting ??= (async () => {
      const t = await mint([repoName], REPO_PERMISSIONS);
      token = { value: t.token, expires: Date.parse(t.expires_at) };
      return t.token;
    })().finally(() => { minting = null; });
    return minting;
  }

  /** git in a harness-owned clone. auth=true hands git the token through the environment. */
  const gitIn = (dir: string) => async (args: string[], auth = false, extra: [string, string][] = []) => {
    await check();
    const pairs: [string, string][] = [...extra];
    if (auth) pairs.push(['http.https://github.com/.extraheader', `AUTHORIZATION: basic ${basic(await tok())}`]);
    return runGit('git', ['-C', dir, ...GIT_SAFE, ...args],
      withConfig({ PATH: process.env.PATH ?? SAFE_PATH, ...GIT_ENV }, pairs), gitTimeout, secrets);
  };
  const hgit = gitIn(o.harnessGitDir);
  const prDir = `${o.harnessGitDir}-pr`;
  /** The separate clone for PR heads; created on first use. */
  const prClone = async () => {
    if (!existsSync(join(prDir, '.git'))) {
      await mkdir(prDir, { recursive: true });
      await check();
      await runGit('git', ['init', '--quiet', prDir], { PATH: process.env.PATH ?? SAFE_PATH, ...GIT_ENV }, gitTimeout, secrets);
    }
    return gitIn(prDir);
  };
  const wgit = workGit(o.workDir, o.isolateAs, gitTimeout, secrets, check);
  const fetchMain = () => hgit(['fetch', '--quiet', '--no-tags', remote, '+refs/heads/main:refs/remotes/origin/main'], true);
  /**
   * Copy the employee's HEAD into the harness clone without running git against workDir: the worker writes a
   * bundle file, and the harness copies it (the worker controls the drop folder: a symlink, FIFO or huge file
   * there must not stall or probe the harness), verifies the copy and fetches from the copy only.
   */
  const maxBundle = o.maxBundleBytes ?? 200 * 1024 * 1024;
  const copyBundle = async (dest: string) => {
    const st = await lstat(bundle);
    if (!st.isFile()) throw new Error('Refusing the work bundle: not a regular file.');
    if (st.size > maxBundle) throw new Error(`Refusing the work bundle: ${st.size} bytes is over the limit.`);
    const src = await open(bundle, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const fst = await src.stat();
      if (!fst.isFile() || fst.size > maxBundle) throw new Error('Refusing the work bundle: not a regular file within the size limit.');
      const out = await open(dest, 'w', 0o600);
      try {
        const buf = Buffer.allocUnsafe(1024 * 1024);
        let total = 0;
        for (;;) {
          const { bytesRead } = await src.read(buf, 0, buf.length, null);
          if (!bytesRead) break;
          total += bytesRead;
          if (total > maxBundle) throw new Error('Refusing the work bundle: it grew past the size limit.');
          await out.write(buf, 0, bytesRead);
        }
      } finally { await out.close(); }
    } finally { await src.close(); }
  };
  const snapshotWork = async () => {
    // The drop folder belongs to the worker: the harness never deletes in it. `git bundle create` replaces the file atomically.
    await mkdir(bundleDir, { recursive: true }).catch(() => {});
    await wgit(['bundle', 'create', '--quiet', bundle, 'HEAD']);
    const tmp = await mkdtemp(join(tmpdir(), 'company-bundle-'));
    const copy = join(tmp, 'work.bundle');
    try {
      await copyBundle(copy);
      await hgit(['bundle', 'verify', '--quiet', copy]);
      await hgit(['-c', 'transfer.fsckObjects=true', 'fetch', '--quiet', '--no-tags', copy, '+HEAD:refs/company/work']);
      await hgit(['rev-parse', '--verify', '--quiet', 'refs/company/work^{commit}'])
        .catch(() => { throw new Error('Refusing the work bundle: its HEAD is not a commit.'); });
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  };

  return {
    async currentBranch() {
      const b = (await wgit(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
      return b === 'HEAD' ? b : checkBranch(b);
    },
    async localChanges() {
      const dirty = isDirty(await wgit(['status', '--porcelain', '-z', '--untracked-files=all']));
      await fetchMain();
      await snapshotWork();
      const range = 'origin/main...refs/company/work';
      return {
        files: parseNumstatZ(await hgit(['diff', '--numstat', ...DIFF, '-z', range])),
        diff: await hgit(['diff', ...DIFF, range]),
        dirty,
        // Commit messages go to the public repository too, so the secret scan reads them (M2).
        messages: await hgit(['log', '--no-show-signature', '--format=%B', 'origin/main..refs/company/work']),
        head: (await hgit(['rev-parse', '--verify', 'refs/company/work^{commit}'])).trim(),
      };
    },
    async checkout(branch, wantCreate) {
      checkBranch(branch);
      await fetchMain();
      // A recorded branch that was never pushed (its shift died before open_change) starts again from main. A remote
      // that can't be asked still throws: that is infrastructure, not a missing branch.
      const create = wantCreate
        || !(await hgit(['ls-remote', '--heads', remote, `refs/heads/${branch}`], true)).trim();
      if (!create) await hgit(['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${branch}:refs/remotes/origin/${branch}`], true);
      if (!existsSync(join(o.workDir, '.git'))) await wgit(['init', '--quiet']);
      const refs = ['main', ...(create ? [] : [branch])].map(b => `+refs/remotes/origin/${b}:refs/remotes/origin/${b}`);
      await wgit(['-c', 'protocol.file.allow=always', 'fetch', '--quiet', '--no-tags', o.harnessGitDir, ...refs]);
      await wgit(['checkout', '--quiet', '--force', '-B', branch, `origin/${create ? 'main' : branch}`, '--']);
      return (await hgit(['rev-parse', '--verify', `refs/remotes/origin/${create ? 'main' : branch}^{commit}`])).trim();
    },
    async pushBranch(branch, recordedBranch) {
      if (checkBranch(branch) === 'main') throw new Error('refusing to push main');
      if (!branch.startsWith('w/') && branch !== recordedBranch) throw new Error(`refusing to push ${branch}: only w/ branches or the work item's branch`);
      await hgit(['rev-parse', '--verify', '--quiet', 'refs/company/work'])
        .catch(() => { throw new Error('Nothing to push: the work has not been inspected yet.'); });
      await hgit(['push', '--quiet', '--force', remote, `refs/company/work:refs/heads/${branch}`], true);
    },
    async openOrUpdatePr(branch, title, body) {
      checkBranch(branch);
      const open = await api<Array<{ number: number }>>(`${R}/pulls?state=open&head=${owner}:${encodeURIComponent(branch)}`);
      if (open[0]) {
        await api(`${R}/pulls/${open[0].number}`, { method: 'PATCH', body: JSON.stringify({ title, body }) });
        return open[0].number;
      }
      const pr = await api<{ number: number }>(`${R}/pulls`, { method: 'POST', body: JSON.stringify({ title, body, head: branch, base: 'main' }) });
      return pr.number;
    },
    async closePr(pr, comment) {
      await api(`${R}/issues/${pr}/comments`, { method: 'POST', body: JSON.stringify({ body: comment }) });
      await api(`${R}/pulls/${pr}`, { method: 'PATCH', body: JSON.stringify({ state: 'closed' }) });
    },
    async prInfo(pr) {
      const p = await api<{ state: string; merged: boolean; head: { sha: string }; changed_files?: number; merge_commit_sha?: string | null; mergeable?: boolean | null }>(`${R}/pulls/${pr}`);
      const files: ChangedFile[] = [];
      let listed = 0;
      for (let page = 1; page <= 30; page++) {
        const batch = await api<Array<{ filename: string; previous_filename?: string; additions: number; deletions: number }>>(
          `${R}/pulls/${pr}/files?per_page=100&page=${page}`);
        listed += batch.length;
        for (const b of batch) {
          files.push({ path: b.filename, additions: b.additions, deletions: b.deletions });
          if (b.previous_filename) files.push({ path: b.previous_filename, additions: 0, deletions: 0 });
        }
        if (batch.length < 100) break;
      }
      if (p.changed_files != null && listed < p.changed_files)
        throw new Error(`PR #${pr} changes ${p.changed_files} files but only ${listed} could be listed.`);
      return { headSha: p.head.sha, state: p.merged ? 'merged' : (p.state as 'open' | 'closed'), files, mergeSha: p.merged ? p.merge_commit_sha ?? null : null, conflicts: p.mergeable === false && !p.merged };
    },
    async checkoutPr(pr, headSha) {
      if (!/^[0-9a-f]{40}$/.test(headSha)) throw new Error(`Bad commit id: ${headSha.slice(0, 50)}`);
      // A separate clone: a PR head's .gitattributes must never sit in the worktree that diffs and pushes run in.
      const pgit = await prClone();
      await pgit(['fetch', '--quiet', '--no-tags', remote, `+refs/pull/${pr}/head:refs/company/pr`], true);
      const got = (await pgit(['rev-parse', 'refs/company/pr'])).trim();
      if (got !== headSha) throw new Error(`PR #${pr} moved to ${got.slice(0, 7)} during the release.`);
      await pgit(['checkout', '--quiet', '--force', '--detach', headSha, '--']);
      await pgit(['clean', '-ffdxq']);
      return prDir;
    },
    async changedSinceMain(sha) {
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`Bad commit id: ${sha.slice(0, 50)}`);
      // In the PR clone, where checkoutPr fetched and pinned `sha`.
      const pgit = await prClone();
      await pgit(['fetch', '--quiet', '--no-tags', remote, '+refs/heads/main:refs/remotes/origin/main'], true);
      return (await pgit(['diff', '--name-only', ...DIFF, '-z', 'refs/remotes/origin/main', sha, '--'])).split('\0').filter(Boolean);
    },
    async mainMigrations() {
      await fetchMain();
      const files: { name: string; sql: string }[] = [];
      for (const rec of (await hgit(['ls-tree', '-z', 'refs/remotes/origin/main', '--', 'supabase/migrations/'])).split('\0').filter(Boolean)) {
        // <mode> <type> <object>\t<path>: only plain blobs (no links, no folders) directly in supabase/migrations.
        const m = /^(100644|100755) blob ([0-9a-f]{40,64})\t(supabase\/migrations\/[^/]+\.sql)$/.exec(rec);
        if (m) files.push({ name: m[3], sql: await hgit(['cat-file', 'blob', m[2]]) });
      }
      return files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    },
    async ciGreen(sha) {
      const r = await api<{ check_runs: Array<{ status: string; conclusion: string | null }> }>(`${R}/commits/${sha}/check-runs?check_name=ci`);
      return r.check_runs.length > 0 && r.check_runs.every(c => c.status === 'completed' && c.conclusion === 'success');
    },
    async ciState(sha) {
      const r = await api<{ check_runs: Array<{ status: string; conclusion: string | null }> }>(`${R}/commits/${sha}/check-runs?check_name=ci`);
      if (r.check_runs.some(c => c.status === 'completed' && c.conclusion !== 'success')) return 'failure';
      return r.check_runs.length > 0 && r.check_runs.every(c => c.status === 'completed') ? 'success' : 'pending';
    },
    async merge(pr, headSha) {
      const r = await api<{ sha: string }>(`${R}/pulls/${pr}/merge`, { method: 'PUT', body: JSON.stringify({ merge_method: 'squash', sha: headSha }) });
      return r.sha;
    },
    async revert(sha, why = 'the release failed') {
      if (!SHA.test(sha)) throw new Error(`Bad commit id: ${sha.slice(0, 50)}`);
      await fetchMain();
      await hgit(['checkout', '--quiet', '--force', '-B', 'company-revert', 'origin/main', '--']);
      const who = ['-c', 'user.name=Quad Company', '-c', 'user.email=quad-company@users.noreply.github.com'];
      try {
        await hgit([...who, 'revert', '--no-edit', '--no-commit', sha]);
        // The release already applied this commit's new migrations to the database. Keep their files on main, so the
        // remote migration history never runs ahead of main and the next db push still works.
        // Only top-level *.sql files: they are all db push applies. Anything else the commit added under supabase/migrations goes.
        const kept = (await hgit(['diff', '--name-only', '--no-renames', '--no-ext-diff', '--diff-filter=A', '-z', `${sha}^`, sha, '--', 'supabase/migrations/']))
          .split('\0').filter(p => /^supabase\/migrations\/[^/]+\.sql$/.test(p));
        if (kept.length) await hgit(['--literal-pathspecs', 'checkout', sha, '--', ...kept]);
        await hgit([...who, 'commit', '--quiet', '--allow-empty', '--no-verify', '-m',
          `Revert ${sha.slice(0, 7)}: ${why.replace(/[\r\n]+/g, ' ').slice(0, 200)}${kept.length ? `\n\nKeeps its ${kept.length} applied migration file(s).` : ''}`]);
      } catch (e) {
        await hgit(['revert', '--abort']).catch(() => {});
        await hgit(['reset', '--quiet', '--hard', 'origin/main']).catch(() => {});
        throw e;
      }
      await hgit(['push', '--quiet', remote, 'HEAD:refs/heads/main'], true);
    },
    async redeploy(sha) {
      if (!SHA.test(sha)) throw new Error(`Bad commit id: ${sha.slice(0, 50)}`);
      await fetchMain();
      await hgit(['merge-base', '--is-ancestor', sha, 'origin/main']); // throws if main no longer holds the change
      const tree = async (c: string) => (await hgit(['rev-parse', '--verify', `${c}^{tree}`])).trim();
      const [was, is] = [await tree(sha), await tree('origin/main')];
      const who = ['-c', 'user.name=Quad Company', '-c', 'user.email=quad-company@users.noreply.github.com'];
      const next = (await hgit([...who, 'commit-tree', is, '-p', 'origin/main', '-m',
        `Deploy ${sha.slice(0, 7)} again: no production deployment was reported for it`])).trim();
      await hgit(['push', '--quiet', remote, `${next}:refs/heads/main`], true);
      return { sha: next, same: was === is };
    },
    async productionStatus(sha, timeoutMs) {
      if (!SHA.test(sha)) throw new Error(`Bad commit id: ${sha.slice(0, 50)}`);
      const until = now() + timeoutMs;
      let seen = false;
      while (now() < until) {
        try {
          const deps = await api<Array<{ id: number }>>(`${R}/deployments?sha=${sha}&environment=${PROD_ENV}`);
          if (deps[0]) {
            seen = true;
            const [st] = await api<Array<{ state: string }>>(`${R}/deployments/${deps[0].id}/statuses?per_page=1`);
            if (st?.state === 'success') return 'success';
            if (st && ['failure', 'error'].includes(st.state)) return 'failure';
          }
        } catch { /* a passing API error: keep polling until the deadline */ }
        await sleep(o.pollMs ?? 15_000);
      }
      return seen ? 'timeout' : 'missing';
    },
    async previousProductionUrl(sha) {
      const deps = await api<Array<{ id: number; sha: string }>>(`${R}/deployments?environment=${PROD_ENV}&per_page=20`);
      for (const d of deps.filter(x => x.sha !== sha)) {
        const [st] = await api<Array<{ state: string; environment_url?: string; target_url?: string }>>(`${R}/deployments/${d.id}/statuses?per_page=1`);
        if (st?.state === 'success') {
          const u = st.environment_url || st.target_url;
          return u && /^https:\/\//.test(u) ? u : null;
        }
      }
      return null;
    },
    async rerunFailedCi(sha) {
      if (!SHA.test(sha)) throw new Error(`Bad commit id: ${sha.slice(0, 50)}`);
      const r = await api<{ workflow_runs: Array<{ id: number; name: string; conclusion: string | null }> }>(
        `${R}/actions/runs?head_sha=${sha}&per_page=20`);
      const failed = r.workflow_runs.find(w => w.name === 'ci' && w.conclusion === 'failure');
      if (!failed) return false;
      await api(`${R}/actions/runs/${failed.id}/rerun-failed-jobs`, { method: 'POST' });
      return true;
    },
    async saveBackup(path, content) {
      if (!/^[a-z0-9][a-z0-9/_.-]*$/i.test(path) || path.includes('..')) throw new Error(`Bad backup path: ${path.slice(0, 80)}`);
      // A token for the backups repository alone, with contents only: never the token that can write quad.
      const t = await mint([backupsRepo.split('/')[1]], { contents: 'write' });
      await api(`/repos/${backupsRepo}/contents/${path}`, { method: 'PUT',
        body: JSON.stringify({ message: `Backup ${path}`, content: content.toString('base64') }) }, t.token);
    },
    async dispatch(workflow, inputs) {
      await api(`${R}/actions/workflows/${workflow}/dispatches`, { method: 'POST', body: JSON.stringify({ ref: 'main', inputs }) });
    },
    async enableWorkflow(workflow) {
      if (!/^[a-z0-9_.-]+\.ya?ml$/i.test(workflow)) throw new Error(`Bad workflow name: ${workflow.slice(0, 60)}`);
      await api(`${R}/actions/workflows/${workflow}/enable`, { method: 'PUT' });
    },
    async lastMainCommit() {
      const c = await api<{ commit?: { committer?: { date?: string } } }>(`${R}/commits/main`);
      const at = c.commit?.committer?.date;
      return at ? new Date(at) : null;
    },
  };
}

/** Local runs: git reads in the work clone, as the current user. Anything that needs GitHub throws, except dispatch, which logs. */
export function noGitHub(workDir: string): GitHubPort {
  const git = workGit(workDir, undefined, 120_000, () => [], gitCheck(() => []));
  const off = async (): Promise<never> => { throw new Error('GitHub is not configured in local mode'); };
  return {
    currentBranch: async () => (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim(),
    async localChanges() {
      return {
        files: parseNumstatZ(await git(['diff', '--numstat', ...DIFF, '-z', 'origin/main...HEAD'])),
        diff: await git(['diff', ...DIFF, 'origin/main...HEAD']),
        dirty: (await git(['status', '--porcelain'])).trim().length > 0,
        messages: await git(['log', '--format=%B', 'origin/main..HEAD']),
        head: (await git(['rev-parse', 'HEAD'])).trim(),
      };
    },
    async checkout(branch, wantCreate) {
      checkBranch(branch);
      const create = wantCreate || !(await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).then(() => true, () => false));
      await git(['checkout', '--quiet', ...(create ? ['-B', branch, 'origin/main'] : [branch]), '--']);
      return (await git(['rev-parse', 'HEAD'])).trim();
    },
    pushBranch: off, openOrUpdatePr: off, closePr: off, prInfo: off, checkoutPr: off, changedSinceMain: off, mainMigrations: off, ciGreen: off, ciState: off, merge: off, revert: off, redeploy: off, productionStatus: off,
    previousProductionUrl: off, rerunFailedCi: off, saveBackup: off,
    async dispatch(workflow, inputs) { console.log(`[local] would start ${workflow}`, inputs); },
    async enableWorkflow(workflow) { console.log(`[local] would enable ${workflow}`); },
    lastMainCommit: async () => null,
  };
}
