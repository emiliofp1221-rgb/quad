import { createSign } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ChangedFile } from './types.js';

const exec = promisify(execFile);

export interface GitHubPort {
  currentBranch(): Promise<string>;
  /** Committed changes on HEAD compared with origin/main, plus whether uncommitted edits exist. */
  localChanges(): Promise<{ files: ChangedFile[]; diff: string; dirty: boolean }>;
  /** create=true: new branch from origin/main. create=false: check out the existing remote branch. */
  checkout(branch: string, create: boolean): Promise<void>;
  pushBranch(branch: string): Promise<void>;
  openOrUpdatePr(branch: string, title: string, body: string): Promise<number>;
  prInfo(pr: number): Promise<{ headSha: string; state: 'open' | 'closed' | 'merged'; files: ChangedFile[] }>;
  ciGreen(sha: string): Promise<boolean>;
  merge(pr: number, headSha: string): Promise<string>;
  revert(sha: string): Promise<void>;
  productionStatus(sha: string, timeoutMs: number): Promise<'success' | 'failure' | 'timeout'>;
  dispatch(workflow: string, inputs: Record<string, string>): Promise<void>;
}

function gitIn(cwd: string) {
  return async (...args: string[]) => {
    try {
      return (await exec('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
    } catch (e) {
      throw new Error(String((e as Error).message).replace(/x-access-token:[^@\s]+@/g, 'x-access-token:***@'));
    }
  };
}

function parseNumstat(out: string): ChangedFile[] {
  return out.split('\n').filter(Boolean).map(l => {
    const [a, d, ...p] = l.split('\t');
    return { path: p.join('\t'), additions: a === '-' ? 0 : Number(a), deletions: d === '-' ? 0 : Number(d) };
  });
}

export function realGitHub(o: { appId: string; privateKey: string; repo: string; cwd: string; fetchFn?: typeof fetch; pollMs?: number }): GitHubPort {
  const f = o.fetchFn ?? fetch;
  const git = gitIn(o.cwd);
  const owner = o.repo.split('/')[0];
  let token: { value: string; expires: number } | null = null;

  const jwt = () => {
    const now = Math.floor(Date.now() / 1000);
    const b64 = (x: object) => Buffer.from(JSON.stringify(x)).toString('base64url');
    const body = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iat: now - 60, exp: now + 540, iss: o.appId })}`;
    return `${body}.${createSign('RSA-SHA256').update(body).sign(o.privateKey, 'base64url')}`;
  };

  async function api<T>(path: string, init: RequestInit = {}, bearer?: string): Promise<T> {
    const res = await f(`https://api.github.com${path}`, {
      ...init,
      headers: {
        accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
        authorization: `Bearer ${bearer ?? (await tok())}`,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
    });
    if (!res.ok) throw new Error(`GitHub ${init.method ?? 'GET'} ${path}: ${res.status} ${(await res.text()).slice(0, 300)}`);
    return (res.status === 204 ? undefined : await res.json()) as T;
  }

  async function tok(): Promise<string> {
    if (token && token.expires - Date.now() > 5 * 60_000) return token.value;
    const j = jwt();
    const inst = await api<{ id: number }>(`/repos/${o.repo}/installation`, {}, j);
    const t = await api<{ token: string; expires_at: string }>(`/app/installations/${inst.id}/access_tokens`, { method: 'POST' }, j);
    token = { value: t.token, expires: Date.parse(t.expires_at) };
    return t.token;
  }

  const remote = async () => `https://x-access-token:${await tok()}@github.com/${o.repo}.git`;
  const fetchMain = async () => { await git('fetch', '--quiet', await remote(), '+refs/heads/main:refs/remotes/origin/main'); };
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  const R = `/repos/${o.repo}`;

  return {
    currentBranch: () => git('rev-parse', '--abbrev-ref', 'HEAD'),
    async localChanges() {
      await fetchMain();
      return {
        files: parseNumstat(await git('diff', '--numstat', 'origin/main...HEAD')),
        diff: await git('diff', 'origin/main...HEAD'),
        dirty: (await git('status', '--porcelain')).length > 0,
      };
    },
    async checkout(branch, create) {
      await fetchMain();
      if (create) { await git('checkout', '--quiet', '-B', branch, 'origin/main'); return; }
      await git('fetch', '--quiet', await remote(), `+refs/heads/${branch}:refs/remotes/origin/${branch}`);
      await git('checkout', '--quiet', '-B', branch, `origin/${branch}`);
    },
    async pushBranch(branch) {
      if (branch === 'main') throw new Error('refusing to push main');
      await git('push', '--quiet', '--force', await remote(), `HEAD:refs/heads/${branch}`);
    },
    async openOrUpdatePr(branch, title, body) {
      const open = await api<Array<{ number: number }>>(`${R}/pulls?state=open&head=${owner}:${encodeURIComponent(branch)}`);
      if (open[0]) {
        await api(`${R}/pulls/${open[0].number}`, { method: 'PATCH', body: JSON.stringify({ title, body }) });
        return open[0].number;
      }
      const pr = await api<{ number: number }>(`${R}/pulls`, { method: 'POST', body: JSON.stringify({ title, body, head: branch, base: 'main' }) });
      return pr.number;
    },
    async prInfo(pr) {
      const p = await api<{ state: string; merged: boolean; head: { sha: string } }>(`${R}/pulls/${pr}`);
      const files: ChangedFile[] = [];
      for (let page = 1; page <= 30; page++) {
        const batch = await api<Array<{ filename: string; additions: number; deletions: number }>>(`${R}/pulls/${pr}/files?per_page=100&page=${page}`);
        files.push(...batch.map(b => ({ path: b.filename, additions: b.additions, deletions: b.deletions })));
        if (batch.length < 100) break;
      }
      return { headSha: p.head.sha, state: p.merged ? 'merged' : (p.state as 'open' | 'closed'), files };
    },
    async ciGreen(sha) {
      const r = await api<{ check_runs: Array<{ status: string; conclusion: string | null }> }>(`${R}/commits/${sha}/check-runs?check_name=ci`);
      return r.check_runs.length > 0 && r.check_runs.every(c => c.status === 'completed' && c.conclusion === 'success');
    },
    async merge(pr, headSha) {
      const r = await api<{ sha: string }>(`${R}/pulls/${pr}/merge`, { method: 'PUT', body: JSON.stringify({ merge_method: 'squash', sha: headSha }) });
      return r.sha;
    },
    async revert(sha) {
      await fetchMain();
      await git('checkout', '--quiet', '-B', 'company-revert', 'origin/main');
      await git('-c', 'user.name=Quad Company', '-c', 'user.email=quad-company@users.noreply.github.com', 'revert', '--no-edit', sha);
      await git('push', '--quiet', await remote(), 'HEAD:refs/heads/main');
    },
    async productionStatus(sha, timeoutMs) {
      const until = Date.now() + timeoutMs;
      while (Date.now() < until) {
        const deps = await api<Array<{ id: number }>>(`${R}/deployments?sha=${sha}&environment=Production`);
        if (deps[0]) {
          const [st] = await api<Array<{ state: string }>>(`${R}/deployments/${deps[0].id}/statuses?per_page=1`);
          if (st?.state === 'success') return 'success';
          if (st && ['failure', 'error'].includes(st.state)) return 'failure';
        }
        await sleep(o.pollMs ?? 15_000);
      }
      return 'timeout';
    },
    async dispatch(workflow, inputs) {
      await api(`${R}/actions/workflows/${workflow}/dispatches`, { method: 'POST', body: JSON.stringify({ ref: 'main', inputs }) });
    },
  };
}

export function noGitHub(cwd: string): GitHubPort {
  const git = gitIn(cwd);
  const off = async (): Promise<never> => { throw new Error('GitHub is not configured in local mode'); };
  return {
    currentBranch: () => git('rev-parse', '--abbrev-ref', 'HEAD'),
    async localChanges() {
      return { files: parseNumstat(await git('diff', '--numstat', 'main...HEAD')), diff: await git('diff', 'main...HEAD'), dirty: (await git('status', '--porcelain')).length > 0 };
    },
    async checkout(branch, create) { await git('checkout', '--quiet', ...(create ? ['-B', branch, 'main'] : [branch])); },
    pushBranch: off, openOrUpdatePr: off, prInfo: off, ciGreen: off, merge: off, revert: off, productionStatus: off,
    async dispatch(workflow, inputs) { console.log(`[local] would start ${workflow}`, inputs); },
  };
}
