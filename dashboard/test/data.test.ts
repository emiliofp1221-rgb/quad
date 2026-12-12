import { describe, it, expect, vi, afterEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { addEvents, applyChange, createBus, createReloadGate, isHeartbeat, loadLog, loadSnapshot, loadTimeline, type Change } from '../src/data';
import { EVENTS, LOG, SNAP, rawCost } from './fixture';

type Result = { data: unknown; error: { message: string } | null };

/** A stand-in for supabase-js: every query-builder call is recorded, and awaiting a query gives its table's rows. */
function fakeDb(tables: Record<string, unknown[]>, rpcs: Record<string, Result> = {}, failing?: string) {
  const calls: string[] = [];
  const query = (table: string) => {
    let single = false;
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'gte', 'order', 'limit']) {
      q[m] = (...args: unknown[]) => { calls.push(`${table}.${m}(${JSON.stringify(args)})`); return q; };
    }
    q.single = () => { single = true; return q; };
    q.then = (ok: (r: Result) => unknown, bad?: (e: unknown) => unknown) =>
      Promise.resolve<Result>(failing === table ? { data: null, error: { message: 'boom' } }
        : { data: single ? tables[table]?.[0] : tables[table] ?? [], error: null }).then(ok, bad);
    return q;
  };
  const db = { from: (t: string) => query(t), rpc: (fn: string) => Promise.resolve(rpcs[fn] ?? { data: null, error: { message: `no function ${fn}` } }) };
  return { db: db as unknown as SupabaseClient, calls };
}

const tables = {
  settings: [SNAP.settings], employees: SNAP.employees, usage: SNAP.usage, work_items: SNAP.items,
  reviews: SNAP.reviews, jobs: SNAP.jobs, decisions: SNAP.decisions, messages: SNAP.posts, shifts: SNAP.shifts,
};
const rpcs = { usage_report: { data: SNAP.report, error: null }, cost_report: { data: rawCost(), error: null } };
const NOW = new Date('2026-12-10T13:56:00Z');

describe('loadSnapshot', () => {
  it('assembles a snapshot, reading reviews only for the changes in review', async () => {
    const { db, calls } = fakeDb(tables, rpcs);
    // The fake answers every messages read with the same rows, so alerts come back as the posts here.
    expect(await loadSnapshot(db, NOW)).toEqual({ ...SNAP, alerts: SNAP.posts });
    expect(calls).toContain('reviews.in(["work_item",[12]])');
    expect(calls).toContain('jobs.in(["state",["queued","running"]])');
    expect(calls).toContain('messages.eq(["kind","alert"])');
    expect(calls).toContain('shifts.gte(["started_at","2026-12-09T11:56:00.000Z"])');
    expect(calls.find(c => c.startsWith('jobs.select'))).toContain('priority,not_before');
    expect(calls).toContain('settings.select(["*"])');
  });

  it('loads without a cost report when the notebook has none', async () => {
    const { db } = fakeDb(tables, { usage_report: rpcs.usage_report });
    expect((await loadSnapshot(db, NOW)).cost).toBeNull();
  });

  it('skips reviews when nothing is in review', async () => {
    const { db, calls } = fakeDb({ ...tables, work_items: SNAP.items.filter(w => w.stage !== 'checks') }, rpcs);
    expect((await loadSnapshot(db, NOW)).reviews).toEqual([]);
    expect(calls.some(c => c.startsWith('reviews.'))).toBe(false);
  });

  it('names the table that failed', async () => {
    const { db } = fakeDb(tables, rpcs, 'employees');
    await expect(loadSnapshot(db, NOW)).rejects.toThrow('employees: boom');
  });
});

describe('the logs', () => {
  it("reads one employee's newest events", async () => {
    const { db, calls } = fakeDb({ events: EVENTS });
    expect(await loadTimeline(db, 'engineer-1')).toEqual(EVENTS);
    expect(calls).toContain('events.eq(["employee","engineer-1"])');
    expect(calls).toContain('events.order(["id",{"ascending":false}])');
  });

  it("reads the company's newest events, with who did them", async () => {
    const { db, calls } = fakeDb({ events: LOG });
    expect(await loadLog(db)).toEqual(LOG);
    expect(calls.find(c => c.startsWith('events.select'))).toContain('employee');
    expect(calls).toContain('events.limit([300])');
  });

  it('adds new events to the top once each, newest first, keeping at most the limit', () => {
    const a = { ...EVENTS[0], id: 500 }, b = { ...EVENTS[0], id: 501 };
    expect(addEvents(EVENTS, [a, b]).map(e => e.id)).toEqual([501, 500, 103, 102, 101, 90]);
    expect(addEvents(EVENTS, [EVENTS[0]])).toBe(EVENTS);
    expect(addEvents(EVENTS, [a], 2).map(e => e.id)).toEqual([500, 103]);
  });
});

