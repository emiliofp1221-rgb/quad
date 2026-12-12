import { describe, it, expect } from 'vitest';
import { Composer, Concurrency, DoNext, FocusEditor, Limits, NoteBox, PauseControl, RunRoutine } from '../src/Controls';
import { Timeline } from '../src/Timeline';
import { LiveLog } from '../src/LiveLog';
import { ShiftTimeline, barText } from '../src/ShiftTimeline';
import { shiftTimeline } from '../src/overview';
import { nameOf } from '../src/derive';
import { Chip, Empty, Figure, Loading, Meter, Sparkline, Table } from '../src/ui';
import { EVENTS, LOG, NOW, ROLES, SNAP } from './fixture';
import { STUB_ACTIONS as actions } from './stub-actions';
import { html } from './html';

const name = (id: string) => nameOf(id, SNAP, ROLES);

describe('the design system’s pieces', () => {
  it('always gives a status a word, not only a colour', () => {
    expect(html(<Chip tone="bad">Failed</Chip>)).toBe('<span class="chip" data-tone="bad"><span class="chip-dot" aria-hidden="true"></span>Failed</span>');
  });

  it('shows a figure in tabular mono with its label', () => {
    const h = html(<Figure label="Tokens today" value="1.2M" sub="10M over 7 days" />);
    for (const s of ['fig-label">Tokens today', 'fig-value">1.2M', 'fig-sub">10M over 7 days']) expect(h, s).toContain(s);
  });

  it('draws a meter with a cap marker, named for screen readers', () => {
    const h = html(<Meter value={0.31} cap={0.5} label="31% used, against a cap of 50%" />);
    expect(h).toContain('role="img" aria-label="31% used, against a cap of 50%"');
    expect(h).toContain('width:31%');
    expect(h).toContain('meter-cap" style="left:50%');
    expect(html(<Meter value={1.4} label="x" />)).toContain('width:100%');
  });

  it('draws a sparkline scaled to its maximum, and copes with no data', () => {
    const h = html(<Sparkline values={[0, 5, 10]} label="Tokens" width={100} height={20} />);
    expect(h).toContain('points="0.0,18.0 50.0,10.0 100.0,2.0"');
    expect(h).toContain('aria-label="Tokens"');
    expect(html(<Sparkline values={[]} label="none" />)).not.toContain('polyline');
  });

  it('builds tables whose cells carry their column for the phone layout', () => {
    const h = html(<Table cols={[{ label: 'Who' }, { label: 'Tokens', num: true }]} rows={[{ key: 1, cells: ['CEO', '300k'] }]} caption="Top" />);
    for (const s of ['<caption>Top</caption>', '<th scope="row">CEO</th>', '<td class="n" data-label="Tokens">300k</td>', '<th scope="col" class="n">Tokens</th>'])
      expect(h, s).toContain(s);
    expect(html(<Table cols={[{ label: 'x' }]} rows={[]} empty="Nothing yet." />)).toBe('<p class="empty" role="status">Nothing yet.</p>');
  });

  it('marks empty and loading states as status for screen readers', () => {
    expect(html(<Empty>None.</Empty>)).toContain('role="status"');
    expect(html(<Loading what="shifts" />)).toContain('role="status" aria-live="polite"');
  });
});

describe('Limits', () => {
  it('shows each live window against the cap, and offers a boost', () => {
    const h = html(<Limits settings={SNAP.settings} usage={SNAP.usage} now={NOW} timeZone="UTC" actions={actions} />);
    for (const s of ['5-hour window', 'This week', '12%', '31%', 'Resets Thu 17 Dec, 6:00 pm', 'under <strong class="num">50%</strong>.',
      'Usage cap', 'Set cap', 'Boost to', 'Boost until the weekly reset']) expect(h, s).toContain(s);
  });

  it('shows an active boost and offers to end it', () => {
    const settings = { ...SNAP.settings, boost_cap: 0.75, boost_until: '2026-12-17T18:00:00Z' };
    const h = html(<Limits settings={settings} usage={SNAP.usage} now={NOW} timeZone="UTC" actions={actions} />);
    expect(h).toContain('<strong class="num">75%</strong>: boosted until Thu 17 Dec, 6:00 pm, normally 50%.');
    expect(h).toContain('End boost');
    expect(h).not.toContain('Boost until the weekly reset');
  });

  it('says when no usage is known yet', () => {
    expect(html(<Limits settings={SNAP.settings} usage={[]} now={NOW} timeZone="UTC" actions={actions} />)).toContain('No usage reported yet.');
  });
});

