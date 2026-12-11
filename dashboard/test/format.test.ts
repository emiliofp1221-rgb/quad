import { describe, it, expect } from 'vitest';
import { when, clock, day, pct, tokens, elapsed } from '../src/format';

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
});
