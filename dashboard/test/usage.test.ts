import { describe, it, expect } from 'vitest';
import { effectiveCap, liveWindows, maxUtilization, type CapSettings, type UsageRow } from '../src/usage';

const now = new Date('2026-12-10T12:00:00Z');
const S: CapSettings = { usage_cap: 0.5, boost_cap: null, boost_until: null, auth_mode: 'subscription', auth_retry_at: null };

describe('usage', () => {
  it('uses the boost only while it lasts', () => {
    expect(effectiveCap({ ...S, boost_cap: 0.75, boost_until: '2026-12-17T18:00:00Z' }, now)).toBe(0.75);
    expect(effectiveCap({ ...S, boost_cap: 0.75, boost_until: '2026-12-10T11:00:00Z' }, now)).toBe(0.5);
  });

  it('keeps only live windows, in a stable order, reading percents as fractions', () => {
    const rows: UsageRow[] = [
      { window_type: 'seven_day', status: 'allowed', utilization: 0.31, resets_at: '2026-12-17T18:00:00Z', updated_at: '2026-12-10T11:59:00Z' },
      { window_type: 'five_hour', status: 'allowed', utilization: 62, resets_at: '2026-12-10T14:00:00Z', updated_at: '2026-12-10T11:59:00Z' },
      { window_type: 'seven_day_opus', status: 'allowed', utilization: 0.9, resets_at: '2026-12-10T11:00:00Z', updated_at: '2026-12-10T10:00:00Z' },
    ];
    expect(liveWindows(now, S, rows).map(w => [w.type, w.util])).toEqual([['five_hour', 0.62], ['seven_day', 0.31]]);
    expect(maxUtilization(now, S, rows)).toBe(0.62);
  });
});
