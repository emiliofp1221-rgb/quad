import { describe, it, expect } from 'vitest';
import {
  costSummary, engineHeartbeat, engineStatus, eventWho, logPeople, needsYou, pipeline, priorityBand, shiftTimeline, sinceLastLook, timelineTicks,
  upNext, workingNow,
} from '../src/overview';
import { nameOf } from '../src/derive';
import { when } from '../src/format';
import type { Snapshot } from '../src/types';
import { LOG, NOW, ROLES, SNAP } from './fixture';

const at = (d: Date) => when(d, 'UTC');
const name = (id: string) => nameOf(id, SNAP, ROLES);
const withSettings = (s: Partial<Snapshot['settings']>): Snapshot => ({ ...SNAP, settings: { ...SNAP.settings, ...s } });
const DAY = 86_400_000;

describe('the status line', () => {
  it('says the engine is running, when the dispatcher last ran, the billing, and shifts against the limit', () => {
    expect(engineStatus(SNAP, NOW, at)).toEqual({
      state: 'running', label: 'Running', tone: 'ok', detail: 'New shifts start as jobs come up.', heldUntil: null,
      heartbeat: new Date('2026-12-10T13:52:00Z'), heartbeatText: 'Dispatcher ran 4 min ago', stale: false,
      billing: 'plan', billingText: 'Billing: Claude plan', billingWarning: null, running: 5, max: 6, week: 0.31, cap: 0.5, boosted: false,
    });
  });

  it('says when the usage gate holds new shifts, and until when', () => {
    const held = { ...SNAP, usage: SNAP.usage.map(u => (u.window_type === 'five_hour' ? { ...u, utilization: 0.56 } : u)) };
    expect(engineStatus(held, NOW, at)).toMatchObject({
      state: 'held', label: 'Held by the usage cap', tone: 'warn', heldUntil: new Date('2026-12-10T16:00:00Z'),
      detail: 'No new shifts until Thu 10 Dec, 4:00 pm: plan use is at or over the 50% cap.',
    });
    const limited = { ...SNAP, usage: SNAP.usage.map(u => (u.window_type === 'seven_day' ? { ...u, status: 'rejected' } : u)) };
    expect(engineStatus(limited, NOW, at).heldUntil).toEqual(new Date('2026-12-17T18:00:00Z'));
  });

  it('says why it is paused, before anything about the gate', () => {
    expect(engineStatus(withSettings({ paused: true, paused_reason: 'renew the token' }), NOW, at)).toMatchObject({ state: 'paused', tone: 'bad', detail: 'It paused itself: renew the token.' });
    expect(engineStatus(withSettings({ paused: true }), NOW, at).detail).toBe('You paused it. Running shifts finish; no new ones start.');
  });

  it('warns clearly while shifts are paid from API credits', () => {
    const s = engineStatus(withSettings({ auth_mode: 'credits', auth_retry_at: '2026-12-10T18:00:00Z' }), NOW, at);
    expect(s.billing).toBe('credits');
    expect(s.billingText).toBe('Billing: API credits');
    expect(s.billingWarning).toBe('Shifts are being paid from API credits, which cost real money, until Thu 10 Dec, 6:00 pm, when the engine tries the plan again.');
    expect(engineStatus(withSettings({ auth_mode: 'credits' }), NOW, at).billingWarning).toBe('Shifts are being paid from API credits, which cost real money.');
  });

  it('flags a dispatcher that has not been seen for too long', () => {
    expect(engineStatus(withSettings({ chores: { sweep: '2026-12-10T11:10:00Z' } }), NOW, at)).toMatchObject({ heartbeatText: 'Engine last seen 2 h 46 min ago', stale: true });
    expect(engineStatus(withSettings({ chores: { sweep: '2026-12-10T13:10:00Z' } }), NOW, at).stale).toBe(false);
    expect(engineStatus(withSettings({ chores: { dispatch: '2026-12-10T13:10:00Z' } }), NOW, at).stale).toBe(true);
    expect(engineStatus(withSettings({ chores: {} }), NOW, at)).toMatchObject({ heartbeat: null, heartbeatText: 'No dispatcher run recorded yet', stale: true });
  });

  it('reads the heartbeat from settings.chores, preferring a per-run stamp and ignoring anything that is not a time', () => {
    expect(engineHeartbeat(null)).toEqual({ at: null, perRun: false });
    expect(engineHeartbeat({ sweep: '2026-12-10T10:00:00Z', daily: '2026-12-10T12:00:00Z', breaker: 7, x: 'soon' }))
      .toEqual({ at: new Date('2026-12-10T12:00:00Z'), perRun: false });
    expect(engineHeartbeat({ dispatch: '2026-12-10T11:00:00Z', sweep: '2026-12-10T12:00:00Z' })).toEqual({ at: new Date('2026-12-10T11:00:00Z'), perRun: true });
  });
});

