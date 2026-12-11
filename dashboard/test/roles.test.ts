import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { parseRoleFront, ROLES } from '../src/roles';
import { splitFront } from '../src/roleFront';

describe('roles', () => {
  it('reads the fields the dashboard shows from a role file', () => {
    const text = '---\nid: qa-tester\ntitle: "QA tester"\nteam: quality\nmodel: sonnet\nmax_turns: 30\nshift_token_budget: 800000\n'
      + 'owns_checks: [tests]\nneeds: [browser, local-db]\nroutines:\n  - { name: sweep, every: "daily 09:00", activity_days: 1 }\n'
      + '  - { name: deep-pass, every: "weekly fri 15:00" }\n---\nYou test.';
    expect(parseRoleFront(text)).toEqual({
      id: 'qa-tester', title: 'QA tester', team: 'quality', model: 'sonnet', headcount: 1, max_turns: 30, budget: 800_000,
      routines: [{ name: 'sweep', every: 'daily 09:00' }, { name: 'deep-pass', every: 'weekly fri 15:00' }],
      owns_checks: ['tests'], needs: ['browser', 'local-db'], billing: 'subscription',
    });
    expect(parseRoleFront('no frontmatter')).toBeNull();
  });

  it('holds every role file in company/roles, read at build time', () => {
    const files = readdirSync(new URL('../../company/roles/', import.meta.url)).filter(f => f.endsWith('.md'));
    expect(files.length).toBeGreaterThan(0);
    expect(ROLES.size).toBe(files.length);
    expect(ROLES.get('chief-of-staff')?.routines?.map(r => r.name)).toContain('daily-summary');
    expect(ROLES.get('engineer')).toMatchObject({ headcount: 3, max_turns: expect.any(Number), budget: expect.any(Number) });
  });

  it('splits a role file into frontmatter and the job description', () => {
    expect(splitFront('---\nid: x\n---\n\nYou do things.\n')).toEqual({ front: 'id: x', body: 'You do things.' });
    expect(splitFront('No frontmatter.')).toEqual({ front: null, body: 'No frontmatter.' });
  });
});
