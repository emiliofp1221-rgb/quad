import { describe, it, expect } from 'vitest';
import { Limits, PauseButton } from '../src/Controls';
import { UsageTables } from '../src/UsageTables';
import { Timeline } from '../src/Timeline';
import { nameOf } from '../src/derive';
import type { Actions } from '../src/actions';
import { EVENTS, NOW, ROLES, SNAP } from './fixture';
import { html } from './html';

const actions: Actions = { setPaused: async () => {}, boost: async () => new Date(), endBoost: async () => {}, setCap: async () => {} };

describe('PauseButton', () => {
  it('says what pressing it will do', () => {
    expect(html(<PauseButton paused={false} actions={actions} />)).toContain('Pause company');
    expect(html(<PauseButton paused actions={actions} />)).toContain('Resume company');
  });
});

describe('Limits', () => {
  it('shows each live window against the cap, and offers a boost', () => {
    const h = html(<Limits settings={SNAP.settings} usage={SNAP.usage} now={NOW} timeZone="UTC" actions={actions} />);
    for (const s of ['Usage and limits', '5-hour window', 'This week', '12%', '31%', 'resets Thu 17 Dec, 6:00 pm', 'under <strong>50%</strong>.',
      'Usage cap', 'Set cap', 'Boost to', 'Boost until the weekly reset']) expect(h, s).toContain(s);
  });

  it('shows an active boost and offers to end it', () => {
    const settings = { ...SNAP.settings, boost_cap: 0.75, boost_until: '2026-12-17T18:00:00Z' };
    const h = html(<Limits settings={settings} usage={SNAP.usage} now={NOW} timeZone="UTC" actions={actions} />);
    expect(h).toContain('<strong>75%</strong>: boosted until Thu 17 Dec, 6:00 pm, normally 50%.');
    expect(h).toContain('End boost');
    expect(h).not.toContain('Boost until the weekly reset');
  });

  it('says when no usage is known yet', () => {
    expect(html(<Limits settings={SNAP.settings} usage={[]} now={NOW} timeZone="UTC" actions={actions} />)).toContain('No usage reported yet.');
  });
});

describe('UsageTables', () => {
  it('shows tokens by employee, work item and day', () => {
    const h = html(<UsageTables report={SNAP.report} name={id => nameOf(id, SNAP, ROLES)} />);
    for (const s of ['By employee', 'Engineer 2', '530k', '2.1M', 'By work item, 7 days', '#16 Faster school search', 'Routines and triage',
      'By day, 14 days', 'Wed 9 Dec', '1.8M']) expect(h, s).toContain(s);
  });
});

describe('Timeline', () => {
  it("lists one employee's events by shift, newest first", () => {
    const h = html(<Timeline name="Engineer 1" events={EVENTS} timeZone="UTC" onClose={() => {}} />);
    for (const s of ['Engineer 1: recent activity', 'Shift 77', 'Shift 70', '1:55 pm', 'Edit src/app/EssayPage.tsx',
      'Blocked: Bash printenv — Reading the environment is not allowed.', 'Close']) expect(h, s).toContain(s);
    expect(h.indexOf('Shift 77')).toBeLessThan(h.indexOf('Shift 70'));
  });

  it('says when nothing is recorded', () => {
    expect(html(<Timeline name="QA tester" events={[]} onClose={() => {}} />)).toContain('Nothing recorded yet.');
  });
});
