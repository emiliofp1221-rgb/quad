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

/**
 * The engine lane. An engine work item (work_items.engine) may change ENGINE paths: the parts of the engine the company
 * fixes itself, built by the mechanic and reviewed like any change. CORE stays owner-only for good: the guards, the
 * sandbox and the worker's isolation, secrets and tokens, the release rules and these lists, the owner's usage share,
 * the database schema, the engine's own dependencies and build setup, and the tests that hold all of those. A change
 * that touches CORE can never be released, engine item or not; the watchdog (also CORE) reverts an engine release that
 * breaks the dispatcher.
 */
const CORE_SRC = ['guards', 'isolate', 'sandbox', 'sandbox-supabase', 'shift', 'github', 'checks', 'release', 'migrations',
  'apply', 'db', 'governor', 'boost', 'watchdog',
  // The entry points every workflow runs with its secrets, and the tools, jobs and roles they hand out.
  'cli', 'dispatch', 'actions', 'office', 'jobs', 'roles', 'enginejobs', 'nightly'];
export const CORE_GLOBS = [
  ...CORE_SRC.map(n => `company/harness/src/${n}.ts`),
  ...CORE_SRC.map(n => `company/harness/test/${n}*`),
  'company/harness/test/helpers.ts', 'company/harness/test/workflows.test.ts', 'company/harness/test/supabase-sql*', 'company/harness/test/*.json',
  'company/harness/sql/**', 'company/harness/scripts/**', 'company/harness/probe/**',
  'company/harness/package.json', 'company/harness/package-lock.json', 'company/harness/tsconfig.json',
  'company/harness/vitest.config.ts', 'company/harness/*.md', 'company/harness/.*', 'company/harness/**/.*/**', 'company/harness/**/.*',
];
/** TypeScript files only: a committed src/node_modules or .js file could take over a core import. */
export const ENGINE_GLOBS = ['company/harness/src/**/*.ts', 'company/harness/test/**/*.ts'];
const NEVER_ENGINE = picomatch(['**/node_modules/**', '**/*.d.ts'], { dot: true, nocase: true });
const coreMatch = picomatch(CORE_GLOBS, { dot: true, nocase: true });
const engineMatch = picomatch(ENGINE_GLOBS, { dot: true, nocase: true });
/** True for a path an engine item may change: under ENGINE_GLOBS and not CORE. */
export const engineWritable = (path: string) => engineMatch(path) && !coreMatch(path) && !NEVER_ENGINE(path);
export const isCore = (path: string) => coreMatch(path);

/** The files a change may not carry: locked paths for an ordinary item; for an engine item, anything that is not an
 *  engine-writable path (so an engine change carries no Quad code, and never CORE). */
export function refusedFiles(files: ChangedFile[], engine: boolean): string[] {
  if (!engine) return touchesLocked(files);
  return files.map(f => f.path).filter(p => !engineWritable(p));
}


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
