// First line of defence only. Glob and quote obfuscation (`cat /pr?c/self/environ`, `cat .e[n]v`) is out of
// scope here: process isolation (separate Unix user, own clone) covers it.
import picomatch from 'picomatch';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { realpathSync } from 'node:fs';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { LOCKED_GLOBS, CORE_GLOBS, engineWritable } from './checks.js';

const locked = picomatch([...LOCKED_GLOBS, '.git/**', '.claude/**'], { dot: true });
const LOCKED_ROOTS = ['company/harness', '.github', 'dashboard', '.git', '.claude', 'company/checks.json'];
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SECRET_FILE = /(^|\/)\.env(?!\.example$)(?=$|[.*?[{])|(^|\/)\.claude\/\.credentials|(^|\/)\.git-credentials/;
const SECRET_CMD = /(^|[\s/'"=:])\.env(?!\.example(?=$|[\s'";|&]))(?=$|[.*?[{\s'";|&)])|\.claude\/\.credentials|\.git-credentials/;
const PROC_ENV = /\/proc\/.*env/;
// A .claude folder anywhere: Claude Code finds skills (and their hooks) in nested ones too, not only at the top.
const PROT_REL = /^(company\/harness|\.github|dashboard|\.git|\.claude)(\/|$)|^company\/checks\.json$|(^|\/)\.claude(\/|$)/;
const PROT_MENTION = /(?<![\w/.-])(company\/harness|\.github|\.git|\.claude|dashboard|company\/checks\.json)(?=\/|\b)|\/\.claude(?=\/|\b)/;

/**
 * What a shift may write. The default protects every locked path. The mechanic's shift on an engine item gets ENGINE:
 * the engine's non-core files (checks.ts) open up, and everything else stays locked, core included. This is the first
 * line only: the clone is the worker's own copy, nothing in it runs with the harness's secrets, and publishing and
 * release refuse any change outside the engine's non-core files whatever a guard missed.
 */
export interface GuardPolicy {
  /** A path (relative to the clone) that shell commands may not write. */
  prot(rel: string): boolean;
  /** A path the file tools may not write. */
  file(rel: string): boolean;
  /** Code or input that names a protected path. */
  mention: RegExp;
  /** Protected paths an archive must not be extracted above. */
  roots: string[];
}
const DEFAULT_POLICY: GuardPolicy = {
  prot: rel => PROT_REL.test(rel),
  file: rel => locked(rel) || PROT_REL.test(rel),
  mention: PROT_MENTION,
  roots: LOCKED_ROOTS,
};
// The folders the mechanic works in, as folders: npm ci and the tests run from company/harness.
const ENGINE_DIRS = new Set(['company/harness', 'company/harness/src', 'company/harness/test']);
const engineOpen = (rel: string) => ENGINE_DIRS.has(rel.replace(/\/+$/, '')) || engineWritable(rel);
const CORE_PLAIN = CORE_GLOBS.filter(g => !/[*?[{]/.test(g));
const CORE_NAMES = CORE_GLOBS.map(g => /^company\/harness\/src\/([\w-]+)\.ts$/.exec(g)?.[1]).filter((n): n is string => !!n);
export const ENGINE_POLICY: GuardPolicy = {
  prot: rel => PROT_REL.test(rel) && !engineOpen(rel),
  file: rel => (locked(rel) || PROT_REL.test(rel)) && !engineWritable(rel),
  mention: new RegExp(
    String.raw`(?<![\w/.-])(\.github|\.git|\.claude|dashboard|company\/checks\.json|company\/harness\/(sql|scripts|probe|package|tsconfig|vitest)\b)(?=\/|\b)|\/\.claude(?=\/|\b)`
    + String.raw`|(?<![\w-])(${CORE_NAMES.join('|')})(\.test)?\.ts\b|(?<![\w-])helpers\.ts\b`),
  roots: [...LOCKED_ROOTS.filter(r => r !== 'company/harness'), ...CORE_PLAIN, 'company/harness/sql', 'company/harness/scripts', 'company/harness/probe'],
};

const SECRET_MSG = 'That file holds secrets and is off limits.';
const ENV_MSG = 'Reading the environment is not allowed.';
const LOCKED_MSG = 'That command changes a locked path.';
const DEEP_MSG = 'That command is nested too deeply to check.';
const MAX_DEPTH = 8;
const MAX_CMD = 64 * 1024;

const RAW_DENY: [RegExp, string][] = [
  [/\bprintenv\b/, ENV_MSG],
  [/\bexport\s+-p\b|\bdeclare\s+-[a-zA-Z]*[xp]|\btypeset\s+-[a-zA-Z]*[xp]/, ENV_MSG],
  [/\$\{!/, ENV_MSG],
  [/\bGIT_CONFIG_(COUNT|PARAMETERS|KEY_|VALUE_|GLOBAL|SYSTEM)/, 'Changing git configuration is not allowed.'],
  [/\bnpm\s+run(-script)?\s+env\b/, ENV_MSG],
  [/\$\{?(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|NOTEBOOK_URL|GH_APP_|SUPABASE_|VERCEL_)/, 'Secrets are off limits.'],
  [/\bcore\.(hooksPath|fsmonitor)\b/, 'Changing git configuration is not allowed.'],
];

// ---- A small bash lexer ---------------------------------------------------------------------------------------------
// Splits a command line into simple commands. Words come back unquoted with backslash escapes applied; redirections,
// here-docs and here-strings are collected per command. Command substitutions (`$(…)`, backticks, `<(…)`, `>(…)`,
// also inside double quotes and unquoted here-docs, never inside single quotes) are kept as source text so that the
// caller checks each one as a command of its own: bash runs them.

type Seg = {
  ops: string[];     // operators since the previous command: ; && || | |& & ( ) newline
  words: string[];
  writes: string[];  // targets of > >> >| &> <> and >&file
  reads: string[];   // targets of <
  input: string;     // here-doc and here-string text fed to stdin
  subs: string[];    // command substitutions, as source text
};

/** Thrown when substitutions nest deeper than MAX_DEPTH, before the call stack can overflow. */
class TooDeep extends Error {}

const REDIRS = ['&>>', '&>', '<<<', '<<-', '<<', '<>', '<&', '>>', '>|', '>&', '<', '>'];
const SEPS = ['&&', '||', '|&', ';;', '|', ';', '&', '\n', '(', ')'];

/** `$(pwd)` stands for the current directory; any other substitution is recorded and left as a placeholder. */
function substitute(inner: string, subs: string[]): string {
  if (inner.trim() === 'pwd') return '$PWD';
  subs.push(inner);
  return '$(…)';
}

/** A backtick substitution starting at `i`: its unescaped text and the index of the closing backtick. */
function backtick(s: string, i: number): { text: string; end: number } {
  let text = '';
  for (; i < s.length && s[i] !== '`'; i++) {
    if (s[i] === '\\' && '`\\$'.includes(s[i + 1] ?? 'x')) i++;
    text += s[i];
  }
  return { text, end: i };
}

/** Arithmetic from `i` up to its closing `))` (or `]` for `$[`); returns that index. `<<` in here is a shift. */
function arith(s: string, i: number, level: number, close: string): number {
  for (let depth = 0; i < s.length; i++) {
    if (depth === 0 && s.startsWith(close, i)) return i;
    const c = s[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === '`') i = backtick(s, i + 1).end;
    else if (s.startsWith('$(', i)) i = lex(s, i + 2, true, level + 1).end;
  }
  return s.length;
}

/** `$((…))` or `$[…]` at `i`. Its body is also checked as a command, in case bash reads it as `$( (…) )`.
 *  Returns the index of the last character. */
function dollarArith(s: string, i: number, subs: string[], level: number): number {
  const [open, close] = s[i + 1] === '[' ? [2, ']'] : [3, '))'];
  const end = arith(s, i + open, level, close);
  subs.push(s.slice(i + open, end));
  return Math.min(end + close.length, s.length) - 1;
}
const isDollarArith = (s: string, i: number) => s.startsWith('$((', i) || s.startsWith('$[', i);

/** Double-quoted text starting at `i`, up to `close` ('' reads to the end, for here-doc bodies). */
function dquote(s: string, i: number, subs: string[], level: number, close = '"'): { text: string; end: number } {
  let text = '';
  for (; i < s.length && s[i] !== close; i++) {
    const c = s[i];
    if (c === '\\' && '$`"\\\n'.includes(s[i + 1] ?? 'x')) { i++; if (s[i] !== '\n') text += s[i]; }
    else if (c === '`') { const r = backtick(s, i + 1); text += substitute(r.text, subs); i = r.end; }
    else if (isDollarArith(s, i)) { i = dollarArith(s, i, subs, level); text += '$((…))'; }
    else if (c === '$' && s[i + 1] === '(') { const end = lex(s, i + 2, true, level + 1).end; text += substitute(s.slice(i + 2, end), subs); i = end; }
    else text += c;
  }
  return { text, end: i };
}

/** Lex `s` from `i`. With `inSub`, stop at the `)` that closes a substitution and return its index as `end`.
 *  `level` counts enclosing substitutions; past MAX_DEPTH it throws TooDeep. */
function lex(s: string, i = 0, inSub = false, level = 0): { segs: Seg[]; end: number } {
  if (level > MAX_DEPTH) throw new TooDeep();
  const segs: Seg[] = [];
  const fresh = (ops: string[]): Seg => ({ ops, words: [], writes: [], reads: [], input: '', subs: [] });
  const docs: { seg: Seg; delim: string; strip: boolean; expand: boolean }[] = [];
  let seg = fresh([]), word = '', inWord = false, quoted = false, redir = '', depth = 0, op: string | undefined;

  const endWord = () => {
    if (inWord) {
      if (redir === '<<' || redir === '<<-') docs.push({ seg, delim: word, strip: redir === '<<-', expand: !quoted });
      else if (redir === '<<<') seg.input += word + '\n';
      else if (redir === '<') seg.reads.push(word);
      else if (redir === '<&' || (redir === '>&' && /^(\d+|-)$/.test(word))) { /* fd duplication, not a file */ }
      else if (redir) seg.writes.push(word);
      else seg.words.push(word);
      redir = '';
    }
    word = '';
    inWord = quoted = false;
  };
  const endSeg = (next: string) => {
    endWord();
    redir = '';
    if (seg.words.length || seg.writes.length || seg.reads.length || seg.subs.length || seg.input) { segs.push(seg); seg = fresh([next]); }
    else seg.ops.push(next);
  };
  // Called at a newline: here-doc bodies follow it, each up to its delimiter line.
  const readDocs = () => {
    for (const d of docs.splice(0)) {
      let body = '';
      while (i + 1 < s.length) {
        const nl = s.indexOf('\n', i + 1), stop = nl < 0 ? s.length : nl;
        const line = s.slice(i + 1, stop);
        i = stop;
        if ((d.strip ? line.replace(/^\t+/, '') : line) === d.delim) break;
        body += line + '\n';
      }
      d.seg.input += d.expand ? dquote(body, 0, d.seg.subs, level, '').text : body;
    }
  };

  for (; i < s.length; i++) {
    const c = s[i], two = s.slice(i, i + 2);
    if (c === '\\') { i++; if (i < s.length && s[i] !== '\n') { word += s[i]; inWord = true; } }
    else if (c === "'") { const e = s.indexOf("'", i + 1), end = e < 0 ? s.length : e; word += s.slice(i + 1, end); i = end; inWord = quoted = true; }
    else if (two === "$'") { for (i += 2; i < s.length && s[i] !== "'"; i++) { if (s[i] === '\\') i++; word += s[i] ?? ''; } inWord = quoted = true; }
    else if (c === '"') { const r = dquote(s, i + 1, seg.subs, level); word += r.text; i = r.end; inWord = quoted = true; }
    else if (c === '`') { const r = backtick(s, i + 1); word += substitute(r.text, seg.subs); i = r.end; inWord = true; }
    else if (isDollarArith(s, i)) { i = dollarArith(s, i, seg.subs, level); word += '$((…))'; inWord = true; }
    else if (two === '((' && !inWord) {  // arithmetic command, also `for ((…))`; checked as a command in case it is `( (…) )`
      const end = arith(s, i + 2, level, '))');
      seg.subs.push(s.slice(i + 2, end));
      i = Math.min(end + 2, s.length) - 1;
    }
    else if (two === '$(' || (!inWord && (two === '<(' || two === '>('))) {
      const end = lex(s, i + 2, true, level + 1).end;
      word += substitute(s.slice(i + 2, end), seg.subs);
      i = end;
      inWord = true;
    }
    else if (c === '#' && !inWord) { const nl = s.indexOf('\n', i); i = (nl < 0 ? s.length : nl) - 1; }
    else if (c === ' ' || c === '\t') endWord();
    else if (c === ')' && inSub && depth === 0) { endSeg(')'); return { segs, end: i }; }
    else if ((op = REDIRS.find(o => s.startsWith(o, i)))) {
      if (inWord && /^\d+$/.test(word)) { word = ''; inWord = false; } else endWord();  // `2>`: the digits are an fd
      redir = op;
      i += op.length - 1;
    }
    else if ((op = SEPS.find(o => s.startsWith(o, i)))) {
      if (op === '(') depth++;
      if (op === ')') depth--;
      endSeg(op);
      i += op.length - 1;
      if (op === '\n') readDocs();
    }
    else { word += c; inWord = true; }
  }
  endSeg('');
  return { segs, end: s.length };
}

// ---- Command analysis -----------------------------------------------------------------------------------------------

function pathStrings(tool: string, input: Record<string, unknown>): string[] {
  const keys = ['file_path', 'notebook_path', 'path', 'glob', ...(tool === 'Glob' ? ['pattern'] : [])];
  return keys.map(k => input[k]).filter((v): v is string => typeof v === 'string');
}

const base = (t: string) => t.slice(t.lastIndexOf('/') + 1);
const flagless = (a: string[]) => a.filter(t => !t.startsWith('-'));
const INTERP = new Set(['node', 'python', 'python3', 'perl', 'ruby', 'awk', 'gawk', 'deno', 'bun']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const ENVRE = /\bprocess\b[^;]{0,60}\benv\b|\bos\.(environ|getenv)\b|%ENV\b|\bENVIRON\b|\bENV\b|\bgetenv\b|\bDeno\.env\b/;
// with-local-db: shift.yml's wrapper that makes the local database reachable inside the command sandbox.
const WRAPPERS = new Set(['sudo', 'command', 'exec', 'nohup', 'time', 'nice', 'stdbuf', 'timeout', 'xargs', 'ionice', 'setsid', 'with-local-db']);
const KEYWORDS = new Set(['{', '!', 'if', 'then', 'else', 'elif', 'do', 'while', 'until']);
const PM_BUILTIN = new Set(['install', 'i', 'ci', 'add', 'remove', 'run', 'test', 'build', 'why', 'list', 'info', 'init', 'config', 'cache', 'dedupe', 'outdated', 'upgrade', 'up', 'update']);
const isCode = (a: string) => /^-[ecpE]/.test(a) || /^-[a-zA-Z]*[ecpE]$/.test(a) || /^--(eval|print)(=|$)/.test(a);
const C_FLAG = /^-[a-zA-Z]*c[a-zA-Z]*$/;
// ps options that take a value. -A, -N, -X and -e take none, so a word after them is a BSD option list (`ps -A e`).
const PS_VALUE_OPTS = new Set(['-C', '-U', '-u', '-p', '-o', '-t', '-G', '-g', '-s', '-O']);
const GLOB_ALL = /^(\*+\/)*\*+(\.\*+)?$/;

function isProtected(tok: string, cwd: string, cur: string, pol: GuardPolicy = DEFAULT_POLICY): boolean {
  if (!tok || tok.startsWith('-')) return false;
  const rel = relative(cwd, resolve(cur, tok));
  return !rel.startsWith('..') && pol.prot(rel);
}

/** True when `dir` is a locked path, inside one, or an ancestor of one (the repo root, `company`, `/`). */
function reachesLocked(dir: string, cwd: string, cur: string, pol: GuardPolicy = DEFAULT_POLICY): boolean {
  const d = resolve(cur, dir);
  return isProtected(d, cwd, cur, pol) || pol.roots.some(l => resolve(cwd, l).startsWith(d === '/' ? '/' : d + '/'));
}

/** `-t DIR`, `-rt DIR`, `--target-directory[=]DIR` values. */
function targetDirs(args: string[]): string[] {
  const out: string[] = [];
  args.forEach((a, i) => {
    if (a === '--target-directory' || /^-[A-Za-z]*t$/.test(a)) { if (args[i + 1]) out.push(args[i + 1]); }
    else if (a.startsWith('--target-directory=')) out.push(a.slice(19));
  });
  return out;
}

/** Values following any of `flags` (also `--flag=value` and `-Xvalue` forms). */
function flagValues(args: string[], flags: string[]): string[] {
  const out: string[] = [];
  args.forEach((a, i) => {
    if (flags.includes(a) && args[i + 1]) out.push(args[i + 1]);
    for (const f of flags) if (f.startsWith('--') ? a.startsWith(f + '=') : a.startsWith(f) && a.length > f.length && !a.startsWith('--')) out.push(a.slice(f.length + (a[f.length] === '=' ? 1 : 0)));
  });
  return out;
}

/** Peel keywords, env, wrappers and npx-style launchers to find the real command. A bare `env` comes back as name 'env'.
 *  Every round consumes at least one token, so the loop ends without an arbitrary cap. */
function effective(tokens: string[]): { name: string; args: string[] } {
  const t = [...tokens];
  let p = 0;
  for (;;) {
    while (p < t.length && /^[A-Za-z_]\w*=/.test(t[p])) p++;
    if (p >= t.length) return { name: '', args: [] };
    const n = base(t[p++]);
    if (KEYWORDS.has(n)) continue;
    if (n === 'function') { p++; continue; }                      // `function f { …; }`: skip the name
    if (n === 'coproc') { if (t[p + 1] === '{') p++; continue; }  // `coproc NAME { …; }` or `coproc cmd`
    if (n === 'env') {
      while (p < t.length && (t[p].startsWith('-') || /^\w+=/.test(t[p]))) p += ['-u', '-C', '-S'].includes(t[p]) ? 2 : 1;
      if (p >= t.length) return { name: 'env', args: [] };
      continue;
    }
    if (WRAPPERS.has(n)) {
      while (p < t.length && t[p].startsWith('-')) p += ['-n', '-u', '-s', '-k', '-I', '-P'].includes(t[p]) ? 2 : 1;
      if (n === 'timeout' && p < t.length) p++;
      continue;
    }
    if (['npx', 'pnpx', 'bunx'].includes(n)) {
      while (p < t.length && t[p].startsWith('-')) p++;
      if (p < t.length) t[p] = t[p].replace(/@[^/]*$/, '');
      continue;
    }
    if (['pnpm', 'yarn'].includes(n)) {
      let k = p;
      while (k < t.length && t[k].startsWith('-')) k += ['--cwd', '--dir', '-C', '--filter', '-F', '--prefix'].includes(t[k]) ? 2 : 1;
      if (k < t.length && ['exec', 'dlx'].includes(t[k])) { p = k + 1; continue; }
      if (k < t.length && !PM_BUILTIN.has(t[k])) { p = k; continue; }
    }
    if (n === 'npm') {
      let k = p;
      while (k < t.length && t[k].startsWith('-')) k++;
      if (k < t.length && ['exec', 'x'].includes(t[k])) { p = k + 1; while (p < t.length && t[p].startsWith('-')) p++; continue; }
    }
    return { name: n, args: t.slice(p) };
  }
}

function bashDeny(cmd: string, cwd: string, depth = 0, start = cwd, pol: GuardPolicy = DEFAULT_POLICY): string | null {
  if (depth > MAX_DEPTH) return DEEP_MSG;
  const flat = cmd.replace(/\/+/g, '/');
  if (/\/proc\b/.test(flat) && /env/.test(flat)) return 'Reading process environments is not allowed.';
  for (const [re, why] of RAW_DENY) if (re.test(cmd)) return why;

  let segs: Seg[];
  try { segs = lex(cmd).segs; } catch (e) { if (e instanceof TooDeep) return DEEP_MSG; throw e; }
  const piped = (s: Seg) => s.ops.includes('|') || s.ops.includes('|&');
  // What the commands piping into the current one mention, kept incrementally so long pipelines stay linear.
  let pipe = { env: false, locked: false, echoes: [] as string[] };
  let cur = start, prevDir = start;
  const subshells: string[] = [];
  for (let k = 0; k < segs.length; k++) {
    const s = segs[k];
    for (const o of s.ops) { if (o === '(') subshells.push(cur); if (o === ')' && subshells.length) cur = subshells.pop()!; }
    for (const sub of s.subs) { const r = bashDeny(sub, cwd, depth + 1, cur, pol); if (r) return r; }

    const pwd = (w: string) => w.replace(/\$\{PWD\}|\$PWD\b/g, cur);
    const words = s.words.map(pwd), reads = s.reads.map(pwd);
    const text = words.join(' ');
    const { name, args } = effective(words);
    const rest = flagless(args);
    const operands = args.filter(a => a === '-' || !a.startsWith('-'));
    const targets = s.writes.map(pwd).filter(t => !t.startsWith('/dev/'));

    if (!piped(s)) pipe = { env: false, locked: false, echoes: [] };
    const fed = piped(s) || s.input !== '' || reads.length > 0;
    const own = text + '\n' + s.input, ownEnv = ENVRE.test(own), ownLocked = pol.mention.test(own);
    const upEnv = pipe.env, upLocked = pipe.locked, echoed = SHELLS.has(name) ? pipe.echoes.splice(0) : [];
    pipe.env ||= ownEnv;
    pipe.locked ||= ownLocked;
    if (name === 'echo' || name === 'printf') pipe.echoes.push(args.join(' '));

    // Code handed to a shell: `bash -c '…'` (also after find -exec, xargs, sudo), eval, or a shell reading stdin.
    let sawShell = false;
    for (let j = 0; j < words.length; j++) {
      if (SHELLS.has(base(words[j]))) sawShell = true;
      else if (sawShell && C_FLAG.test(words[j]) && words[j + 1] !== undefined) { const r = bashDeny(words[j + 1], cwd, depth + 1, cur, pol); if (r) return r; }
    }
    if (name === 'eval') { const r = bashDeny(args.join(' '), cwd, depth + 1, cur, pol); if (r) return r; }
    if (SHELLS.has(name) && !args.some(a => C_FLAG.test(a)) && (operands.length === 0 || operands[0] === '-')) {
      for (const code of [s.input, ...echoed]) { const r = code && bashDeny(code, cwd, depth + 1, cur, pol); if (r) return r; }
    }

    if (name === 'cd' || name === 'pushd') {
      const d = operands[0];
      if (d === '-') [cur, prevDir] = [prevDir, cur];
      else { prevDir = cur; cur = !d || /[$~`]/.test(d) ? cwd : resolve(cur, d); }
    }
    if (name === 'env') return ENV_MSG;
    if (['set', 'export', 'declare', 'typeset'].includes(name) && args.length === 0) return ENV_MSG;
    if (name === 'compgen' && (args.includes('-e') || args.includes('-v') || /-A\s*(export|variable)/.test(args.join(' ')))) return ENV_MSG;
    if (name === 'ps' && args.filter((a, i) => !PS_VALUE_OPTS.has(args[i - 1])).some(a => (!a.startsWith('-') && /^[A-Za-z]*e[A-Za-z]*$/.test(a)) || /^-[A-Za-z]*E/.test(a))) return 'Reading process environments is not allowed.';
    if (name === 'gh' && args[0] === 'pr' && args[1] === 'merge') return 'Only the release tool can merge.';
    if (name === 'gh' && args[0] === 'api') {  // fields (-f/-F) imply POST
      const method = flagValues(args, ['-X', '--method']).pop()?.toUpperCase() ?? (args.some(a => /^(-[fF]|--(raw-)?field|--input)/.test(a)) ? 'POST' : 'GET');
      if (method !== 'GET' || args.some(a => a.includes('/merge'))) return 'Only the release tool merges.';
    }
    if (name === 'vercel') return 'Only the release tool deploys.';
    if ((name === 'curl' || name === 'wget') && /api\.github\.com/.test(text)) return 'Use the office tools for GitHub.';
    if (name === 'supabase') {
      const a = args.join(' ');
      if (/\blink\b|--linked\b/.test(a) || (/\bdb\s+push\b/.test(a) && !/--local\b/.test(a))) return 'Only the release tool changes the live database.';
    }

    let secretText = text;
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
      if (['checkout', 'restore', 'apply', 'rm', 'mv', 'am'].includes(g)) targets.push(...flagless(args.slice(i + 1)));
    }
    if (name === 'cp') {
      const t = targetDirs(args);
      targets.push(...(t.length ? t : rest.slice(-1)));
      const srcs = [...rest];
      if (t.length) for (const d of t) { const k = srcs.indexOf(d); if (k >= 0) srcs.splice(k, 1); } else srcs.pop();
      secretText = srcs.join(' ');
    }
    if (SECRET_CMD.test(secretText) || reads.some(r => SECRET_CMD.test(r))) return SECRET_MSG;

    if (name === 'tee' || ['rm', 'touch', 'chmod', 'chown', 'mkdir', 'rmdir', 'truncate', 'mv', 'ln', 'patch', 'install'].includes(name)) targets.push(...rest, ...targetDirs(args));
    if (name === 'wget' || (name === 'curl' && args.some(a => /^-[a-zA-Z]*[OJ]$|^--remote-name/.test(a)))) targets.push('.');
    if (name === 'rsync') targets.push(...rest.slice(-1));
    if (name === 'curl') targets.push(...flagValues(args, ['-o', '--output', '--output-dir']));
    if (name === 'wget') targets.push(...flagValues(args, ['-O', '-P', '--output-document', '--directory-prefix']));
    if (name === 'dd') targets.push(...args.filter(a => a.startsWith('of=')).map(a => a.slice(3)));
    if ((name === 'sed' && args.some(a => /^-[a-zA-Z]*i|^--in-place/.test(a))) || (name === 'perl' && args.some(a => /^-[a-zA-Z]*i/.test(a)))) targets.push(...rest);

    // Archives can hold `.github/…` members, so extracting anywhere that contains a locked path is refused.
    let extractTo: string | undefined;
    if ((name === 'tar' || name === 'bsdtar') && args.some((a, i) => /^-[A-Za-z]*x|^--(extract|get)$/.test(a) || (i === 0 && /^[A-Za-z]*x[A-Za-z]*$/.test(a))))
      extractTo = flagValues(args, ['-C', '--directory']).pop() ?? '.';
    if (name === 'unzip' && !args.some(a => /^-[A-Za-z]*[lptvZ]/.test(a))) extractTo = flagValues(args, ['-d']).pop() ?? '.';
    if (extractTo !== undefined && reachesLocked(extractTo, cwd, cur, pol)) return 'Extract archives into /tmp or a folder without locked paths.';

    if (INTERP.has(name)) {
      const code = name === 'awk' || name === 'gawk' || args.some(isCode) || (name === 'deno' && args[0] === 'eval');
      // Reads its program from stdin: `… | python3`, `python3 -`, `python3 -u`, `node <<< …`.
      const stdinFed = !code && fed && (operands.length === 0 || operands[0] === '-');
      if (code || stdinFed) {
        // Code: only its own words. Stdin: its own here-doc too, and everything piped into it.
        if (code ? ENVRE.test(text) : ownEnv || upEnv) return ENV_MSG;
        if ((code ? pol.mention.test(text) : ownLocked || upLocked) || isProtected('.', cwd, cur, pol)) return LOCKED_MSG;
      }
    }
    if (['npm', 'pnpm', 'yarn'].includes(name) && args.some(a => ['install', 'i', 'ci', 'add', 'update'].includes(a))) {
      if (isProtected('.', cwd, cur, pol) || pol.mention.test(text)) return LOCKED_MSG;
    }
    if (/^(prettier|eslint|biome|dprint|stylelint)$/.test(name) && args.some(a => /^(--write|--fix|-w|format|--apply)$/.test(a))) {
      if (rest.some(a => ['.', './', '..', '/'].includes(a) || GLOB_ALL.test(a) || resolve(cur, a) === cwd || isProtected(a, cwd, cur, pol)) || (rest.length === 0 && isProtected('.', cwd, cur, pol))) return 'Formatters may not rewrite locked paths or the whole repository.';
    }
    if (targets.some(t => isProtected(t, cwd, cur, pol))) return LOCKED_MSG;
  }
  return null;
}

/** True when a search rooted at `abs` (up to its first wildcard) can walk into /proc. */
function reachesProc(abs: string): boolean {
  const root = abs.replace(/[*?[{].*$/, '').replace(/(.)\/+$/, '$1') || '/';
  return root === '/' || /^\/proc(\/|$)/.test(root);
}

/** The real path of `p`, through its nearest existing ancestor (the file itself may not exist yet). */
function realish(p: string): string {
  let head = p, tail = '';
  for (;;) {
    try { return join(realpathSync(head), tail); } catch {
      const up = dirname(head);
      if (up === head) return p;
      tail = tail ? join(basename(head), tail) : basename(head);
      head = up;
    }
  }
}

/** `alt`: the other spelling of the work dir (as given, when `cwd` is its real path). File writes are judged against both. */
export function denyReason(tool: string, input: Record<string, unknown>, cwd: string, alt?: string, pol: GuardPolicy = DEFAULT_POLICY): string | null {
  if (WRITE_TOOLS.has(tool) || tool === 'Read' || tool === 'Grep' || tool === 'Glob') {
    for (const p of pathStrings(tool, input)) {
      const abs = resolve(cwd, p);
      // A search can reach /proc only from / or /proc; a glob ending in `environ` names the proc file itself.
      if ((tool === 'Grep' || tool === 'Glob') && (reachesProc(abs) || /(^|\/)environ$/.test(p))) return SECRET_MSG;
      const flat = p.replace(/\/+/g, '/');
      if (SECRET_FILE.test(abs) || SECRET_FILE.test(flat) || PROC_ENV.test(abs) || PROC_ENV.test(flat)) return SECRET_MSG;
    }
    if (!WRITE_TOOLS.has(tool)) return null;
    const p = pathStrings(tool, input)[0];
    if (!p) return null;
    const abs = resolve(cwd, p);
    // Locked paths first, for the path as given and its real path, against both spellings of the work dir:
    // on macOS /tmp is /private/tmp, and the checkout itself may live there.
    let inside = false;
    for (const root of new Set([cwd, alt ?? cwd])) for (const x of new Set([abs, realish(abs)])) {
      const rel = relative(root, x);
      if (rel.startsWith('..') || isAbsolute(rel)) continue;
      inside = true;
      if (pol.file(rel)) return `${rel} is locked: only the owner changes ${pol === DEFAULT_POLICY ? 'the engine' : "the engine's core"}, workflows and dashboard.`;
    }
    // /tmp is open only for paths under neither spelling of the work dir.
    if (inside || abs.startsWith('/tmp/')) return null;
    return 'Writing outside the Quad checkout is not allowed.';
  }
  if (tool === 'Bash') {
    const cmd = String(input.command ?? '');
    return cmd.length > MAX_CMD ? 'That command is too long to check.' : bashDeny(cmd, cwd, 0, cwd, pol);
  }
  return null;
}

export function guardHooks(workDir: string, onDeny?: (tool: string, reason: string, input: Record<string, unknown>, toolUseId: string) => void,
  pol: GuardPolicy = DEFAULT_POLICY): Options['hooks'] {
  // The CLI runs in the real path of the work dir (on macOS /var/folders/… is /private/var/folders/…), and so do the paths the
  // model writes. Judge against that, or every write in the checkout reads as outside it. Both spellings are checked, for file tools
  // (denyReason's alt) and for shell commands alike.
  let cwd = workDir;
  try { cwd = realpathSync(workDir); } catch { /* not made yet (tests): keep it as given */ }
  return {
    PreToolUse: [{
      hooks: [async (input) => {
        const deny = (reason: string) =>
          ({ hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: reason } });
        // A throwing hook lets the tool call through (onFailure: 'continue'), so any error is a refusal.
        try {
          if (input.hook_event_name !== 'PreToolUse') return {};
          const toolInput = (input.tool_input ?? {}) as Record<string, unknown>;
          const reason = denyReason(input.tool_name, toolInput, cwd, workDir, pol)
            ?? (input.tool_name === 'Bash' && cwd !== workDir ? denyReason('Bash', toolInput, workDir, undefined, pol) : null);
          if (!reason) return {};
          onDeny?.(input.tool_name, reason, toolInput, input.tool_use_id);
          return deny(reason);
        } catch {
          return deny('guard error — command refused');
        }
      }],
    }],
    // A skill's text can hold shell commands that Claude Code runs when the skill loads, outside the Bash tool and so
    // outside the guard above. Skills are instructions for employees; anything to run, they run with Bash.
    PreSkillShellCommand: [{
      hooks: [async () => ({ hookSpecificOutput: { hookEventName: 'PreSkillShellCommand' as const, permissionDecision: 'deny' as const,
        permissionDecisionReason: 'Skills may not run commands. Run what you need with Bash.' } })],
    }],
  };
}
