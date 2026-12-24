import { query, createSdkMcpServer, type Options, type SDKMessage, type ModelUsage, type SandboxSettings } from '@anthropic-ai/claude-agent-sdk';
import type { Sql } from './db.js';
import type { GitHubPort } from './github.js';
import type { ChecksConfig } from './checks.js';
import { type Role, employeeIds, modelId } from './roles.js';
import type { Job, WorkItem } from './types.js';
import { getJob, alertOnce } from './jobs.js';
import { readGate, getSettings, recordRateLimit, learnShiftEstimate, totalTokens, weightedTokens, tokensToday, nextUtcMidnight } from './governor.js';
import { guardHooks, ENGINE_POLICY } from './guards.js';
import { EventSink, eventsFrom, describeTarget } from './events.js';
import { officeTools, type OfficeTool } from './office.js';
import { buildBriefing } from './briefing.js';
import { claudeSpawn, type SpawnFn } from './isolate.js';
import { findSecrets, findSecretsIn, type Ctx } from './actions.js';
import { refusedFiles } from './checks.js';
import { isEngineJob, runEngineJob } from './enginejobs.js';
import { readdirSync, lstatSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

export interface ShiftDeps {
  sql: Sql; gh: GitHubPort; cfg: ChecksConfig; roles: Map<string, Role>; handbook: string;
  /** The employee's own clone: its cwd and the root its guards protect. Never the harness checkout. */
  workDir: string;
  secrets: { oauthToken?: string; apiKey?: string };
  release: (w: WorkItem, by: string) => Promise<string>;
  /** Run the employee's claude as this Unix user, through sudo. Unset (the Mac, tests): spawn normally. */
  isolateAs?: string;
  /** A claude binary the worker can execute. Unset: the SDK's bundled one. */
  claudeBin?: string;
  /** Test seam for the isolated spawn. */
  spawnFn?: SpawnFn;
  /** I8: run every Bash command in Claude Code's sandbox (bubblewrap on Linux), with network only to these hosts.
   *  On Actions. Unset (the Mac, tests): no sandbox. */
  sandbox?: { liveUrl?: string };
  /** Quad's production URL, named in every briefing. Not a secret: it is a repository variable. */
  liveUrl?: string;
  /** For roles that need `local-db`: shift.yml's self-check of the throwaway database, as the worker. Unset: read from
   *  the LOCAL_DB_CHECK variable shift.yml writes ('ok' or what failed); unset there too (the Mac, tests): nothing said. */
  localDb?: { ok: boolean; detail?: string };
  /** Test seam: finds a .claude folder below the clone's top level. Default: nestedClaude. */
  findNestedClaude?: (workDir: string) => string | null;
  /** Where the one-line shift summary goes. Default: the Actions log. */
  log?: (line: string) => void;
  run?: (prompt: string, options: Options, tools: OfficeTool[]) => AsyncIterable<SDKMessage>;
  limits?: { stallMs?: number; hardStopMs?: number; tickMs?: number; beatMs?: number; gateMs?: number; endGraceMs?: number; abortWaitMs?: number };
  now?: () => Date;
}

/** `infra`: the shift could not do its job for reasons outside it (GitHub or the API down, a model not found, setup that
 *  failed before the first turn). It is retried with backoff and costs the job no attempt; the dispatcher's breaker
 *  watches for it across jobs. */
export type Outcome = 'done' | 'max_turns' | 'budget' | 'stalled' | 'timeout' | 'error' | 'rate_limited' | 'auth' | 'gated' | 'no_role' | 'infra';
export const BOUND_KINDS = ['fix', 'rebuttal', 'look-back'];

/**
 * I8: Claude Code's own Bash sandbox. Commands the employee runs (and any dependency's install script) get their own
 * PID namespace, so /proc/<claude>/environ and the token in it are out of reach. The auth variables are denied to them
 * outright. Network is only the npm registry, the live site and this machine. No command may ask to run outside it, and
 * a runner that can't sandbox stops the shift instead of running unsandboxed.
 */
export function sandboxSettings(liveUrl?: string, workDir?: string): SandboxSettings {
  let live: string[] = [];
  try { if (liveUrl) live = [new URL(liveUrl).hostname]; } catch { /* no live site to allow */ }
  return {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    network: { allowedDomains: ['registry.npmjs.org', ...live, 'localhost', '127.0.0.1'], strictAllowlist: true, allowLocalBinding: true },
    // Skills load from .claude: no command may write there, whatever the Bash guard misses.
    ...(workDir ? { filesystem: { denyWrite: [join(workDir, '.claude')] } } : {}),
    credentials: { envVars: [{ name: 'CLAUDE_CODE_OAUTH_TOKEN', mode: 'deny' }, { name: 'ANTHROPIC_API_KEY', mode: 'deny' }] },
  };
}

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'work';
const AUTH_ERRORS = new Set(['authentication_failed', 'oauth_org_not_allowed', 'billing_error', 'account_on_hold', 'verification_required', 'cloud_credential_error']);
const LIMIT_ERRORS = new Set(['rate_limit', 'overloaded']);
/** API errors that are not the job's fault: the service failing, or the model gone (retired: the engine needs updating). */
const INFRA_ERRORS = new Set(['server_error', 'model_not_found']);
/** A job's infra failures in a row before it fails for good; retries wait 10 min, 20, 40… up to 6 hours. */
export const MAX_INFRA = 6;
/** The only built-in tools an employee has: the ones the guards check, plus bookkeeping. ToolSearch loads the deferred office tools.
 *  Monitor and Workflow are left out because they run shell commands the Bash guard never sees. NotebookEdit (Quad has no
 *  notebooks) and TodoWrite (absent headless on CLI 2.1.341) are left out to keep each shift's prompt small. Every role gets
 *  this same list, so the tool part of the prompt is shared and cached across roles on one model. */
const EMPLOYEE_TOOLS = ['Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'ToolSearch', 'TaskStop', 'Skill'];

/** Lower caps for small kinds of job, applied as the minimum with the role's own. Builds, fixes, checks, plans and
 *  routines keep the role's. */
const KIND_LIMITS: Record<string, { maxTurns: number; tokens: number }> = {
  debate: { maxTurns: 15, tokens: 150_000 },
  rebuttal: { maxTurns: 15, tokens: 150_000 },
  'look-back': { maxTurns: 10, tokens: 100_000 },
  'release-review': { maxTurns: 20, tokens: 200_000 },
};
/** The turns and (weighted) tokens a shift of this role and kind of job may use. The dispatcher reserves half of `tokens`. */
export function jobLimits(role: Pick<Role, 'max_turns' | 'shift_token_budget'>, kind: string): { maxTurns: number; tokens: number } {
  const k = KIND_LIMITS[kind];
  return { maxTurns: Math.min(role.max_turns, k?.maxTurns ?? Infinity), tokens: Math.min(role.shift_token_budget, k?.tokens ?? Infinity) };
}

/** An office call that succeeded during the shift: the tool's name and its arguments. */
interface Call { name: string; args: Record<string, unknown> }
/** True when one successful office call finishes this job by itself, so a shift that then ran out of turns (or ended
 *  without end_shift) did its job. Only kinds where that is unambiguous; builds, fixes, releases and the rest are not. */
export function completedBy(job: Pick<Job, 'kind' | 'work_item'>, calls: Call[]): boolean {
  const on = (c: Call, name: string) => c.name === name && c.args.work_item === job.work_item;
  return calls.some(c => {
    if (job.kind.startsWith('check:')) return on(c, 'submit_review') && c.args.check === job.kind.slice(6);
    if (job.kind === 'debate' || job.kind === 'rebuttal') return on(c, 'argue');
    if (job.kind === 'design' || job.kind === 'redesign') return on(c, 'write_design');
    if (job.kind === 'plan') return on(c, 'write_plan') && c.args.part === 'product';
    if (job.kind === 'tech-plan') return on(c, 'write_plan') && c.args.part === 'technical';
    return false;
  });
}

/** The project skills in the employee's clone (.claude/skills/<name>/SKILL.md, read at shift start): the only ones enabled. */
export function projectSkills(workDir: string): string[] {
  const root = join(workDir, '.claude', 'skills');
  const isSkill = (n: string) => {
    try { return lstatSync(join(root, n)).isDirectory() && lstatSync(join(root, n, 'SKILL.md')).isFile(); } catch { return false; }
  };
  try { return readdirSync(root).filter(n => /^[a-z0-9][a-z0-9-]{0,63}$/.test(n) && isSkill(n)); } catch { return []; }
}

/** The first .claude folder (or link) below the clone's top level, or null. The top-level one is main's own, and no
 *  command can write to it (the sandbox). A clone that can't be read reports nothing: the guards still apply. */
export function nestedClaude(workDir: string): string | null {
  try {
    const out = execFileSync('find', [workDir, '-mindepth', '2', '-iname', '.claude', '-print', '-quit'],
      { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.trim().split('\n')[0] || null;
  } catch (e) {
    const out = String((e as { stdout?: unknown }).stdout ?? '').trim();
    return out ? out.split('\n')[0] : null;
  }
}

/** What with-local-db (shift.yml) prints when the database can't be reached from inside the command sandbox. */
const LOCAL_DB_UNREACHABLE = 'with-local-db: the local database is unreachable from the command sandbox';
const LOCAL_DB_ALERT = "The local test database could not be reached from the employees' command sandbox, so shifts that need it ran without it. "
  + 'See the "Throwaway local database" and "Check the local database" steps of the shift workflow.';
const localDbFromEnv = (v = process.env.LOCAL_DB_CHECK): ShiftDeps['localDb'] =>
  (v == null || v === '' ? undefined : v === 'ok' ? { ok: true } : { ok: false, detail: v.slice(0, 200) });

/** One line for the Actions log. The repository and its logs are public: ids, numbers and the outcome only. */
export function summaryLine(s: { role: string; kind: string; item: number | null; outcome: string; turns: number; tokens: number;
  cacheRead: number; cacheWrite: number; cost: number }): string {
  return `shift summary: role=${s.role} kind=${s.kind} item=${s.item == null ? '-' : `#${s.item}`} outcome=${s.outcome} turns=${s.turns} `
    + `tokens=${Math.round(s.tokens)} cache_read=${Math.round(s.cacheRead)} cache_write=${Math.round(s.cacheWrite)} cost=$${(s.cost || 0).toFixed(4)}`;
}

/** Keep this many of the employee's latest status lines for the requeue note. */
const KEEP_STATUS = 3;
/** Kinds whose shift builds on the item's branch, and whose unfinished commits are therefore saved there. */
const BUILD_KINDS = new Set(['build', 'fix']);

/**
 * A shift that ends not-done takes the employee's commits with its machine. Push the new ones to the item's branch
 * through the vetting open_change uses (branch, locked paths, the secret scan of the diff and the commit messages),
 * without a pull request and without touching reviews. Returns one plain sentence for the requeue note.
 */
async function saveWork(gh: GitHubPort, w: WorkItem, checkedOutSha: string): Promise<{ text: string; files: string[] }> {
  const notSaved = (why: string, files: string[] = []) => ({ text: `Work not saved: ${why}`, files });
  try {
    const branch = await gh.currentBranch();
    if (branch !== w.branch || !branch.startsWith('w/')) return notSaved(`the clone was on ${branch.slice(0, 100)}, not ${w.branch}.`);
    const local = await gh.localChanges();
    const files = local.files.map(f => f.path);
    const lost = local.dirty ? ' Uncommitted changes were lost.' : '';
    if (local.head && local.head === checkedOutSha) return { text: `No new commits to save.${lost}`, files };
    if (!files.length) return { text: `No commits to save.${lost}`, files };
    const locked = [...refusedFiles(local.files, !!w.engine), ...files.filter(p => /(^|\/)\.claude(\/|$)/.test(p))];
    if (locked.length) return notSaved(`the commits change locked files (${[...new Set(locked)].slice(0, 5).join(', ')}).${lost}`, files);
    const secrets = [...findSecrets(local.diff), ...findSecretsIn(local.messages, 'a commit message')];
    if (secrets.length) return notSaved(`something in the commits looks like a secret (${secrets.slice(0, 3).join('; ')}).${lost}`, files);
    await gh.pushBranch(branch, w.branch ?? undefined);
    return { text: `Committed work was saved to ${branch}${local.head ? ` at ${local.head.slice(0, 7)}` : ''}; the next shift starts from it.${lost}`, files };
  } catch (e) {
    return notSaved(`${String(e).slice(0, 200)}`);
  }
}
const WEB_TOOLS = new Set(['WebSearch', 'WebFetch']);
/** The non-secret variables the macOS keychain needs for claude's login; on Actions the token env is used instead. */
const keychainEnv = () => Object.fromEntries((['USER', 'LOGNAME', 'SHELL'] as const)
  .flatMap(k => (process.env[k] ? [[k, process.env[k]!]] : [])));

/** The claim on a job: the id and the started_at (as text, to keep microseconds) of the dispatch this shift was started for. */
interface Own { id: number; tok: string }
/** True only while the job is still running under that same dispatch. $1 = id, $2 = token. */
const OWNS = "id = $1 and state = 'running' and started_at::text = $2";

/** Put a job back in the queue, if this shift still owns it. undoAttempt=true when the shift's failure wasn't the job's fault (limits, auth). */
async function requeue(sql: Sql, own: Own, job: Job, notBefore: Date, note: string, undoAttempt: boolean): Promise<boolean> {
  const r = await sql.q(
    `update jobs set state = 'queued', not_before = $3, note = $4, started_at = null,
       employee = $5, attempts = attempts - $6 where ${OWNS} returning id`,
    [own.id, own.tok, notBefore, note, BOUND_KINDS.includes(job.kind) ? job.employee : null, undoAttempt ? 1 : 0]);
  return r.length > 0;
}

/** Clear the employee's row, if this shift still owns the job. Call before the job's state changes. */
const releaseEmployee = (sql: Sql, own: Own, employee: string) => sql.q(
  `update employees set state = 'off', status_line = '', work_item = null, shift_started = null
    where id = $1 and exists (select 1 from jobs where id = $2 and state = 'running' and started_at::text = $3)`,
  [employee, own.id, own.tok]);

export async function runShift(d: ShiftDeps, jobId: number): Promise<Outcome> {
  const now = d.now ?? (() => new Date());
  // Claim check: only a job that is running under a dispatch may be worked. Anything else (reaped, finished, requeued) exits with no writes.
  const [claim] = await d.sql.q<{ state: string; tok: string | null }>('select state, started_at::text as tok from jobs where id = $1', [jobId]);
  if (!claim || claim.state !== 'running' || !claim.tok) return 'gated';
  const own: Own = { id: jobId, tok: claim.tok };
  const job = await getJob(d.sql, jobId);
  const role = d.roles.get(job.role);
  if (!role) {
    const r = await d.sql.q(`update jobs set state = 'failed', note = $3 where ${OWNS} returning id`, [own.id, own.tok, `No role file for ${job.role}.`]);
    // The dispatcher marked the employee queued for this job; nothing will run, so clear it.
    if (r.length && job.employee)
      await d.sql.q("update employees set state = 'off', status_line = '', work_item = null where id = $1 and state = 'queued'", [job.employee]);
    return 'no_role';
  }
  const employee = job.employee ?? employeeIds(role)[0];

  // Engine jobs (a release) run right here with no model: no usage gate, no billing, no shift row. A refusal the
  // release didn't settle itself queues a release-review job for the release manager (enginejobs.ts).
  if (isEngineJob(job)) {
    // The usage gate doesn't apply (no model), but the owner's pause does: nothing merges while the company is paused.
    if ((await getSettings(d.sql)).paused) {
      await releaseEmployee(d.sql, own, employee);
      await requeue(d.sql, own, job, new Date(now().getTime() + 30 * 60_000), 'Waited: the company is paused.', false);
      return 'gated';
    }
    const mine = await d.sql.q(`update jobs set attempts = attempts + 1, employee = $3 where ${OWNS} returning id`, [own.id, own.tok, employee]);
    if (!mine.length) return 'gated';
    let how: string, failed: string | null = null;
    try {
      how = await runEngineJob({ sql: d.sql, gh: d.gh, cfg: d.cfg, roles: d.roles, release: d.release }, job);
    } catch (e) {
      // Not a refusal (those are handed to the release manager inside): the engine itself broke, usually the notebook.
      how = 'error';
      failed = `The engine's ${job.kind} run broke: ${(e instanceof Error ? e.message : String(e)).slice(0, 300)}`;
      console.error(failed);
    }
    await releaseEmployee(d.sql, own, employee).catch(() => {});
    const ended = await d.sql.q(`update jobs set state = $3, note = coalesce($4, note) where ${OWNS} returning id`, [own.id, own.tok, failed ? 'failed' : 'done', failed]).catch(() => []);
    if (failed && ended.length) await alertOnce(d.sql, `Job ${job.id} (${job.kind} of #${job.work_item ?? '-'}) failed. ${failed} Check the change on GitHub and the live site before it is released again.`).catch(() => {});
    (d.log ?? console.log)(`shift summary: role=engine kind=${job.kind} item=#${job.work_item ?? '-'} outcome=${how} turns=0 tokens=0 cost=$0`);
    // Releases go one at a time: without this call the next one waits for the waker, up to 25 minutes each.
    await d.gh.dispatch('dispatch.yml', {}).catch(() => {});
    return failed ? 'error' : 'done';
  }

  const gate = await readGate(d.sql, now());
  const fableClosed = role.model === 'fable' && !gate.fableOpen;
  if (!gate.open || fableClosed) {
    await releaseEmployee(d.sql, own, employee);
    const retryAt = !gate.open ? gate.retryAt ?? new Date(now().getTime() + 30 * 60_000) : nextUtcMidnight(now());
    await requeue(d.sql, own, job, retryAt, `Waited: ${gate.reason}.`, false);
    return 'gated';
  }

  const settings = await getSettings(d.sql);
  const credits = role.billing === 'credits' || (settings.auth_mode === 'credits' && !!settings.auth_retry_at && settings.auth_retry_at > now());
  const billing = credits ? 'credits' : 'subscription';
  // Credits with no API key: the CLI would run with no credentials at all. A configuration problem, said once.
  if (credits && !d.secrets.apiKey && (d.isolateAs || d.secrets.oauthToken)) {
    await releaseEmployee(d.sql, own, employee);
    const until = role.billing === 'credits' ? new Date(now().getTime() + 6 * 3600_000) : settings.auth_retry_at!;
    await alertOnce(d.sql, role.billing === 'credits'
      ? `${role.id} bills to API credits, but ANTHROPIC_API_KEY is not set, so its jobs wait. Set the secret or change the role's billing.`
      : 'The subscription token was refused and ANTHROPIC_API_KEY is not set, so the company waits for the token to work again. Renew CLAUDE_CODE_OAUTH_TOKEN or set ANTHROPIC_API_KEY.');
    await requeue(d.sql, own, job, until, 'Waited: no API key for credits billing.', false);
    return 'gated';
  }
  const authEnv: Record<string, string> = {};
  if (credits && d.secrets.apiKey) authEnv.ANTHROPIC_API_KEY = d.secrets.apiKey;
  if (!credits && d.secrets.oauthToken) authEnv.CLAUDE_CODE_OAUTH_TOKEN = d.secrets.oauthToken;

  const claimed = await d.sql.q(`update jobs set attempts = attempts + 1, employee = $3 where ${OWNS} returning id`, [own.id, own.tok, employee]);
  if (!claimed.length) return 'gated';
  const cap = jobLimits(role, job.kind);
  // The shift's reservation against the daily caps while it runs: half its token budget (see governor.tokensToday).
  // A Fable shift reserves all of it: it is stopped once the day's Fable share is used, so it must fit whole.
  const [{ id: shiftId }] = await d.sql.q<{ id: number }>(
    'insert into shifts (job, employee, model, billing, tokens) values ($1,$2,$3,$4,$5::jsonb) returning id',
    [job.id, employee, role.model, billing, JSON.stringify({ reserved: role.model === 'fable' ? cap.tokens : Math.floor(cap.tokens / 2) })]);
  await d.sql.q(
    `insert into employees (id, role, state, work_item, status_line, shift_started) values ($1,$2,'working',$3,'Starting',now())
     on conflict (id) do update set state = 'working', work_item = excluded.work_item, status_line = 'Starting', shift_started = now()`,
    [employee, role.id, job.work_item]);

  const sink = new EventSink(d.sql, shiftId, employee);
  let outcome = 'error' as Outcome; // `as`: stop() changes it inside callbacks, so don't let TypeScript narrow it
  // Object, not `let`s, so TypeScript doesn't narrow what the callbacks change.
  const st = { ended: null as { summary: string; next: string } | null, endedAt: 0, fableStop: false, finished: false };
  let resultText = '';
  // Liveness for the stall watchdog: any completed tool call. Progress (a commit or an office call) is the softer signal.
  let lastActivity = Date.now(), lastProgress = Date.now(), quietNoted = false;
  const progressed = () => { lastProgress = lastActivity = Date.now(); quietNoted = false; };
  // Why the gate stopped this shift, and until when.
  let gated: { reason: string; until: Date | null } | null = null;
  let liveTokens = 0, turns = 0, cost = 0;
  const usageById = new Map<string, number>(); // the last usage seen per assistant message id: one message streams as several blocks
  let anon = 0;
  let lastErr: string | null = null;
  let errText: string | null = null; // what went wrong, kept in the shift's summary for the breaker and the dashboard
  let turnsSeen = 0; // assistant messages: before the first, a failure is the setup's or the service's, not the job's
  let modelUsage: Record<string, ModelUsage> = {};
  let resetAt: Date | null = null;
  let cacheRead = 0, cacheWrite = 0; // from the live usage, when no result message reports the run's own totals
  let checkedOutSha: string | null = null;
  const calls: Call[] = []; // office calls that succeeded
  const statuses: string[] = []; // the employee's latest status lines, for the requeue note
  const abort = new AbortController();
  // Once the employee has ended the shift, whatever stops it afterwards, the shift is done.
  const stop = (o: Outcome) => { if (!abort.signal.aborted) { outcome = st.ended ? 'done' : o; abort.abort(); } };
  // beatMs: how often the running total is written (every 15 s, not every 2: six shifts must not flood the free tier).
  // gateMs: how often the gate is re-read, so readings recorded by sibling shifts and the owner's pause stop this one too.
  const lim = { stallMs: 15 * 60_000, hardStopMs: 5 * 3600_000, tickMs: 30_000, beatMs: 15_000, gateMs: 60_000, endGraceMs: 60_000,
    abortWaitMs: 10_000, ...d.limits };
  const started = Date.now();
  const timer = setInterval(() => {
    if (Date.now() - lastActivity > lim.stallMs) stop('stalled');
    else if (Date.now() - started > lim.hardStopMs) stop('timeout');
    else if (!quietNoted && Date.now() - lastProgress > lim.stallMs) {
      quietNoted = true;
      sink.push({ kind: 'status', text: `No commit or office call in ${Math.round(lim.stallMs / 60_000)} minutes.` });
    }
  }, lim.tickMs);
  /** C1: the 50% cap holds for running shifts. Any window at or over the cap (or the pause, or the daily budget) stops
   *  this shift with `gated`; it is requeued for when the gate should open again. */
  const checkGate = async () => {
    if (st.ended || abort.signal.aborted) return;
    const g = await readGate(d.sql, now(), { shift: shiftId, tokens: liveTokens });
    if (!g.open && !st.ended && !abort.signal.aborted) { gated = { reason: g.reason, until: g.retryAt }; stop('gated'); }
  };
  let lastGate = Date.now();
  // Heartbeat: write the running total so in-flight and crashed shifts count against the caps, re-read the gate, and stop
  // a Fable shift that passes its daily share.
  let beating = false;
  const beat = setInterval(() => {
    if (st.ended && st.endedAt && Date.now() - st.endedAt > lim.endGraceMs) stop('done');
    if (beating) return;
    beating = true;
    void (async () => {
      try {
        await d.sql.q('update shifts set total_tokens = $2 where id = $1 and ended_at is null', [shiftId, liveTokens]);
        if (role.model === 'fable' && !st.ended && !abort.signal.aborted) {
          const others = await tokensToday(d.sql, now(), shiftId);
          if (others.fable + liveTokens > settings.fable_daily_tokens) { st.fableStop = true; stop('budget'); }
        }
        if (Date.now() - lastGate >= lim.gateMs) { lastGate = Date.now(); await checkGate(); }
      } catch { /* the next beat tries again */ } finally { beating = false; }
    })();
  }, lim.beatMs);
  let settleTimer: NodeJS.Timeout | undefined;
  // After an abort the stream gets abortWaitMs to wind down; a stuck one is abandoned.
  const settled = new Promise<void>(res => abort.signal.addEventListener('abort', () => { settleTimer = setTimeout(res, lim.abortWaitMs); }, { once: true }));

  try {
    // The engine lane: only the mechanic, and only on an engine item, may write the engine's non-core files.
    let engineShift = false;
    if (job.work_item != null) {
      const [w] = await d.sql.q<WorkItem>('select * from work_items where id = $1', [job.work_item]);
      engineShift = role.id === 'mechanic' && w?.engine === true;
      if (w?.branch) checkedOutSha = await d.gh.checkout(w.branch, false);
      else if (w && job.kind === 'build') {
        const branch = `w/${w.id}-${slug(w.title)}`;
        checkedOutSha = await d.gh.checkout(branch, true);
        await d.sql.q('update work_items set branch = $2, owner = $3, updated_at = now() where id = $1', [w.id, branch, employee]);
      }
      if (checkedOutSha) await d.sql.q('update shifts set checked_out_sha = $2 where id = $1', [shiftId, checkedOutSha]);
    }
    const ctx: Ctx = { sql: d.sql, gh: d.gh, cfg: d.cfg, roles: d.roles, employee, role, release: d.release,
      checkedOutSha, progress: progressed };
    const tools = officeTools(ctx, { progress: progressed, end: (summary, next) => {
      st.ended = { summary, next }; st.endedAt = Date.now();
      if (!abort.signal.aborted) outcome = 'done'; // the result message may still follow; it is waited for, not cut off
    } }).map(t => ({ ...t, handler: async (args: Record<string, unknown>, extra: unknown) => {
      // Remember what succeeded: the call that finishes the job, and the status lines the next shift is told about.
      const r = await t.handler(args, extra);
      if (!r.isError) {
        calls.push({ name: t.name, args: args ?? {} });
        if (t.name === 'set_status' && typeof args?.text === 'string') { statuses.push(args.text); if (statuses.length > KEEP_STATUS) statuses.shift(); }
      }
      return r;
    } }));
    const brief = await buildBriefing(d.sql, job, role, employee, d.handbook, now(), d.liveUrl);
    // I8: the local database, for the roles that get one. Inside the command sandbox 127.0.0.1 is the sandbox's own.
    const localDb = role.needs.includes('local-db') ? d.localDb ?? localDbFromEnv() : undefined;
    if (localDb && !localDb.ok) {
      await alertOnce(d.sql, LOCAL_DB_ALERT);
      brief.prompt += `\n\n# Local database\nThe local backend is unavailable this shift (the engine's check failed${localDb.detail ? `: ${localDb.detail.replace(/\s+/g, ' ')}` : ''}). `
        + "Don't try to reach it, and don't replace it with a stub to get a pass. Do what you can without it, and say in your post or review "
        + 'which checks could not run because of it. The owner has been told.';
    } else if (localDb) {
      brief.prompt += '\n\n# Local database\nA throwaway local Supabase runs for this shift (its keys are in .env.local). Your commands run in a '
        + "sandbox where 127.0.0.1 is the sandbox's own, so run anything that needs the database through `with-local-db`, for example "
        + '`with-local-db npm run test:e2e`. If it says the database is unreachable, the engine has recorded it: say so on the work item '
        + "and don't replace the backend with a stub.";
    }
    const guardDenied = new Set<string>(); // tool_use ids the guards refused; the CLI lists them again in permission_denials
    const hooks: NonNullable<Options['hooks']> = { ...guardHooks(d.workDir, (tool, reason, input, id) => {
      guardDenied.add(id);
      sink.push({ kind: 'deny', tool, target: describeTarget(input), text: reason });
    }, engineShift ? ENGINE_POLICY : undefined) };
    hooks.PostToolUse = [{ hooks: [async (input) => {
      if (input.hook_event_name !== 'PostToolUse' || input.tool_name !== 'Bash') return {};
      try {
        if (localDb && JSON.stringify(input.tool_response ?? '').includes(LOCAL_DB_UNREACHABLE)) await alertOnce(d.sql, LOCAL_DB_ALERT);
      } catch { /* an alert is best effort */ }
      // Claude Code also loads skills, with their hooks, from a .claude folder anywhere below the clone. The guards refuse
      // commands that name one, and a command can still spell the name so they don't see it: so look after every command,
      // and end the shift before anything is loaded from one.
      const planted = (d.findNestedClaude ?? nestedClaude)(d.workDir);
      if (planted) {
        errText = `A .claude folder appeared inside the clone (${planted.slice(0, 200)}), so the shift was stopped.`;
        sink.push({ kind: 'deny', tool: 'Bash', target: planted.slice(0, 200), text: errText });
        await alertOnce(d.sql, `${employee}'s shift on job ${job.id} was stopped: a .claude folder appeared inside its clone (${planted.slice(0, 200)}). `
          + 'Employees may not create one. The security reviewer should read that shift\'s log.').catch(() => {});
        stop('error');
        return { continue: false, stopReason: errText };
      }
      return {};
    }] }];
    // A guard that crashes blocks the tool call instead of letting it through.
    for (const ms of Object.values(hooks ?? {})) for (const m of ms ?? []) m.onFailure = 'block';
    const toolNames = [...EMPLOYEE_TOOLS, ...tools.map(t => `mcp__office__${t.name}`)];
    const options: Options = {
      model: modelId(role.model),
      cwd: d.workDir,
      // excludeDynamicSections: the working directory and git status move to the first message, so Claude Code's own
      // prompt is static and the next shift on the same model reads it from cache instead of writing it again.
      systemPrompt: { type: 'preset', preset: 'claude_code', append: brief.system, excludeDynamicSections: true },
      settingSources: ['project'],
      // Only the skills main committed under .claude/skills (C writes them). The guards refuse writes to any .claude
      // folder and every shell command a skill's text would run; the sandbox denies writes to .claude too.
      skills: projectSkills(d.workDir),
      // Restrictive only: a skill's inline shell commands are never run (the PreSkillShellCommand guard refuses them too).
      managedSettings: { disableSkillShellExecution: true },
      // No permissionMode: CLAUDE_CODE_SUBPROCESS_ENV_SCRUB makes the CLI force the default mode anyway.
      // The guards (PreToolUse hooks, deny wins) are the enforced layer. Headless nobody can answer a prompt, so whatever
      // the CLI would ask about (`cd x && git …`, `&`, `rm -rf "$DIR"/…`) is allowed here, except the web tools.
      hooks,
      canUseTool: async (name, input) => WEB_TOOLS.has(name)
        ? { behavior: 'deny', message: 'Web search and web fetch are switched off for employees.' }
        : { behavior: 'allow', updatedInput: input },
      mcpServers: { office: createSdkMcpServer({ name: 'office', version: '1.0.0', tools }) },
      // The model sees exactly these tools. No allowedTools: a bare allowed name skips canUseTool, so every call that the
      // CLI's default mode asks about (an ungranted tool refused headless, as the dry run's office calls were) reaches it.
      tools: toolNames,
      disallowedTools: ['Agent', 'Task', 'WebSearch', 'WebFetch'],
      maxTurns: cap.maxTurns,
      abortController: abort,
      persistSession: false,
      env: {
        PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', TMPDIR: process.env.TMPDIR ?? '/tmp', LANG: 'C.UTF-8', CI: '1',
        // Not secrets: the Mac's claude login lives in the keychain, which needs these (SPIKE.md). The isolated spawn drops them.
        ...keychainEnv(),
        CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1', DISABLE_AUTOUPDATER: '1',
        // Every command starts at the clone's top: a `cd` doesn't carry over (the Bash tool's own description says so then).
        // Claude Code's sandbox makes a .claude folder wherever a command starts, so a command started in a subfolder
        // planted one there itself, and nestedClaude stopped the shift (#92). The guards also resolve paths from the top.
        CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '1',
        ...authEnv,
      },
      ...(d.claudeBin ? { pathToClaudeCodeExecutable: d.claudeBin } : {}),
      // Isolated: the claude process runs as another Unix user, so it can't read the harness's /proc/<pid>/environ.
      ...(d.isolateAs ? { spawnClaudeCodeProcess: claudeSpawn(d.isolateAs, d.spawnFn) } : {}),
      ...(d.sandbox ? { sandbox: sandboxSettings(d.sandbox.liveUrl, d.workDir) } : {}),
    };
    const run = d.run ?? ((prompt: string, o: Options) => query({ prompt, options: o }));
    const consume = async () => {
      try {
        for await (const m of run(brief.prompt, options, tools)) {
          if (st.finished) break;
          sink.push(...eventsFrom(m));
          if (m.type === 'user' && Array.isArray(m.message.content) && m.message.content.some(b => (b as { type?: string }).type === 'tool_result'))
            lastActivity = Date.now(); // a tool call finished: the shift is alive, whatever it was
          if (m.type === 'assistant') {
            turnsSeen++;
            const u = m.message.usage as { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number } | undefined;
            const id = (m.message as { id?: string }).id ?? `anon-${anon++}`;
            const n = weightedTokens({ input: u?.input_tokens, output: u?.output_tokens, cacheWrite: u?.cache_creation_input_tokens, cacheRead: u?.cache_read_input_tokens });
            liveTokens += n - (usageById.get(id) ?? 0);
            const prev = usageById.has(id);
            usageById.set(id, n);
            if (!prev) { cacheRead += u?.cache_read_input_tokens ?? 0; cacheWrite += u?.cache_creation_input_tokens ?? 0; }
            if (m.error) { lastErr = m.error; errText = `API error: ${m.error}`; }
            if (m.error && AUTH_ERRORS.has(m.error)) stop('auth');
            if (m.error && INFRA_ERRORS.has(m.error)) stop('infra');
            for (const b of m.message.content as Array<{ type: string; name?: string; input?: { command?: string } }>)
              if (b.type === 'tool_use' && b.name === 'Bash' && /\bgit\s+commit\b/.test(b.input?.command ?? '')) progressed();
            if (liveTokens > cap.tokens) stop('budget');
          }
          if (m.type === 'rate_limit_event') {
            await recordRateLimit(d.sql, m.rate_limit_info);
            await learnShiftEstimate(d.sql, m.rate_limit_info, now()).catch(() => {});
            if (m.rate_limit_info.status === 'rejected') {
              const r = m.rate_limit_info.resetsAt;
              resetAt = r == null ? null : new Date(r > 1e12 ? r : r * 1000);
              stop('rate_limited');
            } else await checkGate(); // any window at or over the cap stops the shift now, not only at the hard limit
          }
          if (m.type === 'result') {
            // The one result message per run: record it whenever it arrives, even after end_shift.
            turns = m.num_turns; cost = m.total_cost_usd; modelUsage = m.modelUsage;
            if ('result' in m) resultText = String(m.result ?? '');
            // The CLI's own refusals, so they show on the dashboard. The guards' refusals are already recorded.
            for (const p of m.permission_denials ?? []) if (!guardDenied.has(p.tool_use_id))
              sink.push({ kind: 'deny', tool: p.tool_name.replace(/^mcp__office__/, 'office.'), target: describeTarget(p.tool_input), text: 'Refused by the CLI.' });
            if (!abort.signal.aborted && !st.ended) {
              if (m.subtype === 'error_max_turns') outcome = 'max_turns';
              else if (m.is_error && lastErr && LIMIT_ERRORS.has(lastErr)) outcome = 'rate_limited';
              // An error before any turn: the CLI could not start the work (a refused start, a sandbox that can't run).
              else if (m.is_error) { outcome = turnsSeen ? 'error' : 'infra'; errText ??= `${m.subtype}: ${resultText}`.slice(0, 300); }
              // A run that finished without end_shift did not do its job (the dry run's refused office calls): retry it once.
              else outcome = 'error';
            }
            break;
          }
          if (abort.signal.aborted) break;
        }
      } catch (e) {
        if (!abort.signal.aborted) {
          sink.push({ kind: 'end', text: `error: ${String(e).slice(0, 200)}` });
          errText = `stream error: ${String(e).slice(0, 300)}`;
          if (!turnsSeen) outcome = 'infra'; // the CLI died before the first turn: not the job's fault
        }
      }
    };
    await Promise.race([consume(), settled]);
  } catch (e) {
    // Checkout, the briefing or the GitHub API failed before the employee started: infrastructure, retried with backoff.
    sink.push({ kind: 'end', text: `setup error: ${String(e).slice(0, 200)}` });
    errText = `setup error: ${String(e).slice(0, 300)}`;
    outcome = 'infra';
  } finally {
    st.finished = true;
    clearInterval(timer);
    clearInterval(beat);
    clearTimeout(settleTimer);
  }

  // Finalise. A failing sink must not stop the shift, job and employee rows from being written.
  try { await sink.close(); } catch { /* events are best effort */ }
  const ended = st.ended;
  // The job's own office call succeeded (a review recorded, an argument made): the job is done, however the shift then
  // ended. Not after an auth failure, whose handling switches the company's billing.
  let doneNote = '';
  if (outcome !== 'done' && outcome !== 'auth' && completedBy(job, calls)) {
    doneNote = `Ended ${outcome} without end_shift, after the job's office call succeeded.`;
    outcome = 'done';
  }
  const summary = ended ? `${ended.summary}\nNext: ${ended.next}`
    : [resultText.slice(0, 1000), errText, doneNote].filter(Boolean).join('\n') || null;
  const mu = Object.values(modelUsage);
  const total = mu.length ? totalTokens(modelUsage) : liveTokens;

  // Unfinished building work: save the new commits to the item's branch, and tell the next shift what it inherits.
  let carry = '';
  if (outcome !== 'done') {
    const line = (t: string) => t.replace(/[\s\u0085]+/g, ' ').trim();
    const parts = statuses.length ? [`Last status lines: ${statuses.map(t => `"${line(t).slice(0, 140)}"`).join(', ')}.`] : [];
    if (checkedOutSha && job.work_item != null && BUILD_KINDS.has(job.kind)) {
      const [w] = await d.sql.q<WorkItem>('select * from work_items where id = $1', [job.work_item]);
      // A build job is not bound to one engineer: whoever worked it this shift, the commits on the item's branch are kept.
      if (w?.branch && (w.owner === employee || job.kind === 'build') && ['build', 'checks'].includes(w.stage)) {
        const saved = await saveWork(d.gh, w, checkedOutSha);
        if (saved.files.length)
          parts.push(`Files changed on the branch: ${saved.files.slice(0, 15).map(line).join(', ')}${saved.files.length > 15 ? ` and ${saved.files.length - 15} more` : ''}.`);
        parts.push(line(saved.text));
      }
    }
    carry = parts.join(' ');
  }
  const withCarry = (note: string) => (carry ? `${note} ${carry}` : note).slice(0, 4000);
  (d.log ?? console.log)(summaryLine({ role: role.id, kind: job.kind, item: job.work_item, outcome, turns, tokens: total,
    cacheRead: mu.length ? mu.reduce((n, u) => n + (u.cacheReadInputTokens ?? 0), 0) : cacheRead,
    cacheWrite: mu.length ? mu.reduce((n, u) => n + (u.cacheCreationInputTokens ?? 0), 0) : cacheWrite, cost }));
  await d.sql.q(
    `update shifts set ended_at = now(), outcome = $2, turns = $3, tokens = $4::jsonb, total_tokens = $5, cost_usd = $6, summary = $7 where id = $1`,
    [shiftId, outcome, turns, JSON.stringify(modelUsage), total, cost, summary]);
  await releaseEmployee(d.sql, own, employee);

  // Every write below is conditional on still owning the job, so a shift that was reaped but kept running can't overwrite newer state.
  const fresh = await getJob(d.sql, job.id);
  const limitDelay = (lastErr && LIMIT_ERRORS.has(lastErr) ? 10 : 60) * 60_000;
  const rq = (notBefore: Date, note: string, undoAttempt: boolean) => requeue(d.sql, own, fresh, notBefore, withCarry(note), undoAttempt);
  if (outcome === 'done') {
    const r = await d.sql.q(`update jobs set state = 'done' where ${OWNS} returning id`, [own.id, own.tok]);
    if (r.length && billing === 'subscription' && settings.auth_mode === 'credits')
      await d.sql.q("update settings set auth_mode = 'subscription', auth_retry_at = null where id = 1");
  } else if (outcome === 'rate_limited') {
    await rq(resetAt ?? new Date(Date.now() + limitDelay), 'Paused by the usage limit.', true);
  } else if (outcome === 'gated') {
    const g = gated as { reason: string; until: Date | null } | null; // set by checkGate, which TypeScript can't see
    await rq(g?.until ?? new Date(Date.now() + 30 * 60_000), `Stopped mid-shift: ${g?.reason ?? 'the gate closed'}.`, true);
  } else if (outcome === 'infra') {
    const [{ n }] = await d.sql.q<{ n: number }>("select count(*)::int as n from shifts where job = $1 and outcome = 'infra'", [job.id]);
    if (n >= MAX_INFRA) {
      const r = await d.sql.q(`update jobs set state = 'failed', note = $3 where ${OWNS} returning id`, [own.id, own.tok, withCarry(`Failed: ${n} infrastructure failures in a row.`)]);
      if (r.length) await alertOnce(d.sql, `Job #${job.id} (${job.kind} for ${job.role}) failed after ${n} infrastructure failures. Last: ${(errText ?? 'unknown').slice(0, 200)}`, job.work_item);
    } else {
      const wait = Math.min(10 * 60_000 * 2 ** (n - 1), 6 * 3600_000);
      await rq(new Date(Date.now() + wait), `Infrastructure failure, retrying in ${Math.round(wait / 60_000)} min: ${(errText ?? '').slice(0, 200)}`, true);
    }
  } else if (outcome === 'auth') {
    if (billing === 'subscription') {
      if (await rq(new Date(), 'The subscription token was refused; retrying on API credits.', true))
        await d.sql.q("update settings set auth_mode = 'credits', auth_retry_at = now() + interval '24 hours' where id = 1");
    } else if (await rq(new Date(Date.now() + 6 * 3600_000),
      role.billing === 'credits' ? 'The API credits were refused.' : 'Both the subscription and the API credits were refused.', true)) {
      // One alert a week, not one per job every 6 hours. A credits-billed role's refusal says nothing about the subscription.
      await alertOnce(d.sql, role.billing === 'credits'
        ? `The API credits were refused for ${role.id}, which bills to credits. Check ANTHROPIC_API_KEY and the console's balance. Its jobs are waiting.`
        : 'Both the subscription token and the API credits were refused. The company is waiting. Renew CLAUDE_CODE_OAUTH_TOKEN or the API credits.');
    }
  } else if (st.fableStop) {
    await rq(nextUtcMidnight(now()), "Stopped: the company's daily Fable share ran out.", true);
  } else if (fresh.attempts < 2) {
    await rq(new Date(), `Previous shift ended: ${outcome}. ${summary ?? ''}`.trim(), false);
  } else {
    const r = await d.sql.q(`update jobs set state = 'failed', note = $3 where ${OWNS} returning id`, [own.id, own.tok, withCarry(`Failed twice (last: ${outcome}).`)]);
    if (r.length) await d.sql.q("insert into messages (work_item, author, kind, body) values ($1,'engine','alert',$2)",
      [job.work_item, `Job #${job.id} (${job.kind} for ${job.role}) failed twice; last outcome ${outcome}. The chief of staff should look at it.`]);
  }
  await d.gh.dispatch('dispatch.yml', {}).catch(() => {});
  return outcome;
}
