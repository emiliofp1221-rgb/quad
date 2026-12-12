import { describe, it, expect, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchText, notebookSource } from '../src/details';
import { roster, routines } from '../src/Company';
import { ItemView, itemChange, itemCost } from '../src/Item';
import { employeeChange } from '../src/Employee';
import { TAB_CHANGES } from '../src/History';
import type { Change } from '../src/data';
import { Dashboard, type DashboardProps } from '../src/Dashboard';
import { itemStory } from '../src/story';
import { NOW, ROLES, SNAP } from './fixture';
import { DECISIONS, ITEMS, JOBS, MESSAGES, REVIEWS, SHIFTS, fixtureSource } from './fixture-detail';
import { STUB_ACTIONS } from './stub-actions';
import { html } from './html';

/** A stand-in for supabase-js that records each query and answers with its table's rows. */
function fakeDb(tables: Record<string, unknown>) {
  const calls: string[] = [];
  const query = (table: string) => {
    let one = false;
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'is', 'gte', 'or', 'order', 'limit', 'range']) {
      q[m] = (...args: unknown[]) => { calls.push(`${table}.${m}(${JSON.stringify(args)})`); return q; };
    }
    q.maybeSingle = () => { one = true; return q; };
    q.then = (ok: (r: unknown) => unknown) => {
      const rows = tables[table] ?? [];
      return Promise.resolve({ data: one ? (Array.isArray(rows) ? rows[0] ?? null : rows) : rows, error: null }).then(ok);
    };
    return q;
  };
  return { db: { from: (t: string) => query(t) } as unknown as SupabaseClient, calls };
}

describe('the detail pages’ reads', () => {
  it('reads one work item from six tables, all narrowed to it', async () => {
    const { db, calls } = fakeDb({ work_items: [ITEMS[0]], messages: [], reviews: [], decisions: [], jobs: [], shifts: [] });
    const r = await notebookSource(db).item(12);
    expect(r.item?.id).toBe(12);
    expect(r.shifts).toEqual([]);
    for (const t of ['work_items', 'messages', 'reviews', 'decisions', 'jobs']) expect(calls, t).toContain(`${t}.eq(${JSON.stringify(t === 'work_items' ? ['id', 12] : ['work_item', 12])})`);
    // Its shifts, through their jobs: an inner join, so only this item's.
    expect(calls.find(c => c.startsWith('shifts.select'))).toContain('work:jobs!inner(kind,work_item)');
    expect(calls).toContain('shifts.eq(["work.work_item",12])');
  });

  it('reads an employee’s newest shifts with their jobs, and their notebook', async () => {
    const { db, calls } = fakeDb({ shifts: [], notebooks: [{ body: 'notes', updated_at: 'x' }] });
    expect((await notebookSource(db).employee('engineer-1')).notebook?.body).toBe('notes');
    expect(calls).toContain('shifts.eq(["employee","engineer-1"])');
    expect(calls.find(c => c.startsWith('shifts.select'))).toContain('work:jobs(kind,work_item)');
    expect(calls).toContain('notebooks.eq(["employee","engineer-1"])');
  });

  it('pages through shifts, optionally for one employee', async () => {
    const { db, calls } = fakeDb({ shifts: [] });
    await notebookSource(db).shifts(2, 'ceo');
    expect(calls).toContain('shifts.range([80,119])');
    expect(calls).toContain('shifts.eq(["employee","ceo"])');
  });

  it('finds releases and reverts among item messages', async () => {
    const { db, calls } = fakeDb({ messages: [] });
    await notebookSource(db).releases();
    expect(calls.find(c => c.startsWith('messages.or'))).toContain('body.like.Released PR*');
    expect(calls.find(c => c.startsWith('messages.select'))).toContain('item:work_items(title)');
  });

  it('reads company-wide posts, and only the shifts of their authors', async () => {
    const posts = MESSAGES.filter(m => m.work_item == null).reverse();
    const { db, calls } = fakeDb({ messages: posts, shifts: [] });
    await notebookSource(db).summaries();
    expect(calls).toContain('messages.is(["work_item",null])');
    expect(calls.find(c => c.startsWith('shifts.in'))).toBe(`shifts.in(["employee",${JSON.stringify([...new Set(posts.map(p => p.author))])}])`);
  });

  it('fetches GitHub text once, and tries again after a failure', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => '' })
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => '# Handbook' });
    const url = 'https://raw.githubusercontent.com/test/once.md';
    await expect(fetchText(url, f)).rejects.toThrow('GitHub answered 404');
    expect(await fetchText(url, f)).toBe('# Handbook');
    expect(await fetchText(url, f)).toBe('# Handbook');
    expect(f).toHaveBeenCalledTimes(2);
    expect(f.mock.calls[0][1]).toMatchObject({ credentials: 'omit' });
  });

  it('the fixture source answers like the notebook does', async () => {
    const s = fixtureSource();
    expect((await s.item(12)).messages.length).toBeGreaterThan(5);
    expect((await s.item(404)).item).toBeNull();
    await expect(s.text('https://raw.githubusercontent.com/x')).rejects.toThrow('404');
  });
});

