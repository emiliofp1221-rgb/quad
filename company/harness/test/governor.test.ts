import { describe, it, expect } from 'vitest';
import { freshNotebook } from './helpers.js';
import { gate, normUtil, resetDate, readGate, recordRateLimit, totalTokens, effectiveCap, setBoost, clearBoost, getSettings, maxUtilization, hasHeadroom,
  learnShiftEstimate, weightedTokens, type RateLimitWindow } from '../src/governor.js';

const now = new Date('2027-01-05T12:00:00Z');
const later = new Date('2027-01-05T15:00:00Z');
const settings = { paused: false, usage_cap: 0.5, max_concurrent: 6, daily_token_budget: 1000, fable_daily_tokens: 100, auth_mode: 'subscription' as const, auth_retry_at: null, boost_cap: null as number | null, boost_until: null as Date | null, shift_util_estimate: 0.05 };
const row = (window_type: string, status: string, utilization: number | null, resets_at: Date | null = later, updated_at = now) => ({ window_type, status, utilization, resets_at, updated_at });
const none = { total: 0, fable: 0 };
const sec = (d: Date) => Math.floor(d.getTime() / 1000);
/** A rate_limit_info shaped like the spike's (SPIKE.md): top-level type five_hour, no top-level utilization, every window in unifiedWindows. */
const event = (windows: Record<string, RateLimitWindow>, status: 'allowed' | 'allowed_warning' | 'rejected' = 'allowed') => ({
  status, resetsAt: windows.five_hour?.resetsAt, rateLimitType: 'five_hour' as const,
  overageStatus: 'rejected' as const, overageDisabledReason: 'org_level_disabled' as const, isUsingOverage: false, unifiedWindows: windows });
