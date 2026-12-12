import { describe, it, expect } from 'vitest';
import { signalsNotebook } from './helpers.js';
import { recordUptime, uptimeText } from '../src/signals/uptime.js';

const H = 3_600_000;
const ok = (status = 200) => (async () => new Response('<html></html>', { status })) as typeof fetch;

describe('uptime', () => {
  it('records one GET of the live site: time, status and milliseconds', async () => {
    const sql = await signalsNotebook();
    const seen: { url: string; method?: string; signal?: AbortSignal | null }[] = [];
    const f = (async (url: string, init?: RequestInit) => { seen.push({ url, method: init?.method, signal: init?.signal }); return new Response('hi', { status: 200 }); }) as typeof fetch;
    const now = new Date('2026-12-11T10:00:00Z');
    const r = await recordUptime(sql, 'https://quad.example', f, now);
    expect(r.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0].method).toBe('GET');
    expect(seen[0].signal).toBeTruthy(); // a short timeout
    const rows = await sql.q<{ at: Date; status: number; error: string | null; ms: number }>('select at, status, error, ms from uptime');
    expect(rows).toHaveLength(1);
    expect(rows[0].at.toISOString()).toBe(now.toISOString());
    expect(rows[0].error).toBeNull();
    expect(rows[0].ms).toBeGreaterThanOrEqual(0);
  });

  it('records the error class when the request fails or times out, and never throws', async () => {
    const sql = await signalsNotebook();
    const refused = (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); }) as typeof fetch;
    const timeout = (async () => { throw new DOMException('timed out', 'TimeoutError'); }) as typeof fetch;
    await recordUptime(sql, 'https://quad.example', refused, new Date());
    await recordUptime(sql, 'https://quad.example', timeout, new Date());
    expect((await sql.q<{ status: number | null; error: string }>('select status, error from uptime order by id')))
      .toEqual([{ status: null, error: 'ECONNREFUSED' }, { status: null, error: 'TimeoutError' }]);
  });

  it('trims rows older than 30 days', async () => {
    const sql = await signalsNotebook();
    const now = new Date('2026-12-11T10:00:00Z');
    await sql.q("insert into uptime (at, status, ms) values ($1, 200, 100), ($2, 200, 100)",
      [new Date(now.getTime() - 31 * 24 * H), new Date(now.getTime() - 29 * 24 * H)]);
    await recordUptime(sql, 'https://quad.example', ok(), now);
    expect(await sql.q('select 1 from uptime')).toHaveLength(2);
  });

  it('summarises availability, median and p95 over 24 hours and 7 days, and the last failure', async () => {
    const sql = await signalsNotebook();
    const now = new Date('2026-12-11T10:00:00Z');
    const at = (h: number) => new Date(now.getTime() - h * H);
    // Last 24 hours: 9 good (100..900 ms) and one 503. Earlier in the week: 10 good at 1000 ms.
    for (let i = 1; i <= 9; i++) await sql.q('insert into uptime (at, status, ms) values ($1, 200, $2)', [at(i), i * 100]);
    await sql.q("insert into uptime (at, status, ms) values ($1, 503, 50)", [at(10)]);
    for (let i = 0; i < 10; i++) await sql.q('insert into uptime (at, status, ms) values ($1, 200, 1000)', [at(48 + i)]);
    const t = await uptimeText(sql, now);
    expect(t).toMatch(/Last 24 hours: 10 checks, 90% up, median 500 ms, p95 \d+ ms/);
    expect(t).toMatch(/Last 7 days: 20 checks, 95% up, median \d+ ms/);
    expect(t).toMatch(/Last failure: 2026-12-11 00:00 UTC, HTTP 503/);
  });

  it('says so when nothing has been recorded', async () => {
    expect(await uptimeText(await signalsNotebook(), new Date())).toMatch(/No uptime checks recorded yet/);
  });
});
