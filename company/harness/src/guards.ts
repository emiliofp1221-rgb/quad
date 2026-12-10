// First line of defence only. Glob and quote obfuscation (`cat /pr?c/self/environ`, `cat .e[n]v`, `e""nv`) is out of
// scope here: process isolation (separate Unix user, own clone) covers it.
import picomatch from 'picomatch';
import { isAbsolute, relative, resolve } from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { LOCKED_GLOBS } from './checks.js';

const locked = picomatch([...LOCKED_GLOBS, '.git/**', '.claude/**'], { dot: true });
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SECRET_FILE = /(^|\/)\.env(?!\.example$)(?=$|[.*?[{])|(^|\/)\.claude\/\.credentials|(^|\/)\.git-credentials/;
const SECRET_CMD = /(^|[\s/'"=:])\.env(?!\.example(?=$|[\s'";|&]))(?=$|[.*?[{\s'";|&)])|\.claude\/\.credentials|\.git-credentials/;
const PROC_ENV = /\/proc\/.*env/;
const PROT_REL = /^(company\/harness|\.github|dashboard|\.git|\.claude)(\/|$)|^company\/checks\.json$/;
const PROT_MENTION = /(?<![\w/.-])(company\/harness|\.github|\.git|\.claude|dashboard|company\/checks\.json)(?=\/|\b)/;
const SECRET_MSG = 'That file holds secrets and is off limits.';

const RAW_DENY: [RegExp, string][] = [
  [/\bprintenv\b/, 'Reading the environment is not allowed.'],
  [/\bexport\s+-p\b|\bdeclare\s+-[a-zA-Z]*[xp]|\btypeset\s+-[a-zA-Z]*[xp]/, 'Reading the environment is not allowed.'],
  [/\$\{!/, 'Reading the environment is not allowed.'],
  [/\bGIT_CONFIG_(COUNT|PARAMETERS|KEY_|VALUE_|GLOBAL|SYSTEM)/, 'Changing git configuration is not allowed.'],
  [/\bnpm\s+run(-script)?\s+env\b/, 'Reading the environment is not allowed.'],
  [/\$\{?(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|NOTEBOOK_URL|GH_APP_|SUPABASE_|VERCEL_)/, 'Secrets are off limits.'],
  [/\bcore\.(hooksPath|fsmonitor)\b/, 'Changing git configuration is not allowed.'],
];

function pathStrings(tool: string, input: Record<string, unknown>): string[] {
  const keys = ['file_path', 'notebook_path', 'path', 'glob', ...(tool === 'Glob' ? ['pattern'] : [])];
  return keys.map(k => input[k]).filter((v): v is string => typeof v === 'string');
}

const unq = (t: string) => t.replace(/^\\+/, '').replace(/['"]/g, '');
const toks = (seg: string) => seg.trim().split(/\s+/).map(unq).filter(Boolean);
const base = (t: string) => t.slice(t.lastIndexOf('/') + 1);
const flagless = (a: string[]) => a.filter(t => !t.startsWith('-'));
const INTERP = new Set(['node', 'python', 'python3', 'perl', 'ruby', 'awk', 'gawk', 'deno', 'bun']);
const ENVRE = /\bprocess\b[^;]*\benv\b|\bos\.(environ|getenv)\b|%ENV\b|\bENVIRON\b|\bENV\b|\bgetenv\b|\bDeno\.env\b/;
const WRAPPERS = new Set(['sudo', 'command', 'exec', 'nohup', 'time', 'nice', 'stdbuf', 'timeout', 'xargs', 'ionice', 'setsid']);
const PM_BUILTIN = new Set(['install', 'i', 'ci', 'add', 'remove', 'run', 'test', 'build', 'why', 'list', 'info', 'init', 'config', 'cache', 'dedupe', 'outdated', 'upgrade', 'up', 'update']);
const isCode = (a: string) => /^-[ecpE]/.test(a) || /^-[a-zA-Z]*[ecpE]$/.test(a) || /^--(eval|print)(=|$)/.test(a);
const PS_VALUE_OPTS = new Set(['-C', '-U', '-u', '-p', '-o', '-t', '-G', '-g', '-s', '-N', '-O', '-X', '-A']);
const GLOB_ALL = /^(\*+\/)*\*+(\.\*+)?$/;

function isProtected(tok: string, cwd: string, cur: string): boolean {
  const t = unq(tok);
  if (!t || t.startsWith('-')) return false;
  const rel = relative(cwd, resolve(cur, t));
  return !rel.startsWith('..') && PROT_REL.test(rel);
}

/** Values following any of `flags` (also `--flag=value` and `-Xvalue` forms). */
/** `-t DIR`, `-rt DIR`, `--target-directory[=]DIR` values. */
function targetDirs(args: string[]): string[] {
  const out: string[] = [];
  args.forEach((a, i) => {
    if (a === '--target-directory' || /^-[A-Za-z]*t$/.test(a)) { if (args[i + 1]) out.push(args[i + 1]); }
    else if (a.startsWith('--target-directory=')) out.push(a.slice(19));
  });
  return out;
}

function splitCmd(cmd: string): { text: string; sep: string }[] {
  const out: { text: string; sep: string }[] = [];
  let cur = '', q = '', sep = '';
  const push = (next: string) => { out.push({ text: cur, sep }); cur = ''; sep = next; };
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (q) { cur += ch; if (ch === q) q = ''; continue; }
    if (ch === "'" || ch === '"') { q = ch; cur += ch; continue; }
    const two = cmd.slice(i, i + 2);
    if (['&&', '||', '|&', '$('].includes(two)) { push(two); i++; continue; }
    if (';|\n`'.includes(ch)) { push(ch); continue; }
    cur += ch;
  }
  push('');
  return out;
}

function flagValues(args: string[], flags: string[]): string[] {
  const out: string[] = [];
  args.forEach((a, i) => {
    if (flags.includes(a) && args[i + 1]) out.push(args[i + 1]);
    for (const f of flags) if (f.startsWith('--') ? a.startsWith(f + '=') : a.startsWith(f) && a.length > f.length && !a.startsWith('--')) out.push(a.slice(f.length + (a[f.length] === '=' ? 1 : 0)));
  });
  return out;
}

/** Peel env, wrappers and npx-style launchers to find the real command. A bare `env` comes back as name 'env'. */
function effective(tokens: string[]): { name: string; args: string[] } {
  let t = [...tokens];
  for (let guard = 0; guard < 20; guard++) {
    while (t.length && /^[A-Za-z_]\w*=/.test(t[0])) t.shift();
    if (!t.length) return { name: '', args: [] };
    const n = base(unq(t[0]));
    const rest = t.slice(1);
    if (n === 'env') {
      let i = 0;
      while (i < rest.length && (rest[i].startsWith('-') || /^\w+=/.test(rest[i]))) i += ['-u', '-C', '-S'].includes(rest[i]) ? 2 : 1;
      t = rest.slice(i);
      if (!t.length) return { name: 'env', args: [] };
      continue;
    }
    if (WRAPPERS.has(n)) {
      let i = 0;
      while (i < rest.length && rest[i].startsWith('-')) i += ['-n', '-u', '-s', '-k', '-I', '-P'].includes(rest[i]) ? 2 : 1;
      if (n === 'timeout' && i < rest.length) i++;
      t = rest.slice(i);
      continue;
    }
    if (['npx', 'pnpx', 'bunx'].includes(n)) {
      let i = 0;
      while (i < rest.length && rest[i].startsWith('-')) i++;
      t = rest.slice(i);
      if (t.length) t[0] = t[0].replace(/@[^/]*$/, '');
      continue;
    }
    if (['pnpm', 'yarn'].includes(n)) {
      let k = 0;
      while (k < rest.length && rest[k].startsWith('-')) k += ['--cwd', '--dir', '-C', '--filter', '-F', '--prefix'].includes(rest[k]) ? 2 : 1;
      if (k < rest.length && ['exec', 'dlx'].includes(rest[k])) { t = rest.slice(k + 1); continue; }
      if (k < rest.length && !PM_BUILTIN.has(rest[k])) { t = rest.slice(k); continue; }
    }
    if (n === 'npm') {
      const k = rest.findIndex(a => !a.startsWith('-'));
      if (k >= 0 && ['exec', 'x'].includes(rest[k])) { t = rest.slice(k + 1); while (t.length && t[0].startsWith('-')) t.shift(); continue; }
    }
    return { name: n, args: rest };
  }
  return { name: '', args: [] };
}

function bashDeny(cmd: string, cwd: string, depth = 0): string | null {
  const sub = /\b(?:ba|z)?sh\s+-c\s+(['"])([\s\S]*)\1/.exec(cmd) ?? /\beval\s+(['"])([\s\S]*)\1/.exec(cmd);
  if (sub && depth < 3) { const r = bashDeny(sub[2], cwd, depth + 1); if (r) return r; }

  const flat = cmd.replace(/\/+/g, '/');
  if (/\/proc\b/.test(flat) && /env/.test(flat)) return 'Reading process environments is not allowed.';
  for (const [re, why] of RAW_DENY) if (re.test(cmd)) return why;

  const noFd = cmd.replace(/\d*>&\d*/g, ' ').replace(/>\|/g, '>');
  let cur = cwd;
  let prevRaw = '';
  for (const { text: raw0, sep: sepBefore } of splitCmd(noFd.replace(/\$\(pwd\)/g, cwd))) {
    const raw = raw0.replace(/\$\{PWD\}|\$PWD/g, cur);
    const prev = prevRaw;
    prevRaw = raw;
    const redirects = [...raw.matchAll(/\d*>>?\s*([^\s;&|<>()]+)/g)].map(m => unq(m[1])).filter(t => !t.startsWith('/dev/'));
    const seg = raw.replace(/\d*>>?\s*[^\s;&|<>()]+/g, ' ').replace(/<\s*[^\s;&|<>()]+/g, ' ');
    const tokens = toks(seg);
    if (!tokens.length && !redirects.length) continue;
    const { name, args } = effective(tokens);
    const rest = flagless(args);
    let targets: string[] = [...redirects];
    let writer = redirects.length > 0;

    if (name === 'cd' || name === 'pushd') {
      const d = rest[0];
      cur = !d || d === '-' || /[$~`]/.test(d) ? cwd : resolve(cur, d);
    }
    if (name === 'env') return 'Reading the environment is not allowed.';
    if (name === 'set' && args.length === 0) return 'Reading the environment is not allowed.';
    if (name === 'export' && args.length === 0) return 'Reading the environment is not allowed.';
    if ((name === 'declare' || name === 'typeset') && args.length === 0) return 'Reading the environment is not allowed.';
    if (name === 'compgen' && (args.includes('-e') || args.includes('-v') || /-A\s*(export|variable)/.test(args.join(' ')))) return 'Reading the environment is not allowed.';
    if (name === 'ps' && args.filter((a, i) => !PS_VALUE_OPTS.has(args[i - 1])).some(a => (!a.startsWith('-') && /^[A-Za-z]*e[A-Za-z]*$/.test(a)) || /^-[A-Za-z]*E/.test(a))) return 'Reading process environments is not allowed.';
    if (name === 'gh' && args[0] === 'pr' && args[1] === 'merge') return 'Only the release tool can merge.';
    if (name === 'vercel') return 'Only the release tool deploys.';
    if ((name === 'curl' || name === 'wget') && /api\.github\.com/.test(seg)) return 'Use the office tools for GitHub.';
    if (name === 'supabase') {
      const a = args.join(' ');
      if (/\blink\b|--linked\b/.test(a) || (/\bdb\s+push\b/.test(a) && !/--local\b/.test(a))) return 'Only the release tool changes the live database.';
    }
    let secretText = seg;
    if (name === 'git') {
      let i = 0;
      while (i < args.length && args[i].startsWith('-')) {
        if (args[i] === '-c' || args[i].startsWith('--config-env') || (args[i].startsWith('-c') && !args[i].startsWith('--'))) return 'Changing git configuration is not allowed.';
        i += args[i] === '-C' ? 2 : 1;
      }
      const g = args[i];
      if (g === 'push') return 'Publish your branch with the open_change tool.';
      if (g === 'config') return 'Changing git configuration is not allowed.';
      if (g === 'check-ignore') secretText = args.filter(a => a.startsWith('-')).join(' ');
      if (['checkout', 'restore', 'apply', 'rm', 'mv', 'am'].includes(g)) { targets = [...targets, ...flagless(args.slice(i + 1))]; writer = true; }
    }
    if (name === 'cp') {
      const t = targetDirs(args);
      targets.push(...(t.length ? t : rest.slice(-1)));
      writer = true;
      const srcs = [...rest];
      if (t.length) for (const d of t) { const k = srcs.indexOf(d); if (k >= 0) srcs.splice(k, 1); } else srcs.pop();
      secretText = srcs.join(' ');
    }
    const stdin = [...raw.matchAll(/<\s*([^\s;&|<>()]+)/g)].map(m => m[1]).join(' ');
    if (SECRET_CMD.test(secretText) || (stdin && SECRET_CMD.test(stdin))) return SECRET_MSG;

    if (name === 'tee' || ['rm', 'touch', 'chmod', 'chown', 'mkdir', 'rmdir', 'truncate', 'mv', 'ln', 'patch', 'install'].includes(name)) {
      targets.push(...rest, ...targetDirs(args));
      writer = true;
    }
    if (['tar', 'unzip', 'wget'].includes(name) || (name === 'curl' && args.some(a => /^-[a-zA-Z]*[OJ]$|^--remote-name/.test(a)))) targets.push('.');
    if (name === 'rsync') { targets.push(...rest.slice(-1)); writer = true; }
    if (name === 'tar') { targets.push(...flagValues(args, ['-C', '--directory'])); writer = true; }
    if (name === 'unzip') { targets.push(...flagValues(args, ['-d'])); writer = true; }
    if (name === 'curl') { targets.push(...flagValues(args, ['-o', '--output', '--output-dir'])); writer = true; }
    if (name === 'wget') { targets.push(...flagValues(args, ['-O', '-P', '--output-document', '--directory-prefix'])); writer = true; }
    if (name === 'dd') { targets.push(...args.filter(a => a.startsWith('of=')).map(a => a.slice(3))); writer = true; }
    if ((name === 'sed' && args.some(a => /^-[a-zA-Z]*i|^--in-place/.test(a))) || (name === 'perl' && args.some(a => /^-[a-zA-Z]*i/.test(a)))) { targets.push(...rest); writer = true; }

    if (INTERP.has(name)) {
      const code = name === 'awk' || name === 'gawk' || args.some(isCode) || (name === 'deno' && args[0] === 'eval');
      const stdinFed = !code && (args.length === 0 || rest[0] === '-');
      if (code || stdinFed) {
        const scope = stdinFed && sepBefore.startsWith('|') ? prev + ' ' + raw : raw;
        if (ENVRE.test(scope)) return 'Reading the environment is not allowed.';
        if (PROT_MENTION.test(scope) || (code && isProtected('.', cwd, cur))) return 'That command changes a locked path.';
      }
    }
    if (['npm', 'pnpm', 'yarn'].includes(name) && args.some(a => ['install', 'i', 'ci', 'add', 'update'].includes(a))) {
      if (isProtected('.', cwd, cur) || PROT_MENTION.test(seg)) return 'That command changes a locked path.';
    }
    if (/^(prettier|eslint|biome|dprint|stylelint)$/.test(name) && args.some(a => /^(--write|--fix|-w|format|--apply)$/.test(a))) {
      if (rest.some(a => ['.', './', '..', '/'].includes(a) || GLOB_ALL.test(a) || resolve(cur, a) === cwd || isProtected(a, cwd, cur)) || (rest.length === 0 && isProtected('.', cwd, cur))) return 'Formatters may not rewrite locked paths or the whole repository.';
    }
    if (targets.some(t => isProtected(t, cwd, cur))) return 'That command changes a locked path.';
  }
  return null;
}

export function denyReason(tool: string, input: Record<string, unknown>, cwd: string): string | null {
  if (WRITE_TOOLS.has(tool) || tool === 'Read' || tool === 'Grep' || tool === 'Glob') {
    for (const p of pathStrings(tool, input)) {
      const abs = resolve(cwd, p);
      if ((tool === 'Grep' || tool === 'Glob') && (/^\/proc(\/|$)/.test(abs) || /environ(?![a-z])/i.test(p))) return SECRET_MSG;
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
