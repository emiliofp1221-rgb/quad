import type { Sql } from './db.js';
import type { GitHubPort } from './github.js';
import { type Role, employeeIds } from './roles.js';
import type { Job } from './types.js';
import { readGate, getSettings } from './governor.js';
import { enqueue, PRIORITY } from './jobs.js';
import { BOUND_KINDS } from './shift.js';

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const REAP_MS = 20 * 60_000;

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
  const t = at(Y, M, Number(a));
  return t <= now ? t : at(Y, M - 1, Number(a));
}

export async function dispatch(d: { sql: Sql; gh: GitHubPort; roles: Map<string, Role>; roleErrors?: { file: string; error: string }[]; now?: () => Date }) {
  const now = (d.now ?? (() => new Date()))();
  const { sql } = d;
  await sql.q('update settings set last_dispatch_at = $1 where id = 1', [now]);

  for (const e of d.roleErrors ?? []) {
    const body = `Role file ${e.file} is invalid and was skipped: ${e.error}`;
    const seen = await sql.q("select 1 from messages where kind = 'alert' and body = $1 and created_at > now() - interval '7 days' limit 1", [body]);
    if (!seen.length) await sql.q("insert into messages (author, kind, body) values ('engine','alert',$1)", [body]);
  }

  // 1. Reap shifts that stopped reporting.
  const stale = await sql.q<Job & { shift: number | null }>(
    `select j.*, s.id as shift from jobs j
       left join lateral (select id, heartbeat_at from shifts where job = j.id order by id desc limit 1) s on true
      where j.state = 'running' and coalesce(s.heartbeat_at, j.started_at) < $1`, [new Date(now.getTime() - REAP_MS)]);
  for (const j of stale) {
    if (j.shift) await sql.q("update shifts set ended_at = $2, outcome = 'lost' where id = $1 and ended_at is null", [j.shift, now]);
    await sql.q("update employees set state = 'off', status_line = '', work_item = null where id = $1", [j.employee]);
    await sql.q("update jobs set state = 'queued', started_at = null, employee = $2, note = 'The previous shift stopped reporting.' where id = $1",
      [j.id, BOUND_KINDS.includes(j.kind) ? j.employee : null]);
  }

  // 2. Queue routines that have come due.
  for (const r of d.roles.values()) for (const rt of r.routines) {
    const due = lastDue(rt.every, now);
    const had = await sql.q('select 1 from jobs where role = $1 and kind = $2 and created_at >= $3 limit 1', [r.id, `routine:${rt.name}`, due]);
    if (!had.length) await enqueue(sql, { role: r.id, kind: `routine:${rt.name}`, priority: PRIORITY.routine, not_before: due });
  }

  // 3. Start shifts while the gate is open.
  const gate = await readGate(sql, now);
  const out = { started: [] as number[], reaped: stale.map(j => j.id), gate: gate.reason };
  if (!gate.open) return out;
  const settings = await getSettings(sql);
  const running = await sql.q<{ employee: string; role: string }>("select employee, role from jobs where state = 'running'");
  const busy = new Set(running.map(r => r.employee));
  const perRole = new Map<string, number>();
  for (const r of running) perRole.set(r.role, (perRole.get(r.role) ?? 0) + 1);
  let slots = settings.max_concurrent - running.length;

  const queued = await sql.q<Job>("select * from jobs where state = 'queued' and not_before <= $1 order by priority, created_at, id limit 200", [now]);
  for (const j of queued) {
    if (slots <= 0) break;
    const r = d.roles.get(j.role);
    if (!r) continue;
    if (r.model === 'fable' && !gate.fableOpen) continue;
    if (r.max_concurrent && (perRole.get(r.id) ?? 0) >= r.max_concurrent) continue;
    const emp = j.employee ? (busy.has(j.employee) ? null : j.employee) : employeeIds(r).find(e => !busy.has(e)) ?? null;
    if (!emp) continue;
    await sql.q("update jobs set state = 'running', employee = $2, started_at = $3 where id = $1 and state = 'queued'", [j.id, emp, now]);
    await sql.q(
      `insert into employees (id, role, state, work_item) values ($1,$2,'queued',$3)
       on conflict (id) do update set state = 'queued', work_item = excluded.work_item`, [emp, r.id, j.work_item]);
    try {
      await d.gh.dispatch('shift.yml', { job: String(j.id), needs: r.needs.join(',') });
    } catch (e) {
      await sql.q("update jobs set state = 'queued', employee = $2, started_at = null where id = $1", [j.id, j.employee]);
      await sql.q("update employees set state = 'off' where id = $1", [emp]);
      console.error(`could not start job ${j.id}: ${String(e).slice(0, 200)}`);
      continue;
    }
    out.started.push(j.id);
    busy.add(emp);
    perRole.set(r.id, (perRole.get(r.id) ?? 0) + 1);
    slots--;
  }
  return out;
}
