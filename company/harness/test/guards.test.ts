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
