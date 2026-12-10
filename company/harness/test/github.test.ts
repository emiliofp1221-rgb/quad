import { describe, it, expect } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { realGitHub } from '../src/github.js';

describe('realGitHub', () => {
  it('gets an installation token, then reads a PR, its files and CI', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
    const seen: string[] = [];
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    const fetchFn = (async (url: string, init?: RequestInit) => {
      const path = url.replace('https://api.github.com', '');
      seen.push(`${init?.method ?? 'GET'} ${path} ${String((init?.headers as Record<string, string>).authorization).slice(0, 12)}`);
      if (path === '/repos/o/r/installation') return json({ id: 9 });
      if (path === '/app/installations/9/access_tokens') return json({ token: 'ghs_x', expires_at: new Date(Date.now() + 3600e3).toISOString() }, 201);
      if (path === '/repos/o/r/pulls/7') return json({ state: 'open', merged: false, head: { sha: 'abc' } });
      if (path.startsWith('/repos/o/r/pulls/7/files')) return json(path.includes('page=1') ? [{ filename: 'src/a.tsx', additions: 3, deletions: 1 }] : []);
      if (path.startsWith('/repos/o/r/commits/abc/check-runs')) return json({ check_runs: [{ status: 'completed', conclusion: 'success' }] });
      return json({ message: 'nope' }, 404);
    }) as typeof fetch;
    const gh = realGitHub({ appId: '1', privateKey: pem, repo: 'o/r', cwd: '/tmp', fetchFn });
    expect(await gh.prInfo(7)).toEqual({ headSha: 'abc', state: 'open', files: [{ path: 'src/a.tsx', additions: 3, deletions: 1 }] });
    expect(await gh.ciGreen('abc')).toBe(true);
    expect(seen[0]).toMatch(/^GET \/repos\/o\/r\/installation Bearer eyJ/);
    expect(seen.filter(s => s.includes('access_tokens'))).toHaveLength(1);
    expect(seen.at(-1)).toMatch(/Bearer ghs_x/);
  });
});
