import { describe, it, expect } from 'vitest';
import { loadChecks, owedChecks, checkStatus, allPassed, touchesLocked, checkOwner } from '../src/checks.js';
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
