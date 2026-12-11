import type { Sql } from './db.js';
import type { GitHubPort } from './github.js';
import { type Role, employeeIds, roleIdOf } from './roles.js';
import type { Job, WorkItem } from './types.js';
import type { ChecksConfig } from './checks.js';
import { evaluate, type Ctx } from './actions.js';
import { readGate, getSettings, readUsage, hasHeadroom, tokensToday } from './governor.js';
import { enqueue, PRIORITY, alertOnce } from './jobs.js';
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

type Deps = { sql: Sql; gh: GitHubPort; roles: Map<string, Role>; roleErrors?: { file: string; error: string }[]; now?: () => Date;
  /** checks.json: the hourly sweep re-evaluates items waiting in checks. Without it the sweep skips them. */
  cfg?: ChecksConfig };

const alert = (sql: Sql, body: string) => alertOnce(sql, body);
const DAY = 86_400_000;
/** The workflows GitHub would disable after 60 days without repository activity. */
export const SCHEDULED = ['dispatch.yml', 'nightly.yml', 'shift.yml'];
/** Notebook size that raises an alert: the free tier stops writes at 500 MB. */
export const DB_ALERT_BYTES = 350 * 1024 * 1024;
/** Breaker: this many ended shifts in a row, over at least BREAKER_JOBS jobs, all failed. */
export const BREAKER_SHIFTS = 6, BREAKER_JOBS = 3;

/** True, and stamped now, if the chore `name` last ran over `everyMs` ago (or never). One conditional update: two
 *  dispatchers can't both run it. */
export async function due(sql: Sql, name: string, everyMs: number, now: Date): Promise<boolean> {
  const r = await sql.q(
    `update settings set chores = jsonb_set(chores, array[$1::text], to_jsonb($2::text))
      where id = 1 and (chores->>$1 is null or (chores->>$1)::timestamptz <= $3) returning id`,
    [name, now.toISOString(), new Date(now.getTime() - everyMs)]);
  return r.length > 0;
}

/** The likely cause of a run of failed shifts, from their outcomes and what they recorded. */
function likelyCause(rows: { outcome: string; summary: string | null }[]): { text: string; pause: boolean } {
  const all = rows.map(r => r.summary ?? '').join('\n');
  if (/model_not_found|not_found_error|model\W.{0,40}(not found|does not exist|retired|deprecated)/i.test(all))
    return { text: 'update the engine: the model was not found (retired?). Bump the Agent SDK and CLI pin in company/harness', pause: true };
  if (rows.some(r => r.outcome === 'auth') || /authentication|oauth|unauthori[sz]ed|\b401\b|billing/i.test(all))
    return { text: 'renew CLAUDE_CODE_OAUTH_TOKEN (or the API credits)', pause: true };
  if (rows.every(r => r.outcome === 'infra'))
    return { text: 'GitHub, the Anthropic API or the runner is failing; shifts retry with backoff', pause: false };
  return { text: 'read the last shifts on the dashboard; the engine may need updating', pause: true };
}

/**
 * I3 breaker. When the last BREAKER_SHIFTS ended shifts (limits and the gate aside), over at least BREAKER_JOBS jobs,
 * all failed, the cause is the company's, not a job's: one alert naming it, and for anything but a passing outage, a
 * pause the owner lifts (with the reason in settings.paused_reason). Only shifts since the last trip count, so lifting
 * the pause doesn't trip it again at once.
 */
async function breaker(sql: Sql, now: Date) {
  const [s] = await sql.q<{ at: string | null; paused: boolean }>("select chores->>'breaker' as at, paused from settings where id = 1");
  const rows = await sql.q<{ job: number; outcome: string; summary: string | null }>(
    `select job, outcome, summary from shifts where ended_at is not null and outcome not in ('gated','rate_limited','lost')
       and ($1::timestamptz is null or ended_at > $1) order by ended_at desc, id desc limit ${BREAKER_SHIFTS}`, [s.at]);
  if (rows.length < BREAKER_SHIFTS || !rows.every(r => ['error', 'auth', 'infra'].includes(r.outcome))) return;
  if (new Set(rows.map(r => r.job)).size < BREAKER_JOBS) return;
  const cause = likelyCause(rows);
  await sql.q("update settings set chores = jsonb_set(chores, '{breaker}', to_jsonb($1::text)) where id = 1", [now.toISOString()]);
  if (cause.pause && !s.paused) await sql.q('update settings set paused = true, paused_reason = $1 where id = 1', [cause.text]);
  await alert(sql, cause.pause
    ? `The company paused itself: the last ${BREAKER_SHIFTS} shifts, over several jobs, all failed. Likely cause: ${cause.text}. Unpause from the dashboard once it is fixed.`
    : `The last ${BREAKER_SHIFTS} shifts, over several jobs, failed before they could start. Likely cause: ${cause.text}.`);
}

