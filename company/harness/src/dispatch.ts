import type { Sql } from './db.js';
import type { GitHubPort } from './github.js';
import { type Role, employeeIds, roleIdOf } from './roles.js';
import type { Job, Review, WorkItem } from './types.js';
import { type ChecksConfig, checkStatus, owedChecks, allPassed } from './checks.js';
import { evaluate, startDebate, startTriage, type Ctx } from './actions.js';
import { readGate, getSettings, readUsage, hasHeadroom, tokensToday, utcMidnight, type Gate } from './governor.js';
import { enqueue, PRIORITY, alertOnce } from './jobs.js';
import { BOUND_KINDS, jobLimits } from './shift.js';
import { queueOverdueLookBacks } from './release.js';
import { recordUptime } from './signals/uptime.js';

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

/** The first due time after `now`. */
export function nextDue(every: string, now: Date): Date {
  let t = lastDue(every, new Date(now.getTime() + 32 * 86_400_000));
  for (let p = lastDue(every, new Date(t.getTime() - 1)); p > now; p = lastDue(every, new Date(t.getTime() - 1))) t = p;
  return t;
}

const MIN = 60_000;
/** The longest the dispatcher sleeps: the sweep and the daily chores run on the hour even when nothing else calls it. */
export const WAKE_MAX_MS = 60 * MIN;
/** While shifts run they call the dispatcher when they end; this backstop covers one that dies without calling. */
export const WAKE_RUNNING_MS = 25 * MIN;
/** Work that is due waits behind an open gate (headroom, a daily share) with nothing running: look again this often. */
export const WAKE_POLL_MS = 15 * MIN;
/** How long an armed waker is taken on trust before the next run sends a new one (which cancels it). */
export const WAKE_TRUST_MS = 5 * MIN;

/**
 * When the dispatcher must run next, whatever else happens: GitHub's cron may never fire (it didn't, for this repo's first
 * day), and a closed gate with nothing running would otherwise stall the company until someone started it by hand.
 */
export function wakeAt(now: Date, s: { gate: Pick<Gate, 'open' | 'retryAt'>; running: number; waiting: boolean;
  nextNotBefore: Date | null; nextRoutine: Date | null }): Date {
  const t = now.getTime();
  const at = [t + WAKE_MAX_MS];
  if (s.running > 0) at.push(t + WAKE_RUNNING_MS);
  if (s.waiting) {
    if (!s.gate.open && s.gate.retryAt) at.push(s.gate.retryAt.getTime());
    else if (s.gate.open && s.running === 0) at.push(t + WAKE_POLL_MS);
  }
  for (const d of [s.nextNotBefore, s.nextRoutine]) if (d) at.push(d.getTime());
  return new Date(Math.max(Math.min(...at), t + MIN));
}

type Deps = { sql: Sql; gh: GitHubPort; roles: Map<string, Role>; roleErrors?: { file: string; error: string }[]; now?: () => Date;
  /** checks.json: the hourly sweep re-evaluates items waiting in checks. Without it the sweep skips them. */
  cfg?: ChecksConfig;
  /** Quad's production URL: each run records whether it answers (signals/uptime). Unset: nothing is recorded. */
  liveUrl?: string; fetchFn?: typeof fetch };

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

/** Keeps the employees table in step with the role files: only when the roster (role ids and employee ids) changed since
 *  the last seed. Returns whether it wrote. */
