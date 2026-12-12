import type { Sql } from './db.js';
import type { GitHubPort } from './github.js';
import type { ChecksConfig } from './checks.js';
import type { Role } from './roles.js';
import type { Job, WorkItem } from './types.js';
import { enqueue, PRIORITY, alertOnce } from './jobs.js';
import { Handled } from './release.js';

/** Job kinds the engine runs itself, with no model. */
const ENGINE_KINDS = ['release'];

export function isEngineJob(job: Job): boolean {
  return ENGINE_KINDS.includes(job.kind);
}

/** Runs the job with no model. 'done' = finished; 'handoff' = it refused or failed and a human-judgement job was queued. */
export async function runEngineJob(d: { sql: Sql; gh: GitHubPort; cfg: ChecksConfig; roles: Map<string, Role>;
  release: (w: WorkItem, by: string) => Promise<string> }, job: Job): Promise<'done' | 'handoff'> {
  if (job.kind !== 'release') throw new Error(`job #${job.id} (${job.kind}) is not an engine job`);
  const [w] = job.work_item == null ? [] : await d.sql.q<WorkItem>('select * from work_items where id = $1', [job.work_item]);
  if (!w) {
    await alertOnce(d.sql, `Release job #${job.id} names no work item that exists (${job.work_item ?? 'none'}). Nothing was released.`);
    return 'done';
  }
  try {
    // Done: released, reverted with the builder told, or a retry the release tool queued itself (CI pending, a deploy
    // to check again). The release tool posts on the item for each of these.
    await d.release(w, 'engine');
    return 'done';
  } catch (e) {
    if (e instanceof Handled) return 'done';
    const why = (e instanceof Error ? e.message : String(e)).slice(0, 600);
    await d.sql.q("insert into messages (work_item, author, kind, body) values ($1,'engine','alert',$2)",
      [w.id, `The engine could not release #${w.id}: ${why} The release manager looks at it next.`]);
    if (d.roles.has('release-manager'))
      await enqueue(d.sql, { role: 'release-manager', kind: 'release-review', priority: PRIORITY.release, work_item: w.id,
        note: `The engine's release of #${w.id} stopped: ${why}` });
    return 'handoff';
  }
}