describe('realtime changes', () => {
  const ch = (table: string, kind: Change['kind'], row: Record<string, unknown>): Change => ({ table, kind, row });

  it('patches a running shift’s heartbeat in place instead of reloading', () => {
    const beat = ch('shifts', 'UPDATE', { id: 77, employee: 'engineer-1', ended_at: null, total_tokens: 250_000, turns: 30 });
    expect(isHeartbeat(beat, SNAP.shifts)).toBe(true);
    const next = applyChange(SNAP, beat);
    expect(next).not.toBe('reload');
    expect((next as typeof SNAP).shifts.find(s => s.id === 77)).toMatchObject({ total_tokens: 250_000, turns: 30 });
  });

  it('reloads when a shift starts or ends, or any other snapshot table changes', () => {
    expect(applyChange(SNAP, ch('shifts', 'UPDATE', { id: 77, ended_at: '2026-12-10T14:00:00Z' }))).toBe('reload');
    expect(applyChange(SNAP, ch('shifts', 'INSERT', { id: 99, ended_at: null }))).toBe('reload');
    expect(applyChange(SNAP, ch('shifts', 'UPDATE', { id: 12345, ended_at: null }))).toBe('reload');
    for (const t of ['employees', 'work_items', 'reviews', 'usage', 'settings', 'jobs', 'decisions']) expect(applyChange(SNAP, ch(t, 'UPDATE', { id: 1 })), t).toBe('reload');
  });

  it('adds a new post (and an alert to the alerts) without a reload', () => {
    const alert = { id: 999, work_item: null, author: 'engine', kind: 'alert', body: 'x', created_at: '2026-12-10T13:58:00Z' };
    const next = applyChange(SNAP, ch('messages', 'INSERT', alert)) as typeof SNAP;
    expect(next.posts[0].id).toBe(999);
    expect(next.alerts[0].id).toBe(999);
    const note = applyChange(SNAP, ch('messages', 'INSERT', { ...alert, id: 1000, kind: 'note' })) as typeof SNAP;
    expect(note.alerts).toBe(SNAP.alerts);
    expect(applyChange(SNAP, ch('messages', 'INSERT', { ...SNAP.posts[0] }))).toBeNull();
  });

  it('leaves the snapshot alone for events, notebooks and the roadmap', () => {
    for (const t of ['events', 'notebooks', 'roadmap']) expect(applyChange(SNAP, ch(t, 'INSERT', { id: 1 })), t).toBeNull();
  });

  it('tells every listener on the bus until it unsubscribes', () => {
    const bus = createBus();
    const got: string[] = [];
    const off = bus.subscribe(c => got.push(c.table));
    bus.emit(ch('jobs', 'INSERT', {}));
    off();
    bus.emit(ch('jobs', 'INSERT', {}));
    expect(got).toEqual(['jobs']);
  });
});

describe('createReloadGate', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('coalesces a burst of changes into one reload after the delay', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const g = createReloadGate(run, 1500, 5000);
    g.changed(); g.changed(); g.changed();
    vi.advanceTimersByTime(1499);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('never reloads twice within the gap, however many changes arrive', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const g = createReloadGate(run, 1500, 5000);
    g.changed();
    vi.advanceTimersByTime(1500); // first reload at 1.5 s
    for (let i = 0; i < 10; i++) { g.changed(); vi.advanceTimersByTime(300); }
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2000); // 6.5 s: the gap since the first reload has passed
    expect(run).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(20_000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('counts a reload made another way towards the gap', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const g = createReloadGate(run, 1500, 5000);
    g.ran();
    g.changed();
    vi.advanceTimersByTime(4999);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    g.changed();
    g.cancel();
    vi.advanceTimersByTime(60_000);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
