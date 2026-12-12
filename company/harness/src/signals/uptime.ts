import type { Sql } from '../db.js';

export const UPTIME_TIMEOUT_MS = 10_000;
const DAY = 86_400_000;

/** The error's class, never its message: a code like ECONNREFUSED or ENOTFOUND, else its name (TimeoutError, TypeError). */
function errorClass(e: unknown): string {
  const code = (e as { cause?: { code?: unknown } })?.cause?.code;
  if (typeof code === 'string' && /^[A-Z0-9_]{2,40}$/.test(code)) return code;
  const name = (e as { name?: unknown })?.name;
  return typeof name === 'string' && /^[A-Za-z]{1,40}$/.test(name) ? name : 'Error';
}

/**
 * One GET of the live site with a short timeout: stores the time, the HTTP status (or the error class) and the
 * milliseconds to the whole response, and trims rows over 30 days old. Never throws for the site's sake.
 */
export async function recordUptime(sql: Sql, url: string, fetchFn: typeof fetch = fetch, now = new Date(),
  timeoutMs = UPTIME_TIMEOUT_MS): Promise<{ status: number | null; error: string | null; ms: number }> {
  const start = performance.now();
  let status: number | null = null, error: string | null = null;
  try {
    const res = await fetchFn(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'quad-company-uptime' } });
    status = res.status;
    await res.arrayBuffer();
  } catch (e) {
    error = errorClass(e);
  }
  const ms = Math.max(0, Math.round(performance.now() - start));
  await sql.q('insert into uptime (at, status, error, ms) values ($1, $2, $3, $4)', [now, status, error, ms]);
  await sql.q('delete from uptime where at < $1', [new Date(now.getTime() - 30 * DAY)]);
  return { status, error, ms };
}

const UP = 'status between 200 and 399';

/** A compact summary for a briefing: availability and median/p95 response over 24 hours and 7 days, and the last failure. */
export async function uptimeText(sql: Sql, now = new Date()): Promise<string> {
  const line = async (label: string, since: Date) => {
    const [r] = await sql.q<{ n: number; up: number; med: number | null; p95: number | null }>(
      `select count(*)::int as n, (count(*) filter (where ${UP}))::int as up,
              percentile_cont(0.5) within group (order by ms) filter (where ${UP}) as med,
              percentile_cont(0.95) within group (order by ms) filter (where ${UP}) as p95
         from uptime where at > $1 and at <= $2`, [since, now]);
    if (!r.n) return `${label}: no checks.`;
    const pct = Math.round((1000 * r.up) / r.n) / 10;
    const ms = (x: number | null) => (x == null ? 'n/a' : `${Math.round(Number(x))} ms`);
    return `${label}: ${r.n} checks, ${pct}% up, median ${ms(r.med)}, p95 ${ms(r.p95)}.`;
  };
  const [{ n }] = await sql.q<{ n: number }>('select count(*)::int as n from uptime where at <= $1', [now]);
  if (!n) return 'No uptime checks recorded yet.';
  const [fail] = await sql.q<{ at: Date; status: number | null; error: string | null }>(
    `select at, status, error from uptime where not coalesce(${UP}, false) and at <= $1 order by at desc limit 1`, [now]);
  const last = fail
    ? `Last failure: ${fail.at.toISOString().slice(0, 16).replace('T', ' ')} UTC, ${fail.status != null ? `HTTP ${fail.status}` : fail.error}.`
    : 'No failures in the last 30 days.';
  return [await line('Last 24 hours', new Date(now.getTime() - DAY)), await line('Last 7 days', new Date(now.getTime() - 7 * DAY)), last].join('\n');
}
