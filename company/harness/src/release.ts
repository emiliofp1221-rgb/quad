import { readFile, lstat, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type { Sql } from './db.js';
import type { GitHubPort } from './github.js';
import { type ChecksConfig, owedChecks, checkStatus, allPassed, touchesLocked } from './checks.js';
import { Refusal } from './actions.js';
import { enqueue, PRIORITY } from './jobs.js';
import { roleIdOf } from './roles.js';
import type { Review, WorkItem } from './types.js';

export interface ReleaseDeps {
  sql: Sql; gh: GitHubPort; cfg: ChecksConfig; liveUrl: string;
  /** Applies the migrations of the PR head checked out at `dir`, a harness-owned clone. */
  applyMigrations: (dir: string) => Promise<void>;
  fetchFn?: typeof fetch; deployTimeoutMs?: number;
}

export const DESTRUCTIVE_SQL = /\b(drop\s+(table|schema|column)|truncate|delete\s+from\s+auth\.)/i;

/** A migration's text from the checkout of the PR head. Links, and paths that resolve outside the checkout, are refused. */
async function migrationText(root: string, rel: string): Promise<string> {
  const p = join(root, rel);
  const st = await lstat(p).catch(() => null);
  if (!st) return '';
  const [realRoot, real] = await Promise.all([realpath(root), realpath(p).catch(() => '')]);
  if (!st.isFile() || !real.startsWith(realRoot + sep)) throw new Refusal(`${rel} is not a regular file inside the change. Migrations must be plain files.`);
  return readFile(p, 'utf8');
}

export function makeRelease(d: ReleaseDeps) {
  const say = (w: WorkItem, by: string, kind: 'summary' | 'alert', body: string) =>
    d.sql.q('insert into messages (work_item, author, kind, body) values ($1,$2,$3,$4)', [w.id, by, kind, body]);

  async function liveOk(): Promise<boolean> {
    try {
      const res = await (d.fetchFn ?? fetch)(d.liveUrl, { redirect: 'follow' });
      return res.ok && /id="root"/.test(await res.text());
    } catch { return false; }
  }

  return async (w: WorkItem, by: string): Promise<string> => {
    if (w.stage !== 'checks' || !w.pr) throw new Refusal(`#${w.id} is not waiting for release (stage: ${w.stage}).`);
    const info = await d.gh.prInfo(w.pr);
    if (info.state !== 'open') throw new Refusal(`PR #${w.pr} is ${info.state}.`);
    const locked = touchesLocked(info.files);
    if (locked.length) throw new Refusal(`This change touches locked files (${locked.join(', ')}). It can never be released.`);
    const reviews = await d.sql.q<Review>('select * from reviews where work_item = $1', [w.id]);
    const st = checkStatus(owedChecks(info.files, d.cfg), reviews, info.headSha);
    if (!allPassed(st))
      throw new Refusal(`Not every check has passed: ${Object.entries(st).filter(([, v]) => v !== 'passed').map(([k, v]) => `${k} ${v}`).join(', ')}.`);
    if (!(await d.gh.ciGreen(info.headSha))) {
      await enqueue(d.sql, { role: 'release-manager', kind: 'release', priority: PRIORITY.release, work_item: w.id,
        not_before: new Date(Date.now() + 10 * 60_000), note: 'CI had not passed yet.' });
      return 'CI has not passed yet. A retry is queued for 10 minutes from now. End your shift.';
    }
    const migrations = [...new Set(info.files.map(f => f.path).filter(p => p.startsWith('supabase/migrations/')))];
    if (migrations.length) {
      const dir = await d.gh.checkoutPr(w.pr, info.headSha);
      for (const m of migrations)
        if (DESTRUCTIVE_SQL.test(await migrationText(dir, m))) throw new Refusal(`${m} removes data or structure. Migrations may only add.`);
      await d.applyMigrations(dir);
    }
    const mergeSha = await d.gh.merge(w.pr, info.headSha);
    const deploy = await d.gh.productionStatus(mergeSha, d.deployTimeoutMs ?? 15 * 60_000);
    const live = deploy === 'success' && (await liveOk());
    if (!live) {
      await d.gh.revert(mergeSha);
      await d.sql.q("update work_items set stage = 'build', updated_at = now() where id = $1", [w.id]);
      await say(w, by, 'alert', `Release of PR #${w.pr} failed (${deploy === 'success' ? 'the live site check failed' : `deploy ${deploy}`}). The change was reverted.`);
      if (w.owner) await enqueue(d.sql, { role: roleIdOf(w.owner), employee: w.owner, kind: 'fix', priority: PRIORITY.fix, work_item: w.id,
        note: 'The release failed and was reverted. Find out why, fix it, and open the change again.' });
      return 'The release failed and was reverted. The builder has been told.';
    }
    await d.sql.q("update work_items set stage = 'released', updated_at = now() where id = $1", [w.id]);
    await say(w, by, 'summary', `Released PR #${w.pr} as ${mergeSha.slice(0, 7)}${migrations.length ? ` with ${migrations.length} migration(s)` : ''}. The live site is up.`);
    if (w.owner) await enqueue(d.sql, { role: roleIdOf(w.owner), employee: w.owner, kind: 'look-back', priority: PRIORITY.routine, work_item: w.id });
    return `Released #${w.id} (${mergeSha.slice(0, 7)}). The live site is up.`;
  };
}
