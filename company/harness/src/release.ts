import { readFile, readdir, lstat, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type { Sql } from './db.js';
import type { GitHubPort } from './github.js';
import { type ChecksConfig, owedChecks, checkStatus, allPassed, refusedFiles } from './checks.js';
import { Refusal } from './actions.js';
import { enqueue, PRIORITY, alertOnce as engineAlert } from './jobs.js';
import { roleIdOf } from './roles.js';
import { vetMigrations } from './migrations.js';
import { pendingMigrations } from './sandbox-supabase.js';
import type { MigrationFile } from './sandbox.js';
import type { Review, WorkItem } from './types.js';

export { vetMigration, vetMigrations } from './migrations.js';

/** A refusal the release has already dealt with (the builder has a fix job, or the item waits for something that
 *  re-queues it on its own): nobody needs to look at it. The engine's release job ends quietly on one. */
export class Handled extends Refusal {}

/** A builder's look-back is shown in its briefings; one still owed after this long gets its own shift instead. */
const LOOKBACK_GRACE_MS = 7 * 86_400_000;

/** Look-backs owed for over 7 days fall back to a look-back job for that builder. Returns how many were queued. */
export async function queueOverdueLookBacks(sql: Sql, now = new Date()): Promise<number> {
  const due = await sql.q<{ id: number; lookback_owed: string }>(
    'select id, lookback_owed from work_items where lookback_owed is not null and lookback_since < $1 order by id',
    [new Date(now.getTime() - LOOKBACK_GRACE_MS)]);
  for (const w of due) {
    await enqueue(sql, { role: roleIdOf(w.lookback_owed), employee: w.lookback_owed, kind: 'look-back', priority: PRIORITY.routine, work_item: w.id });
    await sql.q('update work_items set lookback_owed = null, lookback_since = null where id = $1', [w.id]);
  }
  return due.length;
}

export interface ReleaseDeps {
  sql: Sql; gh: GitHubPort; cfg: ChecksConfig; liveUrl: string;
  /** Backs up production, then applies the change's pending migrations on top of main's (apply.ts). */
  applyMigrations: (main: MigrationFile[], pending: MigrationFile[]) => Promise<void>;
  /** The semantic gate: runs the change's top-level migration files on a sandbox holding main's schema and returns
   *  why they can't be released, or null. Throws if no sandbox can be built; the release then refuses (fails closed). */
  vetSandbox: (files: { name: string; sql: string }[], beat?: () => void) => Promise<string | null>;
  fetchFn?: typeof fetch;
  /** How long to wait for the production deploy. Default 10 minutes, below the shift's 15-minute stall watchdog. */
  deployTimeoutMs?: number;
  /** How long the live check may take. Default 30 seconds. */
  liveTimeoutMs?: number;
}

/** Times CI may still be running before the release stops retrying and raises an alert. */
export const CI_RETRIES = 6;
/** Rounds of CI failure a builder gets, as many as a check's blocks. */
const CI_FIX_ROUNDS = 3;
const CI_RETRY_MS = 10 * 60_000;
const DEPLOY_SLICE_MS = 60_000;
/** How long a release waits before checking an unobservable deploy again. */
const VERIFY_RETRY_MS = 30 * 60_000;
const version = (name: string) => /^supabase\/migrations\/(\d+)_/.exec(name)?.[1] ?? null;
/** Numeric order for migration versions (timestamps of any length). */
const newer = (a: string, b: string) => a.length !== b.length ? a.length > b.length : a > b;

const isSupabase = (p: string) => p.toLowerCase() === 'supabase' || p.toLowerCase().startsWith('supabase/');
const isMigration = (p: string) => p.startsWith('supabase/migrations/') && /\.sql$/i.test(p);

/** A migration's text from the checkout of the PR head. Links, and paths that resolve outside the checkout, are refused. */
async function migrationText(root: string, rel: string): Promise<string | null> {
  const p = join(root, rel);
  const st = await lstat(p).catch(() => null);
  if (!st) return null; // deleted by the change: nothing to apply
  const [realRoot, real] = await Promise.all([realpath(root), realpath(p).catch(() => '')]);
  if (!st.isFile() || !real.startsWith(realRoot + sep)) throw new Refusal(`${rel} is not a regular file inside the change. Migrations must be plain files.`);
  return readFile(p, 'utf8');
}

/** supabase/ and supabase/migrations/ must be real folders, and nothing under supabase/ may be a link. */
async function checkSupabaseTree(root: string): Promise<void> {
  for (const d of ['supabase', 'supabase/migrations']) {
    const st = await lstat(join(root, d)).catch(() => null);
    if (!st?.isDirectory()) throw new Refusal(`${d}/ is not a real folder in the change. Database changes must live in supabase/migrations/.`);
  }
  const walk = async (rel: string): Promise<void> => {
    for (const e of await readdir(join(root, rel), { withFileTypes: true })) {
      const child = `${rel}/${e.name}`;
      if (e.isSymbolicLink()) throw new Refusal(`${child} is a link, not a regular file. Nothing under supabase/ may be a link.`);
      if (e.isDirectory()) await walk(child);
    }
  };
  await walk('supabase');
}

export function makeRelease(d: ReleaseDeps) {
  const say = (w: WorkItem, by: string, kind: 'summary' | 'alert', body: string) =>
    d.sql.q('insert into messages (work_item, author, kind, body) values ($1,$2,$3,$4)', [w.id, by, kind, body]);
  /** An alert for this item, unless one starting with `key` is already posted (a retried release must not repeat it). */
  const alertOnce = async (w: WorkItem, by: string, key: string, rest: string) => {
    const seen = await d.sql.q("select 1 from messages where work_item = $1 and kind = 'alert' and starts_with(body, $2) limit 1", [w.id, key]);
    if (!seen.length) await say(w, by, 'alert', key + rest);
  };

  /** GET / within the time limit: the status and body, or null if nothing answered. */
  async function probe(base: string): Promise<{ status: number; body: string } | null> {
    const ms = d.liveTimeoutMs ?? 30_000;
    const ac = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => { ac.abort(); reject(new Error('live check timed out')); }, ms); });
    try {
      return await Promise.race([late, (async () => {
        const res = await (d.fetchFn ?? fetch)(new URL('/', base), { redirect: 'follow', signal: ac.signal });
        return { status: res.status, body: await res.text() };
      })()]);
    } catch { return null; } finally { clearTimeout(timer); }
  }
  /** Status 200 on / and the app's root element, within the time limit. */
  async function liveOk(): Promise<boolean> {
    const r = await probe(d.liveUrl);
    return r != null && r.status === 200 && /id="root"/.test(r.body);
  }
  /** I9: is the previous production deployment up? 'down' (no answer, or a server error) means an outage, not this
   *  change. A 401 or 403 (deployment protection) or no previous URL tells nothing: 'unknown'. */
  async function previousUp(mergeSha: string): Promise<'up' | 'down' | 'unknown'> {
    const url = await d.gh.previousProductionUrl(mergeSha).catch(() => null);
    if (!url) return 'unknown';
    const r = await probe(url);
    if (!r || r.status >= 500) return 'down';
    if (r.status === 401 || r.status === 403) return 'unknown';
    return r.status === 200 && /id="root"/.test(r.body) ? 'up' : 'unknown';
  }

  /** Waits for the production deploy in slices, beating between them so a long wait doesn't look like a stalled shift. */
  async function deployed(sha: string, beat?: () => void, atMost = Infinity): Promise<'success' | 'failure' | 'timeout' | 'missing'> {
    const until = Date.now() + Math.min(atMost, d.deployTimeoutMs ?? 10 * 60_000);
    let seen = false; // a deployment record appeared in some slice
    for (;;) {
      const left = until - Date.now();
      const st = await d.gh.productionStatus(sha, Math.max(1, Math.min(DEPLOY_SLICE_MS, left)));
      beat?.();
      if (st === 'timeout') seen = true;
      if (st === 'success' || st === 'failure') return st;
      if (Date.now() >= until) return seen ? 'timeout' : 'missing';
    }
  }

  /** Sends the item back to its builder: stage build, a fix job whose note is the reason, an alert on the thread.
   *  For refusals on the change's content only, never for infrastructure (a sandbox that can't be built). */
  async function bounce(w: WorkItem, by: string, why: string): Promise<never> {
    await d.sql.q("update work_items set stage = 'build', updated_at = now() where id = $1", [w.id]);
    await say(w, by, 'alert', `Release of PR #${w.pr} refused: ${why.slice(0, 600)} Sent back to ${w.owner ?? 'nobody: the item has no builder'}.`);
    if (w.owner) await enqueue(d.sql, { role: roleIdOf(w.owner), employee: w.owner, kind: 'fix', priority: PRIORITY.fix, work_item: w.id,
      note: `The release refused the change: ${why.slice(0, 800)} Fix it and open the change again.` });
    throw new Handled(`${why} The item is sent back to its builder with a fix job.`);
  }

  /** Two changes to the same lines, and main took the other one first: only the builder can settle that. */
  const conflict = (w: WorkItem, by: string) => bounce(w, by, 'It conflicts with main, which changed the same files since. '
    + 'Run git merge origin/main, resolve each conflict so both changes keep working, and rerun the build and your specs.');

  const recheckTag = (mergeSha: string) => `Check the deploy of ${mergeSha.slice(0, 7)} again`;
  /** How many checks of this merge's deploy were queued so far. */
  async function rechecks(w: WorkItem, mergeSha: string): Promise<number> {
    const [{ n }] = await d.sql.q<{ n: number }>(
      "select count(*)::int as n from jobs where work_item = $1 and kind = 'release' and starts_with(note, $2)", [w.id, recheckTag(mergeSha)]);
    return n;
  }

  /** I9: the deploy can't be observed. Nothing is reverted (the change may be fine); releases pause, the owner is told
   *  once, and the release manager checks this merge again later. */
  async function unobservable(w: WorkItem, by: string, mergeSha: string, why: string): Promise<string> {
    await d.sql.q('update settings set releases_paused = true, releases_paused_reason = $1 where id = 1', [why]);
    await engineAlert(d.sql, `Releases are paused: ${why} Nothing was reverted. Vercel may have refused the deploy (its daily limit) `
      + 'or be down: see the commit\'s Vercel status on GitHub. The engine checks again by itself, asks for a new deploy if there '
      + 'is still none, and releases resume once one is seen working.', w.id);
    // Back off (30 min, 1 h, 2 h… up to 6 h) through a long outage.
    const n = await rechecks(w, mergeSha);
    const wait = Math.min(VERIFY_RETRY_MS * 2 ** n, 6 * 3600_000);
    await enqueue(d.sql, { role: 'release-manager', kind: 'release', priority: PRIORITY.release, work_item: w.id,
      not_before: new Date(Date.now() + wait), note: `${recheckTag(mergeSha)}: ${why}` });
    return `${why} Nothing was reverted. Releases are paused and a check is queued for ${Math.round(wait / 60_000)} minutes from now. End your shift.`;
  }

  /** After the merge: wait for the deploy, check the live site, and revert only what is really the change's fault. */
  async function afterMerge(w: WorkItem, by: string, mergeSha: string, migrations: number, beat?: () => void): Promise<string> {
    let failure: string | null;
    try {
      let live = mergeSha; // the commit whose deployment is judged
      let same = true; // it holds this change and nothing after it
      // A re-check has waited before, so one slice is enough to see a deploy that did appear. If there is still none,
      // nothing else will start one (releases are paused, so nothing merges): ask for it, or the pause never ends.
      const again = (await rechecks(w, mergeSha)) > 0;
      let deploy = await deployed(mergeSha, beat, again ? DEPLOY_SLICE_MS : undefined);
      if (deploy === 'missing' && again) {
        ({ sha: live, same } = await d.gh.redeploy(mergeSha));
        deploy = await deployed(live, beat);
      }
      if (deploy === 'missing')
        return unobservable(w, by, mergeSha, `No production deployment was reported for ${mergeSha.slice(0, 7)}.`);
      if (deploy === 'timeout')
        return unobservable(w, by, mergeSha, `The production deployment of ${mergeSha.slice(0, 7)} did not finish in time.`);
      // A deploy was seen (it worked or it failed): deploys are observable again, so a pause for that reason ends.
      await d.sql.q('update settings set releases_paused = false, releases_paused_reason = null where id = 1 and releases_paused');
      failure = deploy !== 'success' ? `deploy ${deploy}` : (await liveOk()) ? null : 'the live site check failed';
      if (failure && !same)
        return unobservable(w, by, mergeSha, `The new deploy has a problem (${failure}), but main holds other commits since ${mergeSha.slice(0, 7)}, so it may not be this change.`);
      if (failure && deploy === 'success' && (await previousUp(live)) === 'down')
        return unobservable(w, by, mergeSha, `The live site check failed, and the previous deployment is down too: an outage, not this change.`);
    } catch (e) {
      return unobservable(w, by, mergeSha, `The deploy of ${mergeSha.slice(0, 7)} could not be checked: ${String(e).slice(0, 200)}.`);
    }
    if (failure) {
      try {
        await d.gh.revert(mergeSha);
      } catch (e) {
        await d.sql.q("update work_items set stage = 'broken', merged_sha = $2, updated_at = now() where id = $1", [w.id, mergeSha]);
        await say(w, by, 'alert', `Release of PR #${w.pr} failed (${failure}) and the automatic revert of ${mergeSha.slice(0, 7)} failed too: ${String(e).slice(0, 300)}. `
          + 'The live site may be broken. Revert that commit on main by hand.');
        await enqueue(d.sql, { role: 'release-manager', kind: 'revert', priority: PRIORITY.release, work_item: w.id,
          note: `Release of #${w.id} failed and its revert of ${mergeSha.slice(0, 7)} failed. Try revert on #${w.id} now.` });
        return `The release failed and the revert of ${mergeSha.slice(0, 7)} failed too. The item is marked broken, an alert is posted, and a top-priority revert job is queued.`;
      }
      await d.sql.q("update work_items set stage = 'build', merged_sha = null, applied_sha = null, updated_at = now() where id = $1", [w.id]);
      await say(w, by, 'alert', `Release of PR #${w.pr} failed (${failure}). The change was reverted.`);
      if (w.owner) await enqueue(d.sql, { role: roleIdOf(w.owner), employee: w.owner, kind: 'fix', priority: PRIORITY.fix, work_item: w.id,
        note: 'The release failed and was reverted. Find out why, fix it, and open the change again.' });
      return 'The release failed and was reverted. The builder has been told.';
    }
    await d.sql.q("update work_items set stage = 'released', merged_sha = $2, applied_sha = null, updated_at = now() where id = $1", [w.id, mergeSha]);
    await say(w, by, 'summary', `Released PR #${w.pr} as ${mergeSha.slice(0, 7)}${migrations ? ` with ${migrations} migration(s)` : ''}. The live site is up.`);
    // The builder's look-back is no shift of its own: it is shown at the top of the builder's next briefings until posted.
    if (w.owner) await d.sql.q('update work_items set lookback_owed = $2, lookback_since = now() where id = $1', [w.id, w.owner]);
    await enqueue(d.sql, { role: 'site-watcher', kind: 'look-back', priority: PRIORITY.routine, work_item: w.id,
      not_before: new Date(Date.now() + 30 * 60_000), note: `#${w.id} was released as ${mergeSha.slice(0, 7)}. Check the live site for anything it broke.` });
    await queueOverdueLookBacks(d.sql);
    return `Released #${w.id} (${mergeSha.slice(0, 7)}). The live site is up.`;
  }

  async function ciPending(w: WorkItem, by: string, sha: string): Promise<string> {
    const tag = `CI pending on ${sha}`;
    const [{ n }] = await d.sql.q<{ n: number }>(
      "select count(*)::int as n from jobs where work_item = $1 and kind = 'release' and starts_with(note, $2)", [w.id, tag]);
    if (n >= CI_RETRIES) {
      await say(w, by, 'alert', `CI on PR #${w.pr} (${sha.slice(0, 7)}) has not finished after ${CI_RETRIES} retries an hour apart in total. The release has stopped. Someone should look at CI.`);
      return `CI has not finished after ${CI_RETRIES} retries. An alert is posted and no more retries are queued. End your shift.`;
    }
    await enqueue(d.sql, { role: 'release-manager', kind: 'release', priority: PRIORITY.release, work_item: w.id,
      not_before: new Date(Date.now() + CI_RETRY_MS), note: `${tag} (retry ${n + 1} of ${CI_RETRIES}).` });
    return 'CI has not finished yet. A retry is queued for 10 minutes from now. End your shift.';
  }

  return async (w: WorkItem, by: string, beat?: () => void): Promise<string> => {
    // A broken item whose migrations were applied but whose merge failed (applied_sha) may be released again: the
    // merge is retried, nothing is applied twice.
    const retryMerge = w.stage === 'broken' && w.applied_sha != null;
    if ((w.stage !== 'checks' && !retryMerge) || !w.pr) throw new Refusal(`#${w.id} is not waiting for release (stage: ${w.stage}).`);
    const info = await d.gh.prInfo(w.pr);
    // M7: a release that died after its merge. Finish it: the deploy and the live check, then released (or reverted).
    if (info.state === 'merged' && w.stage === 'checks') {
      if (!info.mergeSha) throw new Refusal(`PR #${w.pr} is merged, but GitHub gave no merge commit to check.`);
      return afterMerge(w, by, info.mergeSha, 0, beat);
    }
    if (info.state !== 'open') throw new Refusal(`PR #${w.pr} is ${info.state}.`);
    // Work the architect planned on top of other items waits until those are live. The hourly sweep queues the release
    // again (the item stays in checks with nothing queued), so this needs nobody.
    if (!retryMerge && w.depends_on?.length) {
      const waiting = await d.sql.q<{ id: number; stage: string }>(
        "select id, stage from work_items where id = any($1::int[]) and stage <> 'released' order by id", [`{${w.depends_on.map(Number).join(',')}}`]);
      if (waiting.length) {
        const list = waiting.map(x => `#${x.id} (${x.stage})`).join(', ');
        const key = `#${w.id} waits for ${waiting.map(x => `#${x.id}`).join(', ')}`;
        const seen = await d.sql.q("select 1 from messages where work_item = $1 and starts_with(body, $2) limit 1", [w.id, key]);
        if (!seen.length) await say(w, by, 'summary', `${key}: it depends on work that is not released yet. Its release waits until they are.`);
        throw new Handled(`#${w.id} depends on ${list}, which is not released yet. Nothing was merged; the release is tried again once that is live.`);
      }
    }
    const [{ releases_paused: paused }] = await d.sql.q<{ releases_paused: boolean }>('select releases_paused from settings where id = 1');
    if (paused) throw new Handled('Releases are paused until a deploy is seen working (see the alert). Nothing was merged. End your shift.');
    const locked = refusedFiles(info.files, !!w.engine);
    if (locked.length) return bounce(w, by, w.engine
      ? `This engine change touches files outside the engine's non-core part (${locked.join(', ')}). It can never be released.`
      : `This change touches locked files (${locked.join(', ')}). It can never be released.`);
    const odd = info.files.map(f => f.path).filter(p => isSupabase(p) && !p.startsWith('supabase'));
    if (odd.length) return bounce(w, by, `${odd.join(', ')} differs from supabase/ only in case. Use the lowercase supabase/ folder.`);
    // A builder's own review never counts, whatever got it into the table.
    const reviews = (await d.sql.q<Review>('select * from reviews where work_item = $1', [w.id])).filter(r => !w.owner || r.reviewer !== w.owner);
    const st = checkStatus(owedChecks(info.files, d.cfg), reviews, info.headSha);
    if (!allPassed(st))
      throw new Refusal(`Not every check has passed: ${Object.entries(st).filter(([, v]) => v !== 'passed').map(([k, v]) => `${k} ${v}`).join(', ')}.`);
    if (retryMerge && info.headSha !== w.applied_sha)
      throw new Refusal(`#${w.id}'s migrations were applied from ${w.applied_sha!.slice(0, 7)}, but PR #${w.pr} is now at ${info.headSha.slice(0, 7)}. `
        + 'The owner must reconcile the database and main by hand.');

    // Before CI: GitHub doesn't run it on a pull request that conflicts.
    if (!retryMerge && info.conflicts) return conflict(w, by);
    const ci = await d.gh.ciState(info.headSha);
    if (ci === 'pending') return ciPending(w, by, info.headSha);
    if (ci === 'failure') {
      // I12: the harness's own tests can flake. Re-run the failed CI jobs once before blaming the builder.
      const tag = `CI re-run on ${info.headSha}`;
      const [{ n }] = await d.sql.q<{ n: number }>(
        "select count(*)::int as n from jobs where work_item = $1 and kind = 'release' and starts_with(note, $2)", [w.id, tag]);
      if (!n && (await d.gh.rerunFailedCi(info.headSha).catch(() => false))) {
        await enqueue(d.sql, { role: 'release-manager', kind: 'release', priority: PRIORITY.release, work_item: w.id,
          not_before: new Date(Date.now() + CI_RETRY_MS), note: `${tag}: it failed once, so its failed jobs run again.` });
        return 'CI failed. Its failed jobs are running again, and a release retry is queued for 10 minutes from now. End your shift.';
      }
      // Rounds are capped like blocks are (three): the third CI failure parks the item instead of sending it back again.
      const [{ rounds }] = await d.sql.q<{ rounds: number }>(
        "select count(*)::int as rounds from jobs where work_item = $1 and kind = 'fix' and starts_with(note, 'CI failed on')", [w.id]);
      if (rounds >= CI_FIX_ROUNDS - 1) {
        await d.sql.q("update work_items set stage = 'parked', updated_at = now() where id = $1", [w.id]);
        await say(w, by, 'alert', `CI failed on PR #${w.pr} for the ${CI_FIX_ROUNDS}rd time. Parked: it needs the chief of staff or the CEO to decide.`);
        await engineAlert(d.sql, `#${w.id} is parked: CI failed on PR #${w.pr} ${CI_FIX_ROUNDS} times. The chief of staff or the CEO decides what happens next.`, w.id);
        return `CI failed ${CI_FIX_ROUNDS} times. The item is parked, nothing was released, and no fix job was queued. End your shift.`;
      }
      await say(w, by, 'alert', `CI failed on PR #${w.pr} (${info.headSha.slice(0, 7)}). Not released; sent back to ${w.owner ?? 'nobody: the item has no builder'}.`);
      if (w.owner) await enqueue(d.sql, { role: roleIdOf(w.owner), employee: w.owner, kind: 'fix', priority: PRIORITY.fix, work_item: w.id,
        note: `CI failed on ${info.headSha.slice(0, 7)}. You can't read the CI log. Run the tests and the type check locally, fix what fails, and open the change again.` });
      return 'CI failed. Nothing was released, and the builder has a fix job. End your shift.';
    }

    let migrations: string[] = [];
    if (!retryMerge && info.files.some(f => isSupabase(f.path))) {
      const dir = await d.gh.checkoutPr(w.pr, info.headSha);
      const files: { name: string; sql: string }[] = [];
      try {
        await checkSupabaseTree(dir);
        const changed = await d.gh.changedSinceMain(info.headSha);
        for (const m of [...new Set([...changed, ...info.files.map(f => f.path)])].filter(isMigration).sort()) {
          const text = await migrationText(dir, m);
          if (text != null) files.push({ name: m, sql: text });
        }
      } catch (e) {
        if (e instanceof Refusal) return bounce(w, by, e.message);
        throw e;
      }
      const why = vetMigrations(files);
      if (why) return bounce(w, by, `${why} Migrations may only add.`);
      // Then by effect: the files db push reads (directly in supabase/migrations) run on a copy of main's database.
      const top = files.filter(f => /^supabase\/migrations\/[^/]+$/.test(f.name));
      if (top.length) {
        // I2: what db push will apply is main's migrations plus the change's pending files. One file per change, and
        // newer than everything on main, so production's history never gets ahead of main or out of order.
        const main = await d.gh.mainMigrations();
        const pending = pendingMigrations(main, top);
        if (pending.length > 1)
          return bounce(w, by, `The change adds ${pending.length} migrations (${pending.map(f => f.name).join(', ')}). Put them in one file: a second file that fails after the first applied would leave production ahead of main.`);
        const newest = main.map(f => version(f.name)).filter((v): v is string => v != null).reduce((a, b) => (newer(b, a) ? b : a), '');
        const stale = pending.filter(f => newest && !newer(version(f.name)!, newest));
        if (stale.length)
          return bounce(w, by, `${stale.map(f => f.name).join(', ')} is not newer than main's newest migration (${newest}). Rebase on main and rename it with a new timestamp.`);
        const key = `The migration sandbox refused PR #${w.pr} (${info.headSha.slice(0, 7)})`;
        let semantic: string | null;
        try {
          beat?.();
          semantic = await d.vetSandbox(top, beat);
        } catch (e) {
          // Infrastructure, not the builder's fault: never bounced.
          await alertOnce(w, by, `The migration sandbox could not be built for PR #${w.pr} (${info.headSha.slice(0, 7)}), so its release was refused`,
            `: ${String(e).slice(0, 300)}. Nothing was applied or merged. Check Docker and the supabase CLI on the runner.`);
          throw new Refusal('The migration sandbox could not be built, so nothing was applied or merged (the release fails closed). An alert is posted. End your shift.');
        }
        beat?.();
        if (semantic) return bounce(w, by, `${key}: ${semantic} Migrations may only add. Nothing was applied or merged.`);
        migrations = pending.map(f => f.name);
        if (pending.length) {
          // Last look before production changes: a conflict found after that would leave the database ahead of main.
          if ((await d.gh.prInfo(w.pr)).conflicts) return conflict(w, by);
          beat?.();
          try {
            await d.applyMigrations(main, pending);
          } catch (e) {
            // db push runs each file in a transaction, and there is one file: production is as it was.
            return bounce(w, by, `Applying ${pending[0].name} to production failed: ${String(e).slice(0, 400)}. Nothing was merged.`);
          }
          await d.sql.q('update work_items set applied_sha = $2, updated_at = now() where id = $1', [w.id, info.headSha]);
          beat?.();
        }
      }
    }

    let mergeSha: string;
    try {
      mergeSha = await d.gh.merge(w.pr, info.headSha);
    } catch (e) {
      const applied = migrations.length > 0 || retryMerge;
      if (!applied && /merge conflict/i.test(String(e))) return conflict(w, by);
      if (!applied) throw e;
      // I2: production has the migration, main doesn't. Mark it broken and retry the merge first thing.
      await d.sql.q("update work_items set stage = 'broken', applied_sha = $2, updated_at = now() where id = $1", [w.id, info.headSha]);
      await engineAlert(d.sql, `PR #${w.pr}'s migrations are applied to production, but its merge failed: ${String(e).slice(0, 300)}. `
        + `Main is behind the database until it merges. If the release manager's retry fails too, merge PR #${w.pr} by hand.`, w.id);
      if (!retryMerge) await enqueue(d.sql, { role: 'release-manager', kind: 'release', priority: PRIORITY.release, work_item: w.id,
        note: `Merge PR #${w.pr} again: its migrations are already applied (from ${info.headSha.slice(0, 7)}).` });
      return `The migrations were applied but the merge failed. #${w.id} is marked broken, an alert is posted${retryMerge ? '' : ', and a retry is queued'}. End your shift.`;
    }
    // The engine watchdog (watchdog.ts) watches an engine release for two days and reverts it if the company breaks.
    if (w.engine) await d.sql.q("update settings set chores = chores || jsonb_build_object('engine_release', $1::jsonb, 'watch', '{}'::jsonb) where id = 1",
      [JSON.stringify({ sha: mergeSha, item: w.id, at: new Date().toISOString() })])
      .catch(e => d.sql.q("insert into messages (work_item, author, kind, body) values ($1, 'engine', 'alert', $2)",
        [w.id, `Engine release ${mergeSha.slice(0, 7)} of #${w.id} is not watched: recording it failed (${String(e).slice(0, 200)}).`]).catch(() => {}));
    return afterMerge(w, by, mergeSha, migrations.length, beat);
  };
}
