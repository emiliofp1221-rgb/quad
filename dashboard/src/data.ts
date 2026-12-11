import { useCallback, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Decision, Employee, EventRow, Job, Review, Settings, Snapshot, UsageReport, UsageRow, WorkItem } from './types';

/** Tables whose changes reload the page (spec §7's five, plus settings, jobs, decisions and shifts, which the usage tables sum). */
export const LIVE_TABLES = ['employees', 'work_items', 'reviews', 'usage', 'settings', 'jobs', 'decisions', 'shifts'];

const SETTINGS = 'paused,paused_reason,releases_paused,releases_paused_reason,usage_cap,boost_cap,boost_until,auth_mode,auth_retry_at,max_concurrent';
const ITEMS = 'id,kind,title,stage,author,owner,size,pr,created_at,updated_at';
const JOBS = 'id,role,employee,work_item,kind,state,created_at,started_at';
const REVIEWS = 'id,work_item,check_name,reviewer,verdict,findings,commit_sha,created_at';
const EVENTS = 'id,shift,at,kind,tool,target,text';

type Res = { data: unknown; error: { message: string } | null };
function must<T>(what: string, r: Res): T {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data as T;
}

/** Everything the page shows, in one round of reads. Row-level security gives these rows to the owner only. */
export async function loadSnapshot(db: SupabaseClient): Promise<Snapshot> {
  const [settings, employees, usage, items, jobs, decisions, report] = await Promise.all([
    db.from('settings').select(SETTINGS).eq('id', 1).single(),
    db.from('employees').select('*').order('id'),
    db.from('usage').select('*'),
    db.from('work_items').select(ITEMS).order('updated_at', { ascending: false }).limit(300),
    db.from('jobs').select(JOBS).in('state', ['queued', 'running']).limit(500),
    db.from('decisions').select('*').order('id', { ascending: false }).limit(30),
    db.rpc('usage_report'),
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
  };
  const inReview = snap.items.filter(w => w.stage === 'checks').map(w => w.id);
  if (inReview.length) snap.reviews = must<Review[]>('reviews', await db.from('reviews').select(REVIEWS).in('work_item', inReview).order('id'));
  return snap;
}

/** One employee's newest events, newest first. */
export async function loadTimeline(db: SupabaseClient, employee: string): Promise<EventRow[]> {
  return must<EventRow[]>('events', await db.from('events').select(EVENTS).eq('employee', employee).order('id', { ascending: false }).limit(150));
}

let channels = 0;

/** Delays before a reload: shifts writes a heartbeat every 15 s per running shift, so those wait longer. */
export const RELOAD_DELAY_MS = 1000;
export const SHIFTS_RELOAD_DELAY_MS = 12_000;

/**
 * Coalesces change events into reloads. One reload is pending at a time; a change on `shifts` waits 12 s, any other
 * table 1 s, and a pending slow reload is brought forward when a faster change arrives.
 */
export function createReloadGate(run: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = Infinity;
  return {
    changed(table: string) {
      const at = Date.now() + (table === 'shifts' ? SHIFTS_RELOAD_DELAY_MS : RELOAD_DELAY_MS);
      if (timer !== undefined && due <= at) return;
      clearTimeout(timer);
      due = at;
      timer = setTimeout(() => { timer = undefined; due = Infinity; run(); }, at - Date.now());
    },
    cancel() { clearTimeout(timer); timer = undefined; due = Infinity; },
  };
}

/**
 * The snapshot, kept live: Realtime changes on LIVE_TABLES reload it (at most once a second, or every 12 s for `shifts`), a 60-second poll covers a
 * dropped socket, and returning to the tab reloads at once. A failed reload keeps the last snapshot and sets `error`.
 */
export function useNotebook(db: SupabaseClient) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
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
    void reload();
    const ch = db.channel(`notebook-${++channels}`);
    for (const table of LIVE_TABLES) ch.on('postgres_changes', { event: '*', schema: 'public', table }, () => gate.changed(table));
    ch.subscribe();
    const poll = setInterval(() => void reload(), 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void reload(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      gate.cancel();
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      void db.removeChannel(ch);
    };
  }, [db, reload]);

  return { snap, error, reload };
}

/** The open timeline's events, reloaded (at most once a second) as that employee's new events arrive. */
export function useTimeline(db: SupabaseClient, employee: string | null): EventRow[] {
  const [events, setEvents] = useState<EventRow[]>([]);
  useEffect(() => {
    setEvents([]);
    if (!employee) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => loadTimeline(db, employee).then(e => { if (live) setEvents(e); }, () => {});
    void load();
    const ch = db.channel(`events-${++channels}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'events', filter: `employee=eq.${employee}` },
        () => { timer ??= setTimeout(() => { timer = undefined; void load(); }, 1000); })
      .subscribe();
    return () => { live = false; clearTimeout(timer); void db.removeChannel(ch); };
  }, [db, employee]);
  return events;
}