export async function seedRoster(sql: Sql, roles: Map<string, Role>): Promise<boolean> {
  const roster = JSON.stringify([...roles.values()].map(r => [r.id, employeeIds(r)]).sort());
  const [{ last }] = await sql.q<{ last: string | null }>("select chores->>'roster' as last from settings where id = 1");
  if (last === roster) return false;
  for (const r of roles.values()) for (const id of employeeIds(r))
    await sql.q('insert into employees (id, role) values ($1,$2) on conflict (id) do update set role = excluded.role', [id, r.id]);
  await sql.q("update settings set chores = jsonb_set(chores, '{roster}', to_jsonb($1::text)) where id = 1", [roster]);
  return true;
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

/** When the routine's last shift ended (or, with no shift, when its last job was queued); null if it never ran. */
async function lastRun(sql: Sql, role: string, kind: string): Promise<Date | null> {
  const [{ at }] = await sql.q<{ at: Date | null }>(
    'select max(coalesce(s.ended_at, j.created_at)) as at from jobs j left join shifts s on s.job = j.id where j.role = $1 and j.kind = $2',
    [role, kind]);
  return at ? new Date(at) : null;
}

/** No-AI preconditions for routines, by role and routine name; a routine not listed always runs. Weekly and monthly
 *  routines are left alone. */
export const ROUTINE_NEEDED: Record<string, (sql: Sql, role: string, kind: string) => Promise<boolean>> = {
  // The dispatcher already calls the CEO when a debate finishes; the daily call is only a backstop.
  'ceo/decide-pitches': async sql => (await sql.q("select 1 from work_items where stage = 'debate' limit 1")).length > 0,
  'chief-of-staff/daily-summary': async (sql, role, kind) => {
    const since = await lastRun(sql, role, kind);
    return since == null || (await sql.q(
      '(select 1 from shifts where started_at > $1 limit 1) union all (select 1 from messages where created_at > $1 limit 1)', [since])).length > 0;
  },
};

/** The company never waits for the weekly tester passes: when nothing is queued or running and the gate is open, the user
 *  tester runs one of these passes at once, so new bugs and ideas keep coming. */
export const REFILL_ROLE = 'user-tester', REFILL_PASSES = ['student-pass', 'counselor-pass'];
/** The least time after a tester pass ends before an extra one starts. It doubles for each extra pass in a row after
 *  which nothing new was filed (a pass that finds nothing would otherwise repeat every hour), up to the max. */
export const REFILL_GAP_MS = 60 * MIN, REFILL_GAP_MAX_MS = 8 * 60 * MIN;
const REFILL_NOTE = 'The company has run out of queued work, so this is an extra pass to find more. Pick tasks you have not tried recently '
  + '(your notebook says which), so it finds something new.';

/** The passes the user tester has, and when the next extra one may start: null when it has none, or one is open. */
async function refillTiming(d: Deps, now: Date): Promise<{ at: Date; streak: number; passes: string[] } | null> {
  const r = d.roles.get(REFILL_ROLE);
  const passes = (r?.routines ?? []).map(rt => rt.name).filter(n => REFILL_PASSES.includes(n));
  if (!passes.length) return null;
  const kinds = passes.map(p => `routine:${p}`);
  if ((await d.sql.q("select 1 from jobs where role = $1 and kind = any($2::text[]) and state in ('queued','running') limit 1",
    [REFILL_ROLE, `{${kinds.join(',')}}`])).length) return null;
  const [{ last }] = await d.sql.q<{ last: Date | null }>(
    'select max(coalesce(s.ended_at, j.created_at)) as last from jobs j left join shifts s on s.job = j.id where j.role = $1 and j.kind = any($2::text[])',
    [REFILL_ROLE, `{${kinds.join(',')}}`]);
  const [{ at, streak }] = await d.sql.q<{ at: string | null; streak: string | null }>(
    "select chores->>'refill' as at, chores->>'refill_streak' as streak from settings where id = 1");
  // The last extra pass found nothing new (no item filed since it was queued): wait twice as long before the next.
  const filed = at == null || (await d.sql.q('select 1 from work_items where created_at > $1 limit 1', [at])).length > 0;
  const n = at == null || filed ? 0 : Number(streak ?? 0) + 1;
  const gap = Math.min(REFILL_GAP_MS * 2 ** n, REFILL_GAP_MAX_MS);
  return { at: new Date(last ? new Date(last).getTime() + gap : now.getTime()), streak: n, passes };
}

/** When the company has run out of work, queue an extra tester pass (the one that ran longest ago) instead of waiting
 *  for its weekly time. Returns the job id, or null. */
async function refill(d: Deps, now: Date): Promise<number | null> {
  const { sql } = d;
  const [{ busy }] = await sql.q<{ busy: boolean }>(
    "select exists (select 1 from jobs where state = 'running' or (state = 'queued' and not_before <= $1)) as busy", [now]);
  if (busy || !(await readGate(sql, now)).open) return null;
  const t = await refillTiming(d, now);
  if (!t || t.at > now) return null;
  const last = new Map<string, number>();
  for (const p of t.passes) last.set(p, (await lastRun(sql, REFILL_ROLE, `routine:${p}`))?.getTime() ?? 0);
  const pass = [...t.passes].sort((a, b) => last.get(a)! - last.get(b)!)[0];
  const id = await enqueue(sql, { role: REFILL_ROLE, kind: `routine:${pass}`, priority: PRIORITY.routine, note: REFILL_NOTE });
  if (id != null) await sql.q("update settings set chores = chores || jsonb_build_object('refill', $1::text, 'refill_streak', $2::text) where id = 1",
    [now.toISOString(), String(t.streak)]);
  return id;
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
  if (w.stage === 'build') return w.owner ? { role: roleIdOf(w.owner), kind: 'fix', employee: w.owner, priority: PRIORITY.fix } : { role: w.engine ? 'mechanic' : 'engineer', kind: 'build', priority: PRIORITY.work };
  if (w.stage === 'plan') return w.plan && w.size !== 'small' && !w.tech_plan ? { role: 'architect', kind: 'tech-plan', priority: PRIORITY.work } : { role: 'product-manager', kind: 'plan', priority: PRIORITY.work };
  if (w.stage === 'design') return { role: 'product-designer', kind: 'design', priority: PRIORITY.work };
  // A bug whose triage failed for good would otherwise wait in 'decided' for ever.
  if (w.stage === 'decided' && w.kind === 'bug') return { role: 'product-manager', kind: 'triage', priority: PRIORITY.fix };
  return null;
}

/** A bug the product manager approved in triage but left without the plan it was to write in that same shift: its
 *  plan job is queued at the next sweep, not a day later. */
async function unplanned(sql: Sql, w: WorkItem): Promise<boolean> {
  if (w.stage !== 'plan' || w.plan) return false;
  const [last] = await sql.q<{ kind: string; state: string }>('select kind, state from jobs where work_item = $1 order by id desc limit 1', [w.id]);
  return last?.kind === 'triage' && last.state === 'done';
}

/**
 * Why sweeping an item in checks again would only repeat what failed or was refused, for a reason that still holds; null
 * when it may go on. A check whose last job failed (twice, or for good) waits for someone, or a new commit, to start it
 * again. A release already tried on this commit and these reviews waits while releases are paused or CI has not passed.
 */
async function held(sql: Sql, gh: GitHubPort, cfg: ChecksConfig, w: WorkItem,
  info: { headSha: string; files: Parameters<typeof owedChecks>[0] }): Promise<string | null> {
  const reviews = await sql.q<Review>('select * from reviews where work_item = $1', [w.id]);
  const st = checkStatus(owedChecks(info.files, cfg), reviews, info.headSha);
  for (const [check, state] of Object.entries(st)) {
    if (state !== 'waiting') continue;
    const [last] = await sql.q<{ state: string }>('select state from jobs where work_item = $1 and kind = $2 order by id desc limit 1', [w.id, `check:${check}`]);
    if (last?.state === 'failed')
      return `is stuck in checks: its ${check} review job failed and is not retried every hour. The chief of staff should look at it; a new commit on the change also starts the review again.`;
  }
  if (!allPassed(st)) return null;
  const [rel] = await sql.q<{ at: Date }>("select created_at as at from jobs where work_item = $1 and kind = 'release' order by id desc limit 1", [w.id]);
  const newest = Math.max(0, ...reviews.filter(r => r.commit_sha === info.headSha).map(r => new Date(r.created_at).getTime()));
  // Work this item depends on is not live yet: its release would only be refused again, every hour.
  const deps = (w.depends_on ?? []).map(Number).filter(Number.isInteger);
  if (deps.length) {
    const open = await sql.q<{ id: number; stage: string }>(
      "select id, stage from work_items where id = any($1::int[]) and stage <> 'released' order by id", [`{${deps.join(',')}}`]);
    const dead = open.filter(o => o.stage === 'rejected' || o.stage === 'parked');
    if (dead.length) return `passed every check, but it depends on ${dead.map(o => `#${o.id} (${o.stage})`).join(', ')}, which will not be released as things stand. `
      + 'The architect or the product manager should drop the dependency or reopen that work.';
    if (open.length) return `passed every check and waits for ${open.map(o => `#${o.id} (${o.stage})`).join(', ')} to be released first. It is released once they are live.`;
  }
  if (!rel || new Date(rel.at).getTime() < newest) return null;
  // The engine already tried this commit and handed it to the release manager: trying again would only repeat the refusal
  // and call the release manager in again, every hour. A new commit, or the release manager's own release, moves it on.
  const [handed] = await sql.q<{ at: Date }>("select created_at as at from jobs where work_item = $1 and kind = 'release-review' order by id desc limit 1", [w.id]);
  if (handed && new Date(handed.at).getTime() >= newest)
    return 'passed every check, but the engine could not release it and the release manager has looked at it. It is not tried again every hour: '
      + 'see the release manager\'s note on the item. A new commit on the change starts it again.';
  const [{ paused }] = await sql.q<{ paused: boolean }>('select releases_paused as paused from settings where id = 1');
  if (paused) return 'passed every check, but releases are paused until a deploy is seen working. Its release is tried again once they resume.';
  const ci = await gh.ciState(info.headSha);
  if (ci === 'pending') return `passed every check, but CI on PR #${w.pr} has not finished, so its release stopped. It is tried again once CI passes.`;
  if (ci === 'failure') return `passed every check, but CI failed on PR #${w.pr}, so it was not released. It is tried again once CI passes.`;
  return null;
}

const NUDGE = ' for a day with nothing queued.';
const stale = (w: WorkItem, now: Date) => new Date(w.updated_at).getTime() < now.getTime() - DAY;
const openJob = async (sql: Sql, item: number) =>
  (await sql.q("select 1 from jobs where work_item = $1 and state in ('queued','running') limit 1", [item])).length > 0;
/** Work this item depends on is still being done (not released, rejected or parked): waiting for it is not a stall. */
async function waitsForOthers(sql: Sql, w: WorkItem) {
  const deps = (w.depends_on ?? []).map(Number).filter(Number.isInteger);
  return deps.length > 0 && (await sql.q(
    "select 1 from work_items where id = any($1::int[]) and stage not in ('released','rejected','parked') limit 1", [`{${deps.join(',')}}`])).length > 0;
}
/** #57: how long a build or fix job waits before the dispatcher looks at its item's dependencies again. */
export const HOLD_MS = 3600_000;
/** The items this one depends on that are still being worked on (not released, rejected or parked). */
async function heldBy(sql: Sql, item: number): Promise<number[]> {
  const [w] = await sql.q<{ depends_on: unknown }>('select depends_on from work_items where id = $1', [item]);
  const deps = (Array.isArray(w?.depends_on) ? w.depends_on : []).map(Number).filter(Number.isInteger);
  if (!deps.length) return [];
  return (await sql.q<{ id: number }>("select id from work_items where id = any($1::int[]) and stage not in ('released','rejected','parked') order by id",
    [`{${deps.join(',')}}`])).map(r => r.id);
}
/** How many unstick jobs one item gets in three days before the engine tells the owner instead. */
export const UNSTICKS = 2;

/** The chief of staff gets a stalled item: it works out who must act and hands it to them. When its hand-offs have not
 *  moved the item in three days, the owner gets one alert instead of more of the same. */
async function unstick(d: Deps, w: WorkItem, now: Date, why: string) {
  const [{ n }] = await d.sql.q<{ n: number }>(
    "select count(*)::int as n from jobs where work_item = $1 and kind = 'unstick' and created_at > now() - interval '3 days'", [w.id]);
  if (n >= UNSTICKS || !d.roles.has('chief-of-staff'))
    await alertOnce(d.sql, `#${w.id} "${w.title}" has been stuck in ${w.stage} for days and the chief of staff's hand-offs have not moved it. ${why} Look at it on the dashboard.`, w.id);
  else await enqueue(d.sql, { role: 'chief-of-staff', kind: 'unstick', priority: PRIORITY.fix, work_item: w.id,
    note: `#${w.id} sat in ${w.stage}${NUDGE} ${why}` });
  await d.sql.q('update work_items set updated_at = $2 where id = $1', [w.id, now]);
}

/**
 * I4: hourly, nothing stays stranded.
 * - checks with no open job: evaluate again (owed checks get jobs; all passed gets a release job), unless that would
 *   only repeat a failure or a refusal whose reason still holds (held): then one alert instead.
 * - build, plan or design untouched for 24 hours with no open job: the stage's job again, once. If that job ended
 *   without moving it, the item goes to the chief of staff instead (unstick), who hands it to whoever must act.
 * - checks untouched for 24 hours with nothing queued because a review blocks, a review job failed or the PR was closed:
 *   the chief of staff too. Waits for CI, releases or other work are not stalls.
 * - broken: an alert to the owner, once a week.
 * A post starts nobody's shift, so without this an item whose next step is someone else's waits for ever.
 */
async function sweep(d: Deps, now: Date) {
  if (!(await due(d.sql, 'sweep', 3_600_000, now))) return;
  // A builder's look-back owed for over a week becomes its own job again.
  await queueOverdueLookBacks(d.sql, now).catch(e => console.error(`sweep: look-backs: ${String(e).slice(0, 200)}`));
  const items = await d.sql.q<WorkItem>(
    `select * from work_items w where stage in ('checks','build','plan','design','broken','decided')
        and not exists (select 1 from jobs j where j.work_item = w.id and j.state in ('queued','running')) order by id`);
  const ctx = { sql: d.sql, gh: d.gh, cfg: d.cfg, roles: d.roles, employee: 'engine', role: undefined, release: async () => '' } as unknown as Ctx;
  for (const w of items) {
    try {
      if (w.stage === 'checks') {
        if (!d.cfg || !w.pr) continue;
        const info = await d.gh.prInfo(w.pr);
        let stall: string | null = null;
        if (info.state === 'closed') {
          await alertOnce(d.sql, `#${w.id} waits in checks, but PR #${w.pr} was closed. Reopen it or move the item on.`, w.id);
          stall = `Its PR #${w.pr} was closed.`;
        } else {
          const why = await held(d.sql, d.gh, d.cfg, w, info);
          if (why) await alertOnce(d.sql, `#${w.id} "${w.title}" ${why}`, w.id);
          else await evaluate(ctx, w);
          const reviews = await d.sql.q<Review>('select * from reviews where work_item = $1', [w.id]);
          const blocked = Object.entries(checkStatus(owedChecks(info.files, d.cfg), reviews, info.headSha)).filter(([, v]) => v === 'blocked').map(([k]) => k);
          if (blocked.length) stall = `The ${blocked.join(' and ')} review${blocked.length > 1 ? 's block' : ' blocks'} its current commit, and no fix is queued.`;
          else if (why?.startsWith('is stuck in checks')) stall = `A review job failed for good: ${why}`;
        }
        if (stall && stale(w, now) && !(await openJob(d.sql, w.id))) await unstick(d, w, now, stall);
      } else if (w.stage === 'broken') {
        await alert(d.sql, `#${w.id} "${w.title}" is broken${w.applied_sha ? ': its migrations are applied to production but its PR is not merged'
          : w.merged_sha ? `: its release failed and ${w.merged_sha.slice(0, 7)} may still be on main` : ''}. Fix it by hand, or have the chief of staff reopen it.`);
      } else if (stale(w, now) || await unplanned(d.sql, w)) {
        if (await waitsForOthers(d.sql, w)) continue;
        const [last] = await d.sql.q<{ kind: string; role: string; employee: string | null; note: string }>(
          'select kind, role, employee, note from jobs where work_item = $1 order by id desc limit 1', [w.id]);
        if (last && (last.kind === 'unstick' || (last.note ?? '').includes(NUDGE))) {
          await unstick(d, w, now, `The last job (${last.kind} for ${last.employee ?? last.role}) ended without moving it.`);
          continue;
        }
        const j = stageJob(w);
        if (!j || !d.roles.has(j.role)) continue;
        await enqueue(d.sql, { ...j, work_item: w.id, note: `#${w.id} sat in ${w.stage}${NUDGE} Pick it up where it stopped.` });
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

/** How old the last nightly backup may get before the dispatcher starts nightly.yml itself, and how long it waits for a
 *  started one to finish before starting another. */
export const NIGHTLY_LATE_MS = 25 * 3_600_000, NIGHTLY_AGAIN_MS = 3 * 3_600_000;

/** The nightly backup has its own cron, but GitHub never fired a schedule on this repository after it was recreated
 *  (2026-12-11). So when the last backup (settings.chores.nightly, stamped by the export) is over 25 hours old, the
 *  dispatcher starts the workflow. With a working cron the backup is never that old and this does nothing. */
async function nightly(d: Deps, now: Date) {
  const [{ last }] = await d.sql.q<{ last: string | null }>("select chores->>'nightly' as last from settings where id = 1");
  if (last && now.getTime() - new Date(last).getTime() < NIGHTLY_LATE_MS) return;
  if (last && now.getTime() - new Date(last).getTime() > 2 * NIGHTLY_LATE_MS)
    await alert(d.sql, `The nightly backup has not gone through since ${new Date(last).toISOString().slice(0, 10)}. Look at the nightly workflow's last runs on GitHub.`);
  if (!(await due(d.sql, 'nightly-start', NIGHTLY_AGAIN_MS, now))) return;
  await d.gh.dispatch('nightly.yml', {}).catch(e => console.error(`could not start the nightly backup: ${String(e).slice(0, 200)}`));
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
    return { started: [] as number[], reaped: [] as number[], gate: 'locked', wake: null as string | null };
  }
  let armed = false;
  try {
    const out = await run(d, now);
    const wake = await arm(d, now);
    armed = true;
    return { ...out, wake };
  } finally {
    // Even after a failed run (or a failed first try at arming), something must call the dispatcher again. wake.yml also
    // arms its own successor an hour out, so a run that dies before this line is still followed by another.
    if (!armed) await arm(d, now).catch(e => console.error(`could not arm the waker: ${String(e).slice(0, 200)}`));
    await d.sql.q('update settings set last_dispatch_at = null where id = 1');
  }
}

/**
 * Arms wake.yml to start the dispatcher at wakeAt's time. One waker sleeps at a time (its concurrency group cancels the
 * older), so the armed time is kept in settings.chores and a new waker is sent only when it must wake earlier, or the
 * armed one has already woken. Returns the time the dispatcher will be woken, or null if no waker could be armed.
 */
async function arm(d: Deps, now: Date): Promise<string | null> {
  const { sql } = d;
  const [j] = await sql.q<{ running: number; waiting: boolean; next: Date | null }>(
    `select count(*) filter (where state = 'running')::int as running,
            coalesce(bool_or(state = 'queued' and not_before <= $1), false) as waiting,
            min(not_before) filter (where state = 'queued' and not_before > $1) as next
       from jobs where state in ('queued','running')`, [now]);
  const routines = [...d.roles.values()].flatMap(r => r.routines.map(rt => nextDue(rt.every, now).getTime()));
  // While the company is out of work, wake when the next extra tester pass may start, not up to an hour later.
  const next = await refillTiming(d, now).catch(() => null);
  if (next && next.at > now) routines.push(next.at.getTime());
  const at = wakeAt(now, { gate: await readGate(sql, now), running: j.running, waiting: j.waiting,
    nextNotBefore: j.next ? new Date(j.next) : null, nextRoutine: routines.length ? new Date(Math.min(...routines)) : null });
  const [{ armed, sent }] = await sql.q<{ armed: string | null; sent: string | null }>(
    "select chores->>'wake' as armed, chores->>'wake_sent' as sent from settings where id = 1");
  // The armed time is only what this side remembers: the waker itself may have died, or been skipped while the company
  // was switched off. So it is trusted for a few minutes (a burst of runs as shifts end), and sent again after that.
  if (armed && sent && now.getTime() - new Date(sent).getTime() < WAKE_TRUST_MS
    && new Date(armed) > now && new Date(armed).getTime() <= at.getTime() + MIN) return armed;
  try {
    await d.gh.dispatch('wake.yml', { at: at.toISOString() });
  } catch (e) {
    console.error(`could not arm the waker: ${String(e).slice(0, 200)}`);
    return null;
  }
  await sql.q("update settings set chores = chores || jsonb_build_object('wake', $1::text, 'wake_sent', $2::text) where id = 1", [at.toISOString(), now.toISOString()]);
  return at.toISOString();
}

// A running job is stale when its current attempt's shifts (started at or after the job) have no recent
// heartbeat, or, with no such shift, the job itself started long ago. A job with no shift row yet gets 25 more minutes
// (45 in all): its runner may be queued, or still in setup (npm ci, images for a local database, browser libraries).
// A release runs in the engine with no shift row at all (enginejobs.ts), through migrations and a deploy: 90 in all.
const STALE = `coalesce((select max(s.heartbeat_at) from shifts s where s.job = j.id and s.started_at >= j.started_at), j.started_at + case when j.kind = 'release' then interval '70 minutes' else interval '25 minutes' end) < $1`;

async function run(d: Deps, now: Date) {
  const { sql } = d;
  for (const e of d.roleErrors ?? []) await alert(sql, `Role file ${e.file} is invalid and was skipped: ${e.error}`);
  // The dashboard's "dispatcher ran N minutes ago".
  await sql.q("update settings set chores = jsonb_set(chores, '{dispatch}', to_jsonb($1::text)) where id = 1", [now.toISOString()]);
  await breaker(sql, now);
  await failOrphans(d);
  await daily(d, now);
  await nightly(d, now);
  await sweep(d, now);
  // Signals: does the live site answer? Never stops a run (a missing table on an older notebook included).
  if (d.liveUrl) await recordUptime(sql, d.liveUrl, d.fetchFn ?? fetch, now).catch(e => console.error(`uptime: ${String(e).slice(0, 200)}`));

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
    if (dead) await alert(sql, j.kind === 'release'
      ? `Job ${j.id} (release of #${j.work_item}) stopped without finishing. Check the change on GitHub and the live site before it is released again.`
      : `Job ${j.id} (${j.kind}) failed: two shifts in a row stopped reporting.`);
  }

  // 2. Queue routines that have come due. One with nothing to do is skipped, and counts as done for that period.
  const [{ chores }] = await sql.q<{ chores: Record<string, string> }>('select chores from settings where id = 1');
  for (const r of d.roles.values()) for (const rt of r.routines) {
    const due = lastDue(rt.every, now);
    const kind = `routine:${rt.name}`, key = `skip:${r.id}/${rt.name}`;
    if (chores[key] && new Date(chores[key]) >= due) continue;
    const had = await sql.q('select 1 from jobs where role = $1 and kind = $2 and created_at >= $3 limit 1', [r.id, kind, due]);
    if (had.length) continue;
    const needed = ROUTINE_NEEDED[`${r.id}/${rt.name}`];
    if (needed && !(await needed(sql, r.id, kind))) {
      await sql.q('update settings set chores = jsonb_set(chores, array[$1::text], to_jsonb($2::text)) where id = 1', [key, due.toISOString()]);
      continue;
    }
    await enqueue(sql, { role: r.id, kind, priority: PRIORITY.routine, not_before: due });
  }

  // 2b. A debate has finished when nothing is left queued or running on the item. Call the CEO now instead of at the daily
  // decide-pitches time: once per change in the thread, so a debate the CEO leaves open is not re-sent every run.
  if (d.roles.has('ceo')) {
    const done = await sql.q<{ id: number }>(
      `select w.id from work_items w where w.stage = 'debate'
          and exists (select 1 from messages m where m.work_item = w.id and m.kind = 'argument')
          and not exists (select 1 from jobs j where j.work_item = w.id and j.state in ('queued','running'))
          and not exists (select 1 from jobs c where c.role = 'ceo' and c.kind = 'routine:decide-pitches'
                            and c.created_at > (select max(m.created_at) from messages m where m.work_item = w.id and m.author <> 'engine'))
        order by w.id`);
    if (done.length) await enqueue(sql, { role: 'ceo', kind: 'routine:decide-pitches', priority: PRIORITY.debate,
      note: `The debate on ${done.map(r => `#${r.id}`).join(', ')} has finished. Decide it now.` });
  }

  // 2c. What the owner files from the dashboard arrives with no jobs (the dashboard can't queue any). Start its debate
  // or triage here, exactly as file_idea and file_bug do for an employee's.
  for (const w of await sql.q<WorkItem>(
    `select * from work_items w where w.author = 'owner' and w.stage in ('debate','decided')
        and not exists (select 1 from jobs j where j.work_item = w.id) order by w.id`)) {
    if (w.kind === 'idea') {
      // The dashboard writes the "changes what people see" answer as the body's last line; unknown counts as yes.
      if (/^\*\*Changes what people see:\*\* no$/m.test(w.body ?? '') && w.changes_screens !== false) {
        await sql.q('update work_items set changes_screens = false where id = $1', [w.id]);
        w.changes_screens = false;
      }
      await startDebate({ sql, roles: d.roles }, w, null);
    } else if (w.kind === 'bug') await startTriage({ sql, roles: d.roles }, w);
  }

  // 2d. Out of work: an extra tester pass now, so the company doesn't sit idle until the next weekly one.
  await refill(d, now).catch(e => console.error(`refill: ${String(e).slice(0, 200)}`));

  // 3. Start shifts while the gate is open.
  const gate = await readGate(sql, now);
  const out: { started: number[]; reaped: typeof reaped; gate: string; held?: string[] } = { started: [], reaped, gate: gate.reason };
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
  // A Fable shift is stopped once the day's Fable share is used, and then redone: so each one, running or about to start,
  // counts at its whole budget (or what it has used, if more), whatever its shift row reserved.
  let fable = today.fable;
  for (const x of await sql.q<{ role: string; kind: string; used: string | null; counted: string | null }>(
    `select j.role, j.kind, s.total_tokens as used,
            case when s.started_at >= $1 then greatest(s.total_tokens, coalesce((s.tokens->>'reserved')::bigint, 0)) else 0 end as counted
       from jobs j left join lateral (select * from shifts s where s.job = j.id and s.ended_at is null order by s.id desc limit 1) s on true
      where j.state = 'running'`, [utcMidnight(now)])) {
    const r = d.roles.get(x.role);
    if (r?.model === 'fable') fable += Math.max(jobLimits(r, x.kind).tokens, Number(x.used ?? 0)) - Number(x.counted ?? 0);
  }

  // Aging: each hour a job has been due moves it one priority level (10) up, to no higher than a release's. Without it a
  // steady stream of checks keeps every slot, and routines (the CEO deciding debated pitches) and planned work never run.
  // Ties keep the original priority order.
  const queued = await sql.q<Job>(
    `select * from jobs where state = 'queued' and not_before <= $1
      order by greatest(priority - 10 * floor(extract(epoch from ($1::timestamptz - not_before)) / 3600), ${PRIORITY.release}),
               priority, created_at, id limit 200`, [now]);
  for (const j of queued) {
    if (slots <= 0) break;
    // #57: a build or fix shift on an item whose dependencies are still being worked on would build on code that is not
    // on main yet. Hold it an hour and look again; it runs once they are released (or dropped).
    if (j.work_item != null && (j.kind === 'build' || j.kind === 'fix')) {
      const waits = await heldBy(sql, j.work_item);
      if (waits.length) {
        await sql.q("update jobs set not_before = $2 where id = $1 and state = 'queued'", [j.id, new Date(now.getTime() + HOLD_MS)]);
        (out.held ??= []).push(`job ${j.id} (#${j.work_item}) waits for ${waits.map(n => `#${n}`).join(', ')}`);
        continue;
      }
    }
    if (!hasHeadroom(now, settings, usage, active)) { out.gate = `open; no headroom for another shift (${active} running)`; break; }
    const r = d.roles.get(j.role);
    if (!r) continue;
    if (r.model === 'fable' && !gate.fableOpen) continue;
    const whole = jobLimits(r, j.kind).tokens, reserve = Math.floor(whole / 2);
    if (today.total + reserve > settings.daily_token_budget) continue;
    if (r.model === 'fable' && whole > settings.fable_daily_tokens) {
      await alert(sql, `${r.id}'s shift budget (${whole} tokens) is larger than the whole daily Fable share `
        + `(${settings.fable_daily_tokens}), so its jobs cannot start. Raise the Fable share or lower the role's budget.`);
      continue;
    }
    if (r.model === 'fable' && fable + whole > settings.fable_daily_tokens) continue;
    if (r.max_concurrent && (perRole.get(r.id) ?? 0) >= r.max_concurrent) continue;
    // A fix (or redesign) waits until every review of its item has finished: started beside them, its push would void
    // them all, and blocks arriving at different times would each start a round. Aging does not override this; a check
    // job that failed for good is neither queued nor running, so it holds nothing.
    if ((j.kind === 'fix' || j.kind === 'redesign') && j.work_item != null && (await sql.q(
      "select 1 from jobs where work_item = $1 and kind like 'check:%' and state in ('queued','running') limit 1", [j.work_item])).length) continue;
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
    if (r.model === 'fable') fable += whole;
  }
  return out;
}
