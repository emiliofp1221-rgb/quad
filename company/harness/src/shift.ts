import { query, createSdkMcpServer, type Options, type SDKMessage, type ModelUsage } from '@anthropic-ai/claude-agent-sdk';
import type { Sql } from './db.js';
import type { GitHubPort } from './github.js';
import type { ChecksConfig } from './checks.js';
import { type Role, employeeIds, modelId } from './roles.js';
import type { Job, WorkItem } from './types.js';
import { getJob } from './jobs.js';
import { readGate, getSettings, recordRateLimit, totalTokens } from './governor.js';
import { guardHooks } from './guards.js';
import { EventSink, eventsFrom } from './events.js';
import { officeTools, type OfficeTool } from './office.js';
import { buildBriefing } from './briefing.js';
import { claudeSpawn, type SpawnFn } from './isolate.js';
import type { Ctx } from './actions.js';

export interface ShiftDeps {
  sql: Sql; gh: GitHubPort; cfg: ChecksConfig; roles: Map<string, Role>; handbook: string;
  /** The employee's own clone: its cwd and the root its guards protect. Never the harness checkout. */
  workDir: string;
  secrets: { oauthToken?: string; apiKey?: string; codeMode?: string };
  release: (w: WorkItem, by: string) => Promise<string>;
  /** Run the employee's claude as this Unix user, through sudo. Unset (the Mac, tests): spawn normally. */
  isolateAs?: string;
  /** A claude binary the worker can execute. Unset: the SDK's bundled one. */
  claudeBin?: string;
  /** Test seam for the isolated spawn. */
  spawnFn?: SpawnFn;
  run?: (prompt: string, options: Options, tools: OfficeTool[]) => AsyncIterable<SDKMessage>;
  limits?: { stallMs?: number; hardStopMs?: number; tickMs?: number };
  now?: () => Date;
}

export type Outcome = 'done' | 'max_turns' | 'budget' | 'stalled' | 'timeout' | 'error' | 'rate_limited' | 'auth' | 'gated' | 'no_role';
export const BOUND_KINDS = ['fix', 'rebuttal', 'look-back'];

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'work';
const AUTH_ERRORS = new Set(['authentication_failed', 'oauth_org_not_allowed', 'billing_error', 'account_on_hold']);

/** Put a job back in the queue. undoAttempt=true when the shift's failure wasn't the job's fault (limits, auth). */
async function requeue(sql: Sql, job: Job, notBefore: Date, note: string, undoAttempt: boolean) {
  await sql.q(
    `update jobs set state = 'queued', not_before = $2, note = $3, started_at = null,
       employee = $4, attempts = attempts - $5 where id = $1`,
    [job.id, notBefore, note, BOUND_KINDS.includes(job.kind) ? job.employee : null, undoAttempt ? 1 : 0]);
}

