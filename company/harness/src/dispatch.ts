import type { Sql } from './db.js';
import type { GitHubPort } from './github.js';
import { type Role, employeeIds } from './roles.js';
import type { Job } from './types.js';
import { readGate, getSettings, readUsage, hasHeadroom, tokensToday } from './governor.js';
import { enqueue, PRIORITY } from './jobs.js';
import { BOUND_KINDS } from './shift.js';

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const REAP_MS = 20 * 60_000;
const LEASE_MS = 9 * 60_000;

export function lastDue(every: string, now: Date): Date {
  const [kind, a, b] = every.split(' ');
  const hm = (kind === 'daily' ? a : b).split(':').map(Number);
  const at = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d, hm[0], hm[1]));
  const Y = now.getUTCFullYear(), M = now.getUTCMonth(), D = now.getUTCDate();
  if (kind === 'daily') { const t = at(Y, M, D); return t <= now ? t : at(Y, M, D - 1); }
  if (kind === 'weekly') {
    const back = (now.getUTCDay() - DAYS.indexOf(a) + 7) % 7;
    const t = at(Y, M, D - back);
    return t <= now ? t : at(Y, M, D - back - 7);
  }
  const clamp = (y: number, m: number) => Math.min(Number(a), new Date(Date.UTC(y, m + 1, 0)).getUTCDate());
  const t = at(Y, M, clamp(Y, M));
  return t <= now ? t : at(Y, M - 1, clamp(Y, M - 1));
}

type Deps = { sql: Sql; gh: GitHubPort; roles: Map<string, Role>; roleErrors?: { file: string; error: string }[]; now?: () => Date };

async function alert(sql: Sql, body: string) {
  const seen = await sql.q("select 1 from messages where kind = 'alert' and body = $1 and created_at > now() - interval '7 days' limit 1", [body]);
  if (!seen.length) await sql.q("insert into messages (author, kind, body) values ('engine','alert',$1)", [body]);
}

/**
 * Single dispatcher. Session advisory locks are unreliable here (pooled connections, and PGlite has one
 * session), so settings.last_dispatch_at is a lease taken with one conditional update. It expires after
 * 9 minutes if the holder dies, and is released (set to null) when the run ends.
 */
export async function dispatch(d: Deps) {
  const now = (d.now ?? (() => new Date()))();
  const got = await d.sql.q(
    `update settings set last_dispatch_at = $1
      where id = 1 and (last_dispatch_at is null or last_dispatch_at < $2) returning id`,
    [now, new Date(now.getTime() - LEASE_MS)]);
  if (!got.length) {
    console.error('dispatch: another dispatcher holds the lease; skipping this run');
    return { started: [] as number[], reaped: [] as number[], gate: 'locked' };
  }
  try { return await run(d, now); }
  finally { await d.sql.q('update settings set last_dispatch_at = null where id = 1'); }
}

// A running job is stale when its current attempt's shifts (started at or after the job) have no recent
// heartbeat, or, with no such shift, the job itself started long ago.
const STALE = `coalesce((select max(s.heartbeat_at) from shifts s where s.job = j.id and s.started_at >= j.started_at), j.started_at) < $1`;

