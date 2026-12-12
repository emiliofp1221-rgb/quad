import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { loadRoles, roleProblems } from '../src/roles.js';
import { loadChecks, owedChecks } from '../src/checks.js';
import { systemText } from '../src/briefing.js';
import { dispatch } from '../src/dispatch.js';
import { freshNotebook, fakeGitHub } from './helpers.js';

/**
 * The company's own roster (company/roles), as CI sees it on every pull request. These rules hold whatever the HR lead
 * changes: the roster parses, agrees with checks.json, keeps the owner's decisions, and keeps every shift's fixed cost
 * small. Models and headcounts are not pinned here: the CEO may change them through the HR lead.
 */
const ROLES_DIR = new URL('../../roles/', import.meta.url).pathname;
const HANDBOOK = new URL('../../HANDBOOK.md', import.meta.url);
/** The project skills employees load with the Skill tool (.claude/skills/<name>/SKILL.md). */
const SKILLS_DIR = new URL('../../../.claude/skills/', import.meta.url);
/** A role's job description, in words (about 600 tokens): it is sent, cached, on every turn of every shift. */
const MAX_PROMPT_WORDS = 450;
/** The whole appended system prompt (handbook, shift rules, role), in characters: about 4,700 tokens. Raised from 18,000
 *  on 2026-12-12 for the rule on who writes a briefing's headings and the handbook's lines on the new roles and flow. */
const MAX_SYSTEM_CHARS = 18_800;

const roster = async () => {
  const { roles, errors } = await loadRoles(ROLES_DIR);
  return { roles, errors, checks: (await loadChecks()).checks, handbook: await readFile(HANDBOOK, 'utf8') };
};

describe('the company roster', () => {
  it('every role file parses', async () => {
    const { roles, errors } = await roster();
    expect(errors).toEqual([]);
    expect(roles.size).toBeGreaterThan(0);
  });

  it('passes the engine roster check', async () => {
    const { roles, checks } = await roster();
    expect(roleProblems(roles, checks)).toEqual([]);
  });

  it('matches checks.json: every check has its owner, and every role lists exactly the checks it owns', async () => {
    const { roles, checks } = await roster();
    for (const [check, c] of Object.entries(checks)) expect(roles.has(c.owner), `${check} is owned by ${c.owner}`).toBe(true);
    for (const r of roles.values()) {
      const owned = Object.entries(checks).filter(([, c]) => c.owner === r.id).map(([k]) => k).sort();
      expect([...r.owns_checks].sort(), r.id).toEqual(owned);
    }
  });

  it("keeps the owner's decisions: HR bills to the API credits, QA has a browser and a local database", async () => {
    const { roles } = await roster();
    expect(roles.get('hr-lead')?.billing).toBe('credits');
    expect(roles.get('qa-tester')?.needs).toEqual(expect.arrayContaining(['browser', 'local-db']));
  });

  it('keeps a build steward who can run the whole suite, and no engine-test role on the payroll', async () => {
    const { roles } = await roster();
    expect(roles.get('build-steward')?.needs).toEqual(expect.arrayContaining(['browser', 'local-db']));
    expect(roles.get('build-steward')?.routines.length).toBeGreaterThan(0);
    expect(roles.has('hello')).toBe(false);
  });

  it('points only at skills that exist, each with a name and a description', async () => {
    const { roles } = await roster();
    const named = new Set([...roles.values()].flatMap(r => [...r.prompt.matchAll(/`(quad-[a-z0-9-]+)`/g)].map(m => m[1])));
    expect(named.size).toBeGreaterThan(0);
    for (const name of named) {
      const text = await readFile(new URL(`${name}/SKILL.md`, SKILLS_DIR), 'utf8').catch(() => '');
      const front = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '';
      expect(front, `${name}: name`).toMatch(new RegExp(`^name: ${name}$`, 'm'));
      expect(front, `${name}: description`).toMatch(/^description: \S.{20,}$/m);
    }
  });

  it('sends a change to any copy constant to the copywriter', async () => {
    const cfg = await loadChecks();
    for (const path of ['src/lib/account-copy.ts', 'src/auth/authErrors.ts'])
      expect(owedChecks([{ path, additions: 1, deletions: 1 }], cfg), path).toContain('words');
  });

  it('names every routine in bold in its job description, so "do your routine" points at something', async () => {
    const { roles } = await roster();
    for (const r of roles.values()) for (const rt of r.routines)
      expect(r.prompt, `${r.id} routine ${rt.name}`).toContain(`**${rt.name}**`);
  });

  it("keeps every shift's fixed cost small", async () => {
    const { roles, handbook } = await roster();
    for (const r of roles.values()) {
      expect(r.prompt.split(/\s+/).filter(Boolean).length, `${r.id}: words`).toBeLessThanOrEqual(MAX_PROMPT_WORDS);
      expect(systemText(r, handbook).length, `${r.id}: system prompt characters`).toBeLessThanOrEqual(MAX_SYSTEM_CHARS);
    }
  });

  it('queues every routine the roster declares', async () => {
    const { roles } = await roster();
    const sql = await freshNotebook();
    // The CEO's decide-pitches is skipped on a day with nothing in debate.
    await sql.q("insert into work_items (kind, title, stage, author) values ('idea','t','debate','ceo')");
    try {
      await dispatch({ sql, gh: fakeGitHub(), roles, now: () => new Date('2027-01-06T12:00:00Z') });
      const got = (await sql.q<{ role: string; kind: string }>("select role, kind from jobs where kind like 'routine:%'"))
        .map(j => `${j.role} ${j.kind}`).sort();
      const want = [...roles.values()].flatMap(r => r.routines.map(rt => `${r.id} routine:${rt.name}`)).sort();
      expect(got).toEqual(want);
    } finally {
      await sql.end();
    }
  });
});
