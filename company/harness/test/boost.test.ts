import { describe, it, expect } from 'vitest';
import { freshNotebook } from './helpers.js';
import { boostCommand } from '../src/boost.js';
import { getSettings } from '../src/governor.js';

const now = new Date('2026-12-10T12:00:00Z');

describe('boost command', () => {
  it('defaults to 75% and says when it ends', async () => {
    const sql = await freshNotebook();
    await sql.q("insert into usage (window_type, status, utilization, resets_at, updated_at) values ('seven_day','allowed',0.2,'2026-12-17T18:00:00Z',now())");
    expect(await boostCommand(sql, [], now)).toBe('Boost to 75% until Thu 17 Dec 18:00 UTC (the next weekly reset)');
    expect((await getSettings(sql)).boost_cap).toBeCloseTo(0.75);
  });

  it('takes a cap and notes the placeholder when no reset is known', async () => {
    const sql = await freshNotebook();
    expect(await boostCommand(sql, ['0.6'], now)).toBe('Boost to 60% until Thu 17 Dec 12:00 UTC (7 days from now; no weekly reset known yet)');
  });

  it('accepts a percent from 50 to 90', async () => {
    const sql = await freshNotebook();
    expect(await boostCommand(sql, ['80'], now)).toMatch(/^Boost to 80% /);
    await expect(boostCommand(sql, ['95'], now)).rejects.toThrow(/between 0.5 and 0.9/);
    await expect(boostCommand(sql, ['40'], now)).rejects.toThrow(/between 0.5 and 0.9/);
  });

  it('turns off', async () => {
    const sql = await freshNotebook();
    await boostCommand(sql, ['0.8'], now);
    expect(await boostCommand(sql, ['off'], now)).toMatch(/back to normal/);
    expect((await getSettings(sql)).boost_cap).toBeNull();
  });

  it('rejects bad caps', async () => {
    const sql = await freshNotebook();
    await expect(boostCommand(sql, ['0.95'], now)).rejects.toThrow(/between 0.5 and 0.9/);
    await expect(boostCommand(sql, ['lots'], now)).rejects.toThrow(/not a number/);
  });
});
