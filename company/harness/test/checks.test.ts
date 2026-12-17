import { describe, it, expect } from 'vitest';
import { loadChecks, owedChecks, checkStatus, allPassed, touchesLocked, checkOwner, engineWritable, refusedFiles, isCore } from '../src/checks.js';
import type { Review } from '../src/types.js';

const f = (path: string, additions = 5, deletions = 0) => ({ path, additions, deletions });
const rv = (check_name: string, verdict: 'pass' | 'block', commit_sha: string, id = 1, findings: Review['findings'] = []): Review =>
  ({ id, work_item: 1, check_name, reviewer: 'x', verdict, findings, commit_sha, created_at: new Date(id * 1000) });

const cfg = await loadChecks();

describe('checks', () => {

  it('a screen change owes design, accessibility, words, tests and code review', () => {
    const files = Array.from({ length: 4 }, (_, i) => f(`src/app/Page${i}.tsx`));
    expect(owedChecks(files, cfg)).toEqual(['accessibility', 'code-review', 'design', 'tests', 'words']);
  });

  it('a tiny non-risky change takes the small lane', () => {
    expect(owedChecks([f('src/app/PlannerPage.tsx', 10, 2)], cfg)).toEqual(['code-review', 'tests']);
  });

  it('a tiny risky change does not take the small lane', () => {
    expect(owedChecks([f('src/lib/permissions.ts', 2, 1)], cfg)).toEqual(['code-review', 'security', 'tests']);
  });

  it('a migration owes legal and security', () => {
    expect(owedChecks([f('supabase/migrations/20270101_x.sql', 80)], cfg)).toEqual(['code-review', 'legal', 'security', 'tests']);
  });

  it('role changes owe security and the CEO', () => {
    expect(owedChecks([f('company/roles/engineer.md', 50)], cfg)).toEqual(['ceo-approval', 'code-review', 'security']);
    expect(checkOwner('ceo-approval', cfg)).toBe('ceo');
  });

  it('status uses only reviews of the current commit, latest first', () => {
    const reviews = [rv('tests', 'pass', 'old', 1), rv('code-review', 'block', 'new', 2, [{ where: 'a', why: 'b', fix: 'c' }]), rv('code-review', 'pass', 'new', 3)];
    expect(checkStatus(['code-review', 'tests'], reviews, 'new')).toEqual({ 'code-review': 'passed', tests: 'waiting' });
  });

  it('a block whose findings were all refuted counts as passed', () => {
    const reviews = [rv('security', 'block', 's', 1, [{ where: 'a', why: 'b', fix: 'c', ruling: 'refuted' }])];
    const st = checkStatus(['security'], reviews, 's');
    expect(st).toEqual({ security: 'passed' });
    expect(allPassed(st)).toBe(true);
  });

  it('flags changes to locked paths', () => {
    expect(touchesLocked([f('company/harness/src/shift.ts'), f('.github/workflows/ci.yml'), f('src/a.ts')])).toEqual(['company/harness/src/shift.ts', '.github/workflows/ci.yml']);
  });

  it('flags locked paths whatever their case', () => {
    expect(touchesLocked([f('Company/Harness/src/shift.ts'), f('.GitHub/workflows/ci.yml'), f('DASHBOARD/x.html'), f('company/Checks.json')]))
      .toEqual(['Company/Harness/src/shift.ts', '.GitHub/workflows/ci.yml', 'DASHBOARD/x.html', 'company/Checks.json']);
  });

  it('flags the Claude settings every later shift loads: .claude/** and .mcp.json, whatever their case', () => {
    const paths = ['.claude/settings.json', '.claude/skills/review/SKILL.md', '.claude/settings.local.json', '.mcp.json', '.CLAUDE/Settings.json', '.MCP.json'];
    expect(touchesLocked(paths.map(p => f(p)))).toEqual(paths);
    expect(touchesLocked([f('docs/.claude-notes.md'), f('src/mcp.json'), f('docs/claude.md.txt')])).toEqual([]);
    // CLAUDE.md is loaded as instructions by every later shift on the branch, reviewers included: at any depth, any case.
    const notes = ['CLAUDE.md', 'CLAUDE.local.md', 'src/app/CLAUDE.md', 'docs/claude.md'];
    expect(touchesLocked(notes.map(p => f(p)))).toEqual(notes);
  });

  it('every changed file owes code review, docs and dotfiles included', () => {
    for (const p of ['README.md', '.env.production', '.npmrc', 'scripts/deploy.sh', 'docs/notes.txt', 'public/logo.png'])
      expect(owedChecks([f(p, 2)], cfg), p).toContain('code-review');
  });
});

