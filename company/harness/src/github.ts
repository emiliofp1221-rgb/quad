import { createSign } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ChangedFile } from './types.js';
import { SAFE_PATH, sudoArgv } from './isolate.js';

const exec = promisify(execFile);

export interface GitHubPort {
  /** The branch checked out in the employee's clone. */
  currentBranch(): Promise<string>;
  /** The employee's committed work compared with origin/main, plus whether uncommitted edits exist. Records the inspected commit for pushBranch. */
  localChanges(): Promise<{ files: ChangedFile[]; diff: string; dirty: boolean }>;
  /** Shift start, before the employee runs. create=true: new branch from origin/main. create=false: the existing remote branch.
   *  Returns the commit checked out, read from the harness clone. */
  checkout(branch: string, create: boolean): Promise<string>;
  /** Pushes the commit the last localChanges() inspected. Never main. */
  pushBranch(branch: string): Promise<void>;
  openOrUpdatePr(branch: string, title: string, body: string): Promise<number>;
  /** files lists both sides of a rename. */
  prInfo(pr: number): Promise<{ headSha: string; state: 'open' | 'closed' | 'merged'; files: ChangedFile[] }>;
  /** Checks out the PR head, which must be headSha, in a harness-owned clone and returns that directory. */
  checkoutPr(pr: number, headSha: string): Promise<string>;
  /** Paths whose content differs between origin/main and `sha`, from git in the harness-owned clone. */
  changedSinceMain(sha: string): Promise<string[]>;
  ciGreen(sha: string): Promise<boolean>;
  /** CI on `sha`: no run yet or still running is pending; any finished run that did not succeed is failure. */
  ciState(sha: string): Promise<'success' | 'pending' | 'failure'>;
  merge(pr: number, headSha: string): Promise<string>;
  revert(sha: string): Promise<void>;
  productionStatus(sha: string, timeoutMs: number): Promise<'success' | 'failure' | 'timeout'>;
  dispatch(workflow: string, inputs: Record<string, string>): Promise<void>;
}

export interface GitHubOptions {
  appId: string; privateKey: string; repo: string;
  /** The harness-owned clone. Diffs, pushes, reverts and release checkouts happen only here. */
  harnessGitDir: string;
  /** The employee's clone. The harness reads it only with `git fetch`, and runs git in it only as `isolateAs`. */
  workDir: string;
  /** The Unix user the employee runs as. Unset (local runs, tests): git in workDir runs as the current user. */
  isolateAs?: string;
  /** Where git fetches and pushes. Default https://github.com/<repo>.git; tests use a local bare repo. */
  remoteUrl?: string;
  fetchFn?: typeof fetch; pollMs?: number; now?: () => number;
  httpTimeoutMs?: number; gitTimeoutMs?: number;
}

const GIT_SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_LAZY_FETCH: '1', LANG: 'C' };
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[A-Za-z0-9._/-]{1,100}$/;
const SHA = /^[0-9a-f]{7,40}$/;

function checkBranch(b: string): string {
  if (!BRANCH.test(b) || /(^|\/)\.|\.lock$|[/.]$/.test(b)) throw new Error(`Unsupported branch name: ${b.slice(0, 100)}`);
  return b;
}

/** Removes anything token- or key-shaped from text that may reach an employee or a log. */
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

async function runGit(cmd: string, argv: string[], env: Record<string, string>, timeoutMs: number, secrets: () => string[]): Promise<string> {
  try {
    return (await exec(cmd, argv, { env, maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs, killSignal: 'SIGKILL' })).stdout;
  } catch (e) {
    throw new Error(redact(`git failed: ${(e as Error).message}`, secrets()));
  }
}

