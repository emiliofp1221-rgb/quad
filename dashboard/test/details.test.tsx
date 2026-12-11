import { describe, it, expect, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchText, notebookSource } from '../src/details';
import { roster } from '../src/Company';
import { ItemView } from '../src/Item';
import { Dashboard, type DashboardProps } from '../src/Dashboard';
import { itemStory } from '../src/story';
import { NOW, ROLES, SNAP } from './fixture';
import { DECISIONS, ITEMS, JOBS, MESSAGES, REVIEWS, fixtureSource } from './fixture-detail';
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
  it('reads one work item from five tables, all narrowed to it', async () => {
    const { db, calls } = fakeDb({ work_items: [ITEMS[0]], messages: [], reviews: [], decisions: [], jobs: [] });
    const r = await notebookSource(db).item(12);
    expect(r.item?.id).toBe(12);
    for (const t of ['work_items', 'messages', 'reviews', 'decisions', 'jobs']) expect(calls, t).toContain(`${t}.eq(${JSON.stringify(t === 'work_items' ? ['id', 12] : ['work_item', 12])})`);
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
  const actions = { setPaused: async () => {}, boost: async () => new Date(), endBoost: async () => {}, setCap: async () => {} };
  const base: DashboardProps = { snap: SNAP, roles: ROLES, now: NOW, timeZone: 'UTC', actions, onSignOut: () => {}, source: fixtureSource() };

  it('tells the story of a work item', () => {
    const story = itemStory({ item: ITEMS[0], messages: MESSAGES.filter(m => m.work_item === 12), reviews: REVIEWS.filter(r => r.work_item === 12),
      decisions: DECISIONS.filter(d => d.work_item === 12), jobs: JOBS.filter(j => j.work_item === 12) })!;
    const h = html(<ItemView story={story} name={id => id} timeZone="UTC" />);
    for (const s of ['#12 Counselor invites', 'In review', 'The pitch', 'Who it helps', 'Medium (a few days)', 'The debate',
      'argues against every pitch, by design', 'The decision', 'Approved', 'counsel’s two conditions', 'The plan', 'How it will be built',
      'Round 1: Design', 'Changes asked', 'Round 2: Design', 'The code change', 'href="https://github.com/emiliofp1221-rgb/quad/pull/31"',
      'Why it’s wrong', 'What would fix it', 'Passed after appeal', 'Finding overruled', 'Checks right now', 'Reviewing now',
      'When every check passes, the release manager puts it live', 'After release, the builder writes three lines', 'Not yet', 'Happening now'])
      expect(h, s).toContain(s);
    expect(h.indexOf('The debate')).toBeLessThan(h.indexOf('The decision'));
    expect(h.indexOf('The decision')).toBeLessThan(h.indexOf('Round 1: Design'));
  });

  it('opens each page from its address, loading its data on demand', () => {
    const page = (route: DashboardProps['route']) => html(<Dashboard {...base} route={route} />);
    expect(page({ page: 'item', id: 12 })).toContain('Loading work item #12');
    const emp = page({ page: 'employee', id: 'engineer-1' });
    for (const s of ['Engineer 1', 'Working', 'What defines this role', 'Up to 150', '3 people in this role', 'Their notebook', 'Job description',
      'Past shifts', 'aria-current="page">The company']) expect(emp, s).toContain(s);
    expect(page({ page: 'employee', id: 'nobody-here' })).toContain('Nobody called “nobody-here” works here.');
    const hist = page({ page: 'history', tab: 'ideas' });
    expect(hist).toContain('aria-current="page">Idea archive');
    expect(hist).toContain('Loading the idea archive');
    expect(page({ page: 'company' })).toContain('Who works here');
    expect(page({ page: 'missing', hash: '#/x' })).toContain('There is no page at this address.');
    // The overview never waits on detail reads.
    expect(page({ page: 'overview' })).not.toContain('Loading');
  });

  it('lists every role by team, with who holds it', () => {
    const teams = roster(SNAP, ROLES, NOW);
    expect(teams.map(t => t.team)).toEqual(['leadership', 'product', 'design', 'engineering', 'review-board', 'quality']);
    const eng = teams.find(t => t.team === 'engineering')!.roles[0];
    expect(eng.people.map(p => p.id)).toEqual(['engineer-1', 'engineer-2']);
    expect(teams.find(t => t.team === 'design')!.roles[0].people).toEqual([{ id: 'design-critic', name: 'Design critic', state: 'off', stateLabel: 'Not hired yet' }]);
  });
});
