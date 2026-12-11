import { describe, it, expect } from 'vitest';
import { effectiveCap as engineCap, maxUtilization as engineMax, type UsageRow } from '../src/governor.js';
import type { Settings } from '../src/types.js';
import { effectiveCap, maxUtilization } from '../../../dashboard/src/usage.js';

/** The dashboard restates the governor's usage rules for API rows (ISO strings). This keeps the two in step. */
const now = new Date('2026-12-10T12:00:00Z');
const at = (h: number) => new Date(now.getTime() + h * 3_600_000);
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const base: Settings = { paused: false, usage_cap: 0.5, max_concurrent: 6, daily_token_budget: 1, fable_daily_tokens: 1,
  auth_mode: 'subscription', auth_retry_at: null, boost_cap: null, boost_until: null, shift_util_estimate: 0.05 };
const row = (type: string, util: number | null, resets: Date | null, updated = now): UsageRow =>
  ({ window_type: type, status: 'allowed', utilization: util, resets_at: resets, updated_at: updated });
const asJson = (s: Settings) => ({ usage_cap: s.usage_cap, boost_cap: s.boost_cap, boost_until: iso(s.boost_until),
  auth_mode: s.auth_mode, auth_retry_at: iso(s.auth_retry_at) });
const rowsJson = (u: UsageRow[]) => u.map(r => ({ ...r, resets_at: iso(r.resets_at), updated_at: r.updated_at.toISOString() }));

const cases: [string, Partial<Settings>, UsageRow[]][] = [
  ['no usage yet', {}, []],
  ['a live week and a five-hour window given in percent', {}, [row('seven_day', 0.31, at(100)), row('five_hour', 62, at(2))]],
  ['a window past its reset', {}, [row('five_hour', 0.9, at(-1))]],
  ['a row with no reset, over an hour old', {}, [row('five_hour', 0.7, null, at(-2))]],
  ['a fresh row with no reset', {}, [row('five_hour', 0.7, null, at(-0.5))]],
  ['credits mode, while it lasts', { auth_mode: 'credits', auth_retry_at: at(3) }, [row('seven_day', 0.8, at(50))]],
  ['an active boost', { boost_cap: 0.75, boost_until: at(24) }, []],
  ['an expired boost', { boost_cap: 0.75, boost_until: at(-1) }, []],
];

describe('the dashboard reads usage as the governor does', () => {
  it.each(cases)('%s', (_name, over, usage) => {
    const s = { ...base, ...over };
    expect(effectiveCap(asJson(s), now)).toBe(engineCap(s, now));
    expect(maxUtilization(now, asJson(s), rowsJson(usage))).toBe(engineMax(now, s, usage));
  });
});
