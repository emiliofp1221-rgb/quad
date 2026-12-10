import type { SDKRateLimitInfo, ModelUsage } from '@anthropic-ai/claude-agent-sdk';
import type { Sql } from './db.js';
import type { Settings } from './types.js';

export interface UsageRow { window_type: string; status: string; utilization: number | null; resets_at: Date | null; updated_at: Date }
export interface Gate { open: boolean; fableOpen: boolean; reason: string; retryAt: Date | null }

const HOUR = 3_600_000;
export const normUtil = (u?: number | null) => (u == null ? null : u > 1 ? u / 100 : u);
export const resetDate = (s?: number) => (s == null ? null : new Date(s > 1e12 ? s : s * 1000));

const boosted = (s: Settings, now: Date) => s.boost_cap != null && s.boost_until != null && s.boost_until > now;
export const effectiveCap = (s: Settings, now: Date): number => (boosted(s, now) ? s.boost_cap! : s.usage_cap);

export function gate(now: Date, s: Settings, usage: UsageRow[], today: { total: number; fable: number }): Gate {
  const closed = (reason: string, retryAt: Date | null = null): Gate => ({ open: false, fableOpen: false, reason, retryAt });
  if (s.paused) return closed('paused by the owner');
  const cap = effectiveCap(s, now);
  const capText = `cap ${Math.round(cap * 100)}%${boosted(s, now) ? `, boosted until ${s.boost_until!.toISOString().slice(0, 10)}` : ''}`;
  const ignoreUsage = s.auth_mode === 'credits' && s.auth_retry_at != null && s.auth_retry_at > now;
  for (const u of ignoreUsage ? [] : usage) {
    if (u.resets_at && u.resets_at <= now) continue;
    const staleAfter = new Date(u.updated_at.getTime() + HOUR);
    if (!u.resets_at && staleAfter <= now) continue;
    const until = u.resets_at ?? staleAfter;
    const util = normUtil(u.utilization);
    if (u.status === 'rejected') return closed(`${u.window_type} limit reached`, until);
    if (u.status === 'allowed_warning' && util == null) return closed(`${u.window_type} near its limit`, until);
    if (util != null && util >= cap) return closed(`${u.window_type} at ${Math.round(util * 100)}% (${capText})`, until);
  }
  if (today.total >= s.daily_token_budget) return closed('daily token budget used', nextUtcMidnight(now));
  const fableOpen = today.fable < s.fable_daily_tokens;
  return { open: true, fableOpen, reason: fableOpen ? 'open' : 'open; fable daily share used', retryAt: null };
}

export const nextUtcMidnight = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
const utcMidnight = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

export async function getSettings(sql: Sql): Promise<Settings> {
  const [s] = await sql.q<Settings>('select * from settings where id = 1');
  return { ...s, daily_token_budget: Number(s.daily_token_budget), fable_daily_tokens: Number(s.fable_daily_tokens),
    boost_cap: s.boost_cap == null ? null : Number(s.boost_cap) };
}

export async function setBoost(sql: Sql, cap: number, now: Date): Promise<Date> {
  if (!(cap >= 0.5 && cap <= 0.9)) throw new Error(`boost cap must be between 0.5 and 0.9, got ${cap}`);
  const [r] = await sql.q<{ resets_at: Date | null }>("select resets_at from usage where window_type = 'seven_day'");
  // Ends at the next weekly reset; 7 days is a placeholder until recordRateLimit learns the real one.
  const until = r?.resets_at && r.resets_at > now ? r.resets_at : new Date(now.getTime() + 7 * 86_400_000);
  await sql.q('update settings set boost_cap = $1, boost_until = $2 where id = 1', [cap, until]);
  return until;
}

export async function clearBoost(sql: Sql): Promise<void> {
  await sql.q('update settings set boost_cap = null, boost_until = null where id = 1');
}

/**
 * Today's tokens (UTC day). A shift that hasn't ended counts as the larger of what it has used and its reservation
 * (half its token budget, stored by the shift in tokens->>'reserved'), so a burst of shifts can't all start on the same headroom.
 */
export async function tokensToday(sql: Sql, now: Date, exceptShift?: number): Promise<{ total: number; fable: number }> {
  const [t] = await sql.q<{ total: string; fable: string }>(
    `select coalesce(sum(t),0) as total, coalesce(sum(t) filter (where model = 'fable'),0) as fable from (
       select model, case when ended_at is null then greatest(total_tokens, coalesce((tokens->>'reserved')::bigint, 0)) else total_tokens end as t
         from shifts where started_at >= $1 and id <> $2) s`, [utcMidnight(now), exceptShift ?? -1]);
  return { total: Number(t.total), fable: Number(t.fable) };
}

export async function readGate(sql: Sql, now: Date): Promise<Gate> {
  const usage = await sql.q<UsageRow>('select window_type, status, utilization, resets_at, updated_at from usage');
  return gate(now, await getSettings(sql), usage, await tokensToday(sql, now));
}

/** One window of a rate_limit_event. The installed SDK's SDKRateLimitInfo doesn't declare these yet; the shapes are from the spike (SPIKE.md). */
export interface RateLimitWindow { utilization?: number; resetsAt?: number; status?: SDKRateLimitInfo['status'] }
/** What the CLI really sends: the top-level fields describe one window (five_hour in the spike); every window, with its utilization, is in unifiedWindows. */
export type RateLimitInfo = SDKRateLimitInfo & { unifiedWindows?: Record<string, RateLimitWindow | undefined> };

/**
 * One usage row per window in unifiedWindows (utilization 0–1, resetsAt in seconds), plus the top-level window when unifiedWindows
 * lacks it (or is absent). A top-level `rejected` wins over that window's own status: when in doubt, close.
 * A missing utilization keeps the last known one, and a missing resets_at the old one, only while the stored reset is still in the future.
 * `now` decides whether a reported seven_day reset may end an active boost.
 */
export async function recordRateLimit(sql: Sql, info: RateLimitInfo, now: Date = new Date()): Promise<void> {
  const top = info.rateLimitType ?? 'unknown';
  const windows = Object.entries(info.unifiedWindows ?? {}).filter((e): e is [string, RateLimitWindow] => e[1] != null);
  if (!windows.some(([type]) => type === top)) windows.push([top, info]);
  for (const [type, w] of windows) {
    // A window without its own status takes the top-level one only if the top-level fields describe that window.
    const status = type === top && info.status === 'rejected' ? 'rejected' : w.status ?? (type === top ? info.status : 'allowed');
    await sql.q(
      `insert into usage (window_type, status, utilization, resets_at, updated_at) values ($1,$2,$3,$4, now())
       on conflict (window_type) do update set status = excluded.status,
         utilization = coalesce(excluded.utilization, case when usage.resets_at is null or usage.resets_at > now() then usage.utilization end),
         resets_at = coalesce(excluded.resets_at, case when usage.resets_at > now() then usage.resets_at end), updated_at = now()`,
      [type, status, normUtil(w.utilization), resetDate(w.resetsAt)]);
  }
  // The boost ends at the next weekly reset, whatever window the event's top-level fields describe. A reset already past is ignored.
  const reset = resetDate(info.unifiedWindows?.seven_day?.resetsAt ?? (info.rateLimitType === 'seven_day' ? info.resetsAt : undefined));
  if (reset && reset > now) await sql.q('update settings set boost_until = $1 where id = 1 and boost_until is not null and boost_until > $1', [reset]);
}

export function totalTokens(mu: Record<string, ModelUsage>): number {
  return Object.values(mu).reduce((n, u) => n + u.inputTokens + u.outputTokens + u.cacheCreationInputTokens, 0);
}
