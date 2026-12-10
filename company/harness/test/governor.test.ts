import { describe, it, expect } from 'vitest';
import { freshNotebook } from './helpers.js';
import { gate, normUtil, resetDate, readGate, recordRateLimit, totalTokens } from '../src/governor.js';

const now = new Date('2027-01-05T12:00:00Z');
const later = new Date('2027-01-05T15:00:00Z');
const settings = { paused: false, usage_cap: 0.5, max_concurrent: 6, daily_token_budget: 1000, fable_daily_tokens: 100, auth_mode: 'subscription' as const, auth_retry_at: null };
const row = (window_type: string, status: string, utilization: number | null, resets_at: Date | null = later) => ({ window_type, status, utilization, resets_at });
const none = { total: 0, fable: 0 };

describe('governor', () => {
  it('normalises utilization and reset times', () => {
    expect(normUtil(42)).toBeCloseTo(0.42);
    expect(normUtil(0.42)).toBeCloseTo(0.42);
    expect(normUtil(undefined)).toBeNull();
    expect(resetDate(1_800_000_000)?.toISOString()).toBe('2027-01-15T08:00:00.000Z');
    expect(resetDate(1_800_000_000_000)?.toISOString()).toBe('2027-01-15T08:00:00.000Z');
  });

  it('opens when everything is under the cap', () => {
    expect(gate(now, settings, [row('five_hour', 'allowed', 0.3)], none)).toMatchObject({ open: true, fableOpen: true });
  });

  it('closes at the cap until the window resets', () => {
    const g = gate(now, settings, [row('seven_day', 'allowed', 0.5)], none);
    expect(g).toMatchObject({ open: false, retryAt: later });
    expect(g.reason).toMatch(/seven_day at 50%/);
    expect(gate(new Date('2027-01-05T16:00:00Z'), settings, [row('seven_day', 'allowed', 0.9)], none).open).toBe(true);
  });

  it('closes on warning, rejection, pause and the daily budget', () => {
    expect(gate(now, settings, [row('five_hour', 'allowed_warning', null)], none).open).toBe(false);
    expect(gate(now, settings, [row('five_hour', 'rejected', null)], none).open).toBe(false);
    expect(gate(now, { ...settings, paused: true }, [], none).reason).toMatch(/paused/);
    expect(gate(now, settings, [], { total: 1000, fable: 0 }).open).toBe(false);
  });

  it('closes only fable when fable has used its daily share', () => {
    expect(gate(now, settings, [], { total: 10, fable: 100 })).toMatchObject({ open: true, fableOpen: false });
  });

  it('records rate limits and reads them back with today\'s tokens', async () => {
    const sql = await freshNotebook();
    await recordRateLimit(sql, { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.7, resetsAt: Math.floor(later.getTime() / 1000) });
    await sql.q("insert into work_items (kind,title,stage,author) values ('idea','x','debate','ceo')");
    await sql.q("insert into jobs (role, kind, priority) values ('architect','plan',50)");
    await sql.q("insert into shifts (job, employee, model, billing, total_tokens, started_at) values (1,'architect','fable','subscription',150,$1)", [now]);
    const g = await readGate(sql, now);
    expect(g).toMatchObject({ open: false, fableOpen: false });
  });

  it('counts tokens without cache reads', () => {
    expect(totalTokens({ opus: { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 1000, cacheCreationInputTokens: 20, webSearchRequests: 0, costUSD: 0, contextWindow: 0, maxOutputTokens: 0 } as never })).toBe(35);
  });
});
