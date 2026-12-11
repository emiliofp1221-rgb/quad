import { describe, it, expect } from 'vitest';
import { Dashboard, type DashboardProps } from '../src/Dashboard';
import type { Actions } from '../src/actions';
import { NOW, ROLES, SNAP } from './fixture';
import { html } from './html';

const actions: Actions = { setPaused: async () => {}, boost: async () => new Date(), endBoost: async () => {}, setCap: async () => {} };
const base: DashboardProps = { snap: SNAP, roles: ROLES, now: NOW, timeZone: 'UTC', actions, onSignOut: () => {} };
const withSettings = (s: Partial<DashboardProps['snap']['settings']>) => ({ ...SNAP, settings: { ...SNAP.settings, ...s } });

describe('Dashboard', () => {
  it('lays out board B', () => {
    const h = html(<Dashboard {...base} />);
    for (const s of ['Quad Co. control room', 'Thu 10 Dec, 1:56 pm', 'Pause company', 'Sign out', 'Working now', '5 / 8',
      'Everyone, right now', 'Engineer 2', 'Building Quad to check the change works', '#16 Faster school search', '1:20',
      'Checks before going live', '#12 Counselor invites (PR 31)', 'Reviewing now', 'Passed', 'Waiting', 'Idea board', 'Debating · 2',
      'Shipped · 2', 'Usage and limits', 'Decision log', '#13</a> · Approved: Weekly summary for counselors', 'By employee']) expect(h, s).toContain(s);
    expect(h).not.toContain('The company is paused');
    expect(h).not.toContain('Releases are paused');
    expect(h).not.toContain('recent activity');
  });

  it('says why the company paused itself', () => {
    const h = html(<Dashboard {...base} snap={withSettings({ paused: true, paused_reason: 'renew CLAUDE_CODE_OAUTH_TOKEN (or the API credits)' })} />);
    expect(h).toContain('The company is paused.');
    expect(h).toContain('It paused itself: renew CLAUDE_CODE_OAUTH_TOKEN (or the API credits). Fix that, then resume.');
    expect(h).toContain('Resume company');
  });

  it('says when the owner paused it', () => {
    expect(html(<Dashboard {...base} snap={withSettings({ paused: true })} />)).toContain('You paused it. No new shifts start until you resume.');
  });

  it('shows that releases are paused, and why', () => {
    const h = html(<Dashboard {...base} snap={withSettings({ releases_paused: true, releases_paused_reason: 'Production deploys are not reported to GitHub.' })} />);
    expect(h).toContain('Releases are paused.');
    expect(h).toContain('Production deploys are not reported to GitHub.');
  });

  it('links every name, idea and change in review to its own page', () => {
    const h = html(<Dashboard {...base} />);
    for (const s of ['href="#/employee/engineer-2"', 'href="#/item/12"', 'href="#/item/10"', 'href="#/item/13"', 'href="#/history/ideas"',
      'href="#/history/decisions"', 'href="#/history"', 'href="#/company"', 'aria-current="page">Overview']) expect(h, s).toContain(s);
  });

  it('keeps the last snapshot on screen when a reload fails', () => {
    expect(html(<Dashboard {...base} error="Failed to fetch" />)).toContain('The notebook did not answer (Failed to fetch). This is what it showed last.');
  });

  it('copes with an empty company', () => {
    const empty = { ...SNAP, employees: [], items: [], reviews: [], jobs: [], decisions: [], usage: [], report: { by_employee: [], by_task: [], by_day: [] } };
    const h = html(<Dashboard {...base} snap={empty} />);
    for (const s of ['No employees yet.', 'No change is in review.', 'No decisions yet.', 'No usage reported yet.']) expect(h, s).toContain(s);
  });
});
