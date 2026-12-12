import picomatch from 'picomatch';
import { readFile } from 'node:fs/promises';
import type { ChangedFile, Review } from './types.js';

export interface ChecksConfig {
  checks: Record<string, { owner: string; when: string[] }>;
  small_lane: { max_files: number; max_lines: number; checks: string[]; risky: string[] };
}

/** Owner-only paths. `.claude/**` and `.mcp.json` are loaded into every later shift (settingSources: ['project']): one merged
 *  settings file could set env (ANTHROPIC_BASE_URL), hooks, an apiKeyHelper or MCP servers for every employee. */
export const LOCKED_GLOBS = ['company/harness/**', '.github/**', 'dashboard/**', 'company/checks.json', '.claude/**', '**/.claude/**', '.mcp.json',
  // Claude Code loads these as project instructions: one employee must not write another's.
  'CLAUDE.md', 'CLAUDE.local.md', '**/CLAUDE.md', '**/CLAUDE.local.md'];
const DEFAULT_PATH = new URL('../../checks.json', import.meta.url);

export async function loadChecks(path: string | URL = DEFAULT_PATH): Promise<ChecksConfig> {
  return JSON.parse(await readFile(path, 'utf8'));
}

const matches = (globs: string[]) => picomatch(globs, { dot: true });

export function owedChecks(files: ChangedFile[], cfg: ChecksConfig): string[] {
  const owed = new Set<string>();
  for (const [name, c] of Object.entries(cfg.checks)) {
    const m = matches(c.when);
    if (files.some(f => m(f.path))) owed.add(name);
  }
  const lane = cfg.small_lane;
  const risky = matches(lane.risky);
  const lines = files.reduce((n, f) => n + f.additions + f.deletions, 0);
  if (files.length <= lane.max_files && lines <= lane.max_lines && !files.some(f => risky(f.path))) {
    for (const c of [...owed]) if (!lane.checks.includes(c)) owed.delete(c);
  }
  return [...owed].sort();
}

export function checkOwner(check: string, cfg: ChecksConfig): string {
  const c = cfg.checks[check];
  if (!c) throw new Error(`unknown check ${check}`);
  return c.owner;
}

export type CheckState = 'passed' | 'blocked' | 'waiting';

export function checkStatus(owed: string[], reviews: Review[], sha: string): Record<string, CheckState> {
  const out: Record<string, CheckState> = {};
  for (const check of owed) {
    const latest = reviews
      .filter(r => r.check_name === check && r.commit_sha === sha)
      .sort((a, b) => b.id - a.id)[0];
    if (!latest) out[check] = 'waiting';
    else if (latest.verdict === 'pass') out[check] = 'passed';
    else out[check] = latest.findings.length > 0 && latest.findings.every(x => x.ruling === 'refuted') ? 'passed' : 'blocked';
  }
  return out;
}

export const allPassed = (s: Record<string, CheckState>) => Object.values(s).every(v => v === 'passed');

/** Locked paths, matched without regard to case: `Company/Harness/x` is refused like `company/harness/x`. */
export function touchesLocked(files: ChangedFile[]): string[] {
  const m = picomatch(LOCKED_GLOBS, { dot: true, nocase: true });
  return files.map(f => f.path).filter(p => m(p));
}
