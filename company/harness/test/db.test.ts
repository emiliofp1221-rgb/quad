import { describe, it, expect } from 'vitest';
import { freshNotebook } from './helpers.js';

describe('notebook', () => {
  it('creates every table with default settings', async () => {
    const sql = await freshNotebook();
    const [s] = await sql.q<{ usage_cap: number; paused: boolean }>('select usage_cap, paused from settings');
    expect(s).toEqual({ usage_cap: 0.5, paused: false });
    const [w] = await sql.q<{ id: number }>(
      "insert into work_items (kind, title, stage, author) values ('idea', 'x', 'debate', 'ceo') returning id");
    expect(w.id).toBe(1);
    const [j] = await sql.q<{ findings: unknown }>(
      "insert into reviews (work_item, check_name, reviewer, verdict, findings, commit_sha) values ($1,'tests','qa-tester','pass',$2::jsonb,'abc') returning findings",
      [1, JSON.stringify([{ where: 'a', why: 'b', fix: 'c' }])]);
    expect(j.findings).toEqual([{ where: 'a', why: 'b', fix: 'c' }]);
    await sql.end();
  });
});
