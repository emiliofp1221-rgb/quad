/**
 * The engine watchdog (core: owner-only, like everything it imports). The company can release changes to its own engine
 * (the engine lane, checks.ts). A bad one could stop the dispatcher, or make every shift fail until the breaker pauses
 * the company, and then nothing inside the company could fix it. This runs after every dispatch run, from dispatch.yml,
 * outside the engine's own code: it imports only db.ts and github.ts. Within two days of an engine release, six
 * failed dispatch runs in a row, or a breaker pause over crashed shifts, revert that release on main, unpause the company, and send the item
 * back to the mechanic.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Sql } from './db.js';

/** How long after an engine release the watchdog keeps watching it. */
export const WATCH_MS = 48 * 3600_000;
/** Failed dispatch runs in a row (an hour at one run each ten minutes), after an engine release, that revert it. A short
 *  database or GitHub outage fails fewer. */
export const FAILS_TO_REVERT = 6;

export interface EngineRelease { sha: string; item: number; at: string }
export interface WatchState { fails?: number; reverted?: string }

/** What to do after one dispatch run. Pure. */
export function watchVerdict(release: EngineRelease | null, state: WatchState, dispatchOk: boolean,
  breaker: { paused: boolean; at: string | null; reason?: string | null; codeFailures?: boolean }, now: Date): { fails: number; revert: string | null } {
  const watching = release && release.sha !== state.reverted && now.getTime() - Date.parse(release.at) <= WATCH_MS;
  if (!watching) return { fails: 0, revert: null };
  const fails = dispatchOk ? 0 : (state.fails ?? 0) + 1;
  if (fails >= FAILS_TO_REVERT) return { fails, revert: `the dispatcher failed ${fails} runs in a row after it was released` };
  // The breaker's own pause (an owner pause has no reason), tripped after the release by shifts that crashed. A pause for
  // an expired token or an outage is not the engine's fault.
  if (breaker.paused && breaker.reason && breaker.codeFailures !== false && breaker.at && Date.parse(breaker.at) >= Date.parse(release.at))
    return { fails, revert: 'every recent shift failed after it was released, and the breaker paused the company' };
  return { fails, revert: null };
}

export interface WatchDeps {
  sql: Sql;
  /** Reverts `sha` on main with the reason in the commit message. */
  revert(sha: string, why: string): Promise<void>;
  now?: Date;
}

/** One watchdog pass. Returns a line for the log. */
export async function watch(d: WatchDeps, dispatchOk: boolean): Promise<string> {
  const now = d.now ?? new Date();
  const [s] = await d.sql.q<{ release: EngineRelease | null; state: WatchState | null; paused: boolean; reason: string | null; breaker: string | null }>(
    "select chores->'engine_release' as release, chores->'watch' as state, paused, paused_reason as reason, chores->>'breaker' as breaker from settings where id = 1");
  if (!s) return 'no settings row';
  const state = s.state ?? {};
  // Did the failed shifts since the release crash (the engine), or fail to sign in or reach a service (not the engine)?
  const failed = s.release && s.paused ? await d.sql.q<{ outcome: string }>(
    `select outcome from shifts where ended_at > $1 and outcome in ('error','auth','infra') order by ended_at desc limit 5`, [s.release.at]) : [];
  const codeFailures = failed.length > 0 && failed.every(f => f.outcome === 'error');
  const v = watchVerdict(s.release, state, dispatchOk, { paused: s.paused, at: s.breaker, reason: s.reason, codeFailures }, now);
  if (!v.revert || !s.release) {
    if ((state.fails ?? 0) !== v.fails)
      await d.sql.q("update settings set chores = chores || jsonb_build_object('watch', $1::jsonb) where id = 1", [JSON.stringify({ ...state, fails: v.fails })]);
    return s.release ? `watching ${s.release.sha.slice(0, 7)} (#${s.release.item}): ${v.fails} failed run(s) in a row` : 'no engine release to watch';
  }
  const r = s.release;
  await d.revert(r.sha, `the engine watchdog: ${v.revert}`);
  await d.sql.q("update settings set chores = chores || jsonb_build_object('watch', $1::jsonb) where id = 1",
    [JSON.stringify({ fails: 0, reverted: r.sha })]);
  // The breaker's pause came from this release: undo it with the release.
  await d.sql.q("update settings set paused = false, paused_reason = null where id = 1 and paused and paused_reason is not null and $1::boolean",
    [v.revert.includes('breaker')]);
  await d.sql.q(`update work_items set stage = 'build', owner = null, branch = null, pr = null, merged_sha = null, updated_at = now()
    where id = $1 and engine`, [r.item]);
  const text = `The engine watchdog reverted #${r.item} (${r.sha.slice(0, 7)}) on main: ${v.revert}. The company runs on the previous engine again. `
    + `#${r.item} goes back to the mechanic: find what broke, and add a test that would have caught it.`;
  await d.sql.q("insert into messages (work_item, author, kind, body) values ($1, 'engine', 'alert', $2)", [r.item, text]);
  await d.sql.q(`insert into jobs (role, kind, priority, work_item, note) select 'mechanic', 'build', 30, $1, $2
    where exists (select 1 from work_items where id = $1 and engine)`, [r.item, text]);
  return `reverted ${r.sha.slice(0, 7)} (#${r.item}): ${v.revert}`;
}

const run = promisify(execFile);

/** dispatch.yml: `npx tsx src/watchdog.ts <dispatch step outcome>`. */
async function main() {
  const { openSql } = await import('./db.js');
  const { realGitHub } = await import('./github.js');
  const env = process.env;
  const sql = await openSql();
  try {
    console.log(await watch({
      sql,
      revert: async (sha, why) => {
        if (!env.GH_APP_ID || !env.GH_APP_PRIVATE_KEY) throw new Error('no GitHub app credentials, so the watchdog cannot revert');
        const repo = env.GITHUB_REPOSITORY ?? 'emiliofp1221-rgb/quad';
        const dir = await mkdtemp(join(tmpdir(), 'watchdog-'));
        try {
          const harnessGitDir = join(dir, 'git');
          await run('git', ['-c', 'core.hooksPath=/dev/null', 'clone', '--quiet', '--no-checkout', `https://github.com/${repo}.git`, harnessGitDir],
            { env: { PATH: env.PATH ?? '', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
          await realGitHub({ appId: env.GH_APP_ID, privateKey: env.GH_APP_PRIVATE_KEY, repo, harnessGitDir, workDir: join(dir, 'work') }).revert(sha, why);
        } finally {
          await rm(dir, { recursive: true, force: true }).catch(() => {});
        }
      },
    }, process.argv[2] === 'success'));
  } finally {
    await sql.end();
  }
}

if (process.argv[1] && /watchdog\.ts$/.test(process.argv[1])) await main();