describe('pages', () => {
  const base: DashboardProps = { snap: SNAP, roles: ROLES, now: NOW, timeZone: 'UTC', actions: STUB_ACTIONS, onSignOut: () => {}, source: fixtureSource() };
  const record = (id: number) => ({ item: ITEMS.find(w => w.id === id)!, messages: MESSAGES.filter(m => m.work_item === id), reviews: REVIEWS.filter(r => r.work_item === id),
    decisions: DECISIONS.filter(d => d.work_item === id), jobs: JOBS.filter(j => j.work_item === id) });
  const shiftsOf = (id: number) => SHIFTS.filter(s => s.work?.work_item === id);

  it('tells the story of a work item, with its cost, the owner’s say, and the rulings', () => {
    const story = itemStory(record(12))!;
    const h = html(<ItemView story={story} shifts={shiftsOf(12)} now={NOW} actions={STUB_ACTIONS} name={id => id} timeZone="UTC" />);
    for (const s of ['Counselor invites', 'In review', 'Touches people’s data', 'The pitch', 'Who it helps', 'Medium (a few days)', 'The debate',
      'argues against every pitch, by design', 'The decision', 'Approved', 'counsel’s two conditions', 'The plan', 'How it will be built',
      'Round 1: Design', 'Changes asked', 'Round 2: Design', 'The code change', 'href="https://github.com/emiliofp1221-rgb/quad/pull/31"',
      'Why it’s wrong', 'What would fix it', 'Passed after appeal', 'Finding overruled', 'Checks right now', 'Reviewing now',
      'When every check passes, the engine puts it live', 'After release, the builder writes three lines', 'Not yet', 'Happening now',
      'Rulings on findings', 'Overruled a reviewer&#x27;s finding (review #3, finding 1)',
      'Your say', 'Do this next', '1 job queued for it.', 'Add a note', 'Post note', '1 note from you',
      'class="post owner"', 'Owner’s note', 'Keep the invite email to three lines.',
      'Shifts on this item', 'Building', 'Ran out of steps'])
      expect(h, s).toContain(s);
    expect(h.indexOf('The debate')).toBeLessThan(h.indexOf('The decision'));
    expect(h.indexOf('The decision')).toBeLessThan(h.indexOf('Round 1: Design'));
  });

  it('shows what an item cost, and earlier versions’ reviews apart from the current one', () => {
    expect(itemCost(shiftsOf(12))).toEqual({ shifts: 5, running: 1, tokens: 2_960_000, cost: 0 });
    expect(itemCost([{ ...SHIFTS[0], cost_usd: 1.25 }, { ...SHIFTS[1], cost_usd: undefined }]).cost).toBe(1.25);
    const h = html(<ItemView story={itemStory(record(9))!} shifts={shiftsOf(9)} now={NOW} name={id => id} timeZone="UTC" />);
    expect(h).toContain('Earlier versions: 2 reviews');
    expect(h).not.toContain('Your say'); // no actions, no controls
  });

  it('opens each page from its address, loading its data on demand', () => {
    const page = (route: DashboardProps['route']) => html(<Dashboard {...base} route={route} />);
    expect(page({ page: 'item', id: 12 })).toContain('Loading work item #12');
    const emp = page({ page: 'employee', id: 'engineer-1' });
    for (const s of ['Engineer 1', 'Working', 'What defines this role', 'Up to 150', '3 people in this role', 'Their notebook', 'Job description',
      'Past shifts', 'aria-current="page">Company']) expect(emp, s).toContain(s);
    const ceo = page({ page: 'employee', id: 'ceo' });
    expect(ceo).toContain('aria-label="Run Deciding pitches now"');
    expect(page({ page: 'employee', id: 'nobody-here' })).toContain('Nobody called “nobody-here” works here.');
    const hist = page({ page: 'history', tab: 'ideas' });
    expect(hist).toContain('aria-current="page">Idea archive');
    expect(hist).toContain('Loading the idea archive');
    const co = page({ page: 'company' });
    for (const s of ['Who works here', 'Your focus', 'Counselors first. Nothing that needs data', 'Save focus', 'The roadmap', 'Routines',
      'Run now', 'Fridays at 20:00 UTC', 'The handbook']) expect(co, s).toContain(s);
    expect(page({ page: 'missing', hash: '#/x' })).toContain('There is no page at this address.');
    // Home never waits on detail reads.
    expect(page({ page: 'overview' })).not.toContain('Loading');
    // Away from home, a paused company still says so.
    expect(html(<Dashboard {...base} snap={{ ...SNAP, settings: { ...SNAP.settings, paused: true } }} route={{ page: 'company' }} />)).toContain('The company is paused.');
  });

  it('lists every role by team, with who holds it', () => {
    const teams = roster(SNAP, ROLES, NOW);
    expect(teams.map(t => t.team)).toEqual(['leadership', 'product', 'design', 'engineering', 'review-board', 'quality']);
    const eng = teams.find(t => t.team === 'engineering')!.roles[0];
    expect(eng.people.map(p => p.id)).toEqual(['engineer-1', 'engineer-2']);
    expect(teams.find(t => t.team === 'design')!.roles[0].people).toEqual([{ id: 'design-critic', name: 'Design critic', state: 'off', stateLabel: 'Not hired yet' }]);
  });
});

