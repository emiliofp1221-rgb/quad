import { describe, it, expect } from 'vitest';
import { parseCostReport } from '../src/cost';
import { rawCost } from './fixture';

describe('parseCostReport', () => {
  it('reads per-day, per-employee and per-item rows, with numbers given as strings', () => {
    const r = parseCostReport(rawCost())!;
    expect(r.days).toHaveLength(14);
    expect(r.days[13]).toEqual({ day: '2026-12-10', tokens: 1_240_000, cost: 4.12, shifts: 16, cacheRead: 7_440_000, cacheWrite: 620_000, input: null });
    expect(r.employees.map(e => [e.employee, e.tokens, e.cost])).toEqual([['engineer-1', 1_500_000, 4.12], ['engineer-2', 2_100_000, 0], ['ceo', 900_000, 0]]);
    expect(r.items[0]).toEqual({ work_item: 15, title: 'Essay page on phones', tokens: 1_550_000, cost: 4.12, shifts: 2 });
    expect(r.items.find(i => i.work_item == null)?.title).toBeNull();
  });

  it('accepts other spellings, a separate cache list, input tokens and a JSON string', () => {
    const r = parseCostReport(JSON.stringify({
      per_day: [{ date: '2026-12-10T00:00:00Z', total_tokens: 10, cost: '0.5', input_tokens: 100 }, { day: 'not a day', tokens: 5 }],
      cache: [{ day: '2026-12-10', read: 300, write: 50 }, { day: '2026-12-09', cache_read_tokens: 7 }],
      per_employee: [{ employee: 'ceo', weighted_tokens: 3, usd: 1 }, { tokens: 9 }],
      by_task: [{ item: '12', title: 'X', tokens: 1, cost_usd: 2 }],
    }))!;
    expect(r.days).toEqual([
      { day: '2026-12-09', tokens: 0, cost: 0, shifts: 0, cacheRead: 7, cacheWrite: 0, input: null },
      { day: '2026-12-10', tokens: 10, cost: 0.5, shifts: 0, cacheRead: 300, cacheWrite: 50, input: 100 },
    ]);
    expect(r.employees).toEqual([{ employee: 'ceo', tokens: 3, cost: 1, shifts: 0 }]);
    expect(r.items[0].work_item).toBe(12);
  });

  it('returns null for anything that is not a report', () => {
    for (const x of [null, undefined, 3, 'nope', '[1]', [], { hello: 1 }]) expect(parseCostReport(x), String(x)).toBeNull();
    expect(parseCostReport({ by_day: [] })).toEqual({ days: [], employees: [], items: [] });
  });
});
