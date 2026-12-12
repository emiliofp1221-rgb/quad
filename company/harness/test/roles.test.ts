import { describe, it, expect } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseRole, loadRoles, employeeIds, roleIdOf, roleProblems, ENGINE_ROLES, RESERVED_AUTHORS } from '../src/roles.js';
import { readFile } from 'node:fs/promises';

const file = (front: string, body = 'You are a test.') => `---\n${front}\n---\n${body}\n`;
const base = 'title: Code reviewer\nteam: review-board\nmodel: opus\nmax_turns: 60\nshift_token_budget: 400000';

describe('roles', () => {
  it('parses frontmatter and prompt with defaults', () => {
    const r = parseRole('code-reviewer.md', file(`id: code-reviewer\n${base}\nowns_checks: [code-review]`));
    expect(r).toMatchObject({ id: 'code-reviewer', model: 'opus', headcount: 1, billing: 'subscription', owns_checks: ['code-review'], needs: [], routines: [] });
    expect(r.prompt).toBe('You are a test.');
  });

  it('rejects fable outside the security reviewer and the architect', () => {
    expect(() => parseRole('ceo.md', file(`id: ceo\n${base.replace('opus', 'fable')}`))).toThrow(/fable/);
    expect(parseRole('architect.md', file(`id: architect\n${base.replace('opus', 'fable')}`)).model).toBe('fable');
  });

  it('never lets a role take a reserved author name (owner, engine)', () => {
    expect(RESERVED_AUTHORS).toEqual(['owner', 'engine']);
    expect(() => parseRole('owner.md', file(`id: owner\n${base}`))).toThrow(/reserved/);
    expect(() => parseRole('engine.md', file(`id: engine\n${base}`))).toThrow(/reserved/);
    expect(parseRole('engineer.md', file(`id: engineer\n${base}`)).id).toBe('engineer');
  });

  it('rejects a bad cadence and a file name that does not match the id', () => {
    expect(() => parseRole('ceo.md', file(`id: ceo\n${base}\nroutines: [{name: daily, every: "sometimes"}]`))).toThrow();
    expect(() => parseRole('other.md', file(`id: ceo\n${base}`))).toThrow(/file name/);
  });

  it('lets a routine ask for days of company activity, and nothing unknown', () => {
    const r = parseRole('ceo.md', file(`id: ceo\n${base}\nroutines: [{name: weekly-plan, every: "weekly mon 09:00", activity_days: 7}]`));
    expect(r.routines).toEqual([{ name: 'weekly-plan', every: 'weekly mon 09:00', activity_days: 7 }]);
    expect(() => parseRole('ceo.md', file(`id: ceo\n${base}\nroutines: [{name: weekly-plan, every: "weekly mon 09:00", activity_days: 0}]`))).toThrow();
    expect(() => parseRole('ceo.md', file(`id: ceo\n${base}\nroutines: [{name: weekly-plan, every: "weekly mon 09:00", activty_days: 7}]`))).toThrow();
  });

  it('refuses local-db for a role that holds the release tool', () => {
    const rm = (needs: string) => file(`id: release-manager\n${base.replace('Code reviewer', 'Release manager')}\nneeds: [${needs}]`);
    expect(() => parseRole('release-manager.md', rm('local-db'))).toThrow(/releases may not need local-db/);
    expect(() => parseRole('release-manager.md', rm('browser, local-db'))).toThrow(/releases may not need local-db/);
    expect(parseRole('release-manager.md', rm('browser')).needs).toEqual(['browser']);
    expect(parseRole('engineer.md', file(`id: engineer\n${base}\nneeds: [local-db]`)).needs).toEqual(['local-db']);
  });

  it('loads a folder, collecting errors instead of throwing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'roles-'));
    await writeFile(join(dir, 'engineer.md'), file(`id: engineer\n${base}\nheadcount: 3`));
    await writeFile(join(dir, 'broken.md'), 'no frontmatter');
    const { roles, errors } = await loadRoles(dir);
    expect([...roles.keys()]).toEqual(['engineer']);
    expect(errors).toHaveLength(1);
    expect(employeeIds(roles.get('engineer')!)).toEqual(['engineer-1', 'engineer-2', 'engineer-3']);
    expect(roleIdOf('engineer-2')).toBe('engineer');
    expect(roleIdOf('ceo')).toBe('ceo');
  });

  it('every role file in the repo is valid', async () => {
    const { errors } = await loadRoles(new URL('../../roles/', import.meta.url).pathname);
    expect(errors).toEqual([]);
  });

  describe('I10: the roster, the engine and checks.json agree', () => {
    const r = (id: string, checks: string[] = []) => parseRole(`${id}.md`, file(`id: ${id}\n${base}\nowns_checks: [${checks.join(', ')}]`));
    const full = () => new Map(ENGINE_ROLES.map(id => [id, r(id)]));

    it('says nothing before any engine role is hired', () => {
      expect(roleProblems(new Map([['hello', r('hello')]]), { tests: { owner: 'qa-tester' } })).toEqual([]);
    });

    it('names a missing engine role, an unowned check, and a check its owner does not list', () => {
      const roles = full(); roles.delete('site-watcher');
      roles.set('code-reviewer', r('code-reviewer', ['code-review', 'tests']));
      const p = roleProblems(roles, { 'code-review': { owner: 'code-reviewer' }, tests: { owner: 'qa-tester' }, legal: { owner: 'counsel' } });
      expect(p).toEqual(expect.arrayContaining([
        'the engine needs a role file for site-watcher',
        'check tests is owned by qa-tester, which has no role file',
        'check legal is owned by counsel, whose role file does not list it in owns_checks',
        'code-reviewer lists tests in owns_checks, but checks.json gives it to qa-tester',
      ]));
      expect(p).toHaveLength(4);
    });

    it("holds for the repository's own roster", async () => {
      const { roles, errors } = await loadRoles(new URL('../../roles/', import.meta.url).pathname);
      expect(errors).toEqual([]);
      const { checks } = JSON.parse(await readFile(new URL('../../checks.json', import.meta.url).pathname, 'utf8'));
      expect(roleProblems(roles, checks)).toEqual([]);
    });
  });
});