describe('needs you', () => {
  it('lists engine alerts until they are dismissed in this browser', () => {
    expect(needsYou(SNAP, 0, NOW)).toEqual([{
      key: 'alert-904', tone: 'bad', title: 'Engine alert', text: SNAP.alerts[0].body, at: '2026-12-10T03:05:00Z', href: undefined, alertId: 904,
    }]);
    expect(needsYou(SNAP, 904, NOW)).toEqual([]);
    expect(needsYou(SNAP, 0, new Date(NOW.getTime() + 8 * DAY))).toEqual([]);
  });

  it('puts a self-pause first, then paused releases, credits, failed releases and alerts', () => {
    const s = { ...withSettings({ paused: true, paused_reason: 'renew the token', releases_paused: true, releases_paused_reason: 'Deploys unseen.', auth_mode: 'credits' }),
      items: SNAP.items.map(w => (w.id === 16 ? { ...w, stage: 'broken' as const } : w)) };
    const n = needsYou(s, 0, NOW);
    expect(n.map(x => x.key)).toEqual(['paused', 'releases', 'credits', 'broken-16', 'alert-904']);
    expect(n[1].text).toBe('Deploys unseen. Work goes on, but nothing ships until a deploy is seen working.');
    expect(n[3]).toMatchObject({ title: 'Release failed: #16', text: 'Faster school search', href: '#/item/16' });
    expect(needsYou(withSettings({ paused: true }), 999, NOW)).toEqual([]); // the owner's own pause is not news
  });
});

describe('since you last looked', () => {
  it('collects releases, decisions, new items and alerts after the last visit', () => {
    const n = sinceLastLook(SNAP, new Date(NOW.getTime() - DAY));
    expect(n.releases.map(r => [r.what, r.item, r.title])).toEqual([['Released', 8, 'Clearer sign-in email']]);
    expect(n.decisions.map(d => d.text)).toEqual(['Approved: Weekly summary for counselors']);
    expect(n.items.map(w => w.id)).toEqual([15, 11]);
    expect(n.alerts.map(a => a.id)).toEqual([904]);
    expect(n.total).toBe(5);
    expect(sinceLastLook(SNAP, NOW).total).toBe(0);
  });
});

describe('working now', () => {
  it('lists only people on shift, working first, with their live tokens and model; everyone else by name', () => {
    const w = workingNow(SNAP, ROLES, NOW);
    expect(w.on.map(p => p.name)).toEqual(['CEO', 'Code reviewer', 'Engineer 1', 'Engineer 2', 'Product manager', 'Security reviewer']);
    expect(w.on.find(p => p.id === 'engineer-2')).toEqual({
      id: 'engineer-2', name: 'Engineer 2', state: 'working', stateLabel: 'Working', tone: 'ok', doing: 'Building Quad to check the change works',
      job: 'Building', item: { id: 16, title: 'Faster school search' }, onShift: '1:20', tokens: 530_000, model: 'Opus',
    });
    expect(w.on.find(p => p.id === 'security-reviewer')).toMatchObject({
      stateLabel: 'Setting up', tone: 'info', doing: 'Getting its computer ready', job: null, onShift: '–', tokens: null, model: 'Fable',
    });
    expect(w.on.find(p => p.id === 'ceo')).toMatchObject({ job: 'Weekly plan', item: null, tokens: 230_000 });
    expect(w.off).toEqual([{ id: 'chief-of-staff', name: 'Chief of staff' }, { id: 'qa-tester', name: 'QA tester' }]);
  });
});

describe('the shift timeline', () => {
  it('has a row per person who worked in the last 24 hours, by name, a bar per shift', () => {
    const rows = shiftTimeline(SNAP.shifts, NOW, name);
    expect(rows.map(r => [r.name, r.shifts])).toEqual([
      ['CEO', 2], ['Chief of staff', 1], ['Code reviewer', 1], ['Design critic', 1], ['Engineer 1', 2], ['Engineer 2', 2],
      ['Product manager', 1], ['QA tester', 1], ['Site watcher', 1],
    ]);
    const cos = rows[1].bars[0];
    expect(cos).toMatchObject({ id: 60, tone: 'ok', outcome: 'Finished', live: false, job: 'Daily summary', item: null, duration: '6 min', tokens: 95_000 });
    expect(cos.left).toBeCloseTo((484 / 1440) * 100, 6);
    expect(cos.width).toBeCloseTo((6 / 1440) * 100, 6);
    const e1 = rows[4].bars;
    expect(e1.map(b => [b.id, b.tone, b.outcome, b.live])).toEqual([[62, 'warn', 'Ran out of steps', false], [77, 'info', 'Working now', true]]);
    expect(e1[0].cost).toBe(4.12);
    expect(e1[1]).toMatchObject({ end: null, duration: '12 min' });
    expect(e1[1].left + e1[1].width).toBeCloseTo(100, 6);
    expect(rows[8].bars[0]).toMatchObject({ tone: 'bad', outcome: 'Machine problem' });
  });

  it('clips a shift that began before the window, and leaves out one that ended before it', () => {
    const early = { ...SNAP.shifts[0], id: 1, started_at: '2026-12-09T12:56:00Z', ended_at: '2026-12-09T14:56:00Z' };
    const gone = { ...SNAP.shifts[0], id: 2, started_at: '2026-12-09T10:00:00Z', ended_at: '2026-12-09T11:00:00Z' };
    const [row] = shiftTimeline([early, gone], NOW, name);
    expect(row.bars).toHaveLength(1);
    expect(row.bars[0].left).toBe(0);
    expect(row.bars[0].width).toBeCloseTo((60 / 1440) * 100, 6);
    expect(row.bars[0].duration).toBe('2 h');
  });

  it('marks every six hours', () => {
    expect(timelineTicks(NOW).map(t => [t.left, t.at.toISOString()])).toEqual([
      [0, '2026-12-09T13:56:00.000Z'], [25, '2026-12-09T19:56:00.000Z'], [50, '2026-12-10T01:56:00.000Z'], [75, '2026-12-10T07:56:00.000Z'], [100, '2026-12-10T13:56:00.000Z'],
    ]);
  });
});