/** git in the employee's clone: as `isolateAs` through sudo with an empty environment, or as the current user when unset. */
function workGit(workDir: string, isolateAs: string | undefined, timeoutMs: number, secrets: () => string[]) {
  const cfg = withConfig(GIT_ENV, [['safe.directory', '*']]);
  return (args: string[]) => {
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
  const gitTimeout = o.gitTimeoutMs ?? 300_000;
  let token: { value: string; expires: number } | null = null;
  let minting: Promise<string> | null = null;
  const basic = (t: string) => Buffer.from(`x-access-token:${t}`).toString('base64');
  const secrets = () => (token ? [token.value, basic(token.value)] : []);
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

  /** The installation token. Concurrent callers share one mint; it is renewed 5 minutes before it expires. */
  function tok(): Promise<string> {
    if (token && token.expires - now() > 5 * 60_000) return Promise.resolve(token.value);
    minting ??= (async () => {
      const j = jwt();
      const inst = await api<{ id: number }>(`${R}/installation`, {}, j);
      const t = await api<{ token: string; expires_at: string }>(`/app/installations/${inst.id}/access_tokens`, { method: 'POST' }, j);
      token = { value: t.token, expires: Date.parse(t.expires_at) };
      return t.token;
    })().finally(() => { minting = null; });
    return minting;
  }

  /** git in the harness-owned clone. auth=true hands git the token through the environment. */
  const hgit = async (args: string[], auth = false, extra: [string, string][] = []) => {
    const pairs: [string, string][] = [...extra];
    if (auth) pairs.push(['http.https://github.com/.extraheader', `AUTHORIZATION: basic ${basic(await tok())}`]);
    return runGit('git', ['-C', o.harnessGitDir, ...GIT_SAFE, ...args],
      withConfig({ PATH: process.env.PATH ?? SAFE_PATH, ...GIT_ENV }, pairs), gitTimeout, secrets);
  };
  const wgit = workGit(o.workDir, o.isolateAs, gitTimeout, secrets);
  const fetchMain = () => hgit(['fetch', '--quiet', '--no-tags', remote, '+refs/heads/main:refs/remotes/origin/main'], true);
  /** Copy the employee's HEAD into the harness clone. upload-pack runs no hooks of the repo it reads. */
  const snapshotWork = () => hgit(['-c', 'protocol.file.allow=always', 'fetch', '--quiet', '--no-tags', o.workDir, '+HEAD:refs/company/work'],
    false, [['safe.directory', o.workDir]]);

  return {
    async currentBranch() {
      const b = (await wgit(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
      return b === 'HEAD' ? b : checkBranch(b);
    },
    async localChanges() {
      const dirty = (await wgit(['status', '--porcelain'])).trim().length > 0;
      await fetchMain();
      await snapshotWork();
      const range = 'origin/main...refs/company/work';
      return {
        files: parseNumstatZ(await hgit(['diff', '--numstat', '--no-renames', '--no-ext-diff', '-z', range])),
        diff: await hgit(['diff', '--no-renames', '--no-ext-diff', '--no-textconv', range]),
        dirty,
      };
    },
    async checkout(branch, create) {
      checkBranch(branch);
      await fetchMain();
      if (!create) await hgit(['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${branch}:refs/remotes/origin/${branch}`], true);
      if (!existsSync(join(o.workDir, '.git'))) await wgit(['init', '--quiet']);
      const refs = ['main', ...(create ? [] : [branch])].map(b => `+refs/remotes/origin/${b}:refs/remotes/origin/${b}`);
      await wgit(['-c', 'protocol.file.allow=always', 'fetch', '--quiet', '--no-tags', o.harnessGitDir, ...refs]);
      await wgit(['checkout', '--quiet', '--force', '-B', branch, `origin/${create ? 'main' : branch}`, '--']);
      return (await hgit(['rev-parse', '--verify', `refs/remotes/origin/${create ? 'main' : branch}^{commit}`])).trim();
    },
    async pushBranch(branch) {
      if (checkBranch(branch) === 'main') throw new Error('refusing to push main');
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
    async prInfo(pr) {
      const p = await api<{ state: string; merged: boolean; head: { sha: string }; changed_files?: number }>(`${R}/pulls/${pr}`);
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
      return { headSha: p.head.sha, state: p.merged ? 'merged' : (p.state as 'open' | 'closed'), files };
    },
    async checkoutPr(pr, headSha) {
      if (!/^[0-9a-f]{40}$/.test(headSha)) throw new Error(`Bad commit id: ${headSha.slice(0, 50)}`);
      await hgit(['fetch', '--quiet', '--no-tags', remote, `+refs/pull/${pr}/head:refs/company/pr`], true);
      const got = (await hgit(['rev-parse', 'refs/company/pr'])).trim();
      if (got !== headSha) throw new Error(`PR #${pr} moved to ${got.slice(0, 7)} during the release.`);
      await hgit(['checkout', '--quiet', '--force', '--detach', headSha, '--']);
      await hgit(['clean', '-ffdxq']);
      return o.harnessGitDir;
    },
    async changedSinceMain(sha) {
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`Bad commit id: ${sha.slice(0, 50)}`);
      await fetchMain();
      return (await hgit(['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', 'refs/remotes/origin/main', sha, '--'])).split('\0').filter(Boolean);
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
    async revert(sha) {
      if (!SHA.test(sha)) throw new Error(`Bad commit id: ${sha.slice(0, 50)}`);
      await fetchMain();
      await hgit(['checkout', '--quiet', '--force', '-B', 'company-revert', 'origin/main', '--']);
      try {
        await hgit(['-c', 'user.name=Quad Company', '-c', 'user.email=quad-company@users.noreply.github.com', 'revert', '--no-edit', sha]);
      } catch (e) {
        await hgit(['revert', '--abort']).catch(() => {});
        throw e;
      }
      await hgit(['push', '--quiet', remote, 'HEAD:refs/heads/main'], true);
    },
    async productionStatus(sha, timeoutMs) {
      const until = Date.now() + timeoutMs;
      while (Date.now() < until) {
        try {
          const deps = await api<Array<{ id: number }>>(`${R}/deployments?sha=${sha}&environment=Production`);
          if (deps[0]) {
            const [st] = await api<Array<{ state: string }>>(`${R}/deployments/${deps[0].id}/statuses?per_page=1`);
            if (st?.state === 'success') return 'success';
            if (st && ['failure', 'error'].includes(st.state)) return 'failure';
          }
        } catch { /* a passing API error: keep polling until the deadline */ }
        await sleep(o.pollMs ?? 15_000);
      }
      return 'timeout';
    },
    async dispatch(workflow, inputs) {
      await api(`${R}/actions/workflows/${workflow}/dispatches`, { method: 'POST', body: JSON.stringify({ ref: 'main', inputs }) });
    },
  };
}

/** Local runs: git reads in the work clone, as the current user. Anything that needs GitHub throws, except dispatch, which logs. */
export function noGitHub(workDir: string): GitHubPort {
  const git = workGit(workDir, undefined, 120_000, () => []);
  const off = async (): Promise<never> => { throw new Error('GitHub is not configured in local mode'); };
  return {
    currentBranch: async () => (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim(),
    async localChanges() {
      return {
        files: parseNumstatZ(await git(['diff', '--numstat', '--no-renames', '--no-ext-diff', '-z', 'origin/main...HEAD'])),
        diff: await git(['diff', '--no-renames', '--no-ext-diff', '--no-textconv', 'origin/main...HEAD']),
        dirty: (await git(['status', '--porcelain'])).trim().length > 0,
      };
    },
    async checkout(branch, create) {
      checkBranch(branch);
      await git(['checkout', '--quiet', ...(create ? ['-B', branch, 'origin/main'] : [branch]), '--']);
      return (await git(['rev-parse', 'HEAD'])).trim();
    },
    pushBranch: off, openOrUpdatePr: off, prInfo: off, checkoutPr: off, changedSinceMain: off, ciGreen: off, ciState: off, merge: off, revert: off, productionStatus: off,
    async dispatch(workflow, inputs) { console.log(`[local] would start ${workflow}`, inputs); },
  };
}
