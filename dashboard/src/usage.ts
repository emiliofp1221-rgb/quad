/**
 * The governor's usage rules (company/harness/src/governor.ts: effectiveCap, current, maxUtilization), for rows as the
 * notebook's API returns them, with times as ISO strings. company/harness/test/dashboard-usage.test.ts checks they agree.
 */
export interface UsageRow { window_type: string; status: string; utilization: number | null; resets_at: string | null; updated_at: string }
export interface CapSettings {
  usage_cap: number; boost_cap: number | null; boost_until: string | null;
  auth_mode: 'subscription' | 'credits'; auth_retry_at: string | null;
}
export interface LiveWindow { type: string; status: string; util: number | null; until: Date }

const HOUR = 3_600_000;
const ms = (s: string | null) => (s == null ? null : Date.parse(s));

export const normUtil = (u: number | null) => (u == null ? null : u > 1 ? u / 100 : u);
export const boostActive = (s: CapSettings, now: Date) =>
  s.boost_cap != null && s.boost_until != null && ms(s.boost_until)! > now.getTime();
export const effectiveCap = (s: CapSettings, now: Date): number => (boostActive(s, now) ? s.boost_cap! : s.usage_cap);

/** Windows that still apply: not past their reset and, with no reset, under an hour old. None while credits mode lasts. */
export function liveWindows(now: Date, s: CapSettings, usage: UsageRow[]): LiveWindow[] {
  const t = now.getTime();
  if (s.auth_mode === 'credits' && s.auth_retry_at != null && ms(s.auth_retry_at)! > t) return [];
  return usage.flatMap(u => {
    const reset = ms(u.resets_at);
    if (reset != null && reset <= t) return [];
    const stale = ms(u.updated_at)! + HOUR;
    if (reset == null && stale <= t) return [];
    return [{ type: u.window_type, status: u.status, util: normUtil(u.utilization), until: new Date(reset ?? stale) }];
  }).sort((a, b) => a.type.localeCompare(b.type));
}

/** The highest known utilization of any live window (0 when none is known): what the gate compares with the cap. */
export const maxUtilization = (now: Date, s: CapSettings, usage: UsageRow[]) =>
  liveWindows(now, s, usage).reduce((m, w) => Math.max(m, w.util ?? 0), 0);
