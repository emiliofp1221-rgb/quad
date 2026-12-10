import type { SDKRateLimitInfo, ModelUsage } from '@anthropic-ai/claude-agent-sdk';
import type { Sql } from './db.js';
import type { Settings } from './types.js';

export interface UsageRow { window_type: string; status: string; utilization: number | null; resets_at: Date | null }
export interface Gate { open: boolean; fableOpen: boolean; reason: string; retryAt: Date | null }

export const normUtil = (u?: number | null) => (u == null ? null : u > 1 ? u / 100 : u);
export const resetDate = (s?: number) => (s == null ? null : new Date(s > 1e12 ? s : s * 1000));

export function gate(now: Date, s: Settings, usage: UsageRow[], today: { total: number; fable: number }): Gate {
  const closed = (reason: string, retryAt: Date | null = null): Gate => ({ open: false, fableOpen: false, reason, retryAt });
  if (s.paused) return closed('paused by the owner');
  for (const u of usage) {
    if (u.resets_at && u.resets_at <= now) continue;
    const util = normUtil(u.utilization);
    if (u.status === 'rejected') return closed(`${u.window_type} limit reached`, u.resets_at);
    if (u.status === 'allowed_warning') return closed(`${u.window_type} near its limit`, u.resets_at);
    if (util != null && util >= s.usage_cap) return closed(`${u.window_type} at ${Math.round(util * 100)}% (cap ${Math.round(s.usage_cap * 100)}%)`, u.resets_at);
  }
  if (today.total >= s.daily_token_budget) return closed('daily token budget used', nextUtcMidnight(now));
  const fableOpen = today.fable < s.fable_daily_tokens;
  return { open: true, fableOpen, reason: fableOpen ? 'open' : 'open; fable daily share used', retryAt: null };
}

const nextUtcMidnight = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
const utcMidnight = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

export async function getSettings(sql: Sql): Promise<Settings> {
  const [s] = await sql.q<Settings>('select * from settings where id = 1');
  return { ...s, daily_token_budget: Number(s.daily_token_budget), fable_daily_tokens: Number(s.fable_daily_tokens) };
}

export async function readGate(sql: Sql, now: Date): Promise<Gate> {
  const usage = await sql.q<UsageRow>('select window_type, status, utilization, resets_at from usage');
  const [t] = await sql.q<{ total: string; fable: string }>(
    `select coalesce(sum(total_tokens),0) as total,
            coalesce(sum(total_tokens) filter (where model = 'fable'),0) as fable
       from shifts where started_at >= $1`, [utcMidnight(now)]);
  return gate(now, await getSettings(sql), usage, { total: Number(t.total), fable: Number(t.fable) });
}

export async function recordRateLimit(sql: Sql, info: SDKRateLimitInfo): Promise<void> {
  await sql.q(
    `insert into usage (window_type, status, utilization, resets_at, updated_at) values ($1,$2,$3,$4, now())
     on conflict (window_type) do update set status = excluded.status, utilization = excluded.utilization,
       resets_at = excluded.resets_at, updated_at = now()`,
    [info.rateLimitType ?? 'unknown', info.status, normUtil(info.utilization), resetDate(info.resetsAt)]);
}

export function totalTokens(mu: Record<string, ModelUsage>): number {
  return Object.values(mu).reduce((n, u) => n + u.inputTokens + u.outputTokens + u.cacheCreationInputTokens, 0);
}
