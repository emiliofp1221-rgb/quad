import { describe, it, expect } from 'vitest';
import { checksFor, displayName, eventText, everyone, headline, ideaColumns, windowLabel } from '../src/derive';
import { EVENTS, NOW, ROLES, SNAP } from './fixture';

describe('derive', () => {
  it('names employees by role title and number', () => {
    expect(displayName('engineer-1', 'engineer', ROLES)).toBe('Engineer 1');
    expect(displayName('chief-of-staff', 'chief-of-staff', ROLES)).toBe('Chief of staff');
    expect(displayName('user-tester', 'user-tester', ROLES)).toBe('User tester');
  });

  it('builds the headline numbers', () => {
    expect(headline(SNAP, ROLES, NOW)).toEqual([
      { label: 'Working now', value: '5 / 8', note: '1 setting up, 2 off shift' },
      { label: 'Plan used this week', value: '31%', note: 'New shifts stop at 50%' },
      { label: 'Tokens today', value: '1.2M', note: 'Most: Engineer 2' },
      { label: 'Ideas being debated', value: '2', note: '1 decision today' },
      { label: 'Changes in review', value: '1', note: '#12' },
      { label: 'Shipped this week', value: '2', note: 'None broken' },
    ]);
    const boosted = { ...SNAP, settings: { ...SNAP.settings, boost_cap: 0.75, boost_until: '2026-12-17T18:00:00Z' } };
    expect(headline(boosted, ROLES, NOW)[1].note).toBe('New shifts stop at 75% (boosted)');
  });

  it('lists everyone, working first', () => {
    const rows = everyone(SNAP, ROLES, NOW);
    expect(rows.map(r => r.name)).toEqual(['CEO', 'Code reviewer', 'Engineer 1', 'Engineer 2', 'Product manager', 'Security reviewer', 'Chief of staff', 'QA tester']);
    expect(rows.find(r => r.id === 'engineer-2')).toEqual({
      id: 'engineer-2', name: 'Engineer 2', team: 'Engineering', model: 'Opus', state: 'working', stateLabel: 'Working',
      doing: 'Building Quad to check the change works', item: '#16 Faster school search', shiftFor: '1:20', tokensToday: 530_000,
    });
    expect(rows.find(r => r.id === 'security-reviewer')).toMatchObject({ stateLabel: 'Setting up', doing: 'Getting its computer ready', item: '#12 Counselor invites', shiftFor: '–', tokensToday: 0 });
    expect(rows.find(r => r.id === 'chief-of-staff')).toMatchObject({ stateLabel: 'Off shift', doing: '', item: null, team: 'Leadership' });
  });

  it('sorts work onto the idea board, with shipped work from the last 7 days only', () => {
    const cols = ideaColumns(SNAP.items, NOW);
    expect(cols.map(c => [c.name, c.cards.map(x => x.title)])).toEqual([
      ['Debating', ['Dark mode', 'Parent view']],
      ['Approved', ['Weekly summary for counselors', 'Essay deadline reminders']],
      ['Building', ['Essay page on phones', 'Faster school search']],
      ['In review', ['Counselor invites']],
      ['Shipped', ['Clearer sign-in email', 'School list fix']],
    ]);
    expect(cols[1].cards.map(x => x.note)).toEqual(['#13 · Approved', '#14 · Planning']);
    expect(cols[4].cards[0].note).toBe('#8 · Bug');
    expect(cols.every(c => c.more === 0)).toBe(true);
  });

  it('shows each check of a change in review', () => {
    expect(checksFor(12, SNAP.reviews, SNAP.jobs)).toEqual([
      { check: 'design', label: 'Design', by: 'design-critic', state: 'passed' },
      { check: 'code-review', label: 'Code review', by: 'code-reviewer', state: 'running' },
      { check: 'security', label: 'Security', by: 'security-reviewer', state: 'waiting' },
      { check: 'tests', label: 'Tests', by: 'qa-tester', state: 'passed' },
    ]);
    expect(checksFor(12, SNAP.reviews, []).map(c => [c.check, c.state])).toEqual([['design', 'passed'], ['code-review', 'blocked'], ['tests', 'passed']]);
  });

  it('counts only reviews of the newest reviewed commit, as the engine does', () => {
    const newer = [...SNAP.reviews, { id: 9, work_item: 12, check_name: 'code-review', reviewer: 'code-reviewer', verdict: 'pass' as const, findings: [], commit_sha: 'b2', created_at: '2026-12-10T13:00:00Z' }];
    expect(checksFor(12, newer, []).map(c => [c.check, c.state])).toEqual([['design', 'waiting'], ['code-review', 'passed'], ['tests', 'waiting']]);
  });

  it('writes timeline events plainly', () => {
    expect(EVENTS.map(eventText)).toEqual([
      'Edit src/app/EssayPage.tsx',
      'The essay page needs a narrower column on phones.',
      'Blocked: Bash printenv — Reading the environment is not allowed.',
      'Finished the shift',
    ]);
  });

  it('names usage windows', () => {
    expect(['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_overage_included'].map(windowLabel))
      .toEqual(['5-hour window', 'This week', 'This week, Opus', 'Seven day overage included']);
  });
});
