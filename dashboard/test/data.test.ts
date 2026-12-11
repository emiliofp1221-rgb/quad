import { describe, it, expect, vi, afterEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createReloadGate, loadSnapshot, loadTimeline } from '../src/data';
import { EVENTS, SNAP } from './fixture';

type Result = { data: unknown; error: { message: string } | null };

/** A stand-in for supabase-js: every query-builder call is recorded, and awaiting a query gives its table's rows. */
function fakeDb(tables: Record<string, unknown[]>, rpcs: Record<string, unknown> = {}, failing?: string) {
  const calls: string[] = [];
  const query = (table: string) => {
    let single = false;
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'order', 'limit']) {
      q[m] = (...args: unknown[]) => { calls.push(`${table}.${m}(${JSON.stringify(args)})`); return q; };
    }
    q.single = () => { single = true; return q; };
    q.then = (ok: (r: Result) => unknown, bad?: (e: unknown) => unknown) =>
      Promise.resolve<Result>(failing === table ? { data: null, error: { message: 'boom' } }
        : { data: single ? tables[table]?.[0] : tables[table] ?? [], error: null }).then(ok, bad);
    return q;
  };
  const db = { from: (t: string) => query(t), rpc: (fn: string) => Promise.resolve({ data: rpcs[fn] ?? null, error: null }) };
  return { db: db as unknown as SupabaseClient, calls };
}

const tables = {
  settings: [SNAP.settings], employees: SNAP.employees, usage: SNAP.usage, work_items: SNAP.items,
  reviews: SNAP.reviews, jobs: SNAP.jobs, decisions: SNAP.decisions,
};

describe('loadSnapshot', () => {
  it('assembles a snapshot, reading reviews only for the changes in review', async () => {
    const { db, calls } = fakeDb(tables, { usage_report: SNAP.report });
    expect(await loadSnapshot(db)).toEqual(SNAP);
    expect(calls).toContain('reviews.in(["work_item",[12]])');
    expect(calls).toContain('jobs.in(["state",["queued","running"]])');
  });

  it('skips reviews when nothing is in review', async () => {
    const { db, calls } = fakeDb({ ...tables, work_items: SNAP.items.filter(w => w.stage !== 'checks') }, { usage_report: SNAP.report });
    expect((await loadSnapshot(db)).reviews).toEqual([]);
    expect(calls.some(c => c.startsWith('reviews.'))).toBe(false);
  });

  it('names the table that failed', async () => {
    const { db } = fakeDb(tables, { usage_report: SNAP.report }, 'employees');
    await expect(loadSnapshot(db)).rejects.toThrow('employees: boom');
  });
});

describe('loadTimeline', () => {
  it("reads one employee's newest events", async () => {
    const { db, calls } = fakeDb({ events: EVENTS });
    expect(await loadTimeline(db, 'engineer-1')).toEqual(EVENTS);
    expect(calls).toContain('events.eq(["employee","engineer-1"])');
    expect(calls).toContain('events.order(["id",{"ascending":false}])');
  });
});

describe('createReloadGate', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('reloads other tables after a second, and coalesces bursts', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const g = createReloadGate(run);
    g.changed('employees'); g.changed('jobs'); g.changed('employees');
    vi.advanceTimersByTime(999);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('makes shift heartbeats wait 12 s, one reload for many, and lets another table bring it forward', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const g = createReloadGate(run);
    for (let i = 0; i < 5; i++) { g.changed('shifts'); vi.advanceTimersByTime(2000); }
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(run).toHaveBeenCalledTimes(1);
    g.changed('shifts');
    vi.advanceTimersByTime(500);
    g.changed('work_items');
    vi.advanceTimersByTime(1000);
    expect(run).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(20_000);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
