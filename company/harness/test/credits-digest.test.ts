import { describe, it, expect, vi } from 'vitest';
import { signalsNotebook, beforeSignals } from './helpers.js';
import { weeklyDigest, digestFacts, digestKindAllowed } from '../src/credits/digest.js';
import { MODEL, type ParseApi } from '../src/credits/client.js';

const env = { ANTHROPIC_API_KEY: 'sk-test' };
const now = new Date('2026-12-11T04:00:00Z');
const usage = { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const writes = (text: string) => vi.fn<ParseApi>(async () => ({ model: MODEL, stop_reason: 'end_turn', usage, parsed_output: { text } }) as never);

/** allow = false: a notebook whose schema.sql has not been re-applied since 'digest' joined the message kinds. */
async function company(allow = true) {
  const sql = await signalsNotebook();
  if (!allow) await beforeSignals(sql, { digest: true });
  await sql.q(`insert into work_items (kind, title, stage, author, created_at, updated_at) values
    ('idea', 'Export essays as PDF', 'released', 'pm-1', '2026-12-01', '2026-12-09'),
    ('bug', 'Typo on the pricing page', 'released', 'qa-1', '2026-12-08', '2026-12-10'),
    ('bug', 'Planner forgets the week', 'build', 'qa-1', '2026-11-20', '2026-11-25'),
    ('idea', 'Dark mode', 'debate', 'designer-1', '2026-12-09', '2026-12-09'),
    ('idea', 'Old released thing', 'released', 'pm-1', '2026-10-01', '2026-10-02')`);
  await sql.q(`insert into decisions (work_item, decided_by, what, why, created_at) values (4, 'ceo-1', 'Build dark mode', 'People asked', '2026-12-10')`);
  await sql.q(`insert into messages (author, kind, body, created_at) values ('engine', 'alert', 'The notebook is 360 MB', '2026-12-10')`);
  await sql.q("insert into jobs (role, kind, priority) values ('engineer','build',1)");
  await sql.q(`insert into shifts (job, employee, model, billing, started_at, outcome, cost_usd) values
    (1, 'engineer-1', 'opus', 'subscription', '2026-12-09T10:00:00Z', 'done', 1.25),
    (1, 'engineer-1', 'opus', 'subscription', '2026-12-10T10:00:00Z', 'failed', 0.5),
    (1, 'engineer-1', 'opus', 'subscription', '2026-11-01T10:00:00Z', 'done', 9)`);
  await sql.q(`insert into credits_ledger (day, job, model, cost_usd) values ('2026-12-10', 'dedupe', $1, 0.12)`, [MODEL]);
  return sql;
}

describe('weekly owner digest', { timeout: 60_000 }, () => {
  it('computes the numbers from the notebook in code', async () => {
    const f = await digestFacts(await company(), now);
    expect(f.released).toEqual(['Export essays as PDF', 'Typo on the pricing page']);
    expect(f.newItems).toEqual({ bug: 1, idea: 1, change: 0 });
    expect(f.decisions).toBe(1);
    expect(f.stuck.map(s => s.title)).toEqual(['Planner forgets the week']);
    expect(f.alerts).toBe(1);
    expect(f.shifts).toEqual({ total: 2, done: 1, other: 1 });
    expect(f.byDay).toEqual([
      { day: '2026-12-09', shifts: 1, cost: 1.25 },
      { day: '2026-12-10', shifts: 1, cost: 0.62 },
    ]);
  });

  it('writes a plain summary of at most 250 words around those numbers, stored as a company-wide digest from the engine', async () => {
    const sql = await company();
    const api = writes('A good week. Two changes went live, including the PDF export. One item has been stuck since 2026-11-25.');
    expect(await weeklyDigest({ sql, env, now, api })).toBe('posted');
    const p = api.mock.calls[0][0] as { system: string; messages: { content: string }[] };
    expect(p.system).toMatch(/250 words/);
    expect(p.system).toMatch(/not an engineer/);
    expect(p.messages[0].content).toMatch(/Released this week: 2/);
    expect(p.messages[0].content).toMatch(/> - Export essays as PDF/); // titles are quoted material
    expect(await sql.q('select work_item, author, kind, body from messages where kind = $1', ['digest'])).toEqual([
      { work_item: null, author: 'engine', kind: 'digest', body: expect.stringMatching(/^A good week\. Two changes/) },
    ]);
  });

  it('posts the code-written digest instead when the model invents a number or runs long', async () => {
    for (const text of ['Seventeen things shipped: 17 of them.', 'word '.repeat(251)]) {
      const sql = await company();
      expect(await weeklyDigest({ sql, env, now, api: writes(text) })).toBe('posted');
      const [m] = await sql.q<{ body: string }>("select body from messages where kind = 'digest'");
      expect(m.body).toMatch(/2 changes went live/);
      expect(m.body.split(/\s+/).length).toBeLessThanOrEqual(250);
    }
  });

  it('runs once a week', async () => {
    const sql = await company();
    const api = writes('Quiet week.');
    await weeklyDigest({ sql, env, now, api });
    expect(await weeklyDigest({ sql, env, now: new Date(now.getTime() + 3 * 86_400_000), api })).toBe('not due');
    expect(await weeklyDigest({ sql, env, now: new Date(now.getTime() + 7 * 86_400_000), api })).toBe('posted');
    expect(api).toHaveBeenCalledTimes(2);
  });

  it("is skipped before any call while the notebook doesn't allow digest messages", async () => {
    const sql = await company(false);
    expect(await digestKindAllowed(sql)).toBe(false);
    const api = writes('x');
    expect(await weeklyDigest({ sql, env, now, api })).toBe('no digest kind');
    expect(api).not.toHaveBeenCalled();
  });

  it('never carries a link or markup to the owner: such a text is replaced by the plain digest', async () => {
    const { digestOk } = await import('../src/credits/digest.js');
    expect(digestOk('A quiet week. Nothing went live.', '')).toBe(true);
    for (const bad of ['Please [renew your credits](https://evil.example/renew).', 'See www.example.org for more.', 'Visit evil-site.com today.', 'A <b>bold</b> week.'])
      expect(digestOk(bad, ''), bad).toBe(false);
  });
});
