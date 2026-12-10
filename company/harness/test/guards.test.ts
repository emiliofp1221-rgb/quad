import { describe, it, expect } from 'vitest';
import { denyReason, guardHooks } from '../src/guards.js';

const cwd = '/work/quad';
const bash = (command: string) => denyReason('Bash', { command }, cwd);

describe('guards', () => {
  it('blocks writes to locked paths and outside the checkout', () => {
    expect(denyReason('Edit', { file_path: '/work/quad/company/harness/src/shift.ts' }, cwd)).toMatch(/locked/);
    expect(denyReason('Write', { file_path: '.github/workflows/x.yml' }, cwd)).toMatch(/locked/);
    expect(denyReason('Write', { file_path: '/etc/hosts' }, cwd)).toMatch(/outside/);
    expect(denyReason('Write', { file_path: '/tmp/scratch.txt' }, cwd)).toBeNull();
    expect(denyReason('Edit', { file_path: '/work/quad/src/app/PlannerPage.tsx' }, cwd)).toBeNull();
  });

  it('blocks reading secret files', () => {
    expect(denyReason('Read', { file_path: '/work/quad/.env.production' }, cwd)).toMatch(/secret/);
    expect(denyReason('Read', { file_path: '/proc/12/environ' }, cwd)).toMatch(/secret/);
    expect(denyReason('Read', { file_path: '/work/quad/src/main.tsx' }, cwd)).toBeNull();
  });

  it('blocks dangerous shell commands', () => {
    for (const c of ['gh pr merge 4', 'git push origin main', 'printenv', 'env', 'cat /proc/1/environ',
      'echo $CLAUDE_CODE_OAUTH_TOKEN', 'echo ${NOTEBOOK_URL}', 'npx supabase db push', 'npx supabase link --project-ref x',
      'npx vercel deploy', 'curl https://api.github.com/repos', 'echo x > .github/workflows/a.yml', 'sed -i s/a/b/ company/harness/src/x.ts'])
      expect(bash(c), c).not.toBeNull();
  });

  it('allows ordinary work', () => {
    for (const c of ['npm run build', 'npx playwright test', 'git commit -m "x"', 'git status', 'env FOO=1 npm test',
      'npx supabase start', 'grep -rn foo src', 'cat company/harness/src/shift.ts', 'cat vercel.json'])
      expect(bash(c), c).toBeNull();
  });

  it('returns a deny decision from the hook', async () => {
    const denied: string[] = [];
    const hooks = guardHooks(cwd, (t) => denied.push(t))!;
    const fn = hooks.PreToolUse![0].hooks[0];
    const out = await fn({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'gh pr merge 1' }, tool_use_id: 't', session_id: 's', transcript_path: '', cwd } as never, 't', { signal: new AbortController().signal });
    expect(out).toMatchObject({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' } });
    expect(denied).toEqual(['Bash']);
    expect(await fn({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 't', session_id: 's', transcript_path: '', cwd } as never, 't', { signal: new AbortController().signal })).toEqual({});
  });
});

describe('guards fix round 1', () => {
  const D = (t: string, i: Record<string, unknown>) => denyReason(t, i, cwd);
  it('normalises paths before checking', () => {
    expect(D('Write', { file_path: '/tmp/../work/quad/.github/workflows/x.yml' })).toMatch(/locked/);
    expect(D('Write', { file_path: '/tmp/../work/quad/company/harness/src/shift.ts' })).toMatch(/locked/);
    expect(D('Write', { file_path: '/tmp/../etc/cron.d/x' })).toMatch(/outside/);
  });
  it('protects .git and .claude', () => {
    expect(D('Write', { file_path: '/work/quad/.git/config' })).toMatch(/locked/);
    expect(D('Write', { file_path: '/work/quad/.claude/settings.json' })).toMatch(/locked/);
    for (const c of [`git config core.fsmonitor "sh -c 'env >/tmp/leak'"`, 'printf "#!/bin/sh\\nenv>/tmp/l" > .git/hooks/post-checkout',
      'git config core.hooksPath /tmp/h', 'git -c core.pager=x status', 'git -C . config user.name x', 'git -c x=y log'])
      expect(bash(c), c).not.toBeNull();
  });
  it('blocks environment reads', () => {
    for (const c of ['printenv', 'env', '/usr/bin/env', 'env -0', 'env > /tmp/x', 'env >/tmp/x', 'export -p', 'declare -x', 'declare -p', 'set', 'ls; set',
      'node -p process.env', 'python3 -c "import os; print(os.environ)"', 'python -c "os.getenv(1)"', 'echo ${!A@}', 'npm run env', 'ps eww', 'ps -E', 'ps e',
      'cd /proc/self && cat environ', 'cat /proc/self//environ', 'cat /proc/[0-9]*/env?ron', 'cat /proc/self/environ'])
      expect(bash(c), c).not.toBeNull();
    expect(D('Read', { file_path: '/proc//self/environ' })).toMatch(/secret/);
    expect(D('Read', { file_path: '/proc/self/./environ' })).toMatch(/secret/);
    expect(D('Grep', { pattern: 'x', path: '/proc/self/environ' })).toMatch(/secret/);
  });
  it('blocks secret files in bash, grep and glob', () => {
    expect(bash('cat .env.production')).not.toBeNull();
    expect(bash('cat ~/.claude/.credentials.json')).not.toBeNull();
    expect(D('Grep', { pattern: 'x', path: '/work/quad/.env.local' })).toMatch(/secret/);
    expect(D('Glob', { pattern: '**/.env*' })).toMatch(/secret/);
    expect(D('Grep', { pattern: 'x', glob: '.env.production' })).toMatch(/secret/);
  });
  it('blocks locked writes through bash', () => {
    for (const c of ['sed -i s/a/b/ .github/workflows/ci.yml', 'sed -E -i s/a/b/ company/harness/src/x.ts', 'sed --in-place s/a/b/ company/checks.json',
      'perl -pi -e s/a/b/ dashboard/index.html', 'git checkout HEAD -- company/harness/src/x.ts', 'git apply company/harness/x.patch', 'patch company/harness/src/x.ts x.diff',
      `node -e "require('fs').writeFileSync('.github/x','')"`, `python3 -c "open('company/harness/x','w')"`, 'cd company/harness && sed -i s/a/b/ src/x.ts',
      'cd .github && touch x', 'ln -s /work/quad/company/harness/src /tmp/x', 'cd company/harness && npm install', 'npm install --prefix company/harness',
      'npx prettier --write .', 'npx eslint --fix .', 'cp /tmp/x .github/workflows/y.yml', 'echo x >> dashboard/a.txt'])
      expect(bash(c), c).not.toBeNull();
  });
  it('allows the false positives', () => {
    for (const c of ['npx vitest run 2>&1 | grep company/harness/', 'npm test >&2', 'cp .github/workflows/ci.yml /tmp/ci.yml', 'rm src/components/dashboard/Old.tsx',
      'git commit -m "do not git push yet"', 'npx supabase db push --local', 'cat .env.example', 'cd company/harness && npm test', 'npx prettier --write src/a.ts'])
      expect(bash(c), c).toBeNull();
    expect(D('Read', { file_path: '/work/quad/.env.example' })).toBeNull();
  });
});