describe('detail pages re-read only on their own rows', () => {
  const ch = (table: string, kind: Change['kind'], row: Record<string, unknown>): Change => ({ table, kind, row });

  it('an item page: its row, and messages, reviews, decisions and jobs on it', () => {
    const m = itemChange(12);
    expect(m(ch('work_items', 'UPDATE', { id: 12 }))).toBe(true);
    for (const t of ['messages', 'reviews', 'decisions', 'jobs']) expect(m(ch(t, 'INSERT', { work_item: 12 })), t).toBe(true);
    expect(m(ch('work_items', 'UPDATE', { id: 13 }))).toBe(false);
    expect(m(ch('messages', 'INSERT', { work_item: 13 }))).toBe(false);
    expect(m(ch('shifts', 'UPDATE', { id: 12 }))).toBe(false);
  });

  it('an employee page: their shifts starting or ending (not heartbeats), and their notebook', () => {
    const m = employeeChange('engineer-1');
    expect(m(ch('shifts', 'INSERT', { employee: 'engineer-1', ended_at: null }))).toBe(true);
    expect(m(ch('shifts', 'UPDATE', { employee: 'engineer-1', ended_at: '2026-12-10T14:00:00Z' }))).toBe(true);
    expect(m(ch('shifts', 'UPDATE', { employee: 'engineer-1', ended_at: null }))).toBe(false);
    expect(m(ch('notebooks', 'UPDATE', { employee: 'engineer-1' }))).toBe(true);
    expect(m(ch('notebooks', 'UPDATE', { employee: 'engineer-2' }))).toBe(false);
  });

  it('each history tab: only its own kind of row', () => {
    expect(TAB_CHANGES.summaries(ch('messages', 'INSERT', { work_item: null }))).toBe(true);
    expect(TAB_CHANGES.summaries(ch('messages', 'INSERT', { work_item: 3 }))).toBe(false);
    expect(TAB_CHANGES.releases(ch('messages', 'INSERT', { work_item: 3 }))).toBe(true);
    expect(TAB_CHANGES.decisions(ch('work_items', 'UPDATE', { id: 3 }))).toBe(false);
    expect(TAB_CHANGES.ideas(ch('work_items', 'UPDATE', { id: 3 }))).toBe(true);
    expect(TAB_CHANGES.changes(ch('work_items', 'UPDATE', { kind: 'idea' }))).toBe(false);
    expect(TAB_CHANGES.shifts(ch('shifts', 'UPDATE', { ended_at: null }))).toBe(false);
    expect(TAB_CHANGES.shifts(ch('shifts', 'INSERT', { ended_at: null }))).toBe(true);
  });

  it('lists every routine of every role for the company page', () => {
    expect(routines(ROLES).map(r => `${r.role}:${r.name}`)).toEqual(['ceo:decide-pitches', 'ceo:weekly-plan', 'chief-of-staff:daily-summary', 'chief-of-staff:weekly-retro']);
  });
});