async function run(d: Deps, now: Date) {
  const { sql } = d;
  for (const e of d.roleErrors ?? []) await alert(sql, `Role file ${e.file} is invalid and was skipped: ${e.error}`);

  // 1. Reap shifts that stopped reporting.
  const cutoff = new Date(now.getTime() - REAP_MS);
  const stale = await sql.q<Job>(`select j.* from jobs j where j.state = 'running' and ${STALE}`, [cutoff]);
  const reaped: number[] = [];
  for (const j of stale) {
    const [cur] = await sql.q<{ id: number }>(
      'select id from shifts where job = $1 and started_at >= $2 and ended_at is null order by id desc limit 1', [j.id, j.started_at]);
    const [{ n }] = await sql.q<{ n: number }>("select count(*)::int as n from shifts where job = $1 and outcome = 'lost'", [j.id]);
    // The shift bumps attempts itself when it starts; only a loss with no shift row is bumped here.
    const strikes = cur ? n + 1 : j.attempts + 1;
    const dead = strikes >= 2;
    const row = await sql.q<{ id: number }>(
      `update jobs j set state = $2, started_at = null, employee = $3, attempts = attempts + $4, note = 'The previous shift stopped reporting.'
        where j.id = $1 and j.state = 'running' and ${STALE.replace('$1', '$5')} returning j.id`,
      [j.id, dead ? 'failed' : 'queued', BOUND_KINDS.includes(j.kind) ? j.employee : null, cur ? 0 : 1, cutoff]);
    if (!row.length) continue;
    reaped.push(j.id);
    if (cur) await sql.q("update shifts set ended_at = $2, outcome = 'lost' where id = $1 and ended_at is null", [cur.id, now]);
    if (j.employee) await sql.q("update employees set state = 'off', status_line = '', work_item = null where id = $1", [j.employee]);
    if (dead) await alert(sql, `Job ${j.id} (${j.kind}) failed: two shifts in a row stopped reporting.`);
  }

  // 2. Queue routines that have come due.
  for (const r of d.roles.values()) for (const rt of r.routines) {
    const due = lastDue(rt.every, now);
    const had = await sql.q('select 1 from jobs where role = $1 and kind = $2 and created_at >= $3 limit 1', [r.id, `routine:${rt.name}`, due]);
    if (!had.length) await enqueue(sql, { role: r.id, kind: `routine:${rt.name}`, priority: PRIORITY.routine, not_before: due });
  }

  // 3. Start shifts while the gate is open.
  const gate = await readGate(sql, now);
  const out = { started: [] as number[], reaped, gate: gate.reason };
  if (!gate.open) return out;
  const settings = await getSettings(sql);
  const running = await sql.q<{ employee: string; role: string }>("select employee, role from jobs where state = 'running'");
  const busy = new Set(running.map(r => r.employee));
  const perRole = new Map<string, number>();
  for (const r of running) perRole.set(r.role, (perRole.get(r.role) ?? 0) + 1);
  let slots = settings.max_concurrent - running.length;
  // C1: headroom. Every running shift will still use about shift_util_estimate of the window, so start another only while
  // the highest window plus that, for each running shift, stays under the cap.
  const usage = await readUsage(sql);
  let active = running.length;
  // M5: the shifts started in this run reserve against the daily and Fable caps for the next pick, as the gate would.
  const today = await tokensToday(sql, now);

  const queued = await sql.q<Job>("select * from jobs where state = 'queued' and not_before <= $1 order by priority, created_at, id limit 200", [now]);
  for (const j of queued) {
    if (slots <= 0) break;
    if (!hasHeadroom(now, settings, usage, active)) { out.gate = `open; no headroom for another shift (${active} running)`; break; }
    const r = d.roles.get(j.role);
    if (!r) continue;
    if (r.model === 'fable' && !gate.fableOpen) continue;
    const reserve = Math.floor(r.shift_token_budget / 2);
    if (today.total + reserve > settings.daily_token_budget) continue;
    if (r.model === 'fable' && today.fable + reserve > settings.fable_daily_tokens) continue;
    if (r.max_concurrent && (perRole.get(r.id) ?? 0) >= r.max_concurrent) continue;
    const emp = j.employee ? (busy.has(j.employee) ? null : j.employee) : employeeIds(r).find(e => !busy.has(e)) ?? null;
    if (!emp) continue;
    const claimed = await sql.q("update jobs set state = 'running', employee = $2, started_at = $3 where id = $1 and state = 'queued' returning id", [j.id, emp, now]);
    if (!claimed.length) continue;
    await sql.q(
      `insert into employees (id, role, state, work_item) values ($1,$2,'queued',$3)
       on conflict (id) do update set state = 'queued', work_item = excluded.work_item`, [emp, r.id, j.work_item]);
    try {
      await d.gh.dispatch('shift.yml', { job: String(j.id), needs: r.needs.join(',') });
    } catch (e) {
      const back = await sql.q("update jobs set state = 'queued', employee = $2, started_at = null where id = $1 and state = 'running' and started_at = $3 returning id", [j.id, j.employee, now]);
      if (back.length) await sql.q("update employees set state = 'off' where id = $1 and state = 'queued'", [emp]);
      console.error(`could not start job ${j.id}: ${String(e).slice(0, 200)}`);
      break; // GitHub is probably down; try again next run
    }
    out.started.push(j.id);
    busy.add(emp);
    perRole.set(r.id, (perRole.get(r.id) ?? 0) + 1);
    slots--;
    active++;
    today.total += reserve;
    if (r.model === 'fable') today.fable += reserve;
  }
  return out;
}
