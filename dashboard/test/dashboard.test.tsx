import { describe, it, expect } from 'vitest';
import { Dashboard, type DashboardProps } from '../src/Dashboard';
import { LOG, NOW, ROLES, SNAP } from './fixture';
import { STUB_ACTIONS } from './stub-actions';
import { html } from './html';

const base: DashboardProps = { snap: SNAP, roles: ROLES, now: NOW, timeZone: 'UTC', actions: STUB_ACTIONS, log: LOG, onSignOut: () => {} };
const withSettings = (s: Partial<DashboardProps['snap']['settings']>) => ({ ...SNAP, settings: { ...SNAP.settings, ...s } });
const before = (h: string, a: string, b: string) => expect(h.indexOf(a), `${a} before ${b}`).toBeLessThan(h.indexOf(b));

describe('the shell', () => {
  it('has a skip link, the pages, the time, a theme toggle and sign out, and no pause button beside sign out', () => {
    const h = html(<Dashboard {...base} />);
    for (const s of ['href="#main"', 'Skip to content', 'id="main"', 'Quad Co.', 'control room', '13:56', 'Theme: system', 'Sign out',
      'aria-current="page">Home', 'href="#/history"', 'href="#/company"']) expect(h, s).toContain(s);
    const header = h.slice(0, h.indexOf('</header>'));
    expect(header).not.toContain('Pause');
  });

  it('keeps the last snapshot on screen when a reload fails', () => {
    expect(html(<Dashboard {...base} error="Failed to fetch" />)).toContain('The notebook did not answer (Failed to fetch). This is what it showed last.');
  });

  it('says there is no such page for an unknown address', () => {
    expect(html(<Dashboard {...base} route={{ page: 'missing', hash: '#/x' }} source={{} as never} />)).toContain('There is no page at this address.');
  });
});

