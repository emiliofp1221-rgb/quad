import { useCallback, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Decision, Employee, EventRow, Job, Message, Review, Settings, Shift, Snapshot, UsageReport, UsageRow, WorkItem } from './types';
import { parseCostReport } from './cost';

/**
 * Tables the page listens to. A change on SNAPSHOT_TABLES reloads the snapshot (coalesced); `events` and `messages`
 * inserts are added in place; a running shift's heartbeat patches its tokens in place; the rest only tell open detail
 * pages that their rows changed.
 */
export const SNAPSHOT_TABLES = ['employees', 'work_items', 'reviews', 'usage', 'settings', 'jobs', 'decisions', 'shifts'];
export const LIVE_TABLES = [...SNAPSHOT_TABLES, 'messages', 'events', 'notebooks', 'roadmap'];

const ITEMS = 'id,kind,title,stage,author,owner,size,pr,created_at,updated_at';
const JOBS = 'id,role,employee,work_item,kind,state,priority,not_before,created_at,started_at';
const REVIEWS = 'id,work_item,check_name,reviewer,verdict,findings,commit_sha,created_at';
const MESSAGE = 'id,work_item,author,kind,body,created_at';
const SHIFT = 'id,employee,model,started_at,ended_at,turns,total_tokens,cost_usd,outcome,summary,work:jobs(kind,work_item)';
export const EVENTS = 'id,shift,employee,at,kind,tool,target,text';
/** How many company-wide events the live log keeps. */
export const LOG_SIZE = 300;
const HOUR = 3_600_000;

type Res = { data: unknown; error: { message: string } | null };
function must<T>(what: string, r: Res): T {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data as T;
}

/**
 * Everything the home page shows, in one round of reads. Row-level security gives these rows to the owner only.
 * The cost report is optional: a notebook without public.cost_report() still loads, with `cost: null`.
 */
export async function loadSnapshot(db: SupabaseClient, now = new Date()): Promise<Snapshot> {
  const since = new Date(now.getTime() - 26 * HOUR).toISOString();
  const [settings, employees, usage, items, jobs, decisions, report, alerts, posts, shifts, cost] = await Promise.all([
    db.from('settings').select('*').eq('id', 1).single(),
    db.from('employees').select('*').order('id'),
    db.from('usage').select('*'),
    db.from('work_items').select(ITEMS).order('updated_at', { ascending: false }).limit(300),
    db.from('jobs').select(JOBS).in('state', ['queued', 'running']).limit(500),
    db.from('decisions').select('*').order('id', { ascending: false }).limit(30),
    db.rpc('usage_report'),
    db.from('messages').select(MESSAGE).eq('kind', 'alert').order('id', { ascending: false }).limit(20),
    db.from('messages').select(MESSAGE).order('id', { ascending: false }).limit(120),
    db.from('shifts').select(SHIFT).gte('started_at', since).order('id').limit(600),
    db.rpc('cost_report'),
  ]);
  const snap: Snapshot = {
    settings: must<Settings>('settings', settings),
    employees: must<Employee[]>('employees', employees),
    usage: must<UsageRow[]>('usage', usage),
    items: must<WorkItem[]>('work_items', items),
    reviews: [],
    jobs: must<Job[]>('jobs', jobs),
    decisions: must<Decision[]>('decisions', decisions),
    report: must<UsageReport>('usage_report', report),
    alerts: must<Message[]>('alerts', alerts),
    posts: must<Message[]>('messages', posts),
    shifts: must<Shift[]>('shifts', shifts),
    cost: cost.error ? null : parseCostReport(cost.data),
  };
  const inReview = snap.items.filter(w => w.stage === 'checks').map(w => w.id);
  if (inReview.length) snap.reviews = must<Review[]>('reviews', await db.from('reviews').select(REVIEWS).in('work_item', inReview).order('id'));
  return snap;
}

/** The company's newest events, newest first: the live log. */
export async function loadLog(db: SupabaseClient): Promise<EventRow[]> {
  return must<EventRow[]>('events', await db.from('events').select(EVENTS).order('id', { ascending: false }).limit(LOG_SIZE));
}

/** One employee's newest events, newest first. */
export async function loadTimeline(db: SupabaseClient, employee: string): Promise<EventRow[]> {
  return must<EventRow[]>('events', await db.from('events').select(EVENTS).eq('employee', employee).order('id', { ascending: false }).limit(150));
}

let channels = 0;

/** A reload waits this long after a change, and never runs within MIN_GAP_MS of the last one. */
export const RELOAD_DELAY_MS = 1500;
export const MIN_GAP_MS = 5000;

/** Coalesces change events into reloads: at most one pending, and at most one every MIN_GAP_MS. */
export function createReloadGate(run: () => void, delay = RELOAD_DELAY_MS, gap = MIN_GAP_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = -Infinity;
  return {
    changed() {
      if (timer !== undefined) return;
      const wait = Math.max(delay, last + gap - Date.now());
      timer = setTimeout(() => { timer = undefined; last = Date.now(); run(); }, wait);
    },
    /** A reload made some other way (the poll, an owner action) counts towards the gap. */
    ran() { last = Date.now(); },
    cancel() { clearTimeout(timer); timer = undefined; },
  };
}

export type ChangeKind = 'INSERT' | 'UPDATE' | 'DELETE';
/** One realtime change: the table, the row (the old row for a delete) and what happened. */
export interface Change { table: string; row: Record<string, unknown>; kind: ChangeKind }
/** Lets detail pages hear about changes to their own rows. */
export interface Bus { subscribe(fn: (c: Change) => void): () => void }
export function createBus(): Bus & { emit(c: Change): void } {
  const fns = new Set<(c: Change) => void>();
  return {
    subscribe(fn) { fns.add(fn); return () => { fns.delete(fn); }; },
    emit(c) { for (const fn of fns) fn(c); },
  };
}

