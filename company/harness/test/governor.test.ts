import { describe, it, expect } from 'vitest';
import { freshNotebook } from './helpers.js';
import { gate, normUtil, resetDate, readGate, recordRateLimit, totalTokens, effectiveCap, setBoost, clearBoost, getSettings } from '../src/governor.js';

const now = new Date('2027-01-05T12:00:00Z');
const later = new Date('2027-01-05T15:00:00Z');
const settings = { paused: false, usage_cap: 0.5, max_concurrent: 6, daily_token_budget: 1000, fable_daily_tokens: 100, auth_mode: 'subscription' as const, auth_retry_at: null, boost_cap: null as number | null, boost_until: null as Date | null };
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
    // The upsert compares against the database clock, so use a reset relative to the real clock.
    const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600;
    await recordRateLimit(sql, { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.62, resetsAt } as never);
    await recordRateLimit(sql, { status: 'allowed', rateLimitType: 'five_hour' } as never);
    const [r] = await sql.q<{ utilization: number; resets_at: Date }>("select utilization, resets_at from usage where window_type = 'five_hour'");
    expect(r.utilization).toBeCloseTo(0.62);
    expect(r.resets_at.getTime()).toBe(resetsAt * 1000);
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

  it('readGate counts an in-flight shift at its reservation, and an ended one at what it used', async () => {
    const sql = await freshNotebook();
    await sql.q("insert into jobs (role, kind, priority) values ('architect','plan',50)");
    await sql.q('update settings set daily_token_budget = 1000, fable_daily_tokens = 400 where id = 1');
    await sql.q("insert into shifts (job, employee, model, billing, total_tokens, tokens, started_at) values (1,'architect','fable','subscription',10,'{\"reserved\":300}',$1)", [now]);
    expect(await readGate(sql, now)).toMatchObject({ open: true, fableOpen: true });
    await sql.q("insert into shifts (job, employee, model, billing, total_tokens, tokens, started_at) values (1,'architect','fable','subscription',900,'{\"reserved\":300}',$1)", [now]);
    // 300 (reserved, 10 used) + 900 (more than its reservation) = 1200
    expect(await readGate(sql, now)).toMatchObject({ open: false, fableOpen: false });
    await sql.q("update shifts set ended_at = $1, tokens = '{}', total_tokens = 50", [now]);
    expect(await readGate(sql, now)).toMatchObject({ open: true, fableOpen: true });
  });

  it('counts tokens without cache reads', () => {
    expect(totalTokens({ opus: { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 1000, cacheCreationInputTokens: 20, webSearchRequests: 0, costUSD: 0, contextWindow: 0, maxOutputTokens: 0 } as never })).toBe(35);
  });

  describe('usage cap boost', () => {
    const tomorrow = new Date('2027-01-06T12:00:00Z');
    const yesterday = new Date('2027-01-04T12:00:00Z');
    const hot = [row('five_hour', 'allowed', 0.6)];

    it('an active boost opens the gate above the normal cap', () => {
      const s = { ...settings, boost_cap: 0.75, boost_until: tomorrow };
      expect(effectiveCap(s, now)).toBe(0.75);
      expect(gate(now, s, hot, none).open).toBe(true);
      const g = gate(now, s, [row('five_hour', 'allowed', 0.8)], none);
      expect(g.open).toBe(false);
      expect(g.reason).toBe('five_hour at 80% (cap 75%, boosted until 2027-01-06)');
    });

    it('an expired boost falls back to the normal cap', () => {
      const s = { ...settings, boost_cap: 0.75, boost_until: yesterday };
      expect(effectiveCap(s, now)).toBe(0.5);
      const g = gate(now, s, hot, none);
      expect(g.open).toBe(false);
      expect(g.reason).toBe('five_hour at 60% (cap 50%)');
    });

    it('allowed_warning with known utilization defers to the cap', () => {
      const warn = [row('five_hour', 'allowed_warning', 0.6)];
      const boost = { ...settings, boost_cap: 0.75, boost_until: tomorrow };
      expect(gate(now, boost, warn, none).open).toBe(true);
      expect(gate(now, settings, warn, none).open).toBe(false);
    });

    it('allowed_warning with null utilization closes, boosted or not', () => {
      const warn = [row('five_hour', 'allowed_warning', null)];
      expect(gate(now, { ...settings, boost_cap: 0.75, boost_until: tomorrow }, warn, none).open).toBe(false);
      expect(gate(now, settings, warn, none).open).toBe(false);
    });

    it('accepts the exact cap bounds', async () => {
      const sql = await freshNotebook();
      await expect(setBoost(sql, 0.5, now)).resolves.toBeInstanceOf(Date);
      await expect(setBoost(sql, 0.9, now)).resolves.toBeInstanceOf(Date);
    });

    it('a boost ending exactly now is expired', () => {
      expect(effectiveCap({ ...settings, boost_cap: 0.75, boost_until: now }, now)).toBe(0.5);
    });

    describe('weekly reset', () => {
      const sec = (d: Date) => Math.floor(d.getTime() / 1000);
      const days = (n: number) => new Date(now.getTime() + n * 86_400_000);
      const until = async (sql: Awaited<ReturnType<typeof freshNotebook>>) => (await getSettings(sql)).boost_until!.getTime();

      it('(f) ends at the known seven_day reset', async () => {
        const sql = await freshNotebook();
        await sql.q("insert into usage (window_type, status, utilization, resets_at, updated_at) values ('seven_day','allowed',0.2,$1,$2)", [days(3), now]);
        expect((await setBoost(sql, 0.75, now)).getTime()).toBe(days(3).getTime());
        expect(await until(sql)).toBe(days(3).getTime());
      });

      it('(g) falls back to 7 days, then clamps when the weekly reset arrives', async () => {
        const sql = await freshNotebook();
        expect((await setBoost(sql, 0.75, now)).getTime()).toBe(days(7).getTime());
        await recordRateLimit(sql, { status: 'allowed', rateLimitType: 'seven_day', utilization: 0.3, resetsAt: sec(days(2)) });
        expect(await until(sql)).toBe(days(2).getTime());
      });

      it('(h) a five_hour event leaves the boost alone', async () => {
        const sql = await freshNotebook();
        await setBoost(sql, 0.75, now);
        await recordRateLimit(sql, { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.3, resetsAt: sec(days(1)) });
        expect(await until(sql)).toBe(days(7).getTime());
      });

      it('(i) a later seven_day reset does not extend the boost', async () => {
        const sql = await freshNotebook();
        await setBoost(sql, 0.75, now);
        await recordRateLimit(sql, { status: 'allowed', rateLimitType: 'seven_day', utilization: 0.3, resetsAt: sec(days(10)) });
        expect(await until(sql)).toBe(days(7).getTime());
      });
    });

    it('setBoost validates its inputs', async () => {
      const sql = await freshNotebook();
      await expect(setBoost(sql, 0.95, now)).rejects.toThrow(/cap/);
      await expect(setBoost(sql, 0.4, now)).rejects.toThrow(/cap/);
    });

    it('setBoost round-trips and clearBoost restores the normal cap', async () => {
      const sql = await freshNotebook();
      const until = await setBoost(sql, 0.75, now);
      expect(until.getTime()).toBe(now.getTime() + 7 * 86_400_000);
      const s = await getSettings(sql);
      expect(s.boost_cap).toBeCloseTo(0.75);
      expect(s.boost_until?.getTime()).toBe(until.getTime());
      expect(gate(now, s, hot, none).open).toBe(true);
      await clearBoost(sql);
      const c = await getSettings(sql);
      expect(c).toMatchObject({ boost_cap: null, boost_until: null });
      expect(gate(now, c, hot, none).open).toBe(false);
    });
  });
});