describe('home', () => {
  it('puts the status line first, then what needs the owner, then what changed, then the rest, in that order', () => {
    const h = html(<Dashboard {...base} />);
    const order = ['Engine status', 'Needs you', 'Since you last looked', 'Working now', 'Shifts, last 24 hours', 'Pipeline', 'Up next', 'Cost', 'Engine controls', 'Live log', 'Tell the company'];
    for (let i = 1; i < order.length; i++) before(h, order[i - 1], order[i]);
  });

  it('shows the status line: running, the dispatcher, billing, shifts against the limit, plan use and the focus', () => {
    const h = html(<Dashboard {...base} />);
    for (const s of ['Running', 'Dispatcher ran 4 min ago', 'Billing: Claude plan', 'Shifts 5/6', 'Week 31% · cap 50%',
      'Your focus', 'Counselors first. Nothing that needs data we must keep correct ourselves.']) expect(h, s).toContain(s);
    expect(h).not.toContain('On API credits.');
  });

  it('warns about API credits and a held gate in the status line', () => {
    const credits = html(<Dashboard {...base} snap={withSettings({ auth_mode: 'credits' })} />);
    expect(credits).toContain('Billing: API credits');
    expect(credits).toContain('<strong>On API credits.</strong> Shifts are being paid from API credits, which cost real money.');
    const held = html(<Dashboard {...base} snap={{ ...SNAP, usage: SNAP.usage.map(u => ({ ...u, utilization: 0.6 })) }} />);
    expect(held).toContain('Held by the usage cap');
    expect(held).toContain('No new shifts until Thu 17 Dec, 6:00 pm');
  });

  it('lists engine alerts under needs you, and says so in one line when nothing needs the owner', () => {
    const h = html(<Dashboard {...base} />);
    expect(h).toContain('Engine alert');
    expect(h).toContain('Job #212 (routine:watch for site-watcher) failed twice');
    expect(h).toContain('Dismiss the alerts in this browser');
    const quiet = html(<Dashboard {...base} snap={{ ...SNAP, alerts: [] }} />);
    expect(quiet).toContain('Nothing needs you. No alerts, failed releases or paused releases.');
  });

  it('shows a self-pause and paused releases as things that need the owner', () => {
    const h = html(<Dashboard {...base} snap={withSettings({ paused: true, paused_reason: 'renew the token', releases_paused: true, releases_paused_reason: 'Deploys unseen.' })} />);
    for (const s of ['The company paused itself', 'renew the token. Fix that, then resume it under Engine controls.', 'Releases are paused',
      'Deploys unseen. Work goes on', 'Resume company']) expect(h, s).toContain(s);
  });

  it('lists what happened since the last visit (a day, the first time)', () => {
    const h = html(<Dashboard {...base} />);
    for (const s of ['1 releases · 1 decisions · 2 new items · 1 alerts', 'Released', 'Clearer sign-in email', 'Approved: Weekly summary for counselors',
      'New change', 'Essay page on phones', 'New idea', 'Parent view', 'Mark seen']) expect(h, s).toContain(s);
  });

  it('shows only the people on shift, with live tokens and model, and the rest as a count', () => {
    const h = html(<Dashboard {...base} />);
    for (const s of ['6 on shift · 2 off', 'Engineer 2', 'Building Quad to check the change works', '530k', 'Setting up', 'Getting its computer ready',
      'Fable', '2 off shift', 'Chief of staff', 'data-label="Tokens"']) expect(h, s).toContain(s);
  });

  it('draws the shift timeline with a labelled bar per shift', () => {
    const h = html(<Dashboard {...base} />);
    expect(h).toContain('12 shifts · 9 people');
    expect(h).toContain('aria-label="Chief of staff: Daily summary · 22:00–22:06 (6 min) · Finished · 95k tokens"');
    expect(h).toContain('aria-label="Engineer 1: Building · #15 · 05:00–07:30 (2 h 30 min) · Ran out of steps · 1.4M tokens · $4.12"');
  });

  it('lists the pipeline by stage and the job queue, each linking to its item', () => {
    const h = html(<Dashboard {...base} />);
    for (const s of ['Debate', 'Review', '2/4 checks passed', 'Shipped, 7 days', 'href="#/item/12"', '4 queued', 'Checking: Security',
      '#41 check:security', 'Routine', 'in 8 h 4 min', 'Idea archive']) expect(h, s).toContain(s);
  });

  it('shows cost: tokens and money today and for 7 days, per shipped change, and the cache read share', () => {
    const h = html(<Dashboard {...base} />);
    for (const s of ['Tokens today', '1.2M', '10.1M over 7 days', 'Cost today', '$4.12', '$5.62 over 7 days', 'Per shipped change', '$2.81',
      '2 shipped in 7 days', 'Cache read share', '92%', 'Top spenders, 7 days']) expect(h, s).toContain(s);
    const none = html(<Dashboard {...base} snap={{ ...SNAP, cost: null }} />);
    expect(none).toContain('Money figures appear once the notebook has its cost report.');
  });

  it('has the engine controls: limits, shifts at once, and a pause that asks first', () => {
    const h = html(<Dashboard {...base} />);
    for (const s of ['Usage cap', 'Boost until the weekly reset', 'Shifts at once', 'Pause company…']) expect(h, s).toContain(s);
    expect(h).not.toContain('Pause now');
  });

  it('shows the live log in monospace, newest first, filterable by person', () => {
    const h = html(<Dashboard {...base} />);
    for (const s of ['13:55:40', 'src/lib/invites.ts', 'npm run build', 'Everyone', '8 of 8 events', 'denied']) expect(h, s).toContain(s);
    before(h, '13:55:40', '13:45:00');
  });

  it('offers the composer to tell the company', () => {
    const h = html(<Dashboard {...base} />);
    for (const s of ['An idea', 'A bug', 'Title', 'Description', 'Rough size', 'Involves people’s data or accounts', 'Changes something people see', 'Pitch the idea'])
      expect(h, s).toContain(s);
  });

  it('copes with an empty company', () => {
    const empty = { ...SNAP, employees: [], items: [], reviews: [], jobs: [], decisions: [], usage: [], alerts: [], posts: [], shifts: [], cost: null,
      report: { by_employee: [], by_task: [], by_day: [] }, settings: { ...SNAP.settings, chores: {}, owner_focus: '' } };
    const h = html(<Dashboard {...base} snap={empty} log={[]} />);
    for (const s of ['No dispatcher run recorded yet', 'Nothing needs you.', 'Nobody is on shift.', 'No shifts in the last 24 hours.', 'The queue is empty.',
      'No usage reported yet.', 'No events yet.', 'role="status"']) expect(h, s).toContain(s);
    expect(h).not.toContain('Your focus');
  });
});