export async function runShift(d: ShiftDeps, jobId: number): Promise<Outcome> {
  const now = d.now ?? (() => new Date());
  const job = await getJob(d.sql, jobId);
  const role = d.roles.get(job.role);
  if (!role) {
    await d.sql.q("update jobs set state = 'failed', note = $2 where id = $1", [job.id, `No role file for ${job.role}.`]);
    return 'no_role';
  }
  const employee = job.employee ?? employeeIds(role)[0];

  const gate = await readGate(d.sql, now());
  if (!gate.open || (role.model === 'fable' && !gate.fableOpen)) {
    await requeue(d.sql, job, gate.retryAt ?? new Date(now().getTime() + 30 * 60_000), `Waited: ${gate.reason}.`, false);
    await d.sql.q("update employees set state = 'off' where id = $1", [employee]);
    return 'gated';
  }

  const settings = await getSettings(d.sql);
  const credits = role.billing === 'credits' || (settings.auth_mode === 'credits' && !!settings.auth_retry_at && settings.auth_retry_at > now());
  const billing = credits ? 'credits' : 'subscription';
  const authEnv: Record<string, string> = {};
  if (credits && d.secrets.apiKey) authEnv.ANTHROPIC_API_KEY = d.secrets.apiKey;
  if (!credits && d.secrets.oauthToken) authEnv.CLAUDE_CODE_OAUTH_TOKEN = d.secrets.oauthToken;

  const [{ id: shiftId }] = await d.sql.q<{ id: number }>(
    'insert into shifts (job, employee, model, billing) values ($1,$2,$3,$4) returning id', [job.id, employee, role.model, billing]);
  await d.sql.q('update jobs set attempts = attempts + 1, employee = $2 where id = $1', [job.id, employee]);
  await d.sql.q(
    `insert into employees (id, role, state, work_item, status_line, shift_started) values ($1,$2,'working',$3,'Starting',now())
     on conflict (id) do update set state = 'working', work_item = excluded.work_item, status_line = 'Starting', shift_started = now()`,
    [employee, role.id, job.work_item]);

  const sink = new EventSink(d.sql, shiftId, employee);
  let outcome = 'error' as Outcome; // `as`: stop() changes it inside callbacks, so don't let TypeScript narrow it
  let ended: { summary: string; next: string } | null = null;
  let resultText = '';
  let lastProgress = Date.now();
  let liveTokens = 0, turns = 0, cost = 0;
  let modelUsage: Record<string, ModelUsage> = {};
  let resetAt: Date | null = null;
  const abort = new AbortController();
  const stop = (o: Outcome) => { if (!abort.signal.aborted) { outcome = o; abort.abort(); } };
  const lim = { stallMs: 15 * 60_000, hardStopMs: 5 * 3600_000, tickMs: 30_000, ...d.limits };
  const started = Date.now();
  const timer = setInterval(() => {
    if (Date.now() - lastProgress > lim.stallMs) stop('stalled');
    else if (Date.now() - started > lim.hardStopMs) stop('timeout');
  }, lim.tickMs);

  try {
    let checkedOutSha: string | null = null;
    if (job.work_item != null) {
      const [w] = await d.sql.q<WorkItem>('select * from work_items where id = $1', [job.work_item]);
      if (w?.branch) checkedOutSha = await d.gh.checkout(w.branch, false);
      else if (w && job.kind === 'build') {
        const branch = `w/${w.id}-${slug(w.title)}`;
        checkedOutSha = await d.gh.checkout(branch, true);
        await d.sql.q('update work_items set branch = $2, owner = $3, updated_at = now() where id = $1', [w.id, branch, employee]);
      }
      if (checkedOutSha) await d.sql.q('update shifts set checked_out_sha = $2 where id = $1', [shiftId, checkedOutSha]);
    }
    const ctx: Ctx = { sql: d.sql, gh: d.gh, cfg: d.cfg, roles: d.roles, employee, role, release: d.release,
      checkedOutSha, progress: () => { lastProgress = Date.now(); } };
    const tools = officeTools(ctx, { progress: () => { lastProgress = Date.now(); }, end: (summary, next) => { ended = { summary, next }; } });
    const brief = await buildBriefing(d.sql, job, role, employee, d.handbook, now());
    const options: Options = {
      model: modelId(role.model),
      cwd: d.workDir,
      systemPrompt: { type: 'preset', preset: 'claude_code', append: brief.system },
      settingSources: ['project'],
      permissionMode: 'bypassPermissions',
      allowDangerouslySkipPermissions: true,
      hooks: guardHooks(d.workDir, (tool, reason) => sink.push({ kind: 'deny', tool, text: reason })),
      mcpServers: { office: createSdkMcpServer({ name: 'office', version: '1.0.0', tools }) },
      disallowedTools: ['Agent', 'Task', 'WebSearch', 'WebFetch'],
      maxTurns: role.max_turns,
      abortController: abort,
      persistSession: false,
      env: {
        PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', TMPDIR: process.env.TMPDIR ?? '/tmp', LANG: 'C.UTF-8', CI: '1',
        CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1', CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: d.secrets.codeMode ?? '0', DISABLE_AUTOUPDATER: '1',
        ...authEnv,
      },
      ...(d.claudeBin ? { pathToClaudeCodeExecutable: d.claudeBin } : {}),
      // Isolated: the claude process runs as another Unix user, so it can't read the harness's /proc/<pid>/environ.
      ...(d.isolateAs ? { spawnClaudeCodeProcess: claudeSpawn(d.isolateAs, d.spawnFn) } : {}),
    };
    const run = d.run ?? ((prompt: string, o: Options) => query({ prompt, options: o }));
    try {
      for await (const m of run(brief.prompt, options, tools)) {
        sink.push(...eventsFrom(m));
        if (m.type === 'assistant') {
          const u = m.message.usage as { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number } | undefined;
          liveTokens += (u?.input_tokens ?? 0) + (u?.output_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0);
          if (m.error && AUTH_ERRORS.has(m.error)) stop('auth');
          for (const b of m.message.content as Array<{ type: string; name?: string; input?: { command?: string } }>)
            if (b.type === 'tool_use' && b.name === 'Bash' && /\bgit\s+commit\b/.test(b.input?.command ?? '')) lastProgress = Date.now();
          if (liveTokens > role.shift_token_budget) stop('budget');
        }
        if (m.type === 'rate_limit_event') {
          await recordRateLimit(d.sql, m.rate_limit_info);
          if (m.rate_limit_info.status === 'rejected') {
            const r = m.rate_limit_info.resetsAt;
            resetAt = r == null ? null : new Date(r > 1e12 ? r : r * 1000);
            stop('rate_limited');
          }
        }
        if (m.type === 'result') {
          turns = m.num_turns; cost = m.total_cost_usd; modelUsage = m.modelUsage;
          if ('result' in m) resultText = String(m.result ?? '');
          if (!abort.signal.aborted) outcome = m.subtype === 'error_max_turns' ? 'max_turns' : m.subtype === 'success' ? 'done' : 'error';
        }
        if (ended && !abort.signal.aborted) { outcome = 'done'; abort.abort(); }
        if (abort.signal.aborted) break;
      }
    } catch (e) {
      if (!abort.signal.aborted) sink.push({ kind: 'end', text: `error: ${String(e).slice(0, 200)}` });
    }
  } catch (e) {
    sink.push({ kind: 'end', text: `setup error: ${String(e).slice(0, 200)}` });
    outcome = 'error';
  } finally {
    clearInterval(timer);
  }

  await sink.close();
  const endedNow = ended as { summary: string; next: string } | null;
  const summary = endedNow ? endedNow.summary : resultText.slice(0, 1000) || null;
  const total = Object.keys(modelUsage).length ? totalTokens(modelUsage) : liveTokens;
  await d.sql.q(
    `update shifts set ended_at = now(), outcome = $2, turns = $3, tokens = $4::jsonb, total_tokens = $5, cost_usd = $6, summary = $7 where id = $1`,
    [shiftId, outcome, turns, JSON.stringify(modelUsage), total, cost, endedNow ? `${endedNow.summary}\nNext: ${endedNow.next}` : summary]);
  await d.sql.q("update employees set state = 'off', status_line = '', work_item = null, shift_started = null where id = $1", [employee]);

  const fresh = await getJob(d.sql, job.id);
  if (outcome === 'done') {
    await d.sql.q("update jobs set state = 'done' where id = $1", [job.id]);
    if (billing === 'subscription' && settings.auth_mode === 'credits')
      await d.sql.q("update settings set auth_mode = 'subscription', auth_retry_at = null where id = 1");
  } else if (outcome === 'rate_limited') {
    await requeue(d.sql, fresh, resetAt ?? new Date(Date.now() + 60 * 60_000), 'Paused by the usage limit.', true);
  } else if (outcome === 'auth') {
    if (billing === 'subscription') {
      await d.sql.q("update settings set auth_mode = 'credits', auth_retry_at = now() + interval '24 hours' where id = 1");
      await requeue(d.sql, fresh, new Date(), 'The subscription token was refused; retrying on API credits.', true);
    } else {
      await requeue(d.sql, fresh, new Date(Date.now() + 6 * 3600_000), 'Both the subscription and the API credits were refused.', true);
      await d.sql.q("insert into messages (author, kind, body) values ('engine','alert','Both the subscription token and the API credits were refused. The company is waiting.')");
    }
  } else if (fresh.attempts < 2) {
    await requeue(d.sql, fresh, new Date(), `Previous shift ended: ${outcome}. ${summary ?? ''}`.trim(), false);
  } else {
    await d.sql.q("update jobs set state = 'failed', note = $2 where id = $1", [job.id, `Failed twice (last: ${outcome}).`]);
    await d.sql.q("insert into messages (work_item, author, kind, body) values ($1,'engine','alert',$2)",
      [job.work_item, `Job #${job.id} (${job.kind} for ${job.role}) failed twice; last outcome ${outcome}. The chief of staff should look at it.`]);
  }
  await d.gh.dispatch('dispatch.yml', {}).catch(() => {});
  return outcome;
}
