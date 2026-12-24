import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import type { SpawnOptions, SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';

/** PATH for anything the harness starts as the worker: node (for npm and tests) plus the system dirs. */
export const SAFE_PATH = [dirname(process.execPath), '/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin'].join(':');

/** The only variables the employee's claude may receive: Claude auth and Claude's own settings. */
export const CLAUDE_ENV = /^(CLAUDE_CODE_[A-Z0-9_]+|CLAUDE_AGENT_SDK_[A-Z0-9_]+|CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR|ANTHROPIC_API_KEY|DISABLE_AUTOUPDATER|BUN_ENABLE_CRASH_REPORTING)$/;

const USER = /^[a-z_][a-z0-9_-]{0,31}$/;

/**
 * sudo arguments that run `command args` as `user` in a fresh environment.
 * Secret values never go on argv (anyone can read argv with ps): the variables named in `keep` travel
 * from sudo's own environment through --preserve-env. `fixed` holds non-secret values only.
 */
export function sudoArgv(user: string, command: string, args: string[], keep: string[] = [], fixed: Record<string, string> = {}): string[] {
  if (!USER.test(user)) throw new Error(`Bad user name: ${user.slice(0, 40)}`);
  for (const k of keep) if (!CLAUDE_ENV.test(k)) throw new Error(`${k} may not be passed to the worker`);
  const vars = { HOME: `/home/${user}`, PATH: SAFE_PATH, TMPDIR: '/tmp', LANG: 'C.UTF-8', ...fixed };
  return ['-n', '-u', user, '-H', ...(keep.length ? [`--preserve-env=${keep.join(',')}`] : []), '--',
    '/usr/bin/env', ...(keep.length ? [] : ['-i']), ...Object.entries(vars).map(([k, v]) => `${k}=${v}`), command, ...args];
}

export type SpawnFn = (command: string, args: string[], options: {
  cwd?: string; env: Record<string, string>; stdio: ['pipe', 'pipe', 'inherit']; signal?: AbortSignal;
}) => SpawnedProcess;

const nodeSpawn: SpawnFn = (command, args, options) => spawn(command, args, options);

/** The SDK's spawnClaudeCodeProcess: start the employee's claude as `user`, with only Claude's variables. */
export function claudeSpawn(user: string, spawnFn: SpawnFn = nodeSpawn): (o: SpawnOptions) => SpawnedProcess {
  return (o) => {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(o.env)) if (v != null && CLAUDE_ENV.test(k)) env[k] = v;
    return spawnFn('/usr/bin/sudo', sudoArgv(user, o.command, o.args, Object.keys(env), { CI: '1', USER: user, LOGNAME: user }),
      { cwd: o.cwd, env, stdio: ['pipe', 'pipe', 'inherit'], signal: o.signal });
  };
}