/** A running shift's heartbeat (tokens so far), not a shift starting or ending: patched in place, no reload. */
export const isHeartbeat = (c: Change, known: Shift[]) =>
  c.table === 'shifts' && c.kind === 'UPDATE' && c.row.ended_at == null && known.some(s => s.id === c.row.id);

/** What a change does to the snapshot already on screen: a patched copy, 'reload', or null for no change. */
export function applyChange(snap: Snapshot, c: Change): Snapshot | 'reload' | null {
  if (c.table === 'events' || c.table === 'notebooks' || c.table === 'roadmap') return null;
  if (c.table === 'messages') {
    if (c.kind !== 'INSERT') return null;
    const m = c.row as unknown as Message;
    if (snap.posts.some(p => p.id === m.id)) return null;
    return { ...snap, posts: [m, ...snap.posts].slice(0, 200), alerts: m.kind === 'alert' ? [m, ...snap.alerts].slice(0, 40) : snap.alerts };
  }
  if (isHeartbeat(c, snap.shifts)) {
    const r = c.row as unknown as Shift;
    return { ...snap, shifts: snap.shifts.map(s => (s.id === r.id ? { ...s, total_tokens: r.total_tokens, turns: r.turns ?? s.turns } : s)) };
  }
  return SNAPSHOT_TABLES.includes(c.table) ? 'reload' : null;
}

/** Adds newly inserted events to the top of a newest-first list, without duplicates, keeping at most `max`. */
export function addEvents(list: EventRow[], fresh: EventRow[], max = LOG_SIZE): EventRow[] {
  const seen = new Set(list.map(e => e.id));
  const add = fresh.filter(e => !seen.has(e.id)).sort((a, b) => b.id - a.id);
  return add.length ? [...add, ...list].slice(0, max) : list;
}

/**
 * The snapshot and the live log, kept live. Snapshot tables reload it through the gate (one reload at most every
 * 5 s); heartbeats, new messages and new events are applied in place. A 60-second poll covers a dropped socket, and
 * returning to the tab reloads at once. A failed reload keeps the last snapshot and sets `error`.
 */
export function useNotebook(db: SupabaseClient) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [log, setLog] = useState<EventRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [bus] = useState(createBus);
  const seq = useRef(0);
  const snapRef = useRef<Snapshot | null>(null);
  snapRef.current = snap;
  const reload = useCallback(async () => {
    const mine = ++seq.current; // an older reload that finishes late must not overwrite a newer one
    try {
      const next = await loadSnapshot(db);
      if (mine !== seq.current) return;
      setSnap(next);
      setError(null);
    } catch (e) {
      if (mine === seq.current) setError(e instanceof Error ? e.message : String(e));
    }
  }, [db]);

  useEffect(() => {
    const gate = createReloadGate(() => void reload());
    const fresh = () => { gate.ran(); void reload(); void loadLog(db).then(setLog, () => {}); };
    fresh();
    const ch = db.channel(`notebook-${++channels}`);
    for (const table of LIVE_TABLES) {
      ch.on('postgres_changes', { event: '*', schema: 'public', table }, (p: { eventType: ChangeKind; new: Record<string, unknown>; old: Record<string, unknown> }) => {
        const c: Change = { table, kind: p.eventType, row: p.eventType === 'DELETE' ? p.old : p.new };
        bus.emit(c);
        if (table === 'events' && c.kind === 'INSERT') { setLog(l => addEvents(l, [c.row as unknown as EventRow])); return; }
        const cur = snapRef.current;
        if (!cur) return;
        const next = applyChange(cur, c);
        if (next === 'reload') gate.changed();
        else if (next) setSnap(next);
      });
    }
    ch.subscribe();
    const poll = setInterval(fresh, 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') fresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      gate.cancel();
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      void db.removeChannel(ch);
    };
  }, [db, reload, bus]);

  return { snap, log, error, reload, bus };
}

/**
 * A number that goes up when a change matching `match` arrives, at most once every `everyMs`: pass it to useLoad
 * as `refresh`, so a detail page re-reads only when its own rows change.
 */
export function useRefresh(bus: Bus | undefined, match: (c: Change) => boolean, everyMs = 2000): number {
  const [n, setN] = useState(0);
  const matchRef = useRef(match);
  matchRef.current = match;
  useEffect(() => {
    if (!bus) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = bus.subscribe(c => {
      if (!matchRef.current(c) || timer) return;
      timer = setTimeout(() => { timer = undefined; setN(v => v + 1); }, everyMs);
    });
    return () => { off(); clearTimeout(timer); };
  }, [bus, everyMs]);
  return n;
}

/** The open employee page's events: read once, then new ones added as they arrive on the bus. */
export function useTimeline(db: SupabaseClient, bus: Bus, employee: string | null): EventRow[] {
  const [events, setEvents] = useState<EventRow[]>([]);
  useEffect(() => {
    setEvents([]);
    if (!employee) return;
    let live = true;
    void loadTimeline(db, employee).then(e => { if (live) setEvents(e); }, () => {});
    const off = bus.subscribe(c => {
      if (c.table === 'events' && c.kind === 'INSERT' && c.row.employee === employee) setEvents(l => addEvents(l, [c.row as unknown as EventRow], 150));
    });
    return () => { live = false; off(); };
  }, [db, bus, employee]);
  return events;
}
