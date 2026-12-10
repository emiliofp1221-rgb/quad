import { describe, it, expect } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseRole, loadRoles, employeeIds, roleIdOf } from '../src/roles.js';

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

  it('rejects a bad cadence and a file name that does not match the id', () => {
    expect(() => parseRole('ceo.md', file(`id: ceo\n${base}\nroutines: [{name: daily, every: "sometimes"}]`))).toThrow();
    expect(() => parseRole('other.md', file(`id: ceo\n${base}`))).toThrow(/file name/);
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
});