describe('engine lane paths', () => {
  it('opens the non-core engine and nothing else', () => {
    for (const p of ['company/harness/src/briefing.ts', 'company/harness/src/events.ts', 'company/harness/src/signals/uptime.ts', 'company/harness/src/new-module.ts',
      'company/harness/test/briefing.test.ts', 'company/harness/test/new.test.ts'])
      expect(engineWritable(p), p).toBe(true);
    for (const p of ['company/harness/src/guards.ts', 'company/harness/src/shift.ts', 'company/harness/src/github.ts', 'company/harness/src/checks.ts',
      'company/harness/src/release.ts', 'company/harness/src/governor.ts', 'company/harness/src/db.ts', 'company/harness/src/sandbox-supabase.ts',
      'company/harness/src/watchdog.ts', 'company/harness/src/cli.ts', 'company/harness/src/dispatch.ts', 'company/harness/src/actions.ts', 'company/harness/src/office.ts',
      'company/harness/src/jobs.ts', 'company/harness/src/roles.ts', 'company/harness/src/enginejobs.ts', 'company/harness/src/nightly.ts', 'company/harness/test/dispatch.test.ts',
      'company/harness/test/guards.test.ts', 'company/harness/test/sandbox-supabase.test.ts', 'company/harness/test/helpers.ts',
      'company/harness/test/workflows.test.ts', 'company/harness/test/supabase-sql.test.ts', 'company/harness/test/probe19-cases.json',
      'company/harness/package.json', 'company/harness/package-lock.json', 'company/harness/sql/schema.sql', 'company/harness/scripts/setup-db.mjs',
      'company/harness/vitest.config.ts', 'company/harness/tsconfig.json', 'company/harness/OWNER-GUIDE.md', 'company/harness/.npmrc',
      'company/harness/src/.npmrc', 'Company/Harness/src/Guards.ts', 'company/checks.json', 'company/HANDBOOK.md', 'company/roles/ceo.md',
      '.github/workflows/ci.yml', 'dashboard/src/App.tsx', 'src/app/PlannerPage.tsx', '.claude/settings.json', 'CLAUDE.md',
      'company/harness/src/node_modules/picomatch/index.ts', 'company/harness/src/node_modules/picomatch/index.js', 'company/harness/src/guards.js',
      'company/harness/src/x.d.ts', 'company/harness/src/data.json', 'company/harness/test/fixture.sh'])
      expect(engineWritable(p), p).toBe(false);
    expect(isCore('company/harness/src/guards.ts')).toBe(true);
    expect(isCore('company/harness/src/briefing.ts')).toBe(false);
    expect(isCore('company/harness/src/actions.ts')).toBe(true);
  });

  it('refuses locked files for ordinary items and anything but the non-core engine for engine items', () => {
    expect(refusedFiles([f('src/a.ts'), f('company/harness/src/briefing.ts')], false)).toEqual(['company/harness/src/briefing.ts']);
    expect(refusedFiles([f('src/a.ts'), f('company/harness/src/briefing.ts'), f('company/harness/src/guards.ts')], true))
      .toEqual(['src/a.ts', 'company/harness/src/guards.ts']);
    expect(refusedFiles([f('company/harness/src/briefing.ts'), f('company/harness/test/briefing.test.ts')], true)).toEqual([]);
  });

  it('owes the architect engine check on every engine change', () => {
    expect(owedChecks([f('company/harness/src/briefing.ts', 1, 0)], cfg)).toEqual(['ceo-approval', 'code-review', 'engine', 'security']);
  });
});