/** M6: queued jobs that can never run (their role is gone, or the employee they are bound to no longer exists) fail,
 *  with one alert, instead of filling the queue forever. A role whose file is only broken keeps its jobs. */
async function failOrphans(d: Deps) {
  const broken = new Set((d.roleErrors ?? []).map(e => e.file.replace(/\.md$/, '')));
  const orphans = (await d.sql.q<{ id: number; role: string; employee: string | null }>("select id, role, employee from jobs where state = 'queued'"))
    .filter(j => {
      const r = d.roles.get(j.role);
      if (!r) return !broken.has(j.role);
      return j.employee != null && !employeeIds(r).includes(j.employee);
    });
  const failed: string[] = [];
  for (const j of orphans) {
    const r = await d.sql.q("update jobs set state = 'failed', note = $2 where id = $1 and state = 'queued' returning id",
      [j.id, `No such ${d.roles.has(j.role) ? `employee ${j.employee}` : `role ${j.role}`}.`]);
    if (r.length) failed.push(`#${j.id} (${j.role}${j.employee ? `/${j.employee}` : ''})`);
  }
  if (failed.length) await alert(d.sql, `Failed ${failed.length} queued job(s) whose role or employee no longer exists: ${failed.join(', ').slice(0, 500)}.`);
}

/** The job that moves an item on from a stage, when nothing is queued for it. */
function stageJob(w: WorkItem): { role: string; kind: string; employee?: string; priority: number } | null {
  if (w.stage === 'build') return w.owner ? { role: roleIdOf(w.owner), kind: 'fix', employee: w.owner, priority: PRIORITY.fix } : { role: 'engineer', kind: 'build', priority: PRIORITY.work };
  if (w.stage === 'plan') return w.plan && w.size !== 'small' && !w.tech_plan ? { role: 'architect', kind: 'tech-plan', priority: PRIORITY.work } : { role: 'product-manager', kind: 'plan', priority: PRIORITY.work };
  if (w.stage === 'design') return { role: 'product-designer', kind: 'design', priority: PRIORITY.work };
  return null;
}

/**
 * I4: hourly, nothing stays stranded.
 * - checks with no open job: evaluate again (owed checks get jobs; all passed gets a release job).
 * - build, plan or design untouched for 24 hours with no open job: the stage's job again.
 * - broken: an alert to the owner, once a week.
 */
async function sweep(d: Deps, now: Date) {
  if (!(await due(d.sql, 'sweep', 3_600_000, now))) return;
  const items = await d.sql.q<WorkItem>(
    `select * from work_items w where stage in ('checks','build','plan','design','broken')
        and not exists (select 1 from jobs j where j.work_item = w.id and j.state in ('queued','running')) order by id`);
  const ctx = { sql: d.sql, gh: d.gh, cfg: d.cfg, roles: d.roles, employee: 'engine', role: undefined, release: async () => '' } as unknown as Ctx;
  for (const w of items) {
    try {
      if (w.stage === 'checks') {
        if (!d.cfg || !w.pr) continue;
        const info = await d.gh.prInfo(w.pr);
        if (info.state === 'closed') await alert(d.sql, `#${w.id} waits in checks, but PR #${w.pr} was closed. Reopen it or move the item on.`);
        else await evaluate(ctx, w);
      } else if (w.stage === 'broken') {
        await alert(d.sql, `#${w.id} "${w.title}" is broken${w.applied_sha ? ': its migrations are applied to production but its PR is not merged'
          : w.merged_sha ? `: its release failed and ${w.merged_sha.slice(0, 7)} may still be on main` : ''}. Fix it by hand, or have the chief of staff reopen it.`);
      } else if (new Date(w.updated_at).getTime() < now.getTime() - DAY) {
        const j = stageJob(w);
        if (!j || !d.roles.has(j.role)) continue;
        await enqueue(d.sql, { ...j, work_item: w.id, note: `#${w.id} sat in ${w.stage} for a day with nothing queued. Pick it up where it stopped.` });
        await d.sql.q('update work_items set updated_at = $2 where id = $1', [w.id, now]);
      }
    } catch (e) {
      console.error(`sweep: #${w.id}: ${String(e).slice(0, 200)}`);
    }
  }
}

