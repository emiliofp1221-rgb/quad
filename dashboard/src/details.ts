/**
 * Reads for the detail pages, made only when a page opens (the overview's snapshot never waits on them). Every read
 * goes through the owner's session and the notebook's owner-only row-level security, like the snapshot's.
 */
import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Decision, EmployeeRecord, EventRow, ItemRecord, Message, Notebook, Shift, WorkItem } from './types';

export const SHIFTS_PAGE = 40;
const SHIFT = 'id,employee,model,started_at,ended_at,turns,total_tokens,cost_usd,outcome,summary,work:jobs(kind,work_item)';
/** The same, only for shifts whose job is on one work item (an inner join, filtered through the alias). */
const ITEM_SHIFT = 'id,employee,model,started_at,ended_at,turns,total_tokens,cost_usd,outcome,summary,work:jobs!inner(kind,work_item)';
const ITEMS = 'id,kind,title,stage,author,owner,size,pr,created_at,updated_at';
const MESSAGE = 'id,work_item,author,kind,body,created_at';
const EVENTS = 'id,shift,at,kind,tool,target,text';

export interface HistoryData {
  summaries: { posts: Message[]; shifts: Shift[] };
  /** Also the idea archive: every item, with the verdicts that explain it. */
  decisions: { decisions: Decision[]; items: WorkItem[] };
  releases: { messages: Message[] };
  changes: { items: WorkItem[] };
  shifts: { shifts: Shift[] };
}

/** Where the detail pages get their data: the notebook in the app, fixtures in the dev preview. */
export interface Source {
  item(id: number): Promise<ItemRecord>;
  employee(id: string): Promise<EmployeeRecord>;
  shiftEvents(shift: number): Promise<EventRow[]>;
  summaries(): Promise<HistoryData['summaries']>;
  decisions(): Promise<HistoryData['decisions']>;
  releases(): Promise<HistoryData['releases']>;
  changes(): Promise<HistoryData['changes']>;
  /** One page of shifts, newest first; `employee` narrows it to one person. */
  shifts(page: number, employee?: string): Promise<Shift[]>;
  /** Public text from GitHub (a role file, the handbook). */
  text(url: string): Promise<string>;
  roadmap(): Promise<Notebook | null>;
}

type Res = { data: unknown; error: { message: string } | null };
function must<T>(what: string, r: Res): T {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data as T;
}

const fetched = new Map<string, Promise<string>>();
/** GitHub's raw files, once per page load. A failure is not cached, so a later visit tries again. */
export function fetchText(url: string, f: typeof fetch = fetch): Promise<string> {
  let p = fetched.get(url);
  if (!p) {
    p = f(url, { credentials: 'omit', referrerPolicy: 'no-referrer' }).then(async r => {
      if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
      return r.text();
    });
    p.catch(() => fetched.delete(url));
    fetched.set(url, p);
  }
  return p;
}

export function notebookSource(db: SupabaseClient): Source {
  return {
    async item(id) {
      const [item, messages, reviews, decisions, jobs, shifts] = await Promise.all([
        db.from('work_items').select('*').eq('id', id).maybeSingle(),
        db.from('messages').select(MESSAGE).eq('work_item', id).order('id').limit(500),
        db.from('reviews').select('*').eq('work_item', id).order('id').limit(500),
        db.from('decisions').select('*').eq('work_item', id).order('id').limit(200),
        db.from('jobs').select('id,role,employee,work_item,kind,state,priority,not_before,created_at,started_at').eq('work_item', id).order('id').limit(500),
        db.from('shifts').select(ITEM_SHIFT).eq('work.work_item', id).order('id').limit(500),
      ]);
      return {
        item: must('work_items', item), messages: must('messages', messages), reviews: must('reviews', reviews),
        decisions: must('decisions', decisions), jobs: must('jobs', jobs), shifts: must('shifts', shifts),
      };
    },
    async employee(id) {
      const [shifts, notebook] = await Promise.all([
        db.from('shifts').select(SHIFT).eq('employee', id).order('id', { ascending: false }).limit(SHIFTS_PAGE),
        db.from('notebooks').select('body,updated_at').eq('employee', id).maybeSingle(),
      ]);
      return { shifts: must('shifts', shifts), notebook: must('notebooks', notebook) };
    },
    async shiftEvents(shift) {
      return must('events', await db.from('events').select(EVENTS).eq('shift', shift).order('id').limit(1000));
    },
    async summaries() {
      const posts = must<Message[]>('messages', await db.from('messages').select(MESSAGE).is('work_item', null).order('id', { ascending: false }).limit(150));
      const authors = [...new Set(posts.map(p => p.author))];
      const shifts = authors.length ? must<Shift[]>('shifts', await db.from('shifts').select(SHIFT).in('employee', authors)
        .gte('started_at', new Date(Date.parse(posts[posts.length - 1].created_at) - 86_400_000).toISOString())
        .order('id', { ascending: false }).limit(1000)) : [];
      return { posts, shifts };
    },
    async decisions() {
      const [decisions, items] = await Promise.all([
        db.from('decisions').select('*').order('id', { ascending: false }).limit(1000),
        db.from('work_items').select(ITEMS).order('id', { ascending: false }).limit(1000),
      ]);
      return { decisions: must('decisions', decisions), items: must('work_items', items) };
    },
    async releases() {
      const r = await db.from('messages').select(`${MESSAGE},item:work_items(title)`).in('kind', ['summary', 'alert'])
        .or('body.like.Released PR*,body.like.Release of PR*,body.like.Reverted *,body.like.CI failed on PR*')
        .order('id', { ascending: false }).limit(300);
      return { messages: must('messages', r) };
    },
    async changes() {
      const r = await db.from('work_items').select(ITEMS).eq('kind', 'change').in('author', ['hr-lead', 'chief-of-staff'])
        .order('id', { ascending: false }).limit(300);
      return { items: must('work_items', r) };
    },
    async shifts(page, employee) {
      let q = db.from('shifts').select(SHIFT);
      if (employee) q = q.eq('employee', employee);
      return must('shifts', await q.order('id', { ascending: false }).range(page * SHIFTS_PAGE, (page + 1) * SHIFTS_PAGE - 1));
    },
    text: url => fetchText(url),
    async roadmap() {
      return must('roadmap', await db.from('roadmap').select('body,updated_at').eq('id', 1).maybeSingle());
    },
  };
}

export interface Loaded<T> { data: T | undefined; error: string | null; loading: boolean }

/**
 * Loads `key`'s data once, and again (quietly, keeping what is on screen) whenever `refresh` changes: the app passes
 * a counter from useRefresh that goes up only when this page's own rows change.
 */
export function useLoad<T>(key: string, load: () => Promise<T>, refresh?: unknown): Loaded<T> {
  const [state, setState] = useState<Loaded<T> & { key: string }>({ key, data: undefined, error: null, loading: true });
  const seq = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const shown = state.key === key ? state : { key, data: undefined, error: null, loading: true };
  useEffect(() => {
    const mine = ++seq.current;
    setState(s => (s.key === key ? { ...s, loading: true } : { key, data: undefined, error: null, loading: true }));
    loadRef.current().then(
      data => { if (mine === seq.current) setState({ key, data, error: null, loading: false }); },
      (e: unknown) => { if (mine === seq.current) setState(s => ({ ...s, key, error: e instanceof Error ? e.message : String(e), loading: false })); },
    );
  }, [key, refresh]);
  return shown;
}