describe('owner controls', () => {
  it('pause asks first; resume does not', () => {
    const h = html(<PauseControl paused={false} actions={actions} />);
    expect(h).toContain('Pause company…');
    expect(h).not.toContain('Pause now');
    expect(html(<PauseControl paused actions={actions} />)).toContain('Resume company');
  });

  it('offers 1 to 10 shifts at once, with the current value chosen', () => {
    const h = html(<Concurrency value={6} actions={actions} />);
    expect(h).toContain('Shifts at once');
    expect(h).toContain('<option value="6" selected="">6</option>');
    expect(h).toContain('<option value="10">10</option>');
  });

  it('edits the focus line with a counter', () => {
    const h = html(<FocusEditor value="Counselors first." actions={actions} />);
    for (const s of ['Your focus for the company', '17/200', 'value="Counselors first."', 'Save focus', 'Clear']) expect(h, s).toContain(s);
  });

  it('files an idea or a bug with every field the engine needs', () => {
    const h = html(<Composer actions={actions} />);
    for (const s of ['type="radio"', 'An idea', 'A bug', 'Title', '0/120', 'Description', '0/4000', 'Rough size', 'Medium (a few days)',
      'Involves people’s data or accounts', 'Changes something people see', 'Nobody will ask you anything back.', 'Pitch the idea']) expect(h, s).toContain(s);
  });

  it('posts a note on an item', () => {
    const h = html(<NoteBox item={12} actions={actions} />);
    for (const s of ['Add a note', '0/2000', 'Post note']) expect(h, s).toContain(s);
  });

  it('runs a routine now, and moves an item up only when it has queued jobs', () => {
    expect(html(<RunRoutine role="chief-of-staff" name="daily-summary" label="Daily summary" actions={actions} />)).toContain('aria-label="Run Daily summary now"');
    expect(html(<DoNext item={12} queued={1} actions={actions} />)).toContain('1 job queued for it.');
    const none = html(<DoNext item={12} queued={0} actions={actions} />);
    expect(none).toContain('disabled=""');
    expect(none).toContain('Nothing is queued for this item right now.');
  });
});

describe('ShiftTimeline', () => {
  const rows = shiftTimeline(SNAP.shifts, NOW, name);

  it('labels each bar with its job, item, times, outcome, tokens and cost', () => {
    const e1 = rows.find(r => r.employee === 'engineer-1')!;
    expect(barText(e1.bars[1], 'Engineer 1', 'UTC')).toBe('Engineer 1: Building · #15 · 13:44–now (12 min) · Working now · 170k tokens');
  });

  it('draws the axis, a row per person linking to them, a legend in words, and the newest live shift by default', () => {
    const h = html(<ShiftTimeline rows={rows} now={NOW} timeZone="UTC" />);
    for (const s of ['13:56', '19:56', 'now', 'href="#/employee/engineer-1"', 'finished', 'working now', 'stopped early', 'failed',
      'Code reviewer · Checking: Code review', 'aria-pressed="false"']) expect(h, s).toContain(s);
  });

  it('says when nobody worked', () => {
    expect(html(<ShiftTimeline rows={[]} now={NOW} />)).toContain('No shifts in the last 24 hours.');
  });
});

describe('LiveLog', () => {
  it('lists every event with its time, who, kind and what', () => {
    const h = html(<LiveLog events={LOG} shifts={SNAP.shifts} people={[{ id: 'ceo', name: 'CEO' }]} name={name} timeZone="UTC" />);
    for (const s of ['13:55:40', 'href="#/employee/code-reviewer"', '<b>Read</b> src/lib/invites.ts', 'Blocked: Bash printenv',
      'data-kind="deny"', '<option value="ceo">CEO</option>', '8 of 8 events']) expect(h, s).toContain(s);
    expect(h).toContain('href="#/employee/ceo"'); // event 206 has no employee column: found through its shift
  });

  it('says when there are no events', () => {
    expect(html(<LiveLog events={[]} shifts={[]} people={[]} name={name} />)).toContain('No events yet.');
  });
});

describe('Timeline', () => {
  it("lists one employee's events by shift, newest first", () => {
    const h = html(<Timeline name="Engineer 1" events={EVENTS} timeZone="UTC" />);
    for (const s of ['Engineer 1: recent activity', 'Shift 77', 'Shift 70', '13:55:00', 'Edit src/app/EssayPage.tsx',
      'Blocked: Bash printenv — Reading the environment is not allowed.', 'denied']) expect(h, s).toContain(s);
    expect(h.indexOf('Shift 77')).toBeLessThan(h.indexOf('Shift 70'));
  });

  it('says when nothing is recorded', () => {
    expect(html(<Timeline name="QA tester" events={[]} />)).toContain('Nothing recorded yet.');
  });
});