type Usage = { window_type: string; status: string; utilization: number | null; resets_at: Date | null };
const usageRows = async (sql: Awaited<ReturnType<typeof freshNotebook>>) =>
  sql.q<Usage>('select window_type, status, utilization, resets_at from usage order by window_type');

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
    await recordRateLimit(sql, event({ five_hour: { utilization: 0.7, resetsAt: sec(later), status: 'allowed' } }));
    await sql.q("insert into work_items (kind,title,stage,author) values ('idea','x','debate','ceo')");
    await sql.q("insert into jobs (role, kind, priority) values ('architect','plan',50)");
    await sql.q("insert into shifts (job, employee, model, billing, total_tokens, started_at) values (1,'architect','fable','subscription',150,$1)", [now]);
    const g = await readGate(sql, now);
    expect(g).toMatchObject({ open: false, fableOpen: false });
  });

  it('top-level shape (no unifiedWindows): keeps the last utilization when a later event omits it', async () => {
    const sql = await freshNotebook();
    // The upsert compares against the database clock, so use a reset relative to the real clock.
    const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600;
    await recordRateLimit(sql, { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.62, resetsAt } as never);
    await recordRateLimit(sql, { status: 'allowed', rateLimitType: 'five_hour' } as never);
    const [r] = await sql.q<{ utilization: number; resets_at: Date }>("select utilization, resets_at from usage where window_type = 'five_hour'");
    expect(r.utilization).toBeCloseTo(0.62);
    expect(r.resets_at.getTime()).toBe(resetsAt * 1000);
  });

  describe('unifiedWindows (the real event shape)', () => {
    // The database clock decides what is past, so resets are relative to the real clock.
    const soon = () => sec(new Date()) + 3 * 3600;
    const week = () => sec(new Date()) + 6 * 86_400;

    it('records every window with its own utilization, reset and status', async () => {
      const sql = await freshNotebook();
      const [h, w] = [soon(), week()];
      await recordRateLimit(sql, event({ five_hour: { utilization: 0.07, resetsAt: h, status: 'allowed' },
        seven_day: { utilization: 0.13, resetsAt: w, status: 'allowed_warning' }, seven_day_overage_included: { utilization: 0.03, resetsAt: w, status: 'allowed' } }));
      const rows = await usageRows(sql);
      expect(rows.map(r => [r.window_type, r.status, r.resets_at?.getTime()])).toEqual([
        ['five_hour', 'allowed', h * 1000], ['seven_day', 'allowed_warning', w * 1000], ['seven_day_overage_included', 'allowed', w * 1000]]);
      expect(rows.map(r => r.utilization)).toEqual([expect.closeTo(0.07), expect.closeTo(0.13), expect.closeTo(0.03)]);
      expect(rows.some(r => r.window_type === 'unknown')).toBe(false);
    });

    it('closes when seven_day reaches the effective cap, and a boost reopens it', async () => {
      const sql = await freshNotebook();
      const t = new Date();
      await recordRateLimit(sql, event({ five_hour: { utilization: 0.07, resetsAt: soon(), status: 'allowed' }, seven_day: { utilization: 0.5, resetsAt: week(), status: 'allowed' } }));
      const g = await readGate(sql, t);
      expect(g.open).toBe(false);
      expect(g.reason).toMatch(/seven_day at 50% \(cap 50%\)/);
      await sql.q('update settings set boost_cap = 0.75, boost_until = $1 where id = 1', [new Date(t.getTime() + 86_400_000)]);
      expect((await readGate(sql, t)).open).toBe(true);
      await recordRateLimit(sql, event({ seven_day: { utilization: 0.75, resetsAt: week(), status: 'allowed' } }));
      expect((await readGate(sql, t)).open).toBe(false);
    });

    it('closes when seven_day_overage_included passes the cap', async () => {
      const sql = await freshNotebook();
      await recordRateLimit(sql, event({ five_hour: { utilization: 0.07, resetsAt: soon(), status: 'allowed' },
        seven_day: { utilization: 0.13, resetsAt: week(), status: 'allowed' }, seven_day_overage_included: { utilization: 0.6, resetsAt: week(), status: 'allowed' } }));
      expect((await readGate(sql, new Date())).reason).toMatch(/seven_day_overage_included at 60%/);
    });

    it('a rejected window closes even when the top-level status is allowed', async () => {
      const sql = await freshNotebook();
      await recordRateLimit(sql, event({ five_hour: { utilization: 0.07, resetsAt: soon(), status: 'allowed' }, seven_day: { utilization: 0.13, resetsAt: week(), status: 'rejected' } }));
      expect((await readGate(sql, new Date())).reason).toBe('seven_day limit reached');
    });

    it('a later event without a window\'s utilization keeps the old value', async () => {
      const sql = await freshNotebook();
      const [h, w] = [soon(), week()];
      await recordRateLimit(sql, event({ five_hour: { utilization: 0.07, resetsAt: h, status: 'allowed' }, seven_day: { utilization: 0.13, resetsAt: w, status: 'allowed' } }));
      await recordRateLimit(sql, event({ five_hour: { resetsAt: h, status: 'allowed' }, seven_day: { status: 'allowed' } }));
      const rows = await usageRows(sql);
      expect(rows.map(r => r.utilization)).toEqual([expect.closeTo(0.07), expect.closeTo(0.13)]);
      expect(rows.map(r => r.resets_at?.getTime())).toEqual([h * 1000, w * 1000]);
    });

    it('drops a reset that has passed when a later event has none', async () => {
      const sql = await freshNotebook();
      await sql.q("insert into usage (window_type, status, utilization, resets_at, updated_at) values ('seven_day','allowed',0.13,now() - interval '1 hour', now())");
      await recordRateLimit(sql, event({ seven_day: { utilization: 0.14, status: 'allowed' } }));
      const [r] = (await usageRows(sql)).filter(u => u.window_type === 'seven_day');
      expect(r).toMatchObject({ window_type: 'seven_day', resets_at: null });
      expect(r.utilization).toBeCloseTo(0.14);
    });

    it('records the top-level window when unifiedWindows lacks it, and closes on it', async () => {
      const sql = await freshNotebook();
      const h = soon();
      await recordRateLimit(sql, { ...event({ five_hour: { utilization: 0.07, resetsAt: soon(), status: 'allowed' }, seven_day: { utilization: 0.13, resetsAt: week(), status: 'allowed' } }, 'rejected'),
        rateLimitType: 'seven_day_opus', resetsAt: h });
      const rows = await usageRows(sql);
      expect(rows.map(r => [r.window_type, r.status])).toEqual([['five_hour', 'allowed'], ['seven_day', 'allowed'], ['seven_day_opus', 'rejected']]);
      expect(rows[2].resets_at?.getTime()).toBe(h * 1000);
      expect(await readGate(sql, new Date())).toMatchObject({ open: false, reason: 'seven_day_opus limit reached' });
    });

    it('a top-level rejected beats the same window\'s own status', async () => {
      const sql = await freshNotebook();
      await recordRateLimit(sql, event({ five_hour: { utilization: 0.07, resetsAt: soon(), status: 'allowed' }, seven_day: { utilization: 0.13, resetsAt: week(), status: 'allowed' } }, 'rejected'));
      expect((await usageRows(sql)).map(r => [r.window_type, r.status])).toEqual([['five_hour', 'rejected'], ['seven_day', 'allowed']]);
      expect((await readGate(sql, new Date())).reason).toBe('five_hour limit reached');
    });

    it('drops the old utilization once its reset has passed', async () => {
      const sql = await freshNotebook();
      await sql.q("insert into usage (window_type, status, utilization, resets_at, updated_at) values ('seven_day','allowed',0.9,now() - interval '1 hour', now())");
      await recordRateLimit(sql, event({ seven_day: { status: 'allowed' } }));
      const [r] = (await usageRows(sql)).filter(u => u.window_type === 'seven_day');
      expect(r).toMatchObject({ utilization: null, resets_at: null });
      expect((await readGate(sql, new Date())).open).toBe(true);
    });

    it('top-level shape (no unifiedWindows) still records the top-level window', async () => {
      const sql = await freshNotebook();
      const h = soon();
      await recordRateLimit(sql, { status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.3, resetsAt: h });
      const rows = await usageRows(sql);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ window_type: 'seven_day', status: 'allowed_warning', resets_at: new Date(h * 1000) });
      expect(rows[0].utilization).toBeCloseTo(0.3);
    });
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
    await recordRateLimit(sql, event({ five_hour: { utilization: 0.1, resetsAt: sec(later), status: 'allowed' } }));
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

  it('counts cache reads at a tenth of a token', () => {
    expect(totalTokens({ opus: { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 1000, cacheCreationInputTokens: 20, webSearchRequests: 0, costUSD: 0, contextWindow: 0, maxOutputTokens: 0 } as never })).toBe(135); // cache reads count at a tenth
  });

  describe('C1: headroom for running shifts', () => {
    it('reads the highest live window, ignoring past resets and stale rows', () => {
      const old = new Date(now.getTime() - 2 * 3_600_000);
      expect(maxUtilization(now, settings, [row('five_hour', 'allowed', 0.3), row('seven_day', 'allowed', 0.41),
        row('seven_day_opus', 'allowed', 0.9, new Date(now.getTime() - 1000)), row('x', 'allowed', 0.95, null, old)])).toBeCloseTo(0.41);
      expect(maxUtilization(now, settings, [])).toBe(0);
    });

    it('lets another shift start only while max utilization + running × estimate stays under the cap', () => {
      const u = [row('five_hour', 'allowed', 0.4)];
      expect(hasHeadroom(now, settings, u, 0)).toBe(true);
      expect(hasHeadroom(now, settings, u, 1)).toBe(true); // 0.45
      expect(hasHeadroom(now, settings, u, 2)).toBe(false); // 0.50 is not under 0.5
      expect(hasHeadroom(now, { ...settings, shift_util_estimate: 0.01 }, u, 9)).toBe(true);
      expect(hasHeadroom(now, { ...settings, boost_cap: 0.75, boost_until: later }, u, 6)).toBe(true); // 0.70 under a 75% boost
    });

    it('a running shift asking about itself counts what it used, not its reservation', async () => {
      const sql = await freshNotebook();
      await sql.q('update settings set daily_token_budget = 1000');
      await sql.q("insert into jobs (role, kind, priority) values ('engineer','build',50)");
      await sql.q(`insert into shifts (job, employee, model, billing, started_at, tokens) values (1,'engineer-1','opus','subscription',$1,'{"reserved": 1000}')`, [now]);
      expect((await readGate(sql, now)).open).toBe(false);
      expect((await readGate(sql, now, { shift: 1, tokens: 200 })).open).toBe(true);
      expect((await readGate(sql, now, { shift: 1, tokens: 1000 })).reason).toMatch(/daily token budget/);
    });

    it('weights cache reads at a tenth everywhere', () => {
      expect(weightedTokens({ input: 1, output: 2, cacheWrite: 3, cacheRead: 160_000 })).toBe(16_006);
    });

    it('learns the per-shift estimate from two readings of the same five-hour window', async () => {
      const sql = await freshNotebook();
      const est = async () => (await getSettings(sql)).shift_util_estimate;
      expect(await est()).toBeCloseTo(0.05);
      await sql.q("insert into jobs (role, kind, priority) values ('engineer','build',50)");
      // Recent shifts average 100k tokens.
      await sql.q("insert into shifts (job, employee, model, billing, total_tokens, started_at, ended_at) values (1,'e','opus','subscription',100000,$1,$1)", [now]);
      const ev = (u: number) => event({ five_hour: { utilization: u, resetsAt: sec(later), status: 'allowed' } });
      await learnShiftEstimate(sql, ev(0.10), now);
      expect(await est()).toBeCloseTo(0.05); // one reading: nothing to learn yet
      // The company used 1M tokens while the window rose 10 points: 100k tokens a point, so a shift is about 1 point.
      await sql.q("insert into shifts (job, employee, model, billing, total_tokens, started_at) values (1,'e','opus','subscription',1000000,$1)", [now]);
      await learnShiftEstimate(sql, ev(0.20), now);
      // One shift is 0.01; the estimate moves a third of the way there from 0.05.
      expect(await est()).toBeCloseTo((2 * 0.05 + 0.01) / 3, 4);
      const first = await est();
      // A tiny rise keeps the older reading; a new window starts over without learning.
      await learnShiftEstimate(sql, ev(0.205), now);
      expect(await est()).toBe(first);
      await learnShiftEstimate(sql, event({ five_hour: { utilization: 0.01, resetsAt: sec(later) + 18000, status: 'allowed' } }), now);
      expect(await est()).toBe(first);
    });

    it('keeps the estimate within bounds', async () => {
      const sql = await freshNotebook();
      await sql.q("insert into jobs (role, kind, priority) values ('engineer','build',50)");
      await sql.q("insert into shifts (job, employee, model, billing, total_tokens, started_at, ended_at) values (1,'e','opus','subscription',5000000,$1,$1)", [now]);
      for (let i = 1; i <= 8; i++) {
        await sql.q("insert into shifts (job, employee, model, billing, total_tokens, started_at) values (1,'e','opus','subscription',100,$1)", [now]);
        await learnShiftEstimate(sql, event({ five_hour: { utilization: i * 0.02, resetsAt: sec(later), status: 'allowed' } }), now);
      }
      expect((await getSettings(sql)).shift_util_estimate).toBeLessThanOrEqual(0.5);
      expect((await getSettings(sql)).shift_util_estimate).toBeGreaterThan(0.05);
    });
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
      const days = (n: number) => new Date(now.getTime() + n * 86_400_000);
      const until = async (sql: Awaited<ReturnType<typeof freshNotebook>>) => (await getSettings(sql)).boost_until!.getTime();

      it('(f) ends at the known seven_day reset', async () => {
        const sql = await freshNotebook();
        await sql.q("insert into usage (window_type, status, utilization, resets_at, updated_at) values ('seven_day','allowed',0.2,$1,$2)", [days(3), now]);
        expect((await setBoost(sql, 0.75, now)).getTime()).toBe(days(3).getTime());
        expect(await until(sql)).toBe(days(3).getTime());
      });

      it('(g) falls back to 7 days, then clamps to seven_day.resetsAt from a five_hour-typed event', async () => {
        const sql = await freshNotebook();
        expect((await setBoost(sql, 0.75, now)).getTime()).toBe(days(7).getTime());
        await recordRateLimit(sql, event({ five_hour: { utilization: 0.07, resetsAt: sec(days(0.1)), status: 'allowed' },
          seven_day: { utilization: 0.13, resetsAt: sec(days(2)), status: 'allowed' } }), now);
        expect(await until(sql)).toBe(days(2).getTime());
      });

      it('(g2) top-level shape: a seven_day-typed event clamps too', async () => {
        const sql = await freshNotebook();
        await setBoost(sql, 0.75, now);
        await recordRateLimit(sql, { status: 'allowed', rateLimitType: 'seven_day', utilization: 0.3, resetsAt: sec(days(2)) }, now);
        expect(await until(sql)).toBe(days(2).getTime());
      });

      it('(h) an event with no seven_day window leaves the boost alone', async () => {
        const sql = await freshNotebook();
        await setBoost(sql, 0.75, now);
        await recordRateLimit(sql, event({ five_hour: { utilization: 0.07, resetsAt: sec(days(1)), status: 'allowed' } }), now);
        await recordRateLimit(sql, { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.3, resetsAt: sec(days(1)) }, now);
        expect(await until(sql)).toBe(days(7).getTime());
      });

      it('(j) a seven_day reset already past leaves the boost alone', async () => {
        const sql = await freshNotebook();
        await setBoost(sql, 0.75, now);
        await recordRateLimit(sql, event({ seven_day: { utilization: 0.13, resetsAt: sec(days(-1)), status: 'allowed' } }), now);
        await recordRateLimit(sql, { status: 'allowed', rateLimitType: 'seven_day', resetsAt: sec(days(-1)) }, now);
        expect(await until(sql)).toBe(days(7).getTime());
      });

      it('(i) a later seven_day reset does not extend the boost', async () => {
        const sql = await freshNotebook();
        await setBoost(sql, 0.75, now);
        await recordRateLimit(sql, event({ seven_day: { utilization: 0.13, resetsAt: sec(days(10)), status: 'allowed' } }), now);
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
