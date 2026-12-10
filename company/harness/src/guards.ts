import picomatch from 'picomatch';
import { isAbsolute, relative, resolve } from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { LOCKED_GLOBS } from './checks.js';

const locked = picomatch([...LOCKED_GLOBS, '.git/**', '.claude/**'], { dot: true });
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SECRET_FILE = /(^|\/)\.env(?!\.example$)(?=$|[.*?[{])|(^|\/)\.claude\/\.credentials|(^|\/)\.git-credentials/;
const SECRET_CMD = /(^|[\s/'"=:])\.env(?!\.example(?=$|[\s'";|&]))(?=$|[.*?[{\s'";|&])|\.claude\/\.credentials|\.git-credentials/;
const PROC_ENV = /\/proc\/.*env/;
const PROT_REL = /^(company\/harness|\.github|dashboard|\.git|\.claude)(\/|$)|^company\/checks\.json$/;
const PROT_MENTION = /(?<![\w/.-])(company\/harness|\.github|\.git|\.claude|dashboard|company\/checks\.json)(?=\/|\b)/;
const SECRET_MSG = 'That file holds secrets and is off limits.';

const RAW_DENY: [RegExp, string][] = [
  [/\bprintenv\b/, 'Reading the environment is not allowed.'],
  [/\bexport\s+-p\b|\bdeclare\s+-[a-zA-Z]*[xp]|\btypeset\s+-[a-zA-Z]*[xp]/, 'Reading the environment is not allowed.'],
  [/\bprocess\.env\b|\bos\.environ\b|\bos\.getenv\b|\$\{!/, 'Reading the environment is not allowed.'],
  [/\bnpm\s+run(-script)?\s+env\b/, 'Reading the environment is not allowed.'],
  [/\$\{?(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|NOTEBOOK_URL|GH_APP_|SUPABASE_|VERCEL_)/, 'Secrets are off limits.'],
  [/\bcore\.(hooksPath|fsmonitor)\b/, 'Changing git configuration is not allowed.'],
];

function pathStrings(tool: string, input: Record<string, unknown>): string[] {
  const keys = ['file_path', 'notebook_path', 'path', 'glob', ...(tool === 'Glob' ? ['pattern'] : [])];
  return keys.map(k => input[k]).filter((v): v is string => typeof v === 'string');
}

const unq = (t: string) => t.replace(/^['"]+|['"]+$/g, '');
const toks = (seg: string) => seg.trim().split(/\s+/).map(unq).filter(Boolean);
const base = (t: string) => t.slice(t.lastIndexOf('/') + 1);
const flagless = (a: string[]) => a.filter(t => !t.startsWith('-'));

function isProtected(tok: string, cwd: string): boolean {
  const t = unq(tok);
  if (!t || t.startsWith('-')) return false;
  const rel = relative(cwd, resolve(cwd, t));
  return !rel.startsWith('..') && PROT_REL.test(rel);
}

/** Resolve the real command name behind wrappers such as env assignments, sudo and npx. */
function effective(tokens: string[]): { name: string; args: string[] } {
  let i = 0;
  while (i < tokens.length && (/^[A-Za-z_]\w*=/.test(tokens[i]) || ['sudo', 'command', 'exec', 'nohup', 'time'].includes(tokens[i]))) i++;
  let name = base(tokens[i] ?? '');
  let args = tokens.slice(i + 1);
  if (['npx', 'pnpx', 'bunx', 'pnpm', 'yarn'].includes(name)) {
    let j = 0;
    while (j < args.length && (args[j].startsWith('-') || ['exec', 'dlx'].includes(args[j]))) j++;
    if (j < args.length && !['install', 'i', 'add', 'run', 'ci', 'update'].includes(args[j]) || name === 'npx') {
      name = base(args[j] ?? '').replace(/@[^/]*$/, '');
      args = args.slice(j + 1);
    }
  }
  return { name, args };
}

function bashDeny(cmd: string, cwd: string, depth = 0): string | null {
  const sub = /\b(?:ba|z)?sh\s+-c\s+(['"])([\s\S]*)\1/.exec(cmd) ?? /\beval\s+(['"])([\s\S]*)\1/.exec(cmd);
  if (sub && depth < 3) { const r = bashDeny(sub[2], cwd, depth + 1); if (r) return r; }

  const flat = cmd.replace(/\/+/g, '/');
  if (SECRET_CMD.test(cmd)) return SECRET_MSG;
  if (/\/proc\b/.test(flat) && /env/.test(flat)) return 'Reading process environments is not allowed.';
  for (const [re, why] of RAW_DENY) if (re.test(cmd)) return why;

  const noFd = cmd.replace(/\d*>&\d*/g, ' ');
  let inLocked = false;
  for (const raw of noFd.split(/&&|\|\||\|&|[;|\n`]|\$\(/)) {
    const redirects = [...raw.matchAll(/\d*>>?\|?\s*([^\s;&|<>()]+)/g)].map(m => unq(m[1])).filter(t => !t.startsWith('/dev/'));
    const seg = raw.replace(/\d*>>?\|?\s*[^\s;&|<>()]+/g, ' ');
    const tokens = toks(seg);
    if (!tokens.length && !redirects.length) continue;
    const { name, args } = effective(tokens);
    const rest = flagless(args);
    let targets: string[] = [...redirects];
    let writer = redirects.length > 0;
    const hit = (): string | null => {
      if (targets.some(t => isProtected(t, cwd))) return 'That command changes a locked path.';
      if (inLocked && (targets.length || writer)) return 'That command writes inside a locked directory.';
      return null;
    };

    if (name === 'cd' && rest[0] && isProtected(rest[0], cwd)) inLocked = true;
    if (name === 'env') {
      const r = args.filter(t => !t.startsWith('-') && !/^\w+=/.test(t));
      if (!r.length) return 'Reading the environment is not allowed.';
    }
    if (name === 'set' && args.length === 0) return 'Reading the environment is not allowed.';
    if (name === 'ps' && args.some(a => /^-?[A-Za-z]*[eE][A-Za-z]*$/.test(a))) return 'Reading process environments is not allowed.';
    if (name === 'gh' && args[0] === 'pr' && args[1] === 'merge') return 'Only the release tool can merge.';
    if (name === 'vercel') return 'Only the release tool deploys.';
    if ((name === 'curl' || name === 'wget') && /api\.github\.com/.test(seg)) return 'Use the office tools for GitHub.';
    if (name === 'supabase') {
      const a = args.join(' ');
      if (/\blink\b|--linked\b/.test(a) || (/\bdb\s+push\b/.test(a) && !/--local\b/.test(a))) return 'Only the release tool changes the live database.';
    }
    if (name === 'git') {
      let i = 0;
      while (i < args.length && args[i].startsWith('-')) {
        if (args[i] === '-c' || args[i].startsWith('-c') && args[i].length > 2 && !args[i].startsWith('--')) return 'Changing git configuration is not allowed.';
        i += args[i] === '-C' ? 2 : 1;
      }
      const g = args[i];
      if (g === 'push') return 'Publish your branch with the open_change tool.';
      if (g === 'config') return 'Changing git configuration is not allowed.';
      if (['checkout', 'restore', 'apply', 'rm', 'mv', 'am'].includes(g)) { targets = [...targets, ...flagless(args.slice(i + 1))]; writer = true; }
    }
    if (name === 'tee' || ['rm', 'touch', 'chmod', 'chown', 'mkdir', 'rmdir', 'truncate', 'mv', 'ln', 'patch', 'install'].includes(name)) { targets = [...targets, ...rest]; writer = true; }
    if (name === 'cp') { if (rest.length) targets.push(rest[rest.length - 1]); writer = true; }
    if (name === 'dd') { targets = [...targets, ...args.filter(a => a.startsWith('of=')).map(a => a.slice(3))]; writer = true; }
    if ((name === 'sed' && args.some(a => /^-[a-zA-Z]*i|^--in-place/.test(a))) || (name === 'perl' && args.some(a => /^-[a-zA-Z]*i/.test(a)))) { targets = [...targets, ...rest]; writer = true; }
    if (['node', 'python', 'python3', 'ruby', 'perl', 'deno', 'bun'].includes(name) && args.some(a => ['-e', '-c', '--eval', '-pe'].includes(a))) {
      if (PROT_MENTION.test(seg) || inLocked) return 'That command changes a locked path.';
    }
    if (['npm', 'pnpm', 'yarn'].includes(name) && args.some(a => ['install', 'i', 'ci', 'add', 'update'].includes(a))) {
      if (inLocked || PROT_MENTION.test(seg)) return 'That command changes a locked path.';
    }
    if (/\b(prettier|eslint|biome|dprint|stylelint)\b/.test(name + ' ' + args.join(' ')) && args.some(a => /^(--write|--fix|-w|format|--apply)$/.test(a))) {
      if (args.some(a => ['.', './', '*', '..', '/'].includes(a) || resolve(cwd, a) === cwd)) return 'Formatters may not rewrite the whole repository.';
    }
    const r = hit();
    if (r) return r;
  }
  return null;
}

export function denyReason(tool: string, input: Record<string, unknown>, cwd: string): string | null {
  if (WRITE_TOOLS.has(tool) || tool === 'Read' || tool === 'Grep' || tool === 'Glob') {
    for (const p of pathStrings(tool, input)) {
      const abs = resolve(cwd, p);
      const flat = p.replace(/\/+/g, '/');
      if (SECRET_FILE.test(abs) || SECRET_FILE.test(flat) || PROC_ENV.test(abs) || PROC_ENV.test(flat)) return SECRET_MSG;
    }
    if (!WRITE_TOOLS.has(tool)) return null;
    const p = pathStrings(tool, input)[0];
    if (!p) return null;
    const abs = resolve(cwd, p);
    if (abs.startsWith('/tmp/')) return null;
    const rel = relative(cwd, abs);
    if (rel.startsWith('..') || isAbsolute(rel)) return 'Writing outside the Quad checkout is not allowed.';
    if (locked(rel) || PROT_REL.test(rel)) return `${rel} is locked: only the owner changes the engine, workflows and dashboard.`;
    return null;
  }
  if (tool === 'Bash') return bashDeny(String(input.command ?? ''), cwd);
  return null;
}

export function guardHooks(cwd: string, onDeny?: (tool: string, reason: string) => void): Options['hooks'] {
  return {
    PreToolUse: [{
      hooks: [async (input) => {
        if (input.hook_event_name !== 'PreToolUse') return {};
        const reason = denyReason(input.tool_name, (input.tool_input ?? {}) as Record<string, unknown>, cwd);
        if (!reason) return {};
        onDeny?.(input.tool_name, reason);
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
      }],
    }],
  };
}
