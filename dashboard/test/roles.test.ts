import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { parseRoleFront, ROLES } from '../src/roles';

describe('roles', () => {
  it('reads the fields the dashboard shows from a role file', () => {
    const text = '---\nid: qa-tester\ntitle: "QA tester"\nteam: quality\nmodel: sonnet\nmax_turns: 30\nroutines:\n  - name: sweep\n    every: daily 09:00\n---\nYou test.';
    expect(parseRoleFront(text)).toEqual({ id: 'qa-tester', title: 'QA tester', team: 'quality', model: 'sonnet' });
    expect(parseRoleFront('no frontmatter')).toBeNull();
  });

  it('holds every role file in company/roles, read at build time', () => {
    const files = readdirSync(new URL('../../company/roles/', import.meta.url)).filter(f => f.endsWith('.md'));
    expect(files.length).toBeGreaterThan(0);
    expect(ROLES.size).toBe(files.length);
  });
});
