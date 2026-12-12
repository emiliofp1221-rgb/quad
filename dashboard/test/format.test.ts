import { describe, it, expect } from 'vitest';
import { when, clock, day, pct, tokens, elapsed, hm, hms, span, ago, usd, utcDay } from '../src/format';

describe('format', () => {
  it('writes times plainly, in the zone given', () => {
    expect(when(new Date('2026-12-17T18:00:00Z'), 'UTC')).toBe('Thu 17 Dec, 6:00 pm');
    expect(when('2026-12-10T09:05:00Z', 'UTC')).toBe('Thu 10 Dec, 9:05 am');
    expect(clock('2026-12-10T13:56:00Z', 'UTC')).toBe('1:56 pm');
    expect(day('2026-12-09')).toBe('Wed 9 Dec');
  });

  it('writes numbers short', () => {
    expect(pct(0.31)).toBe('31%');
    expect(tokens(950)).toBe('950');
    expect(tokens(310_000)).toBe('310k');
    expect(tokens(1_240_000)).toBe('1.2M');
    expect(tokens(2_000_000)).toBe('2M');
  });

  it('writes how long a shift has run', () => {
    expect(elapsed('2026-12-10T12:36:00Z', new Date('2026-12-10T13:56:30Z'))).toBe('1:20');
    expect(elapsed(null, new Date())).toBe('–');
  });

  it('writes 24-hour times for the timeline and the log', () => {
    expect(hm('2026-12-10T09:05:07Z', 'UTC')).toBe('09:05');
    expect(hm('2026-12-10T00:00:00Z', 'UTC')).toBe('00:00');
    expect(hms('2026-12-10T13:55:07Z', 'UTC')).toBe('13:55:07');
  });

  it('writes spans and relative times', () => {
    expect([30_000, 12 * 60_000, 125 * 60_000, 120 * 60_000, 50 * 3_600_000, 72 * 3_600_000].map(span)).toEqual(['30 s', '12 min', '2 h 5 min', '2 h', '2 d 2 h', '3 d']);
    const now = new Date('2026-12-10T13:56:00Z');
    expect(ago('2026-12-10T13:52:00Z', now)).toBe('4 min ago');
    expect(ago('2026-12-10T13:55:30Z', now)).toBe('just now');
    expect(ago('2026-12-10T22:00:00Z', now)).toBe('in 8 h 4 min');
  });

  it('writes dollars and UTC days', () => {
    expect([0, 0.418, 12.3, 1240.4].map(usd)).toEqual(['$0.00', '$0.42', '$12.30', '$1,240']);
    expect(utcDay(new Date('2026-12-10T23:59:00-05:00'))).toBe('2026-12-11');
  });
});
