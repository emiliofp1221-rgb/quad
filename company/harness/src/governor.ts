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

/** The usage rows that still describe a live window: not past their reset, and (with no reset) under an hour old.
 *  While credits mode is active the subscription's windows don't apply. */
function current(now: Date, s: Settings, usage: UsageRow[]): (UsageRow & { until: Date; util: number | null })[] {
  if (s.auth_mode === 'credits' && s.auth_retry_at != null && s.auth_retry_at > now) return [];
  return usage.flatMap(u => {
    if (u.resets_at && u.resets_at <= now) return [];
    const staleAfter = new Date(u.updated_at.getTime() + HOUR);
    if (!u.resets_at && staleAfter <= now) return [];
    return [{ ...u, until: u.resets_at ?? staleAfter, util: normUtil(u.utilization) }];
  });
}

/** The highest known utilization of any live window (0 when none is known). */
export const maxUtilization = (now: Date, s: Settings, usage: UsageRow[]) =>
  current(now, s, usage).reduce((m, u) => Math.max(m, u.util ?? 0), 0);

/** Dispatcher headroom: another shift may start only while the highest window, plus the learned share each running
 *  shift will still use, stays under the cap. */
export const hasHeadroom = (now: Date, s: Settings, usage: UsageRow[], running: number) =>
  maxUtilization(now, s, usage) + running * s.shift_util_estimate < effectiveCap(s, now);

export function gate(now: Date, s: Settings, usage: UsageRow[], today: { total: number; fable: number }): Gate {
  const closed = (reason: string, retryAt: Date | null = null): Gate => ({ open: false, fableOpen: false, reason, retryAt });
  if (s.paused) return closed('paused by the owner');
  const cap = effectiveCap(s, now);
  const capText = `cap ${Math.round(cap * 100)}%${boosted(s, now) ? `, boosted until ${s.boost_until!.toISOString().slice(0, 10)}` : ''}`;
  for (const u of current(now, s, usage)) {
    const { until, util } = u;
    if (u.status === 'rejected') return closed(`${u.window_type} limit reached`, until);
    if (u.status === 'allowed_warning' && util == null) return closed(`${u.window_type} near its limit`, until);
    if (util != null && util >= cap) return closed(`${u.window_type} at ${Math.round(util * 100)}% (${capText})`, until);
  }
  if (today.total >= s.daily_token_budget) return closed('daily token budget used', nextUtcMidnight(now));
  const fableOpen = today.fable < s.fable_daily_tokens;
  return { open: true, fableOpen, reason: fableOpen ? 'open' : 'open; fable daily share used', retryAt: null };
}

export const nextUtcMidnight = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
export const utcMidnight = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

export async function getSettings(sql: Sql): Promise<Settings> {
  const [s] = await sql.q<Settings>('select * from settings where id = 1');
  return { ...s, daily_token_budget: Number(s.daily_token_budget), fable_daily_tokens: Number(s.fable_daily_tokens),
    boost_cap: s.boost_cap == null ? null : Number(s.boost_cap), shift_util_estimate: Number(s.shift_util_estimate ?? 0.05) };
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

export const readUsage = (sql: Sql) => sql.q<UsageRow>('select window_type, status, utilization, resets_at, updated_at from usage');

/** The gate as the notebook has it now. `own`: a running shift asking about itself, counted at what it has really used
 *  rather than its reservation, so its own reservation can't stop it. */
export async function readGate(sql: Sql, now: Date, own?: { shift: number; tokens: number }): Promise<Gate> {
  const today = await tokensToday(sql, now, own?.shift);
  return gate(now, await getSettings(sql), await readUsage(sql), own ? { ...today, total: today.total + own.tokens } : today);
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

/** Cache reads cost a tenth of an input token and are by far the largest volume in a long session, so they count at
 *  this weight: a shift's budget then bounds what it really uses. */
export const CACHE_READ_WEIGHT = 0.1;

/** A shift's tokens as every budget and cap counts them: input, output and cache writes, plus cache reads at a tenth. */
export function weightedTokens(u: { input?: number; output?: number; cacheWrite?: number; cacheRead?: number }): number {
  return Math.round((u.input ?? 0) + (u.output ?? 0) + (u.cacheWrite ?? 0) + CACHE_READ_WEIGHT * (u.cacheRead ?? 0));
}

export function totalTokens(mu: Record<string, ModelUsage>): number {
  return Object.values(mu).reduce((n, u) => n + weightedTokens({ input: u.inputTokens, output: u.outputTokens,
    cacheWrite: u.cacheCreationInputTokens, cacheRead: u.cacheReadInputTokens }), 0);
}

interface UtilSample { util: number; reset: string; tokens: number }
const EST_MIN = 0.005, EST_MAX = 0.5;

/**
 * Learns settings.shift_util_estimate, the share of the five-hour window one shift uses. Two readings of the same
 * five-hour window give the tokens one utilization point costs (company tokens counted between them, over the rise);
 * an average recent shift's tokens over that is one shift's share. It moves a third of the way each time, within
 * 0.5%–50%. Other use of the account (the owner's own) also raises utilization, which only makes the estimate safer.
 */
export async function learnShiftEstimate(sql: Sql, info: RateLimitInfo, now: Date = new Date()): Promise<void> {
  const w = info.unifiedWindows?.five_hour ?? (info.rateLimitType === 'five_hour' ? info : undefined);
  const util = normUtil(w?.utilization), reset = resetDate(w?.resetsAt);
  if (util == null || !reset || reset <= now) return;
  const [s] = await sql.q<{ est: number; sample: UtilSample | null }>('select shift_util_estimate as est, util_sample as sample from settings where id = 1');
  const [{ tokens }] = await sql.q<{ tokens: string }>('select coalesce(sum(total_tokens), 0) as tokens from shifts');
  const sample: UtilSample = { util, reset: reset.toISOString(), tokens: Number(tokens) };
  const old = s?.sample;
  if (old && old.reset === sample.reset && util < old.util + 0.01 && util >= old.util) return; // not enough rise yet: keep the older reading
  if (old && old.reset === sample.reset && util >= old.util + 0.01 && sample.tokens > old.tokens) {
    const perPoint = (sample.tokens - old.tokens) / (util - old.util);
    const [{ avg }] = await sql.q<{ avg: string | null }>(
      "select avg(total_tokens) as avg from shifts where ended_at > $1 and total_tokens > 0", [new Date(now.getTime() - 7 * 86_400_000)]);
    if (avg != null && perPoint > 0) {
      const est = Math.min(EST_MAX, Math.max(EST_MIN, (2 * Number(s.est) + Number(avg) / perPoint) / 3));
      await sql.q('update settings set shift_util_estimate = $1 where id = 1', [est]);
    }
  }
  await sql.q('update settings set util_sample = $1::jsonb where id = 1', [JSON.stringify(sample)]);
}
