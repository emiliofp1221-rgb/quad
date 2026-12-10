import picomatch from 'picomatch';
import { isAbsolute, relative, resolve } from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { LOCKED_GLOBS } from './checks.js';

const locked = picomatch(LOCKED_GLOBS, { dot: true });
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SECRET_FILE = /(^|\/)\.env(\.|$)|\/proc\/[^/]+\/environ|(^|\/)\.claude\/\.credentials|(^|\/)\.git-credentials$/;
const WRITE_OP = /(>>?|\btee\b|\bcp\b|\bmv\b|\brm\b|\bsed\s+-i\b|\bchmod\b|\btouch\b)/;
const LOCKED_IN_CMD = /(company\/harness\/|\.github\/|dashboard\/|company\/checks\.json)/;

const BASH_DENY: [RegExp, string][] = [
  [/\bgh\s+pr\s+merge\b/, 'Only the release tool can merge.'],
  [/\bgit\s+push\b/, 'Publish your branch with the open_change tool.'],
  [/(^|[;&|]\s*)(printenv|env)\s*($|[;&|])/, 'Reading the environment is not allowed.'],
  [/\/proc\/[^\s/]+\/environ/, 'Reading process environments is not allowed.'],
  [/\$\{?(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|NOTEBOOK_URL|GH_APP_|SUPABASE_|VERCEL_)/, 'Secrets are off limits.'],
  [/\bsupabase\s+(db\s+push|link)\b|--linked\b/, 'Only the release tool changes the live database.'],
  [/(^|[;&|]\s*)(npx\s+(--yes\s+)?)?vercel(@\S+)?(\s|$)/, 'Only the release tool deploys.'],
  [/\b(curl|wget)\b.*\bapi\.github\.com\b/, 'Use the office tools for GitHub.'],
];

function pathOf(input: Record<string, unknown>): string | null {
  const p = input.file_path ?? input.notebook_path ?? input.path;
  return typeof p === 'string' ? p : null;
}

/** Text after the first write-like operator, so `cat company/harness/x` passes but `sed -i … company/harness/x` does not. */
function writeTarget(cmd: string): string {
  const m = WRITE_OP.exec(cmd);
  return m ? cmd.slice(m.index) : '';
}

export function denyReason(tool: string, input: Record<string, unknown>, cwd: string): string | null {
  if (WRITE_TOOLS.has(tool) || tool === 'Read') {
    const p = pathOf(input);
    if (!p) return null;
    const abs = isAbsolute(p) ? p : resolve(cwd, p);
    if (SECRET_FILE.test(abs)) return 'That file holds secrets and is off limits.';
    if (tool === 'Read') return null;
    if (abs.startsWith('/tmp/')) return null;
    const rel = relative(cwd, abs);
    if (rel.startsWith('..') || isAbsolute(rel)) return 'Writing outside the Quad checkout is not allowed.';
    if (locked(rel)) return `${rel} is locked: only the owner changes the engine, workflows and dashboard.`;
    return null;
  }
  if (tool === 'Bash') {
    const cmd = String(input.command ?? '');
    for (const [re, why] of BASH_DENY) if (re.test(cmd)) return why;
    if (LOCKED_IN_CMD.test(writeTarget(cmd))) return 'That command changes a locked path.';
    return null;
  }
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