/** I5 and I6: once a day, re-enable the scheduled workflows (GitHub disables them after 60 days without repository
 *  activity, and the nightly backup's pushes go to another repo), warn when main has been quiet for 45 days, and warn
 *  when the notebook nears the free tier's limit. */
async function daily(d: Deps, now: Date) {
  if (!(await due(d.sql, 'daily', DAY, now))) return;
  for (const w of SCHEDULED) await d.gh.enableWorkflow(w).catch(e => console.error(`could not enable ${w}: ${String(e).slice(0, 200)}`));
  const last = await d.gh.lastMainCommit().catch(() => null);
  if (last && now.getTime() - last.getTime() > 45 * DAY)
    await alert(d.sql, `main has had no commit since ${last.toISOString().slice(0, 10)}. GitHub disables scheduled workflows after 60 days `
      + 'without activity; the engine re-enables them daily, but check the Actions tab if the company has gone quiet.');
  const [{ bytes }] = await d.sql.q<{ bytes: string | null }>('select db_bytes as bytes from settings where id = 1');
  if (bytes != null && Number(bytes) > DB_ALERT_BYTES)
    await alert(d.sql, `The notebook is ${Math.round(Number(bytes) / 1024 / 1024)} MB; the free tier stops writes at 500 MB. Check the nightly backup and compaction.`);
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
// heartbeat, or, with no such shift, the job itself started long ago. A job with no shift row yet gets 25 more minutes
// (45 in all): its runner may be queued, or still in setup (npm ci, images for a local database, browser libraries).
const STALE = `coalesce((select max(s.heartbeat_at) from shifts s where s.job = j.id and s.started_at >= j.started_at), j.started_at + interval '25 minutes') < $1`;

async function run(d: Deps, now: Date) {
  const { sql } = d;
  for (const e of d.roleErrors ?? []) await alert(sql, `Role file ${e.file} is invalid and was skipped: ${e.error}`);
  await breaker(sql, now);
  await failOrphans(d);
  await daily(d, now);
  await sweep(d, now);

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

  // 2b. A debate has finished when nothing is left queued or running on the item. Call the CEO now instead of at the daily
  // decide-pitches time: once per change in the thread, so a debate the CEO leaves open is not re-sent every run.
  if (d.roles.has('ceo')) {
    const done = await sql.q<{ id: number }>(
      `select w.id from work_items w where w.stage = 'debate'
          and exists (select 1 from messages m where m.work_item = w.id and m.kind = 'argument')
          and not exists (select 1 from jobs j where j.work_item = w.id and j.state in ('queued','running'))
          and not exists (select 1 from jobs c where c.role = 'ceo' and c.kind = 'routine:decide-pitches'
                            and c.created_at > (select max(m.created_at) from messages m where m.work_item = w.id))
        order by w.id`);
    if (done.length) await enqueue(sql, { role: 'ceo', kind: 'routine:decide-pitches', priority: PRIORITY.debate,
      note: `The debate on ${done.map(r => `#${r.id}`).join(', ')} has finished. Decide it now.` });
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

  // Aging: each hour a job has been due moves it one priority level (10) up, to no higher than a release's. Without it a
  // steady stream of checks keeps every slot, and routines (the CEO deciding debated pitches) and planned work never run.
  // Ties keep the original priority order.
  const queued = await sql.q<Job>(
    `select * from jobs where state = 'queued' and not_before <= $1
      order by greatest(priority - 10 * floor(extract(epoch from ($1::timestamptz - not_before)) / 3600), ${PRIORITY.release}),
               priority, created_at, id limit 200`, [now]);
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
