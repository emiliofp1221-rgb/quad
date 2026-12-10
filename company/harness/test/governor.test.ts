import { describe, it, expect } from 'vitest';
import { freshNotebook } from './helpers.js';
import { gate, normUtil, resetDate, readGate, recordRateLimit, totalTokens } from '../src/governor.js';

const now = new Date('2027-01-05T12:00:00Z');
const later = new Date('2027-01-05T15:00:00Z');
const settings = { paused: false, usage_cap: 0.5, max_concurrent: 6, daily_token_budget: 1000, fable_daily_tokens: 100, auth_mode: 'subscription' as const, auth_retry_at: null };
const row = (window_type: string, status: string, utilization: number | null, resets_at: Date | null = later, updated_at = now) => ({ window_type, status, utilization, resets_at, updated_at });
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

  it('keeps the last utilization when a later event omits it', async () => {
    const sql = await freshNotebook();
    const resetsAt = Math.floor(later.getTime() / 1000);
    await recordRateLimit(sql, { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.62, resetsAt } as never);
    await recordRateLimit(sql, { status: 'allowed', rateLimitType: 'five_hour' } as never);
    const [r] = await sql.q<{ utilization: number; resets_at: Date }>("select utilization, resets_at from usage where window_type = 'five_hour'");
    expect(r.utilization).toBeCloseTo(0.62);
    expect(r.resets_at.getTime()).toBe(later.getTime());
  });

  it('a rejected row with no reset time closes for an hour, then is skipped', () => {
    const fresh = row('five_hour', 'rejected', null, null, new Date('2027-01-05T11:30:00Z'));
    expect(gate(now, settings, [fresh], none)).toMatchObject({ open: false, retryAt: new Date('2027-01-05T12:30:00Z') });
    const old = row('five_hour', 'rejected', null, null, new Date('2027-01-05T10:00:00Z'));
    expect(gate(now, settings, [old], none).open).toBe(true);
  });

  it('credits mode ignores usage windows but still enforces the daily budget', () => {
    const credits = { ...settings, auth_mode: 'credits' as const, auth_retry_at: later };
    expect(gate(now, credits, [row('five_hour', 'rejected', null)], none).open).toBe(true);
    expect(gate(now, credits, [row('five_hour', 'rejected', null)], { total: 1000, fable: 0 }).open).toBe(false);
  });

  it('readGate keeps fable closed at its cap and ignores yesterday\'s shifts', async () => {
    const sql = await freshNotebook();
    await recordRateLimit(sql, { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.1, resetsAt: Math.floor(later.getTime() / 1000) });
    await sql.q("insert into work_items (kind,title,stage,author) values ('idea','x','debate','ceo')");
    await sql.q("insert into jobs (role, kind, priority) values ('architect','plan',50)");
    await sql.q('update settings set fable_daily_tokens = 100 where id = 1');
    const yesterday = new Date('2027-01-04T23:00:00Z');
    await sql.q("insert into shifts (job, employee, model, billing, total_tokens, started_at) values (1,'architect','fable','subscription',5000,$1)", [yesterday]);
    expect(await readGate(sql, now)).toMatchObject({ open: true, fableOpen: true });
    await sql.q("insert into shifts (job, employee, model, billing, total_tokens, started_at) values (1,'architect','fable','subscription',100,$1)", [now]);
    expect(await readGate(sql, now)).toMatchObject({ open: true, fableOpen: false });
  });

  it('counts tokens without cache reads', () => {
    expect(totalTokens({ opus: { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 1000, cacheCreationInputTokens: 20, webSearchRequests: 0, costUSD: 0, contextWindow: 0, maxOutputTokens: 0 } as never })).toBe(35);
  });
});