describe('the pipeline', () => {
  it('counts work by stage, newest first, with checks for changes in review and shipped work from 7 days', () => {
    const p = pipeline(SNAP, NOW);
    expect(p.map(s => [s.label, s.items.map(w => w.id)])).toEqual([
      ['Debate', [10, 11]], ['Approved', [13]], ['Planning', [14]], ['Design', []], ['Build', [15, 16]], ['Review', [12]],
      ['Release failed', []], ['Shipped, 7 days', [8, 9]],
    ]);
    expect(p[5].items[0].note).toBe('2/4 checks passed');
    expect(p[7].items[0].note).toBe('bug');
    expect(p[6].tone).toBe('bad');
  });
});

describe('up next', () => {
  it('lists the queue in the order the dispatcher picks it', () => {
    const q = upNext(SNAP, NOW);
    expect(q.map(j => [j.id, j.band, j.ready, j.wait])).toEqual([
      [41, 'Check', true, 'Ready'], [46, 'Debate', true, 'Ready'], [47, 'Work', true, 'Ready'], [48, 'Routine', false, 'in 8 h 4 min'],
    ]);
    expect(q[0]).toMatchObject({ kind: 'check:security', label: 'Checking: Security', role: 'security-reviewer', item: 12, title: 'Counselor invites', priority: 20 });
    expect(q[3]).toMatchObject({ label: 'Daily summary', item: null, title: null });
  });

  it('names priority bands as jobs.ts does', () => {
    expect([10, 11, 29, 40, 50, 60, 99, undefined].map(priorityBand)).toEqual(['Release', 'Check', 'Fix', 'Debate', 'Work', 'Routine', 'Routine', '–']);
  });
});

describe('cost', () => {
  it('sums tokens and money for today and 7 days, per shipped change, and the cache read share', () => {
    const c = costSummary(SNAP, NOW);
    expect(c).toMatchObject({ money: true, tokensToday: 1_240_000, tokensWeek: 10_140_000, costToday: 4.12, shippedWeek: 2, cacheBasis: 'cache' });
    expect(c.costWeek).toBeCloseTo(5.62, 6);
    expect(c.perShipped).toBeCloseTo(2.81, 6);
    expect(c.cacheShare).toBeCloseTo(12 / 13, 6);
    expect(c.series).toHaveLength(14);
    expect(c.series[0].day).toBe('2026-11-27');
    expect(c.top.map(e => e.employee)).toEqual(['engineer-1', 'engineer-2', 'ceo']);
  });

  it('falls back to the usage report’s tokens, with no money, without a cost report', () => {
    const c = costSummary({ ...SNAP, cost: null }, NOW);
    expect(c).toMatchObject({ money: false, tokensToday: 1_240_000, tokensWeek: 3_040_000, costToday: null, costWeek: null, perShipped: null, cacheShare: null });
    expect(c.top[0]).toEqual({ employee: 'engineer-2', tokens: 2_100_000, cost: null, shifts: 9 });
    expect(c.series.filter(d => d.tokens > 0).map(d => d.day)).toEqual(['2026-12-09', '2026-12-10']);
  });

  it('uses input tokens for the cache share when the report has them', () => {
    const cost = { days: [{ day: '2026-12-10', tokens: 1, cost: 0, shifts: 1, cacheRead: 600, cacheWrite: 100, input: 300 }], employees: [], items: [] };
    expect(costSummary({ ...SNAP, cost }, NOW)).toMatchObject({ cacheShare: 0.6, cacheBasis: 'input', perShipped: 0 });
  });
});

describe('the live log', () => {
  it('knows who did each event, from its own column or its shift', () => {
    expect(eventWho(LOG[0], SNAP.shifts)).toBe('code-reviewer');
    expect(eventWho(LOG[6], SNAP.shifts)).toBe('ceo');
    expect(eventWho({ ...LOG[6], shift: 1 }, SNAP.shifts)).toBeNull();
  });

  it('offers everyone on the roster, and anyone else in the log, by name', () => {
    const p = logPeople([...LOG, { ...LOG[0], id: 1, employee: 'site-watcher' }], SNAP, ROLES);
    expect(p.map(x => x.name)).toEqual(['CEO', 'Chief of staff', 'Code reviewer', 'Engineer 1', 'Engineer 2', 'Product manager', 'QA tester', 'Security reviewer', 'Site watcher']);
  });
});
