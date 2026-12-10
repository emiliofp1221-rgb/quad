import { readFile, readdir, lstat, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type { Sql } from './db.js';
import type { GitHubPort } from './github.js';
import { type ChecksConfig, owedChecks, checkStatus, allPassed, touchesLocked } from './checks.js';
import { Refusal } from './actions.js';
import { enqueue, PRIORITY } from './jobs.js';
import { roleIdOf } from './roles.js';
import { vetMigrations } from './migrations.js';
import type { Review, WorkItem } from './types.js';

export { vetMigration, vetMigrations } from './migrations.js';

export interface ReleaseDeps {
  sql: Sql; gh: GitHubPort; cfg: ChecksConfig; liveUrl: string;
  /** Applies the migrations of the PR head checked out at `dir`, a harness-owned clone. */
  applyMigrations: (dir: string) => Promise<void>;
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
const CI_RETRY_MS = 10 * 60_000;
const DEPLOY_SLICE_MS = 60_000;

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

  /** Status 200 on / and the app's root element, within the time limit. */
  async function liveOk(): Promise<boolean> {
    const ms = d.liveTimeoutMs ?? 30_000;
    const ac = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => { ac.abort(); reject(new Error('live check timed out')); }, ms); });
    try {
      return await Promise.race([late, (async () => {
        const res = await (d.fetchFn ?? fetch)(new URL('/', d.liveUrl), { redirect: 'follow', signal: ac.signal });
        return res.status === 200 && /id="root"/.test(await res.text());
      })()]);
    } catch { return false; } finally { clearTimeout(timer); }
  }

  /** Waits for the production deploy in slices, beating between them so a long wait doesn't look like a stalled shift. */
  async function deployed(sha: string, beat?: () => void): Promise<'success' | 'failure' | 'timeout'> {
    const until = Date.now() + (d.deployTimeoutMs ?? 10 * 60_000);
    for (;;) {
      const left = until - Date.now();
      const st = await d.gh.productionStatus(sha, Math.max(1, Math.min(DEPLOY_SLICE_MS, left)));
      beat?.();
      if (st !== 'timeout' || Date.now() >= until) return st;
    }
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
    if (w.stage !== 'checks' || !w.pr) throw new Refusal(`#${w.id} is not waiting for release (stage: ${w.stage}).`);
    const info = await d.gh.prInfo(w.pr);
    if (info.state !== 'open') throw new Refusal(`PR #${w.pr} is ${info.state}.`);
    const locked = touchesLocked(info.files);
    if (locked.length) throw new Refusal(`This change touches locked files (${locked.join(', ')}). It can never be released.`);
    const odd = info.files.map(f => f.path).filter(p => isSupabase(p) && !p.startsWith('supabase'));
    if (odd.length) throw new Refusal(`${odd.join(', ')} differs from supabase/ only in case. Use the lowercase supabase/ folder.`);
    // A builder's own review never counts, whatever got it into the table.
    const reviews = (await d.sql.q<Review>('select * from reviews where work_item = $1', [w.id])).filter(r => !w.owner || r.reviewer !== w.owner);
    const st = checkStatus(owedChecks(info.files, d.cfg), reviews, info.headSha);
    if (!allPassed(st))
      throw new Refusal(`Not every check has passed: ${Object.entries(st).filter(([, v]) => v !== 'passed').map(([k, v]) => `${k} ${v}`).join(', ')}.`);

    const ci = await d.gh.ciState(info.headSha);
    if (ci === 'pending') return ciPending(w, by, info.headSha);
    if (ci === 'failure') {
      await say(w, by, 'alert', `CI failed on PR #${w.pr} (${info.headSha.slice(0, 7)}). Not released; sent back to ${w.owner ?? 'nobody: the item has no builder'}.`);
      if (w.owner) await enqueue(d.sql, { role: roleIdOf(w.owner), employee: w.owner, kind: 'fix', priority: PRIORITY.fix, work_item: w.id,
        note: `CI failed on ${info.headSha.slice(0, 7)}. Read the CI log, fix it, and open the change again.` });
      return 'CI failed. Nothing was released, and the builder has a fix job. End your shift.';
    }

    let migrations: string[] = [];
    if (info.files.some(f => isSupabase(f.path))) {
      const dir = await d.gh.checkoutPr(w.pr, info.headSha);
      await checkSupabaseTree(dir);
      const changed = await d.gh.changedSinceMain(info.headSha);
      const files: { name: string; sql: string }[] = [];
      for (const m of [...new Set([...changed, ...info.files.map(f => f.path)])].filter(isMigration).sort()) {
        const text = await migrationText(dir, m);
        if (text != null) files.push({ name: m, sql: text });
      }
      const why = vetMigrations(files);
      if (why) throw new Refusal(`${why} Migrations may only add.`);
      // Then by effect: the files db push reads (directly in supabase/migrations) run on a copy of main's database.
      const top = files.filter(f => /^supabase\/migrations\/[^/]+$/.test(f.name));
      if (top.length) {
        const key = `The migration sandbox refused PR #${w.pr} (${info.headSha.slice(0, 7)})`;
        let semantic: string | null;
        try {
          beat?.();
          semantic = await d.vetSandbox(top, beat);
        } catch (e) {
          await alertOnce(w, by, `The migration sandbox could not be built for PR #${w.pr} (${info.headSha.slice(0, 7)}), so its release was refused`,
            `: ${String(e).slice(0, 300)}. Nothing was applied or merged. Check Docker and the supabase CLI on the runner.`);
          throw new Refusal('The migration sandbox could not be built, so nothing was applied or merged (the release fails closed). An alert is posted. End your shift.');
        }
        beat?.();
        if (semantic) {
          await alertOnce(w, by, key, `: ${semantic.slice(0, 600)} Nothing was applied or merged.`);
          throw new Refusal(`${semantic} Migrations may only add.`);
        }
      }
      migrations = files.map(f => f.name);
      if (migrations.length) { beat?.(); await d.applyMigrations(dir); beat?.(); }
    }

    const mergeSha = await d.gh.merge(w.pr, info.headSha);
    let failure: string | null;
    try {
      const deploy = await deployed(mergeSha, beat);
      failure = deploy !== 'success' ? `deploy ${deploy}` : (await liveOk()) ? null : 'the live site check failed';
    } catch (e) {
      failure = `the deploy could not be checked: ${String(e).slice(0, 200)}`;
    }
    if (failure) {
      try {
        await d.gh.revert(mergeSha);
      } catch (e) {
        await d.sql.q("update work_items set stage = 'broken', updated_at = now() where id = $1", [w.id]);
        await say(w, by, 'alert', `Release of PR #${w.pr} failed (${failure}) and the automatic revert of ${mergeSha.slice(0, 7)} failed too: ${String(e).slice(0, 300)}. `
          + 'The live site may be broken. Revert that commit on main by hand.');
        await enqueue(d.sql, { role: 'release-manager', kind: 'fix', priority: PRIORITY.release, work_item: w.id,
          note: `Release of #${w.id} failed and its revert of ${mergeSha.slice(0, 7)} failed. Get main reverted and the live site checked now.` });
        return `The release failed and the revert of ${mergeSha.slice(0, 7)} failed too. The item is marked broken, an alert is posted, and a top-priority fix job is queued.`;
      }
      await d.sql.q("update work_items set stage = 'build', updated_at = now() where id = $1", [w.id]);
      await say(w, by, 'alert', `Release of PR #${w.pr} failed (${failure}). The change was reverted.`);
      if (w.owner) await enqueue(d.sql, { role: roleIdOf(w.owner), employee: w.owner, kind: 'fix', priority: PRIORITY.fix, work_item: w.id,
        note: 'The release failed and was reverted. Find out why, fix it, and open the change again.' });
      return 'The release failed and was reverted. The builder has been told.';
    }
    await d.sql.q("update work_items set stage = 'released', updated_at = now() where id = $1", [w.id]);
    await say(w, by, 'summary', `Released PR #${w.pr} as ${mergeSha.slice(0, 7)}${migrations.length ? ` with ${migrations.length} migration(s)` : ''}. The live site is up.`);
    if (w.owner) await enqueue(d.sql, { role: roleIdOf(w.owner), employee: w.owner, kind: 'look-back', priority: PRIORITY.routine, work_item: w.id });
    await enqueue(d.sql, { role: 'site-watcher', kind: 'look-back', priority: PRIORITY.routine, work_item: w.id,
      not_before: new Date(Date.now() + 30 * 60_000), note: `#${w.id} was released as ${mergeSha.slice(0, 7)}. Check the live site for anything it broke.` });
    return `Released #${w.id} (${mergeSha.slice(0, 7)}). The live site is up.`;
  };
}
